"use client"

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import Link from "next/link"
import { LockKeyhole, X } from "lucide-react"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { createLoginPath, guestRegisterReturnPath, isPublicReaderPath } from "@/lib/auth/redirects"

interface GuestGateContextValue {
  /** True while session is unknown or absent — chrome stays locked. */
  isGuest: boolean
  openRegisterGate: (intentPath?: string) => void
  closeRegisterGate: () => void
}

const GuestGateContext = createContext<GuestGateContextValue | null>(null)

export function useGuestGate() {
  const value = useContext(GuestGateContext)
  if (!value) {
    return {
      isGuest: false,
      openRegisterGate: () => undefined,
      closeRegisterGate: () => undefined,
    } satisfies GuestGateContextValue
  }
  return value
}

export function GuestGateProvider({
  children,
  isGuest,
}: {
  children: ReactNode
  isGuest: boolean
}) {
  const [open, setOpen] = useState(false)
  const [intentPath, setIntentPath] = useState("/dashboard")

  const openRegisterGate = useCallback((nextIntent?: string) => {
    const fallbackPath =
      typeof window !== "undefined"
        ? isPublicReaderPath(window.location.pathname)
          ? guestRegisterReturnPath(window.location.pathname)
          : `${window.location.pathname}${window.location.search}`
        : "/dashboard"
    const path = nextIntent ?? fallbackPath
    setIntentPath(path)
    setOpen(true)
  }, [])

  const closeRegisterGate = useCallback(() => {
    setOpen(false)
  }, [])

  const value = useMemo(
    () => ({ isGuest, openRegisterGate, closeRegisterGate }),
    [isGuest, openRegisterGate, closeRegisterGate],
  )

  return (
    <GuestGateContext.Provider value={value}>
      {children}
      {open && <RegisterGateModal intentPath={intentPath} onClose={closeRegisterGate} />}
    </GuestGateContext.Provider>
  )
}

function RegisterGateModal({
  intentPath,
  onClose,
}: {
  intentPath: string
  onClose: () => void
}) {
  const loginHref = createLoginPath(intentPath)

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-primary/70 p-4 backdrop-blur-sm sm:items-center">
      <div
        aria-describedby="register-gate-description"
        aria-labelledby="register-gate-title"
        aria-modal="true"
        className="w-full max-w-md rounded-2xl border border-border-default bg-card p-5 shadow-xl sm:p-6"
        role="dialog"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <ReNoteMark className="h-10 w-10" />
            <div>
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
                FREE TO START
              </p>
              <h2 className="mt-1 text-lg font-semibold text-text-primary" id="register-gate-title">
                無料登録で使う
              </h2>
            </div>
          </div>
          <button
            aria-label="閉じる"
            className="grid h-9 w-9 place-items-center rounded-lg text-text-muted transition-colors hover:bg-hover hover:text-text-primary"
            onClick={onClose}
            type="button"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-4 text-sm leading-6 text-text-secondary" id="register-gate-description">
          記事の閲覧と検索はそのまま使えます。作成・編集・委託などのアプリ機能は、無料登録後に利用できます。
        </p>

        <div className="mt-5 flex items-start gap-2 rounded-xl border border-border-default bg-primary px-3 py-3 text-xs leading-5 text-text-muted">
          <LockKeyhole aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" />
          公開コンテンツは登録なしで読めます。作業機能だけロックしています。
        </div>

        <div className="mt-6 grid gap-2">
          <Link
            className="inline-flex h-11 items-center justify-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-hover"
            href={loginHref}
          >
            無料登録 / ログイン
          </Link>
          <button
            className="inline-flex h-11 items-center justify-center rounded-lg border border-border-default px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            onClick={onClose}
            type="button"
          >
            続きを読む
          </button>
        </div>
      </div>
    </div>
  )
}

/** Capture clicks on chrome (sidebar / mobile nav / locked controls) and open the register gate. */
export function GuestLockOverlay({ label = "無料登録で使う" }: { label?: string }) {
  const { isGuest, openRegisterGate } = useGuestGate()
  if (!isGuest) return null

  return (
    <button
      aria-label={label}
      className="absolute inset-0 z-20 cursor-pointer rounded-[inherit] bg-transparent"
      onClick={() => openRegisterGate()}
      type="button"
    />
  )
}

/** MobileNav is `fixed`, so the lock layer must also be fixed. */
export function GuestFixedMobileNavLock({ label = "ナビを使うには無料登録が必要です" }: { label?: string }) {
  const { isGuest, openRegisterGate } = useGuestGate()
  if (!isGuest) return null

  return (
    <button
      aria-label={label}
      className="fixed inset-x-0 bottom-0 z-[60] h-[calc(4.5rem+env(safe-area-inset-bottom))] md:hidden"
      onClick={() => openRegisterGate()}
      type="button"
    />
  )
}
