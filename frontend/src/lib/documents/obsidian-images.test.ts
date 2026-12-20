import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  imageMimeForPath,
  imageObjectPath,
  joinVaultPath,
  resolveImagePath,
  rewriteImageLinks,
  sniffImageMime,
  uploadImportImages,
} from "./obsidian-images.ts"

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])

describe("画像の種類", () => {
  it("拡張子と先頭バイト", () => {
    assert.equal(imageMimeForPath("a/b.JPEG"), "image/jpeg")
    assert.equal(imageMimeForPath("a.svg"), null)
    assert.equal(sniffImageMime(PNG), "image/png")
    assert.equal(sniffImageMime(JPG), "image/jpeg")
    assert.equal(sniffImageMime(GIF), "image/gif")
    assert.equal(sniffImageMime(WEBP), "image/webp")
    assert.equal(sniffImageMime(new TextEncoder().encode("<svg onload=alert(1)>")), null)
  })
  it("保存パスは <uid>/obsidian/<sha256>.<ext>（内容が同じなら同じ）", async () => {
    const a = await imageObjectPath("u-1", { path: "x.jpeg", bytes: JPG, mime: "image/jpeg" })
    const b = await imageObjectPath("u-1", { path: "other.jpg", bytes: JPG, mime: "image/jpeg" })
    assert.match(a, /^u-1\/obsidian\/[0-9a-f]{64}\.jpg$/)
    assert.equal(a, b)
  })
})

describe("画像パスの解決", () => {
  const images = ["assets/a.png", "notes/a.png", "notes/img/b.png", "c.png", "x/d.png", "y/d.png"]
  it("完全一致 → 相対 → 同じフォルダ → 1つだけ → ルートに近い", () => {
    assert.equal(resolveImagePath("assets/a.png", "notes/n.md", images), "assets/a.png")
    assert.equal(resolveImagePath("img/b.png", "notes/n.md", images), "notes/img/b.png")
    assert.equal(resolveImagePath("../c.png", "notes/n.md", images), "c.png")
    assert.equal(resolveImagePath("a.png", "notes/n.md", images), "notes/a.png")
    assert.equal(resolveImagePath("b.png", "z.md", images), "notes/img/b.png")
    assert.equal(resolveImagePath("d.png", "z.md", images), null)
    assert.equal(resolveImagePath("D.PNG", "x/n.md", images), "x/d.png")
  })
  it("Vault の外へは出ない", () => {
    assert.equal(joinVaultPath("a", "../../x.png"), null)
    assert.equal(joinVaultPath("a/b", "../c/./d.png"), "a/c/d.png")
  })
})

describe("本文の書き換え", () => {
  const urls = new Map([["notes/a.png", "https://cdn.example/u/obsidian/aa.png"], ["c.png", "https://cdn.example/u/obsidian/cc.png"]])
  const paths = ["notes/a.png", "c.png"]
  it("![[...]] と相対の ![](...) を https の画像にする", () => {
    const body = "![[a.png]] ![[a.png|300]] ![[a.png|図1]] ![x](../c.png) ![y](%2E%2E/c.png) ![[missing.png]] ![[note]] ![e](https://e.example/z.png)"
    assert.equal(
      rewriteImageLinks(body, "notes/n.md", paths, urls),
      "![a.png](https://cdn.example/u/obsidian/aa.png) ![a.png](https://cdn.example/u/obsidian/aa.png) ![図1](https://cdn.example/u/obsidian/aa.png) ![x](https://cdn.example/u/obsidian/cc.png) ![y](https://cdn.example/u/obsidian/cc.png) ![[missing.png]] ![[note]] ![e](https://e.example/z.png)",
    )
  })
  it("コードの中は書き換えない", () => {
    const body = "`![[a.png]]`\n```\n![[a.png]]\n```\n![[a.png]]"
    const out = rewriteImageLinks(body, "notes/n.md", paths, urls)
    assert.equal(out, "`![[a.png]]`\n```\n![[a.png]]\n```\n![a.png](https://cdn.example/u/obsidian/aa.png)")
  })
  it("インデントコード・複数本のバッククォート・長いフェンスの中も書き換えない", () => {
    const cases = [
      "前の段落\n\n    ![[a.png]]\n",
      "``![[a.png]]``",
      "`` x ` ![[a.png]] ``",
      "````\n```\n![[a.png]]\n```\n````",
      "~~~md\n![[a.png]]\n~~~",
      "```\n![[a.png]]",
      "\t![[a.png]]",
      // re-review: 引用内の ~~~、見出し直後のインデント、閉じ ` の直前が \ のコードスパン
      "> ~~~md\n> ![[a.png]]\n> ~~~",
      "# Heading\n    ![[a.png]]",
      "`![[a.png]]\\`",
      "- item\n\n      ![[a.png]]",
    ]
    for (const body of cases) assert.equal(rewriteImageLinks(body, "notes/n.md", paths, urls), body, body)
    // コードのあとの通常の行は書き換える。段落の続き（lazy continuation）の4スペース行は本文。
    assert.equal(
      rewriteImageLinks("````\n```\n````\n![[a.png]]", "notes/n.md", paths, urls),
      "````\n```\n````\n![a.png](https://cdn.example/u/obsidian/aa.png)",
    )
    assert.equal(
      rewriteImageLinks("段落\n    ![[a.png]]", "notes/n.md", paths, urls),
      "段落\n    ![a.png](https://cdn.example/u/obsidian/aa.png)",
    )
    assert.equal(
      rewriteImageLinks("`a` ![[a.png]] ``b``", "notes/n.md", paths, urls),
      "`a` ![a.png](https://cdn.example/u/obsidian/aa.png) ``b``",
    )
  })
  it("参照先の画像が保存できなかったときは、同じ名前の別画像に置き換えず原文のまま", () => {
    const all = ["notes/a.png", "assets/a.png"]
    const onlyAssets = new Map([["assets/a.png", "https://cdn.example/u/obsidian/other.png"]])
    assert.equal(rewriteImageLinks("![[a.png]]", "notes/n.md", all, onlyAssets), "![[a.png]]")
    // 選んだ全画像で決めれば、別フォルダのノートからは assets 側に解決できる（曖昧でないとき）
    assert.equal(
      rewriteImageLinks("![[assets/a.png]]", "notes/n.md", all, onlyAssets),
      "![a.png](https://cdn.example/u/obsidian/other.png)",
    )
  })
  it("javascript: などはそのまま（描画側で捨てる）", () => {
    const body = "![x](javascript:alert(1).png)"
    assert.equal(rewriteImageLinks(body, "n.md", paths, urls), body)
  })
})

describe("uploadImportImages", () => {
  it("https の URL だけ採用し、失敗はまとめて返す", async () => {
    const calls: string[] = []
    const result = await uploadImportImages(
      [
        { path: "a.png", bytes: PNG, mime: "image/png" },
        { path: "b.jpg", bytes: JPG, mime: "image/jpeg" },
        { path: "c.gif", bytes: GIF, mime: "image/gif" },
      ],
      "uid",
      async (objectPath, _bytes, mime) => {
        calls.push(`${mime}:${objectPath.slice(0, 13)}`)
        if (mime === "image/jpeg") throw new Error("denied")
        return mime === "image/gif" ? "http://insecure/x.gif" : `https://cdn/${objectPath}`
      },
    )
    assert.deepEqual([...result.urls.keys()], ["a.png"])
    assert.deepEqual(result.failed, ["b.jpg", "c.gif"])
    assert.equal(calls.length, 3)
  })
})
