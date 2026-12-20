import assert from "node:assert/strict"
import test from "node:test"
import {
  buildVisitedParams,
  dropInvalidVisited,
  dropVisitedByEntity,
  parseLastVisited,
  recordVisit,
  storageKey,
  type LastVisitedMap,
} from "./records.ts"

test("parseLastVisited tolerates missing, corrupt, and malformed payloads", () => {
  assert.deepEqual(parseLastVisited(null), {})
  assert.deepEqual(parseLastVisited("not json{"), {})
  assert.deepEqual(parseLastVisited("[1,2]"), {})
  assert.deepEqual(parseLastVisited('"str"'), {})
  assert.deepEqual(
    parseLastVisited(
      JSON.stringify({
        "5": { kind: "document", id: "78", at: "2026-10-05T00:00:00Z" },
        "6": { kind: "ghost", id: "1", at: "x" },
        "7": { kind: "task", id: "abc" },
        "x": { kind: "memo", id: "1" },
        "8": "junk",
        "9": { kind: "memo", id: "3" },
      }),
    ),
    {
      "5": { kind: "document", id: "78", at: "2026-10-05T00:00:00Z" },
      "9": { kind: "memo", id: "3", at: "" },
    },
  )
})

test("recordVisit replaces the per-project entry and buildVisitedParams serializes refs", () => {
  const now = new Date("2026-10-05T06:00:00Z")
  let map = recordVisit({}, "5", "document", "78", now)
  map = recordVisit(map, "5", "task", "9", now)
  map = recordVisit(map, "7", "memo", "1", now)
  assert.deepEqual(Object.keys(map).sort(), ["5", "7"])
  assert.equal(map["5"].kind, "task")
  assert.deepEqual(buildVisitedParams(map).sort(), ["5:task:9", "7:memo:1"])
})

test("buildVisitedParams sends the most recent 20 entries so new visits are never crowded out", () => {
  const map: LastVisitedMap = {}
  for (let projectId = 1; projectId <= 21; projectId += 1) {
    map[String(projectId)] = {
      kind: "task",
      id: String(projectId),
      at: `2026-10-05T00:${String(projectId).padStart(2, "0")}:00Z`,
    }
  }
  const params = buildVisitedParams(map)
  assert.equal(params.length, 20)
  assert.equal(params[0], "21:task:21") // newest first — not insertion/numeric order
  assert.ok(!params.includes("1:task:1")) // oldest entry is dropped
  assert.equal(new Set(params).size, 20)
})

test("buildVisitedParams sorts unparsable timestamps oldest and ties on projectId", () => {
  const params = buildVisitedParams({
    "9": { kind: "task", id: "9", at: "garbage" },
    "5": { kind: "task", id: "5", at: "2026-10-05T00:00:00Z" },
    "3": { kind: "task", id: "3", at: "2026-10-05T00:00:00Z" },
    "7": { kind: "task", id: "7", at: "" },
  })
  assert.deepEqual(params, ["3:task:3", "5:task:5", "7:task:7", "9:task:9"])
})

test("dropVisitedByEntity removes the matching kind/id across projects only", () => {
  const map = {
    "5": { kind: "document" as const, id: "78", at: "t" },
    "7": { kind: "document" as const, id: "78", at: "t" },
    "9": { kind: "memo" as const, id: "78", at: "t" },
  }
  const { map: next, changed } = dropVisitedByEntity(map, "document", "78")
  assert.equal(changed, true)
  assert.deepEqual(Object.keys(next), ["9"]) // same id on a different kind is kept
  assert.equal(map["5"] !== undefined, true) // input is not mutated

  const again = dropVisitedByEntity(next, "document", "78")
  assert.equal(again.changed, false)
})

test("dropInvalidVisited deletes only refs whose stored kind and id still match", () => {
  const map = {
    "5": { kind: "document" as const, id: "78", at: "t" },
    "7": { kind: "memo" as const, id: "1", at: "t" },
    "9": { kind: "task" as const, id: "2", at: "t" },
  }
  const { map: next, changed } = dropInvalidVisited(map, [
    { project_id: "5", kind: "document", entity_id: "78" }, // exact match → drop
    { project_id: "7", kind: "memo", entity_id: "99" },    // record moved to a different entity → keep
    { project_id: "9", kind: "document", entity_id: "2" }, // same id but kind changed → keep
    { project_id: "10", kind: "task", entity_id: "4" },    // project never recorded → no-op
  ])
  assert.equal(changed, true)
  assert.deepEqual(Object.keys(next).sort(), ["7", "9"])
  assert.equal(map["5"] !== undefined, true) // input map is not mutated
})

test("dropInvalidVisited reports no change when nothing matches", () => {
  const { changed } = dropInvalidVisited(
    { "5": { kind: "task", id: "9", at: "t" } },
    [{ project_id: "5", kind: "task", entity_id: "8" }],
  )
  assert.equal(changed, false)
})

test("storageKey scopes records per account", () => {
  assert.equal(storageKey("user-1"), "renote.last_visited.user-1")
})
