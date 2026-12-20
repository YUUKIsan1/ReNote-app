// Loads the update-prompt component test: rewrites @/ aliases and turns the
// component's JSX into ESM. Node's type stripper does not transform TSX.
import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import * as esbuild from "esbuild"

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

const MOCKS = {
  "@serwist/turbopack/react": `
    export function useSerwist() {
      return globalThis.__updatePromptTest.useSerwist()
    }
  `,
  "next/navigation": `
    export function usePathname() {
      return globalThis.__updatePromptTest.pathname
    }
  `,
  "@/lib/supabase/client": `
    export function createSupabaseBrowserClient() {
      return globalThis.__updatePromptTest.supabase()
    }
  `,
}

function aliasFile(specifier) {
  const base = path.join(srcRoot, specifier.slice(2))
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ]
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null
}

export async function resolve(specifier, context, nextResolve) {
  if (Object.hasOwn(MOCKS, specifier)) {
    return { url: `update-prompt-mock:${encodeURIComponent(specifier)}`, shortCircuit: true }
  }
  if (specifier.startsWith("@/")) {
    const file = aliasFile(specifier)
    if (file) return nextResolve(pathToFileURL(file).href, context)
  }
  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("update-prompt-mock:")) {
    const specifier = decodeURIComponent(url.slice("update-prompt-mock:".length))
    return { format: "module", source: MOCKS[specifier], shortCircuit: true }
  }
  if (url.endsWith(".tsx")) {
    const transformed = await esbuild.transform(readFileSync(fileURLToPath(url), "utf8"), {
      loader: "tsx",
      format: "esm",
      target: "es2022",
      jsx: "automatic",
      sourcefile: url,
    })
    return { format: "module", source: transformed.code, shortCircuit: true }
  }
  return nextLoad(url, context)
}
