import type { Env } from "./types.ts";

const MODEL = "@cf/baai/bge-m3";
const DIMENSIONS = 1024;
const MIN_SCORE = 0.45;
export const TOP_K = 64;
export const INDEX_BATCH_SIZE = 8;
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
  if (title?.trim()) yield {text: Array.from(title.trim()).slice(0,640).join(""), start:0, length:0};
  let offset = 1; // PostgreSQL substr() starts at 1
  for (const line of body.split("\n")) {
    const text = line.trim();
    const chars = Array.from(text);
    const start = offset + line.length - line.trimStart().length;
    for (let i = 0; i < chars.length; i += 640) {
      const slice = chars.slice(i, i+640);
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
  return async (ids?: string[]): Promise<SemanticLookup> => {
    const result: SemanticLookup = {status:"not_configured", matches:[], embedding_ms:null, vectorize_ms:null,
      vector_rows:null, matched_revisions:0};
    if (indexingScope(env) === null) return result;
    if (!enabled(env, owner)) return {...result, status:"disabled"};
    if (!query.trim()) return {...result, status:"empty_query"};
    if (!vector) {
      const started = performance.now();
      try {
        [vector] = await bounded(() => embed(env.AI!, [Array.from(query).slice(0,640).join("")]), 1200);
      } catch (error) {
        return {...result, status: timedOut(error) ? "embedding_timeout" : "embedding_error", embedding_ms: elapsed(started)};
      }
      embeddingMs = elapsed(started);
    }
    return queryVector(env,owner,vector,{...result,embedding_ms:embeddingMs},ids);
  };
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

// Reuse the index's cosine metric. Only score the exact parts authorized by
// the DB, even if the service returns extra rows or a different namespace.
function scopedScores(rows: unknown[], ids: string[], owner: string, query: number[]) {
  const wanted = new Set(ids);
  const scores: {id:string; score:number}[] = [];
  const queryNorm = Math.sqrt(query.reduce((sum,x)=>sum+x*x,0));
  for (const row of rows.slice(0,TOP_K)) {
    if (!row || typeof row !== "object" || !("id" in row) || typeof row.id !== "string" || !wanted.has(row.id)
      || !("namespace" in row) || row.namespace !== namespace(owner) || !("values" in row)) continue;
    const v = row.values;
    if (!(Array.isArray(v) || v instanceof Float32Array || v instanceof Float64Array) || v.length !== DIMENSIONS) continue;
    let dot=0, norm=0;
    for (let i=0; i<DIMENSIONS; i++) {
      if (!Number.isFinite(v[i])) { norm=0; break; }
      dot+=v[i]*query[i];
      norm+=v[i]*v[i];
    }
    if (!norm || !Number.isFinite(norm) || !Number.isFinite(dot)) continue;
    wanted.delete(row.id);
    scores.push({id:row.id,score:dot/(Math.sqrt(norm)*queryNorm)});
  }
  return scores;
}

async function queryVector(env: ContextBindings, owner: string, vector: number[], result: SemanticLookup, ids?: string[]): Promise<SemanticLookup> {
  const started = performance.now();
  try {
    let rows: unknown;
    if (ids) {
      const keys = ids.slice(0,TOP_K);
      const response = await bounded(() => env.VECTORIZE!.getByIds(keys),650);
      if (!Array.isArray(response)) return {...result,status:"vectorize_error",vectorize_ms:elapsed(started)};
      const scores = scopedScores(response,keys,owner,vector);
      result.rejected = response.length - scores.length;
      result.belowThreshold = scores.filter(row=>row.score < MIN_SCORE).length;
      rows = scores;
    } else {
      const response = await bounded(() => env.VECTORIZE!.query(vector,{
        namespace:namespace(owner), topK:TOP_K, returnValues:false, returnMetadata:"none",
      }), 1000) as {matches?:unknown};
      rows = response?.matches;
    }
    result.vectorize_ms = elapsed(started);
    if (!Array.isArray(rows)) return {...result, status:"vectorize_error"};
    const seen = new Set<string>();
    const matches = parseMatches(rows,seen);
    return {...result, status: matches.length ? "ok" : "no_hits", matches,
      vector_rows: rows.length, matched_revisions: matches.length, seen:[...seen], saturated:!ids && rows.length>=TOP_K};
  } catch (error) {
    return {...result, status: timedOut(error) ? "vectorize_timeout" : "vectorize_error", vectorize_ms: elapsed(started)};
  }
}

export async function findSimilar(env: ContextBindings, owner: string, query: string): Promise<Match[]> {
  return (await lookupSimilar(env, owner, query)).matches;
}
