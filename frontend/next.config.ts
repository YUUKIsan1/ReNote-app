import { withSerwist } from "@serwist/turbopack";
import type { NextConfig } from "next";
import path from "path";
import { fileURLToPath } from "url";
import { sentryIngestOrigin } from "./src/lib/observability/sentry-config.ts";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const monorepoRoot = path.join(appRoot, "..");

const isDev = process.env.NODE_ENV === "development";

function httpOrigin(raw: string | undefined): string {
  if (!raw?.trim()) return "";
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

// Sources the browser legitimately connects to besides same-origin:
// Supabase (Auth + Storage) and the Workers API selected by api-routing.
const supabaseOrigin = httpOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
const apiOrigins = [
  process.env.NEXT_PUBLIC_WORKERS_API_URL,
]
  .map(httpOrigin)
  .filter(Boolean);

// Sentry の送信先は DSN が設定されているときだけ足す。
const sentryOrigin = sentryIngestOrigin(process.env.NEXT_PUBLIC_SENTRY_DSN);

const connectSrc = ["'self'", supabaseOrigin, ...apiOrigins, sentryOrigin]
  .filter(Boolean)
  .join(" ");

const imgSrc = ["'self'", "blob:", "data:", supabaseOrigin]
  .filter(Boolean)
  .join(" ");

// Report-Only first stage (): observe real traffic before enforcing.
// script-src keeps 'unsafe-inline' because the nonce approach requires fully
// dynamic rendering, which is deliberately not taken in this stage.
// upgrade-insecure-requests is omitted: browsers ignore it in report-only
// policies, so it would only add noise; re-add when considering enforcement.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src ${imgSrc}`,
  `connect-src ${connectSrc}`,
  "font-src 'self' data:",
  "worker-src 'self'",
  "manifest-src 'self'",
  // スライド埋め込みの提供元だけを許可（PDF は iframe にしない・管理者判断 A）。
  // src/lib/documents/slide-preview.ts の SLIDE_FRAME_ORIGINS と一致させる。
  "frame-src https://docs.google.com https://www.canva.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
  {
    key: "Content-Security-Policy-Report-Only",
    value: contentSecurityPolicy,
  },
];

const nextConfig: NextConfig = {
  reactCompiler: true,
  turbopack: {
    root: monorepoRoot,
  },
  outputFileTracingRoot: monorepoRoot,
  experimental: {
    optimizePackageImports: ["@heroui/react"],
  },
  async headers() {
    return [
      // The SW script itself must always be revalidated so updates ship fast.
      {
        source: "/serwist/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
        ],
      },
      { source: "/(.*)", headers: securityHeaders },
      ...["/share", "/share/receive", "/login", "/oauth/bot/:path*", "/settings/bots", "/calendar/google/callback", "/e/:path*", "/s/:path*"].map(source => ({
        source, headers: [{ key: "Cache-Control", value: "private, no-store, max-age=0" }, { key: "Referrer-Policy", value: "no-referrer" }],
      })),
    ];
  },
};

export default withSerwist(nextConfig);
