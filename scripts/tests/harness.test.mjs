import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load, JSON_SCHEMA } from "js-yaml";
import { checkTokens, contrastRatio, checkPrimaryButton } from "../check-harness.mjs";

test("token validation detects stale values and variables absent from the frontend", () => {
  const css = "@theme { --color-brand: #82d5aa; --color-brand-foreground: #0b0d0c; }";
  const tokens = { color: { brand: { base: { value: "#82D5AA", cssVar: "--color-brand" }, foreground: { value: "#0b0d0c", cssVar: "--color-brand-foreground" } } } };
  assert.deepEqual(checkTokens(tokens, css), []);
  tokens.color.brand.base.value = "#5e6ad2";
  assert.match(checkTokens(tokens, css).join("\n"), /--color-brand/);
  tokens.color.brand.base.cssVar = "--missing";
  assert.match(checkTokens(tokens, css).join("\n"), /--missing/);
});

test("contrast guards reject white text on the mint primary button", () => {
  assert.ok(contrastRatio("#82d5aa", "#ffffff") < 4.5);
  assert.ok(contrastRatio("#82d5aa", "#0b0d0c") >= 4.5);
  assert.throws(() => contrastRatio("var(--brand)", "white"));
});

test("CSS comments and missing required mappings cannot hide brand drift", () => {
  const tokens = { color: { brand: { base: { value: "#82d5aa", cssVar: "--color-brand" }, foreground: { value: "#0b0d0c", cssVar: "--color-brand-foreground" } } } };
  const css = "@theme { --color-brand: #5e6ad2; --color-brand-foreground: #0b0d0c; }\n/* --color-brand: #82d5aa; */";
  assert.match(checkTokens(tokens, css).join("\n"), /differs/);
  const conditional = css + "\n@media (min-width: 900px) {\n:root { --color-brand: #82d5aa; }\n}";
  assert.match(checkTokens(tokens, conditional).join("\n"), /differs/);
  delete tokens.color.brand.base.cssVar;
  delete tokens.color.brand.foreground.cssVar;
  assert.match(checkTokens(tokens, "").join("\n"), /must map/);
});

test("hover text, conflicting colors and a descendant cannot impersonate the primary button foreground", () => {
  for (const classes of ["bg-brand hover:text-brand-foreground text-yellow-50", "bg-brand text-brand-foreground text-yellow-50"]) {
    const button = { variants: { contained: { tokenRefs: { text: "color.brand.foreground" }, tailwind: classes } }, htmlSample: { contained: `<button class="${classes}">追加</button>` } };
    const metadata = { components: [{ id: "button", variants: [{ name: "contained", tailwind: classes }], htmlSample: { ...button.htmlSample } }] };
    assert.match(checkPrimaryButton(button, metadata).join("\n"), /unmodified/);
  }
  const button = { variants: { contained: { tokenRefs: { text: "color.brand.foreground" }, tailwind: "bg-brand text-brand-foreground" } }, htmlSample: { contained: '<button class="bg-brand text-white"><span class="text-brand-foreground">追加</span></button>' } };
  assert.match(checkPrimaryButton(button, {}).join("\n"), /htmlSample/);
});

test("the primary button cannot claim a corrected token while emitting white text or stale metadata", () => {
  const button = { variants: { contained: { tokenRefs: { text: "color.brand.foreground" }, tailwind: "bg-brand text-brand-foreground" } }, htmlSample: { contained: '<button class="bg-brand text-brand-foreground">追加</button>' } };
  const metadata = { components: [{ id: "button", variants: [{ name: "contained", tailwind: button.variants.contained.tailwind }], htmlSample: { ...button.htmlSample } }] };
  assert.deepEqual(checkPrimaryButton(button, metadata), []);
  button.htmlSample.contained = '<button class="bg-brand text-white">追加</button>';
  assert.ok(checkPrimaryButton(button, metadata).length > 0);
  button.htmlSample.contained = metadata.components[0].htmlSample.contained;
  metadata.components[0].variants[0].tailwind = "bg-brand text-white";
  assert.match(checkPrimaryButton(button, metadata).join("\n"), /stale/);
});

test("melta design CI stays outside the root workspace and pins pnpm 10.28.1", () => {
  const workspace = load(readFileSync(new URL("../../pnpm-workspace.yaml", import.meta.url), "utf8"), { schema: JSON_SCHEMA });
  assert.deepEqual(workspace.packages, ["frontend", "workers-api"]);

  const melta = JSON.parse(readFileSync(new URL("../../melta-ui/package.json", import.meta.url)));
  assert.equal(melta.packageManager, "pnpm@10.28.1");
  assert.equal(
    melta.scripts["design:ci"],
    "pnpm design:check && pnpm design:build && git diff --exit-code -- metadata/components.json && pnpm design:drift",
  );

  const workflow = load(readFileSync(new URL("../../.github/workflows/melta-design.yml", import.meta.url), "utf8"));
  const install = workflow.jobs["melta-design"].steps.find((step) => step.name === "Install melta design dependencies");
  assert.match(install.run, /pnpm --dir melta-ui install --frozen-lockfile --ignore-scripts/);
  const verify = workflow.jobs["melta-design"].steps.find((step) => step.name === "Validate, build and detect design contract drift");
  assert.match(verify.run, /pnpm --dir melta-ui design:ci/);

  const runbook = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  assert.doesNotMatch(runbook, /lockfile=false|ignore-workspace/);
  assert.match(runbook, /pnpm --dir melta-ui install --frozen-lockfile --ignore-scripts/);
});
