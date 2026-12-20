import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

let drifts = 0;

function drift(msg: string): void {
  console.error(`  ⚠️  DRIFT: ${msg}`);
  drifts++;
}

function ok(msg: string): void {
  console.log(`  ✓ ${msg}`);
}

function section(title: string): void {
  console.log(`\n=== ${title} ===\n`);
}

// --- 1. DESIGN.md のルール件数 ---
section("1. DESIGN.md ルール件数");

const designMd = readFileSync(resolve(root, "DESIGN.md"), "utf-8");
const rulesJson = JSON.parse(readFileSync(resolve(root, "design/contracts/rules.json"), "utf-8"));
const actualRuleCount = rulesJson.rules.length;

// トークン数カウント
const tokensJson = JSON.parse(readFileSync(resolve(root, "design/contracts/tokens.json"), "utf-8"));
function countTokens(obj: unknown): number {
  if (typeof obj !== "object" || obj === null) return 0;
  const record = obj as Record<string, unknown>;
  if ("value" in record) return 1;
  let count = 0;
  for (const val of Object.values(record)) count += countTokens(val);
  return count;
}
const tokenCount = countTokens(tokensJson);

const ruleCountMatch = designMd.match(/全ルール（(\d+)\s*件）/);
if (ruleCountMatch) {
  const stated = parseInt(ruleCountMatch[1]);
  if (stated !== actualRuleCount) {
    drift(`DESIGN.md: ${stated} 件 vs rules.json: ${actualRuleCount} 件`);
  } else {
    ok(`ルール件数一致: ${actualRuleCount} 件`);
  }
} else {
  drift("DESIGN.md にルール件数の記載が見つかりません");
}

const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf-8"));
const count = readdirSync(resolve(root, "design/contracts/components")).filter(file => file.endsWith(".contract.json")).length;
const expected = `Version ${pkg.version} · ${count} components · ${tokenCount} tokens`;
if (!designMd.split("\n").includes(expected)) drift(`DESIGN.md must include: ${expected}`);

// --- 2. contract ↔ components/*.md ---
section("2. contract ↔ components/*.md 対応");

const contractDir2 = resolve(root, "design/contracts/components");
const contracts = readdirSync(contractDir2).filter(f => f.endsWith(".contract.json"));

let missingDocs = 0;
for (const file of contracts) {
  const contract = JSON.parse(readFileSync(resolve(contractDir2, file), "utf-8"));
  const docPath = resolve(root, contract.docPath || `components/${contract.id}.md`);
  if (!existsSync(docPath)) {
    drift(`${contract.id}: docPath "${contract.docPath}" が存在しません`);
    missingDocs++;
  }
}
if (missingDocs === 0) {
  ok(`全 ${contracts.length} contract の docPath が存在`);
}

// --- Summary ---
section("Summary");

console.log(`  Drifts: ${drifts}`);
console.log(`\n  ${drifts === 0 ? "✅ NO DRIFT" : `⚠️  ${drifts} DRIFT(S) DETECTED`}\n`);

process.exit(drifts > 0 ? 1 : 0);
