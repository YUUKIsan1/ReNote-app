// Renders JournalClient in Node: rewrites @/ aliases, transforms TSX, and
// replaces API / router boundaries with the test doubles on globalThis.
import { existsSync, readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import * as esbuild from "esbuild"

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

const MOCKS = {
  "next/link": `
    import { createElement } from "${pathToFileURL(createRequire(import.meta.url).resolve('react')).href}"
    export default function Link({ children, href, onNavigate, "aria-current": current, "aria-disabled": disabled }) {
      return createElement("a", { href, "aria-current": current, "aria-disabled": disabled, onClick(event) {
        event.preventDefault()
        onNavigate?.(event)
      } }, children)
    }
  `,
  "next/navigation": `
    export function useRouter() {
      return {
        push(href) {
          globalThis.__journalTest.pushed.push(href)
        },
      }
    }
  `,
  "@/lib/supabase/client": `
    export function createSupabaseBrowserClient() {
      return {
        auth: {
          getSession: async () => ({ data: { session: { access_token: "test", user: { id: "journal-reader" } } } }),
        },
      }
    }
  `,
  "@/lib/api/journal-entries": `
    export async function fetchJournalEntries() {
      return globalThis.__journalTest.entries.map((entry) => ({ ...entry }))
    }
    export async function fetchJournalEntryDates() {
      return []
    }
    export async function createJournalEntry(input) {
      const gate = globalThis.__journalTest.createGate
      if (gate) await gate
      const entry = {
        id: "created",
        entry_date: input.entry_date,
        mode: input.mode,
        title: input.title ?? "",
        body: input.body,
        created_at: "2026-10-18T01:00:00.000Z",
        updated_at: "2026-10-18T01:00:00.000Z",
      }
      globalThis.__journalTest.entries = [entry, ...globalThis.__journalTest.entries]
      return entry
    }
    export async function updateJournalEntry(id, input) {
      const gate = globalThis.__journalTest.updateGate
      if (gate) await gate
      const current = globalThis.__journalTest.entries.find((entry) => entry.id === id)
      const next = { ...current, ...input, updated_at: "2026-10-18T02:00:00.000Z" }
      globalThis.__journalTest.entries = globalThis.__journalTest.entries.map((entry) =>
        entry.id === id ? next : entry,
      )
      return next
    }
    export async function deleteJournalEntry() {
      await globalThis.__journalTest.deleteGate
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
    return { url: `journal-mock:${encodeURIComponent(specifier)}`, shortCircuit: true }
  }
  if (specifier.startsWith("@/")) {
    const file = aliasFile(specifier)
    if (file) return nextResolve(pathToFileURL(file).href, context)
  }
  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("journal-mock:")) {
    const specifier = decodeURIComponent(url.slice("journal-mock:".length))
    return { format: "module", source: MOCKS[specifier], shortCircuit: true }
  }
  if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
    const file = fileURLToPath(url)
    if (file.startsWith(srcRoot)) {
      const transformed = await esbuild.transform(readFileSync(file, "utf8"), {
        loader: url.endsWith(".tsx") ? "tsx" : "ts",
        format: "esm",
        target: "es2022",
        jsx: "automatic",
        sourcefile: url,
      })
      return { format: "module", source: transformed.code, shortCircuit: true }
    }
  }
  return nextLoad(url, context)
}
