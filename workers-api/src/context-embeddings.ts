import type { Env } from "./types.ts";

const MODEL = "@cf/baai/bge-m3";
const DIMENSIONS = 1024;
const MIN_SCORE = 0.45;
export const TOP_K = 64;
export const INDEX_BATCH_SIZE = 8;
export const PART_CHARS = 640;
export const FRESH_PARTS = 16;
export const FRESH_BODY_CHARS = PART_CHARS * FRESH_PARTS;
export type Match = {revision: string; part: number; score: number};
export type ContextBindings = Pick<Env,"CONTEXT_SEMANTIC_ENABLED"|"VECTORIZE"|"AI"|"CONTEXT_QUEUE">;
// One atomic flag: dropping a separate owner setting must never turn a pilot into global indexing.
export function semanticOwner(value: unknown): string | null {
  const id = typeof value === "string" && /^owner:([1-9][0-9]{0,18})$/.exec(value)?.[1];
  return id && BigInt(id) <= 9223372036854775807n ? id : null;
}

export function indexingScope(env: ContextBindings) {
  if (!env.AI?.run || !env.VECTORIZE?.query || !env.VECTORIZE.upsert || !env.VECTORIZE.deleteByIds
    || !env.VECTORIZE.getByIds || !env.CONTEXT_QUEUE?.send) return null;
  return env.CONTEXT_SEMANTIC_ENABLED === "true" ? "all" : semanticOwner(env.CONTEXT_SEMANTIC_ENABLED);
}

export function enabled(env: ContextBindings, owner: string) {
  const scope = indexingScope(env);
  return scope !== null && (scope === "all" || scope === owner);
}

export const namespace = (owner: string) => "owner-" + owner;

// Store only code-point offsets alongside the revision in PostgreSQL. The title
// has its own vector. Neither fragments nor metadata are copied into Vectorize.
export function* paragraphs(title: string | null, body: string) {
  if (title?.trim()) yield {text: Array.from(title.trim()).slice(0,PART_CHARS).join(""), start:0, length:0};
  let offset = 1; // PostgreSQL substr() starts at 1
  for (const line of body.split("\n")) {
    const text = line.trim();
    const chars = Array.from(text);
    const start = offset + line.length - line.trimStart().length;
    for (let i = 0; i < chars.length; i += PART_CHARS) {
      const slice = chars.slice(i, i+PART_CHARS);
      yield {text:slice.join(""), start:start+i, length:slice.length};
    }
    offset += chars.length + line.length - text.length + 1;
  }
}

export async function embed(ai: NonNullable<Env["AI"]>, text: string[]): Promise<number[][]> {
  const result = await ai.run(MODEL, {text}) as { data?: unknown };
  const vectors = result?.data;
  if (!Array.isArray(vectors) || vectors.length !== text.length || !vectors.every(v =>
    Array.isArray(v) && v.length === DIMENSIONS && v.every(Number.isFinite) && v.some(n => n !== 0))) {
    throw new Error("Invalid embedding response");
  }
  return vectors;
}

export function parseMatches(rows: unknown, seen?: Set<string>): Match[] {
  const best = new Map<string,Match>();
  if (!Array.isArray(rows)) return [];
  for (const row of rows.slice(0,TOP_K)) {
    if (typeof row?.id !== "string" || !Number.isFinite(row.score) || row.score < -1.00001 || row.score > 1.00001) continue;
    const match = /^([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}):(0|[1-9]\d{0,7})$/.exec(row.id);
    if (!match) continue;
    const [,revision,part] = match;
    // A visible but weak match is not a pending write.
    seen?.add(row.id);
    if (row.score < MIN_SCORE) continue;
    if ((best.get(revision)?.score ?? 0) < row.score) best.set(revision,{revision,part:Number(part),score:row.score});
  }
  return [...best.values()];
}

