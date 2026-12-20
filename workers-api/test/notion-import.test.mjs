import assert from "node:assert/strict";
import test from "node:test";
import { notionPageTitle, renderNotionBlocks, walkNotionBlocks } from "../src/notion-import.ts";

test("walkNotionBlocks preserves depth-first order across child and cursor pages", async () => {
  const calls = [];
  const responses = new Map([
    ["root:", { results: [{ id: "a", type: "paragraph", paragraph: {}, has_children: true }], has_more: true, next_cursor: "next" }],
    ["a:", { results: [{ id: "child", type: "paragraph", paragraph: {} }], has_more: false }],
    ["root:next", { results: [{ id: "b", type: "divider", divider: {} }], has_more: false }],
  ]);
  const result = await walkNotionBlocks("root", async (blockId, cursor) => {
    calls.push([blockId, cursor]);
    return responses.get(`${blockId}:${cursor ?? ""}`);
  });
  assert.deepEqual(result.entries.map(({ block, depth }) => [block.id, depth]), [["a", 0], ["child", 1], ["b", 0]]);
  assert.deepEqual(calls, [["root", undefined], ["a", undefined], ["root", "next"]]);
  assert.equal(result.truncated, false);
});

test("walkNotionBlocks caps the traversal and marks truncation", async () => {
  const result = await walkNotionBlocks("root", async () => ({
    results: Array.from({ length: 500 }, (_, index) => ({ id: String(index), type: "paragraph", paragraph: {} })),
    has_more: true,
    next_cursor: "must-not-fetch",
  }));
  assert.equal(result.entries.length, 500);
  assert.equal(result.truncated, true);
});

test("renderNotionBlocks matches the supported Rails Markdown subset", () => {
  const rich = (plain_text, annotations = {}) => ({ plain_text, annotations });
  const entries = [
    { depth: 0, block: { type: "heading_1", heading_1: { rich_text: [rich("Title")] } } },
    { depth: 0, block: { type: "paragraph", paragraph: { rich_text: [rich("bold", { bold: true }), rich(" and "), rich("code", { code: true })] } } },
    { depth: 1, block: { type: "bulleted_list_item", bulleted_list_item: { rich_text: [rich("nested")] } } },
    { depth: 0, block: { type: "to_do", to_do: { checked: true, rich_text: [rich("done")] } } },
    { depth: 0, block: { type: "code", code: { language: "ts", rich_text: [rich("const x = 1")] } } },
    { depth: 0, block: { type: "image", image: {} } },
  ];
  assert.equal(renderNotionBlocks(entries), [
    "# Title", "**bold** and `code`", "  - nested", "- [x] done", "```ts\nconst x = 1\n```", "[unsupported:image]",
  ].join("\n\n"));
});

test("notionPageTitle uses the first title property and falls back safely", () => {
  assert.equal(notionPageTitle({ properties: { Name: { type: "title", title: [{ plain_text: "Page" }] } } }), "Page");
  assert.equal(notionPageTitle({ properties: { Name: { type: "title", title: [] } } }), "Untitled");
  assert.equal(notionPageTitle({}), "Untitled");
});
