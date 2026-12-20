import Link from "next/link"
import { FileQuestion } from "lucide-react"
import { NOT_FOUND_ESCAPES } from "@/lib/not-found"

export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-[70vh] w-full max-w-2xl items-center px-5 py-12 md:px-8">
      <section className="w-full rounded-xl border border-border-default bg-card p-6 sm:p-8">
        <FileQuestion aria-hidden className="h-8 w-8 text-text-muted" />
        <p className="mt-6 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
          404 / NOT FOUND
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-text-primary">ページが見つかりません</h1>
        <p className="mt-3 text-sm leading-7 text-text-secondary">
          URLが変わったか、対象が削除された可能性があります。保存していない入力があれば、前の画面へ戻って確認してください。
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          {NOT_FOUND_ESCAPES.map((escape) => (
            <Link
              className={
                escape.href === "/"
                  ? "inline-flex h-10 items-center rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                  : "inline-flex h-10 items-center rounded-md border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              }
              href={escape.href}
              key={escape.href}
            >
              {escape.label}
            </Link>
          ))}
        </div>
      </section>
    </div>
  )
}
