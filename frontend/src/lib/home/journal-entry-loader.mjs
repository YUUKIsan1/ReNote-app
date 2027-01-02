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
  "@/lib/api/documents": `
    export async function createDocument(input, owner) {
      const state = globalThis.__journalTest
      state.documents.push({ input, owner })
      await state.createGate
      return { id: "42" }
    }
  `,
  "@/lib/api/journal-entries": `
    export async function fetchJournalReview(period, from) {
      const state = globalThis.__journalTest
      state.reviews.push({ period, from })
      if (state.reviewFailed) throw Error("Unavailable")
      const day = new Date(from)
      const count = period === "week" ? 7 : new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth()+1, 0)).getUTCDate()
      const dates = Array.from({ length: count }, (_, i) => new Date(+day + i*86400000).toISOString().slice(0,10))
      const example = state.showActivity
      const project = { project_id: "1", project_name: "Sample" }
      return {
        period, from, to: dates.at(-1), time_zone: "Asia/Tokyo",
        tasks: {
          completed_count: example ? 1 : 0, truncated: false,
          items: example ? [{ id: "5", title: "Example task", completed_on: from, ...project }] : [],
          by_project: example ? [{ ...project, completed_count: 1 }] : [],
          days: dates.map(date => ({ date, completed_count: Number(example && date === from) })),
        },
        focus: { total_seconds: example ? 5400 : 0, days: dates.map(date => ({ date, seconds: example && date === from ? 5400 : 0 })) },
        journal: {
          entry_count: example ? 1 : 0, recorded_day_count: example ? 1 : 0,
          days: dates.map(date => ({ date, entry_count: Number(example && date === from) })),
          items: example ? [{ id: "1", title: "Heading", entry_date: from, excerpt: "Private journal body" }] : [],
          goal_candidates: example ? [{ date: from, text: "来週の目標" }] : [],
        },
        documents: { created_count: 0, updated_count: 0, items: [] },
      }
    }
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
