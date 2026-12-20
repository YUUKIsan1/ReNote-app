import assert from "node:assert/strict"
import { test } from "node:test"
import { botMcpEndpoint } from "./mcp-endpoint.ts"

test("MCP endpoint follows the configured environment, with one /mcp suffix", () => {
  for (const host of ["production.example.invalid", "staging.example.invalid"]) {
    assert.equal(botMcpEndpoint(`https://${host}`), `https://${host}/mcp`)
    assert.equal(botMcpEndpoint(`https://${host}/`), `https://${host}/mcp`)
    assert.equal(botMcpEndpoint(`https://${host}:443/`), `https://${host}/mcp`)
  }
})

test("missing or unsafe configuration never falls back or exposes its contents", () => {
  for (const value of [
    undefined, "", "not a URL", "http://worker.example.invalid", "javascript:alert(1)",
    "https://name:secret@worker.example.invalid", "https://worker.example.invalid/api",
    "https://worker.example.invalid/mcp", "https://worker.example.invalid/?token=private",
    "https://worker.example.invalid/#private", "https://worker.example.invalid/?",
    "https://worker.example.invalid/#", "https://worker.example.invalid/\\other",
    "https://work\ner.example.invalid", "https://worker.example.invalid:8443",
  ]) assert.equal(botMcpEndpoint(value), null)
})
