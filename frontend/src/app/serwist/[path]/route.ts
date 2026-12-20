import { createSerwistRoute } from "@serwist/turbopack"
import { randomUUID } from "node:crypto"

const revision = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? randomUUID()

export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } = createSerwistRoute({
  swSrc: "src/app/sw.ts",
  // Linux (Vercel) defaults to esbuild-wasm; use the native binary explicitly.
  useNativeEsbuild: true,
  additionalPrecacheEntries: [{ url: "/~offline", revision }],
  // Precache only hashed build assets and the PWA icons — never public/** wholesale.
  globPatterns: [
    ".next/static/**/*.{js,css,woff2}",
    "public/brand/renote-icon.png",
    "public/brand/pwa/*.png",
  ],
  maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
})
