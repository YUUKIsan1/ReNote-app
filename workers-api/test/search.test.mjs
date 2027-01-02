import assert from "node:assert/strict";
import test from "node:test";
import { parseSearch, querySearch } from "../src/search.ts";

test("search defaults to six sources and passes literal patterns as parameters", async () => {
  const q = "50%_\\";
  const params = parseSearch(new URLSearchParams({ q }));
  assert.equal(params.limit, 5);
  assert.equal(params.types.length, 6);
  assert.equal(parseSearch(new URLSearchParams({ q: "😀".repeat(100) })).q.length, 200);
  const client = { async query(sql, values) {
    assert.ok(!sql.includes(q));
    assert.deepEqual(values, ["1", "%50\\%\\_\\\\%", 5, q]);
    if (sql.includes("FROM projects p")) throw Error("unavailable");
    return { rows: [{ snippet: "<b>sample</b>" }] };
  } };
  const data = await querySearch(client, "1", params);
  assert.deepEqual(data.failed_types, ["project"]);
  assert.equal(data.results.length, 5);
  assert.equal(data.results[0].snippet, "sample");
  await assert.rejects(querySearch(client, "1", { ...params, types: ["project"] }));
});