export async function bounded<T>(fn: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([fn(),new Promise<never>((_,reject) => {
      timer = setTimeout(() => reject(new Error("Context service timeout")), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// Internal outcome of one semantic lookup. Callers keep treating every
// non-ok status exactly like the previous empty result.
export type SemanticStatus = "ok" | "no_hits" | "disabled" | "not_configured" | "empty_query" | "not_installed"
  | "embedding_timeout" | "embedding_error" | "vectorize_timeout" | "vectorize_error";
export type SemanticLookup = {
  status: SemanticStatus; matches: Match[];
  embedding_ms: number | null; vectorize_ms: number | null;
  // Raw Vectorize rows, and revisions left after score and ID validation.
  vector_rows: number | null; matched_revisions: number; seen?: string[]; saturated?: boolean;
  belowThreshold?: number; rejected?: number;
};
const elapsed = (from: number) => Math.max(0, Math.round(performance.now() - from));
const timedOut = (error: unknown) => error instanceof Error && error.message === "Context service timeout";

// This handle belongs to one request only. Never cache vectors across sessions or calls.
export function semanticProbe(env: ContextBindings, owner: string, query: string) {
  let vector: number[] | undefined;
  let embeddingMs: number | null = null;
  const queryText = Array.from(query).slice(0,PART_CHARS).join("");
  const probe = async (ids?: string[]): Promise<SemanticLookup> => {
    const result: SemanticLookup = {status:"not_configured", matches:[], embedding_ms:null, vectorize_ms:null,
      vector_rows:null, matched_revisions:0};
    if (indexingScope(env) === null) return result;
    if (!enabled(env, owner)) return {...result, status:"disabled"};
    if (!query.trim()) return {...result, status:"empty_query"};
    // Reading authorized IDs needs no query vector. Start both bounded
    // requests together; scopedRead also handles early rejection.
    const scoped = ids ? scopedRead(env,ids.slice(0,TOP_K)) : undefined;
    if (!vector) {
      const started = performance.now();
      try {
        [vector] = await bounded(() => embed(env.AI!, [queryText]), 1200);
      } catch (error) {
        return {...result, status: timedOut(error) ? "embedding_timeout" : "embedding_error", embedding_ms: elapsed(started)};
      }
      embeddingMs = elapsed(started);
    }
    return queryVector(env,owner,vector,{...result,embedding_ms:embeddingMs},scoped);
  };
  return Object.assign(probe, {
    // All eligible project sources must fit with the query in one request.
    // Keep the query vector for a possible concurrent edit during the call.
    async batch(sources: FreshSource[]) {
      if (!enabled(env,owner) || !queryText.trim() || sources.some(s=>s.state!=="pending")) return null;
      const plan = planFresh(sources,[]);
      if (!plan.parts.length || plan.parts.length>=FRESH_PARTS || plan.complete.length!==sources.length) return null;
      const started = performance.now();
      try {
        const [q,...vectors] = await bounded(()=>embed(env.AI!,[queryText,...plan.parts.map(p=>p.text)]),1500);
        vector=q;
        embeddingMs=elapsed(started);
        return {embedding_ms:embeddingMs, compare:()=>scoreFresh(q,plan,vectors,performance.now())};
      } catch { return null; } // Fall back to the normal query-only lookup.
    },
    fresh(sources: FreshSource[], seen: string[]) {
      if (!vector || !enabled(env,owner)) return null;
      return compareFresh(env.AI!,vector,sources,seen);
    },
  });
}

export function lookupSimilar(env: ContextBindings, owner: string, query: string) {
  return semanticProbe(env,owner,query)();
}

// Merge only vector identifiers and scores. Re-authorize all revisions together
// in the final SQL snapshot; a stale or newly protected source cannot survive.
export function combineProbes(first: SemanticLookup, next: SemanticLookup): SemanticLookup {
  // Even an empty first probe needs a fresh SQL visibility and budget check
  // when the retry fails. The retry's own error is recorded separately.
  if (next.status === "vectorize_error" || next.status === "vectorize_timeout") return first;
  if (next.status !== "ok" && next.status !== "no_hits") return next;
  const best = new Map(first.matches.map(m=>[m.revision,m]));
  for (const m of next.matches) {
    if ((best.get(m.revision)?.score ?? 0) < m.score) best.set(m.revision,m);
  }
  return {...next,status:best.size?"ok":"no_hits",matches:[...best.values()],matched_revisions:best.size,
    vector_rows:(first.vector_rows ?? 0) + (next.vector_rows ?? 0),
    saturated:first.saturated || next.saturated,
    seen:[...new Set([...(first.seen ?? []),...(next.seen ?? [])])]};
}

function cosine(query: number[], v: number[] | Float32Array | Float64Array) {
  if (v.length !== DIMENSIONS) return NaN;
  let dot=0, norm=0, queryNorm=0;
  for (let i=0; i<DIMENSIONS; i++) {
    if (!Number.isFinite(v[i])) return NaN;
    dot+=v[i]*query[i];
    norm+=v[i]*v[i];
    queryNorm+=query[i]*query[i];
  }
  return dot/(Math.sqrt(norm)*Math.sqrt(queryNorm));
}

export type FreshSource = {revision:string; state:"pending"|"ready"; version:string; title:string|null; body:string; clipped:boolean};
export type FreshResult = {
  matches: {revision:string; version:string; part_start:number; part_length:number; score:number}[];
  complete: string[];
  status: "ok" | "no_hits" | "embedding_error" | "embedding_timeout";
  ms: number;
};
// Nothing from this comparison is persisted. Use the same Unicode offsets
// as the indexer, and only consider a version complete after its last part.
function planFresh(sources: FreshSource[], seen: string[]) {
  const complete: string[] = [];
  const parts: {revision:string; version:string; text:string; start:number; length:number}[] = [];
  const observed = new Set(seen);
  for (const [i,source] of sources.entries()) {
    const {revision,version} = source;
    // Prefer the most recent edit, leaving a slot for each other source.
    const limit = FRESH_PARTS - (sources.length-i-1);
    let full = !source.clipped, n=0;
    for (const part of paragraphs(source.title,source.body)) {
      // Ordinary hits cannot be used until the whole revision is ready.
      // A visible early batch of a pending revision still needs comparison.
      if (source.state==="ready" && observed.has(revision+":"+n++)) continue;
      if (parts.length>=limit) {full=false;break;}
      parts.push({revision,version,...part});
    }
    if (full) complete.push(revision+":"+version);
  }
  return {parts,complete};
}

function scoreFresh(query: number[], {parts,complete}: ReturnType<typeof planFresh>, vectors: number[][], started: number): FreshResult {
  try {
    const best = new Map<string,FreshResult["matches"][number]>();
    parts.forEach(({revision,version,start,length},i)=>{
      const score=cosine(query,vectors[i]);
      if (!Number.isFinite(score)) throw new Error("Invalid similarity");
      if (score>=MIN_SCORE && (best.get(revision)?.score ?? 0)<score) {
        best.set(revision,{revision,version,score,part_start:start,part_length:length});
      }
    });
    return {status:best.size?"ok":"no_hits",matches:[...best.values()],complete,ms:elapsed(started)};
  } catch {
    return {status:"embedding_error",matches:[],complete:[],ms:elapsed(started)};
  }
}

async function compareFresh(ai: NonNullable<Env["AI"]>, query: number[], sources: FreshSource[], seen: string[]): Promise<FreshResult> {
  const started = performance.now();
  const plan = planFresh(sources,seen);
  try {
    const vectors = plan.parts.length ? await bounded(()=>embed(ai,plan.parts.map(p=>p.text)),1500) : [];
    return scoreFresh(query,plan,vectors,started);
  } catch (error) {
    return {status:timedOut(error)?"embedding_timeout":"embedding_error",matches:[],complete:[],ms:elapsed(started)};
  }
}

// Reuse the index's cosine metric. Only score the exact parts authorized by
// the DB, even if the service returns extra rows or a different namespace.
function scopedScores(rows: unknown[], ids: string[], owner: string, query: number[]) {
  const wanted = new Set(ids);
  const scores: {id:string; score:number}[] = [];
  for (const row of rows.slice(0,TOP_K)) {
    if (!row || typeof row !== "object" || !("id" in row) || typeof row.id !== "string" || !wanted.has(row.id)
      || !("namespace" in row) || row.namespace !== namespace(owner) || !("values" in row)) continue;
    const v = row.values;
    if (!(Array.isArray(v) || v instanceof Float32Array || v instanceof Float64Array)) continue;
    const score=cosine(query,v);
    if (!Number.isFinite(score)) continue;
    wanted.delete(row.id);
    scores.push({id:row.id,score});
  }
  return scores;
}

async function scopedRead(env: ContextBindings, keys: string[]) {
  const started = performance.now();
  try {
    const rows = await bounded(() => env.VECTORIZE!.getByIds(keys),650);
    return {keys,rows,ms:elapsed(started)};
  } catch (error) {
    return {keys,rows:null,ms:elapsed(started),timeout:timedOut(error)};
  }
}

async function queryVector(env: ContextBindings, owner: string, vector: number[], result: SemanticLookup,
  scoped?: ReturnType<typeof scopedRead>): Promise<SemanticLookup> {
  const started = performance.now();
  try {
    let rows: unknown;
    if (scoped) {
      const {keys,rows:response,ms,timeout} = await scoped;
      result.vectorize_ms=ms;
      if (!Array.isArray(response)) return {...result,status:timeout?"vectorize_timeout":"vectorize_error"};
      const scores = scopedScores(response,keys,owner,vector);
      result.rejected = response.length - scores.length;
      result.belowThreshold = scores.filter(row=>row.score < MIN_SCORE).length;
      rows = scores;
    } else {
      const response = await bounded(() => env.VECTORIZE!.query(vector,{
        namespace:namespace(owner), topK:TOP_K, returnValues:false, returnMetadata:"none",
      }), 1000) as {matches?:unknown};
      rows = response?.matches;
      result.vectorize_ms = elapsed(started);
    }
    if (!Array.isArray(rows)) return {...result, status:"vectorize_error"};
    const seen = new Set<string>();
    const matches = parseMatches(rows,seen);
    return {...result, status: matches.length ? "ok" : "no_hits", matches,
      vector_rows: rows.length, matched_revisions: matches.length, seen:[...seen], saturated:!scoped && rows.length>=TOP_K};
  } catch (error) {
    return {...result, status: timedOut(error) ? "vectorize_timeout" : "vectorize_error", vectorize_ms: elapsed(started)};
  }
}

export async function findSimilar(env: ContextBindings, owner: string, query: string): Promise<Match[]> {
  return (await lookupSimilar(env, owner, query)).matches;
}
