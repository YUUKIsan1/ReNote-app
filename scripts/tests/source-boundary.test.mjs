import assert from "node:assert/strict";
import { join } from "node:path";
import { lstatSync, readFileSync } from "node:fs";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
test("source tree excludes local secrets and deployment configuration", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd, encoding: "utf8" }).split("\0").filter(Boolean);
  assert.ok(files.includes("workers-api/sql/schema/baseline.sql"));
  assert.ok(!files.some(file => /(^|\/)\.steering(\/|$)/i.test(file)), "Keep private design notes out of the public source tree");
  for (const file of files) {
    assert.equal(lstatSync(join(cwd, file)).isFile(), true, file);
    assert.doesNotMatch(file, /(^|\/)(\.env(\..+)?|\.dev\.vars.*|\.wrangler|\.vercel|wrangler\.jsonc|.*\.(pem|p12|key))$/i);
    if (/\.(?:ts|tsx|mjs|json|jsonc|yml|sql)$/.test(file)) {
      const src = readFileSync(join(cwd, file), "utf8");
      assert.equal(/https?:\/\/[\w.-]+\.(?:vercel\.app|workers\.dev)\b/i.test(src), false, file);
      assert.equal(/\b(?!abcdefghijklmnopqrst\b)[a-z0-9]{20}(?:\.supabase\.(?:co|com)\b|:[^\s@]+@[a-z0-9.-]+\.pooler\.supabase\.com)/i.test(src), false, file);
    }
  }
});
