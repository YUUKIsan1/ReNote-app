export class DatabaseUnavailableError extends Error {}

export const WORKER_PG_QUERY_TIMEOUT_MS = 4_000;
export const WORKER_PG_POOL_OPTIONS = {
  max: 5,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 1_000,
  query_timeout: WORKER_PG_QUERY_TIMEOUT_MS,
} as const;
