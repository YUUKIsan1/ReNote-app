import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JWTVerifyGetKey,
} from "jose";
import type { AuthenticatedSession, Env } from "./types.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const remoteKeys = new Map<string, JWTVerifyGetKey>();

export class AuthenticationError extends Error {}
export class AuthenticationServiceUnavailableError extends Error {}

function issuerFor(env: Env): string {
  const rawUrl = env.SUPABASE_URL?.trim();
  if (!rawUrl) throw new AuthenticationServiceUnavailableError("Authentication service is not configured");

  try {
    return new URL("/auth/v1", rawUrl).toString();
  } catch {
    throw new AuthenticationServiceUnavailableError("Authentication service is not configured");
  }
}

function bearerToken(request: Request): string {
  const authorization = request.headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(\S+)$/i);
  if (!match) throw new AuthenticationError("Unauthorized");
  return match[1];
}

function jwksFor(issuer: string): JWTVerifyGetKey {
  const cached = remoteKeys.get(issuer);
  if (cached) return cached;

  const remoteJwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  const jwks: JWTVerifyGetKey = async (protectedHeader, token) => {
    try {
      return await remoteJwks(protectedHeader, token);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "ERR_JWKS_NO_MATCHING_KEY") throw new AuthenticationError("Unauthorized");
      throw new AuthenticationServiceUnavailableError("Authentication service is unavailable");
    }
  };
  remoteKeys.set(issuer, jwks);
  return jwks;
}

export async function authenticate(request: Request, env: Env): Promise<AuthenticatedSession> {
  const token = bearerToken(request);
  const issuer = issuerFor(env);

  try {
    const { alg } = decodeProtectedHeader(token);
    if (alg === "HS256" && !env.SUPABASE_JWT_SECRET) throw new AuthenticationError("Unauthorized");
    if (!alg || !["HS256", "ES256", "RS256"].includes(alg)) throw new AuthenticationError("Unauthorized");

    const key = alg === "HS256"
      ? new TextEncoder().encode(env.SUPABASE_JWT_SECRET)
      : jwksFor(issuer);
    const algorithms = [alg];
    const { payload } = await jwtVerify(token, key, {
      algorithms,
      issuer,
      audience: "authenticated",
    });

    if (Object.hasOwn(payload, "client_id") || payload.role !== "authenticated" || typeof payload.sub !== "string" || !UUID_PATTERN.test(payload.sub)) {
      throw new AuthenticationError("Unauthorized");
    }

    const metadata = payload.user_metadata && typeof payload.user_metadata === "object"
      ? payload.user_metadata as Record<string, unknown>
      : {};
    const name = [metadata.full_name, metadata.name].find((v): v is string => typeof v === "string" && v.trim() !== "");
    return {
      kind: "browser",
      subject: payload.sub,
      role: "authenticated",
      ...(typeof payload.session_id === "string" &&
      UUID_PATTERN.test(payload.session_id)
        ? {
            authentication: {
              sessionId: payload.session_id.toLowerCase(),
              methods: Array.isArray(payload.amr)
                ? payload.amr
                    .filter(
                      (entry): entry is { method: string; timestamp: number } =>
                        Boolean(entry) &&
                        typeof entry === "object" &&
                        typeof entry.method === "string" &&
                        Number.isSafeInteger(entry.timestamp) &&
                        entry.timestamp > 0,
                    )
                    .map(({ method, timestamp }) => ({ method, timestamp }))
                : [],
              aal: payload.aal === "aal2" ? "aal2" : "aal1",
            },
          }
        : {}),
      claims: {
        email: typeof payload.email === "string" && payload.email.trim() !== "" ? payload.email : undefined,
        name: name?.trim(),
      },
    };
  } catch (error) {
    if (error instanceof AuthenticationError) throw error;
    if (error instanceof AuthenticationServiceUnavailableError) throw error;
    throw new AuthenticationError("Unauthorized");
  }
}
