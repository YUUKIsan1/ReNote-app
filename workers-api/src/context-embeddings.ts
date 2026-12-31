import type { Env } from "./types.ts";

const MODEL = "@cf/baai/bge-m3";
const DIMENSIONS = 1024;
const TOP_K = 64;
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

export function parseMatches(rows: unknown): Match[] {
  const best = new Map<string,Match>();
  if (!Array.isArray(rows)) return [];
  for (const row of rows.slice(0,TOP_K)) {
    if (typeof row?.id !== "string" || !Number.isFinite(row.score) || row.score < 0.45 || row.score > 1.00001) continue;
    const match = /^([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}):(0|[1-9]\d{0,7})$/.exec(row.id);
    if (!match) continue;
    const [,revision,part] = match;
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

export async function findSimilar(env: ContextBindings, owner: string, query: string): Promise<Match[]> {
  if (!enabled(env, owner) || !query.trim()) return [];
  try {
    const [vector] = await bounded(() => embed(env.AI!, [Array.from(query).slice(0,640).join("")]), 1200);
    const result = await bounded(() => env.VECTORIZE!.query(vector,{
      namespace:namespace(owner), topK:TOP_K, returnValues:false, returnMetadata:"none",
    }), 600) as {matches?:unknown};
    return parseMatches(result?.matches);
  } catch {
    // No service payload, query or exception enters logs or the public response.
    return [];
  }
}
