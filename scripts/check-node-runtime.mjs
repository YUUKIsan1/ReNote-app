import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Keep the stable Node 22 floor aligned with CI/Compose. Node 22.23.5 includes
// the November 2026 security fixes and the earlier Brotli backport.
export function nodeRuntimeError(versions) {
  if (versions.bun) return "Bunは未サポートです。Node.js 22.23.5以降の22系列を使用してください。";
  const match = /^22\.(\d+)\.(\d+)$/.exec(versions.node ?? "");
  if (match && (Number(match[1]) > 23 || (Number(match[1]) === 23 && Number(match[2]) >= 5))) return null;
  return "2026年11月のセキュリティ修正のため、Node.js 22.23.5以降の22系列を使用してください（nvm use / fnm use）。";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const error = nodeRuntimeError(process.versions);
  if (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
