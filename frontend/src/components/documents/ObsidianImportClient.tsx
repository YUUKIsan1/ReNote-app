"use client"

import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowLeft, FileUp, FolderUp } from "lucide-react"
import { fetchProjects } from "@/lib/api/projects"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { fetchImportQuota, importObsidianDocuments } from "@/lib/api/documents"
import { browserWebpEncoder, shrinkImportImages } from "@/lib/documents/image-shrink"
import { describeRemaining, fitImagesToQuota, formatMegabytes, IMPORT_QUOTA_FREE, remainingBytes, type ImportQuota } from "@/lib/documents/import-quota"
import { createImportOwnerGuard, resolveImportOwner, runImportBatches } from "@/lib/documents/import-runner"
import {
  buildImportPlan,
  expandZipSources,
  IMPORT_SKIP_LABELS,
  toImportBatches,
  type ImportPlan,
  type ImportSkip,
  type ImportSourceFile,
} from "@/lib/documents/obsidian-import"
import { DOCUMENT_IMAGES_BUCKET, rewriteImageLinks, uploadImportImages } from "@/lib/documents/obsidian-images"
import { ZipLimitError, type ZipLimitReason } from "@/lib/documents/zip-reader"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { useIsOffline } from "@/lib/pwa/online-status"
import { OFFLINE_ACTION_REASON } from "@/lib/pwa/outbox-status"
import type { Project } from "@/types/project"

type Phase = "select" | "reading" | "ready" | "importing" | "done"
type Result = { created: { path: string; id: string }[]; skipped: ImportSkip[] }

const ACCOUNT_CHANGED = "アカウントが切り替わったため、取り込みを中止しました。もう一度ファイルを選んでください"

const ZIP_ERROR_MESSAGES: Record<ZipLimitReason, string> = {
  zip_too_large: "zip が 50MB を超えています",
  too_many_entries: "zip の中のファイルが 2,000 件を超えています",
  total_exceeded: "zip を展開すると 100MB を超えるため、取り込みを中止しました",
  ratio_exceeded: "zip の圧縮率が異常に高いため、取り込みを中止しました",
  unsupported: "この形式の zip（zip64 など）は読めません",
  corrupt: "zip が壊れているか、zip ではありません",
}

function planMarkdownBytes(plan: ImportPlan) {
  const encoder = new TextEncoder()
  return plan.items.reduce((sum, item) => sum + encoder.encode(item.body).length, 0)
}

function isZip(file: File) {
  return /\.zip$/i.test(file.name)
}

const BUTTON =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"

/**
 * Obsidian Vault の .md を Document として取り込む画面（一方向。書き戻し・同期はしない）。
 * スマホは「ファイルを選ぶ」（.md 複数選択・zip・画像）、PC はフォルダごとも選べる。
 * zip を開けない端末（DecompressionStream なし）では .md を選ぶよう案内する。
 */
