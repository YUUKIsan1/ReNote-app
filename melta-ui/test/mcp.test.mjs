import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const client = new Client({
  name: "melta-stdio-contract-test",
  version: "1.0.0",
});
let transport;
before(
  async (t) => {
    const sdk = JSON.parse(
      readFileSync(
        new URL(
          "../../../package.json",
          import.meta.resolve("@modelcontextprotocol/sdk/client/index.js"),
        ),
        "utf8",
      ),
    );
    t.diagnostic(`Real stdio transport with MCP SDK ${sdk.version}`);
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
      cwd: root,
      stderr: "pipe",
    });
    await client.connect(transport);
  },
  { timeout: 10000 },
);
after(async () => {
  await client.close();
});
const text = (result) => {
  assert.notEqual(result.isError, true);
  assert.equal(result.content[0].type, "text");
  return result.content[0].text;
};
const invalid = async (params) =>
  assert.rejects(client.callTool(params), (error) => {
    assert.equal(error.code, ErrorCode.InvalidParams);
    assert.doesNotMatch(
      error.message,
      /TypeError|Cannot read|undefined|not a function/,
    );
    return true;
  });

test(
  "production stdio server initializes and lists all tools and resources",
  { timeout: 10000 },
  async () => {
    assert.equal(client.getServerVersion().name, "melta-ui");
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name).sort(),
      ["check_rule", "get_component", "get_rules", "get_token", "search"],
    );
    const { resources } = await client.listResources();
    assert.equal(resources.length, 4);
    for (const resource of resources) {
      const result = await client.readResource({ uri: resource.uri });
      assert.doesNotThrow(() => JSON.parse(result.contents[0].text));
    }
  },
);

test(
  "all five tools return design data over the real process transport",
  { timeout: 10000 },
  async () => {
    const token = JSON.parse(
      text(
        await client.callTool({
          name: "get_token",
          arguments: { path: "color.brand.base" },
        }),
      ),
    );
    assert.equal(typeof token.value, "string");
    const component = JSON.parse(
      text(
        await client.callTool({
          name: "get_component",
          arguments: { id: "button" },
        }),
      ),
    );
    assert.equal(component.id, "button");
    assert.equal(
      text(
        await client.callTool({
          name: "check_rule",
          arguments: { classes: "bg-brand text-text-primary" },
        }),
      ),
      "No violations found.",
    );
    const results = JSON.parse(
      text(
        await client.callTool({
          name: "search",
          arguments: { query: "button" },
        }),
      ),
    );
    assert.ok(results.some((r) => r.id === "button"));
    assert.ok(
      JSON.parse(text(await client.callTool({ name: "get_rules" }))).length > 0,
    );
  },
);

for (const [name, key] of [
  ["get_token", "path"],
  ["get_component", "id"],
  ["check_rule", "classes"],
  ["search", "query"],
]) {
  test(
    `${name}: omitted, missing and non-string required arguments are InvalidParams`,
    { timeout: 10000 },
    async () => {
      await invalid({ name });
      await invalid({ name, arguments: {} });
      for (const value of [null, 1, true, [], {}])
        await invalid({ name, arguments: { [key]: value } });
    },
  );
}

test(
  "optional rule filters validate types/enums and accept omission or valid filters",
  { timeout: 10000 },
  async () => {
    for (const args of [
      {},
      { severity: "warn" },
      { detector: "manual" },
      { category: "color" },
    ]) {
      assert.ok(
        Array.isArray(
          JSON.parse(
            text(await client.callTool({ name: "get_rules", arguments: args })),
          ),
        ),
      );
    }
    for (const args of [{ severity: "fatal" }, { detector: "unknown" }])
      await invalid({ name: "get_rules", arguments: args });
    for (const key of ["category", "severity", "detector"]) {
      for (const value of [null, 1, true, [], {}])
        await invalid({ name: "get_rules", arguments: { [key]: value } });
    }
  },
);

test(
  "empty class strings remain valid and invalid calls do not break subsequent calls",
  { timeout: 10000 },
  async () => {
    assert.equal(
      text(
        await client.callTool({
          name: "check_rule",
          arguments: { classes: "" },
        }),
      ),
      "No violations found.",
    );
    await invalid({ name: "unknown_tool" });
    assert.equal((await client.listTools()).tools.length, 5);
    assert.equal(
      JSON.parse(
        text(
          await client.callTool({
            name: "get_component",
            arguments: { id: "button" },
          }),
        ),
      ).id,
      "button",
    );
  },
);
