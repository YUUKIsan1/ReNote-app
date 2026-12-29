import type { PluginBuild, OnResolveArgs, OnLoadArgs } from "esbuild"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"

const frontend = fileURLToPath(new URL("../../../", import.meta.url))
const req = createRequire(join(frontend, "package.json"))
const { build, stop } = req("esbuild")
const { Window } = req("happy-dom")
const dir = mkdtempSync(join(tmpdir(), "project-delete-navigation-"))
const mocks: Record<string, string> = {
  "@heroui/react/button": `import React from 'react';export const Button=({onPress,isDisabled,children,...props})=>React.createElement('button',{...props,disabled:isDisabled,onClick:onPress},children);`,
  "@heroui/react/modal": `export const Modal=()=>null;`,
  "@/components/common/ConfirmDialogProvider": `export const useConfirmDialog=()=>async({description})=>{
    globalThis.__projectDelete.description=description
    return globalThis.__projectDelete.confirm
  }`,
  "@/lib/api/client": `export class ApiException extends Error{constructor(status,error){super(error.message);this.status=status;this.error=error}};export const apiFetch=(path,init)=>globalThis.__projectDelete.api(path,init);export const apiFetchForOwner=(path,owner,init)=>{if(owner!==globalThis.__projectDelete.owner)throw new ApiException(0,{code:"session_mismatch",message:"account changed"});return apiFetch(path,init)};export const readFreshBrowserSessionUserId=async()=>globalThis.__projectDelete.owner;export const readPersistedBrowserSessionUserId=readFreshBrowserSessionUserId;export const isSessionMismatchError=e=>e?.error?.code==="session_mismatch";export const userFacingApiError=e=>e.message;`,
  "@/lib/api/projects": `export const updateProject=()=>{};export const deleteProject=()=>globalThis.__projectDelete.remove();`,
}
await build({
  absWorkingDir: frontend, outfile: join(dir, "fixture.cjs"), platform: "node", format: "cjs", bundle: true, logLevel: "silent",
  stdin: { contents: `export{act,createElement}from'react';export{createRoot}from'react-dom/client';export{ProjectSettings}from'./src/components/projects/ProjectSettings';export{ApiException}from'@/lib/api/client';export{deleteProject as deleteProjectThroughApi}from'./src/lib/api/projects';`, resolveDir: frontend, loader: "tsx" },
  plugins: [{ name: "delete-boundaries", setup(b: PluginBuild) {
    b.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, (a: OnResolveArgs) => ({ path: req.resolve(a.path), external: true }))
    b.onResolve({ filter: /.*/ }, (a: OnResolveArgs) => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined)
    b.onLoad({ filter: /.*/, namespace: "mock" }, (a: OnLoadArgs) => ({ contents: mocks[a.path], loader: "js", resolveDir: frontend }))
  } }],
})
const win = new Window({ url: "https://app.example/projects/12" })
for (const name of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent"])
  Object.defineProperty(globalThis, name, { configurable: true, value: win[name] })
Object.defineProperty(globalThis, "window", { configurable: true, value: win })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act, createElement, createRoot, ProjectSettings, ApiException, deleteProjectThroughApi } = req(join(dir, "fixture.cjs"))
after(() => { stop(); win.happyDOM.close(); rmSync(dir, { recursive: true, force: true }) })

for (const status of [204, 404, 403, 503]) {
  test(`Project DELETE ${status}: ${status === 204 || status === 404 ? "fresh list navigation" : "retain detail and show error"}`, async () => {
    const state = { confirm: true, description: "", calls: 0, paths: [] as string[], remove: async () => {
      state.calls++
      if (status !== 204) throw new ApiException(status, { code: "test_error", message: "削除できませんでした" })
    } }
    globalThis.__projectDelete = state
    win.location.replace = (path: string) => { state.paths.push(path) }
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => root.render(createElement(ProjectSettings, { embedded: true, initialName: "P", projectId: "12", onNameChange() {} })))
      const button = [...container.querySelectorAll("button")].find((b) => b.textContent.includes("プロジェクトを削除"))
      assert.ok(button)
      state.confirm = false
      await act(async () => button.click())
      assert.equal(state.calls, 0, "cancel must not send DELETE")
      assert.match(state.description, /テンプレート.*削除後も.*設定.*アカウント.*公開を停止/)
      state.confirm = true
      await act(async () => button.click())
      assert.equal(state.calls, 1)
      if (status === 204 || status === 404) {
        assert.deepEqual(state.paths, ["/projects"])
        assert.equal(container.querySelector('[role="alert"]'), null)
      } else {
        assert.deepEqual(state.paths, [])
        assert.equal(container.querySelector('[role="alert"]')?.textContent, "削除できませんでした")
        assert.equal(button.disabled, false)
      }
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
}


test("m2: 実API helperの削除確定後にアカウントが変わっても失敗表示せず旧詳細を破棄する", async () => {
  let finish: () => void = () => {}
  const gate = new Promise<void>(resolve => { finish = resolve })
  const state = { confirm: true, owner: "owner-a", calls: 0, paths: [] as string[],
    api: async (_path: string, init?: RequestInit) => { assert.equal(init?.method, "DELETE"); state.calls++; await gate },
    remove: () => deleteProjectThroughApi("12"),
  }
  globalThis.__projectDelete = state
  win.location.replace = (path: string) => { state.paths.push(path) }
  const container = document.createElement("div"); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(ProjectSettings, { embedded: true, initialName: "P", projectId: "12", onNameChange() {} })))
    const button = [...container.querySelectorAll("button")].find(b => b.textContent.includes("プロジェクトを削除"))
    assert.ok(button)
    await act(async () => button.click())
    assert.equal(state.calls, 1)
    state.owner = "owner-b"
    await act(async () => finish())
    assert.deepEqual(state.paths, ["/projects"])
    assert.equal(container.querySelector('[role="alert"]'), null)
  } finally { await act(() => root.unmount()); container.remove() }
})