export function ObsidianImportClient({ initialProjectId }: { initialProjectId?: string }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [projectId, setProjectId] = useState(initialProjectId ?? "")
  const [phase, setPhase] = useState<Phase>("select")
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [imageProgress, setImageProgress] = useState(0)
  // 利用者ごとの残り容量（取れなければ null。サーバーは別に強制する）。
  const [quota, setQuota] = useState<ImportQuota | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement | null>(null)
  // 選択・解析・送信を「ファイルを選んだときのアカウント」と世代に結び付ける（review）。
  // アカウント切替・サインアウト・選び直しで世代を進め、古い解析結果・応答・後続バッチを捨てる。
  const ownerRef = useRef<string | null>(null)
  const generationRef = useRef(0)
  // 認証イベントの世代。owner 未確定（ファイル選択直後の本人確認待ち）の間の切替も記録する（re-review）。
  const ownerGuardRef = useRef(createImportOwnerGuard())
  const selectingRef = useRef(false)
  const isOffline = useIsOffline()

  // フォルダ選択は標準属性ではないので DOM で付ける（対応しないブラウザでは普通の複数選択になる）。
  // 選び直し・続けて取り込むで input が付け直されるたびに付ける。
  const folderInputCallbackRef = useCallback((node: HTMLInputElement | null) => {
    folderInputRef.current = node
    node?.setAttribute("webkitdirectory", "")
  }, [])

  useEffect(() => {
    let active = true
    fetchProjects()
      .then((list) => {
        if (active) setProjects(list)
      })
      .catch((fetchError: unknown) => console.error("[documents] failed to fetch projects", fetchError))
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const { data: listener } = createSupabaseBrowserClient().auth.onAuthStateChange((_event, session) => {
      const nextOwner = session?.user?.id ?? null
      const notice = ownerGuardRef.current.observe(nextOwner)
      if (!notice) return
      // owner 確認待ち（選択中）に人が変わった通知が来たら、最初の通知でも選択を失効させる。
      // owner 確定後は、本当の切替か、確定した owner と違う人の通知のときだけ失効させる（同じ人の初回通知は継続）。
      const invalidate = selectingRef.current
        || (ownerRef.current !== null && (notice === "changed" || ownerRef.current !== nextOwner))
      if (!invalidate) return
      selectingRef.current = false
      ownerRef.current = null
      generationRef.current += 1
      setPlan(null)
      setResult(null)
      setProgress({ done: 0, total: 0 })
      setPhase("select")
      setError(ACCOUNT_CHANGED)
    })
    return () => {
      listener.subscription.unsubscribe()
      generationRef.current += 1
    }
  }, [])

  function abandonSelection() {
    generationRef.current += 1
    ownerRef.current = null
    selectingRef.current = false
    setPlan(null)
    setPhase("select")
    setError(ACCOUNT_CHANGED)
  }

  async function handleFiles(list: FileList | null) {
    if (!list || list.length === 0) return
    const generation = ++generationRef.current
    ownerRef.current = null
    selectingRef.current = true
    setError(null)
    setResult(null)
    setPlan(null)
    setPhase("reading")
    try {
      const resolved = await resolveImportOwner(ownerGuardRef.current, () => readFreshBrowserSessionUserId())
      if (generation !== generationRef.current) return
      if (resolved.status !== "ok") {
        selectingRef.current = false
        setError(resolved.status === "signed_out" ? "ログインし直してから、もう一度選んでください" : ACCOUNT_CHANGED)
        setPhase("select")
        return
      }
      const { owner, token } = resolved
      ownerRef.current = owner
      selectingRef.current = false
      const sources: ImportSourceFile[] = []
      const zipSkipped: ImportSkip[] = []
      for (const file of Array.from(list)) {
        if (isZip(file)) {
          if (typeof DecompressionStream === "undefined") {
            setError("この端末のブラウザでは zip を開けません。.md ファイルを選んでください")
            setPhase("select")
            return
          }
          const expanded = await expandZipSources(file)
          sources.push(...expanded.sources)
          zipSkipped.push(...expanded.skipped)
          continue
        }
        sources.push({
          path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
          size: file.size,
          read: () => file.arrayBuffer(),
        })
      }
      const built = await buildImportPlan(sources)
      if (generation !== generationRef.current || ownerRef.current !== owner) return
      if (!ownerGuardRef.current.accepts(token, owner)) {
        // まだ自分の世代なら、捨てたうえで必ず操作できる選択画面へ戻す（読み込み中のまま残さない）。
        abandonSelection()
        return
      }
      setPlan({ ...built, skipped: [...zipSkipped, ...built.skipped] })
      setPhase("ready")
      setQuota(null)
      void loadQuota(owner).then((next) => {
        if (generation === generationRef.current && ownerRef.current === owner) setQuota(next)
      })
    } catch (readError) {
      if (generation !== generationRef.current) return
      selectingRef.current = false
      if (readError instanceof ZipLimitError) {
        setError(ZIP_ERROR_MESSAGES[readError.reason])
      } else {
        console.error("[documents] failed to read import files", readError)
        setError("ファイルを読み込めませんでした")
      }
      setPlan(null)
      setPhase("select")
    }
  }

  /**
   * 残り容量を、ファイルを選んだときのアカウントで読む（Workers の API。Supabase の Data API は本番で止めている）。
   * 取れなければ null（表示しない。上限はサーバーが強制する）。
   */
  async function loadQuota(owner: string): Promise<ImportQuota | null> {
    try {
      const server = await fetchImportQuota(owner)
      return {
        markdown: { usedBytes: Number(server.markdown.used_bytes) || 0, limitBytes: server.markdown.limit_bytes },
        images: {
          usedBytes: server.images.used_bytes === null ? null : Number(server.images.used_bytes) || 0,
          limitBytes: server.images.limit_bytes,
        },
      }
    } catch (quotaError) {
      console.error("[documents] failed to load import quota", quotaError)
      return null
    }
  }

  /** 画像もファイルを選んだときのアカウント（owner）の場所にだけ保存する。セッションが違えば null（中止）。 */
  async function uploadImages(current: ImportPlan, owner: string, isActive: () => boolean) {
    if (current.images.length === 0) {
      return { urls: new Map<string, string>(), failed: [] as string[], skipped: [] as ImportSkip[] }
    }
    // 保存前に縮小（長辺 1600px・WebP 0.8。GIF はそのまま）し、残り容量に入る分だけ送る。
    const shrunk = await shrinkImportImages(current.images, browserWebpEncoder)
    if (!isActive()) return null
    const latest = await loadQuota(owner)
    if (!isActive()) return null
    const fitted = latest ? fitImagesToQuota(shrunk, latest.images) : { images: shrunk, skipped: [] as ImportSkip[] }
    const supabase = createSupabaseBrowserClient()
    const userId = await readFreshBrowserSessionUserId()
    if (userId !== owner) return null
    const uploaded = await uploadImportImages(fitted.images, owner, async (objectPath, bytes, mime) => {
      // 途中でアカウントが変わったら、残りの画像は送らない。
      if (!isActive()) throw new Error("import owner changed")
      const { error: uploadError } = await supabase.storage
        .from(DOCUMENT_IMAGES_BUCKET)
        .upload(objectPath, new Blob([bytes.slice().buffer], { type: mime }), {
          cacheControl: "31536000",
          contentType: mime,
          upsert: false,
        })
      // 同じ内容（同じハッシュ）が保存済みなら、そのまま使う。
      if (uploadError && !/exists|duplicate/i.test(uploadError.message)) throw uploadError
      return supabase.storage.from(DOCUMENT_IMAGES_BUCKET).getPublicUrl(objectPath).data.publicUrl
    }, (done) => setImageProgress(done + fitted.skipped.length))
    return { ...uploaded, skipped: fitted.skipped }
  }

  async function startImport() {
    const owner = ownerRef.current
    if (!plan || plan.items.length === 0 || isOffline || !owner) return
    const generation = generationRef.current
    const isActive = () => generation === generationRef.current && ownerRef.current === owner
    const total = plan.items.length
    setPhase("importing")
    setProgress({ done: 0, total })
    setImageProgress(0)
    const images = await uploadImages(plan, owner, isActive)
    if (!isActive()) return
    if (!images) {
      // 選んだあとにアカウントが変わっていた（認証イベントより先に気づいた場合）。
      generationRef.current += 1
      ownerRef.current = null
      setPlan(null)
      setPhase("select")
      setError(ACCOUNT_CHANGED)
      return
    }
    // 参照先は「選んだ画像すべて」で決める。参照先の保存に失敗・容量で除外したときは、
    // 同じ名前の別の画像に置き換えず原文のまま残す（review）。
    const selectedPaths = plan.images.map((image) => image.path)
    const items = plan.items.map((item) => ({
      ...item,
      body: rewriteImageLinks(item.body, item.path, selectedPaths, images.urls),
    }))
    const outcome = await runImportBatches({
      ownerId: owner,
      batches: toImportBatches(items),
      initialSkipped: [
        ...plan.skipped,
        ...images.skipped,
        ...images.failed.map((path) => ({ path, reason: "image_upload_failed" as const })),
      ],
      isActive,
      send: (ownerId, batch) => importObsidianDocuments(ownerId, projectId || null, batch),
      onProgress: (done) => {
        if (isActive()) setProgress({ done, total })
      },
      onBatchError: (importError) => console.error("[documents] import batch failed", importError),
    })
    if (outcome.status !== "done" || !isActive()) return
    setResult({ created: outcome.created, skipped: outcome.skipped })
    setPhase("done")
  }

  function reset() {
    setQuota(null)
    generationRef.current += 1
    ownerRef.current = null
    selectingRef.current = false
    setError(null)
    setPlan(null)
    setResult(null)
    setPhase("select")
    if (fileInputRef.current) fileInputRef.current.value = ""
    if (folderInputRef.current) folderInputRef.current.value = ""
  }

  const busy = phase === "reading" || phase === "importing"
  const skippedList = result?.skipped ?? plan?.skipped ?? []

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-28 pt-6 md:px-6 md:pb-10">
      <Link
        className="inline-flex h-11 items-center gap-2 text-sm font-semibold text-text-muted hover:text-text-primary"
        href="/documents"
      >
        <ArrowLeft aria-hidden className="h-4 w-4" />
        ドキュメント
      </Link>

      <h1 className="mt-2 text-2xl font-semibold text-text-primary">Obsidian から取り込む</h1>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        Vault の .md を、1件ずつ下書きのドキュメントとして取り込みます。ReNote での変更は Obsidian には戻りません（同期はしません）。
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-[13px] leading-5 text-text-muted">
        <li>.md は 1回 300件まで、1ファイル 1MB・合計 20MB まで</li>
        <li>Vault を zip にしたもの（50MB まで）も選べます</li>
        <li>
          画像（png / jpg / gif / webp、1枚 5MB・100枚・合計 50MB まで）は、推測しにくい URL で保存します。URL
          を知っている人は見られます。PDF などの添付は取り込みません
        </li>
        <li>同じパスのファイルは取り込み済みとしてスキップします（上書きしません）</li>
        <li>
          容量は1人あたり 本文 合計{formatMegabytes(IMPORT_QUOTA_FREE.markdownBytes)}・画像 合計{formatMegabytes(IMPORT_QUOTA_FREE.imageBytes)}まで（無料プラン）。画像は長辺1600pxの WebP に縮小して保存します（GIF はそのまま）
        </li>
      </ul>

      <label className="mt-6 flex h-11 w-full items-center gap-2 rounded-md border border-border-default bg-card px-3 text-sm text-text-secondary">
        <span className="shrink-0">取り込み先</span>
        <select
          className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-text-primary outline-none"
          disabled={busy || phase === "done"}
          onChange={(event) => setProjectId(event.target.value)}
          value={projectId}
        >
          <option value="">プロジェクトなし</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </label>

      {phase === "select" || phase === "reading" ? (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            className={`${BUTTON} bg-brand text-brand-foreground hover:bg-brand-hover`}
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            type="button"
          >
            <FileUp aria-hidden className="h-4 w-4" />
            ファイルを選ぶ（.md / zip / 画像）
          </button>
          <button
            className={`${BUTTON} hidden border border-border-default bg-card text-text-primary hover:bg-hover sm:inline-flex`}
            disabled={busy}
            onClick={() => folderInputRef.current?.click()}
            type="button"
          >
            <FolderUp aria-hidden className="h-4 w-4" />
            フォルダごと選ぶ
          </button>
          <input
            accept=".md,.zip,.png,.jpg,.jpeg,.gif,.webp,text/markdown,application/zip"
            className="sr-only"
            multiple
            onChange={(event) => void handleFiles(event.target.files)}
            ref={fileInputRef}
            tabIndex={-1}
            type="file"
          />
          <input
            className="sr-only"
            multiple
            onChange={(event) => void handleFiles(event.target.files)}
            ref={folderInputCallbackRef}
            tabIndex={-1}
            type="file"
          />
        </div>
      ) : null}

      {phase === "reading" ? <p className="mt-4 text-sm text-text-muted">読み込んでいます…</p> : null}
      {error ? <p className="mt-4 text-sm text-status-failed">{error}</p> : null}

      {phase === "ready" && plan ? (
        <section aria-label="取り込みの確認" className="mt-6 rounded-lg border border-border-default bg-card p-4">
          <p className="text-base font-semibold text-text-primary">
            {plan.items.length}件を取り込みます{plan.images.length > 0 ? `（画像 ${plan.images.length}枚）` : ""}
          </p>
          {plan.skipped.length > 0 ? (
            <p className="mt-1 text-sm text-text-muted">{plan.skipped.length}件は取り込みません（下の一覧）</p>
          ) : null}
          {plan.ignoredKeys > 0 ? (
            <p className="mt-1 text-sm text-text-muted">
              frontmatter の title・tags・aliases 以外の項目（{plan.ignoredKeys}件）は取り込みません
            </p>
          ) : null}
          {quota ? (
            <div aria-label="空き容量" className="mt-3 rounded-md bg-hover px-3 py-2 text-[13px] leading-5 text-text-secondary">
              <p>空き容量: {describeRemaining("本文", quota.markdown)}・{describeRemaining("画像", quota.images)}</p>
              {(() => {
                const remaining = remainingBytes(quota.markdown)
                return remaining !== null && planMarkdownBytes(plan) > remaining ? (
                  <p className="mt-1 text-status-failed">
                    本文の容量の上限を超える分は取り込めません（超えたファイルはスキップして理由を表示します）
                  </p>
                ) : null
              })()}
            </div>
          ) : null}
          <div className="mt-4 flex flex-col gap-3 sm:flex-row">
            <button
              className={`${BUTTON} bg-brand text-brand-foreground hover:bg-brand-hover`}
              disabled={plan.items.length === 0 || isOffline}
              onClick={() => void startImport()}
              title={isOffline ? OFFLINE_ACTION_REASON : undefined}
              type="button"
            >
              取り込む
            </button>
            <button className={`${BUTTON} border border-border-default text-text-primary hover:bg-hover`} onClick={reset} type="button">
              選び直す
            </button>
          </div>
          {plan.unsupportedFrontmatter > 0 ? (
            <p className="mt-1 text-sm text-text-muted">
              frontmatter を読み取れなかったファイル（{plan.unsupportedFrontmatter}件）は、frontmatter を本文に残して取り込みます（タイトルはファイル名）
            </p>
          ) : null}
          {isOffline ? <p className="mt-2 text-sm text-text-muted">{OFFLINE_ACTION_REASON}</p> : null}
        </section>
      ) : null}

      {phase === "importing" ? (
        <p aria-live="polite" className="mt-6 text-sm text-text-secondary">
          {plan && plan.images.length > 0 && imageProgress < plan.images.length
            ? `画像を保存しています… ${imageProgress} / ${plan.images.length}`
            : `取り込んでいます… ${progress.done} / ${progress.total}`}
        </p>
      ) : null}

      {phase === "done" && result ? (
        <section aria-label="取り込みの結果" aria-live="polite" className="mt-6 rounded-lg border border-border-default bg-card p-4">
          <p className="text-base font-semibold text-text-primary">{result.created.length}件を取り込みました</p>
          {result.skipped.length > 0 ? <p className="mt-1 text-sm text-text-muted">{result.skipped.length}件はスキップしました</p> : null}
          <div className="mt-4 flex flex-col gap-3 sm:flex-row">
            <Link className={`${BUTTON} bg-brand text-brand-foreground hover:bg-brand-hover`} href="/documents">
              ドキュメントを見る
            </Link>
            <button className={`${BUTTON} border border-border-default text-text-primary hover:bg-hover`} onClick={reset} type="button">
              続けて取り込む
            </button>
          </div>
        </section>
      ) : null}

      {skippedList.length > 0 && (phase === "ready" || phase === "done") ? (
        <details className="mt-4 rounded-lg border border-border-default p-3">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-text-primary">
            取り込まないファイル（{skippedList.length}件）
          </summary>
          <ul className="mt-2 space-y-2">
            {skippedList.map((skip, index) => (
              <li className="min-w-0 text-[13px] leading-5" key={`${skip.path}-${index}`}>
                <span className="block break-all text-text-primary">{skip.path || "（名前なし）"}</span>
                <span className="text-text-muted">{IMPORT_SKIP_LABELS[skip.reason] ?? "取り込めませんでした"}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </main>
  )
}
