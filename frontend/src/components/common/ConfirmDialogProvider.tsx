"use client"

import { AlertDialog } from "@heroui/react/alert-dialog"
import { Button } from "@heroui/react/button"
import { Globe, Trash2 } from "lucide-react"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"

type ConfirmDialogOptions = {
  title: string
  description: string
  confirmLabel?: string
  tone?: "danger" | "default"
}

type PendingConfirmation = ConfirmDialogOptions & {
  resolve: (confirmed: boolean) => void
}

type ConfirmDialogContextValue = (options: ConfirmDialogOptions) => Promise<boolean>

const ConfirmDialogContext = createContext<ConfirmDialogContextValue | null>(null)

export function useConfirmDialog() {
  const context = useContext(ConfirmDialogContext)
  if (!context) throw new Error("useConfirmDialog must be used within ConfirmDialogProvider")
  return context
}

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirmation | null>(null)
  const pendingRef = useRef<PendingConfirmation | null>(null)

  const confirm = useCallback((options: ConfirmDialogOptions) => {
    pendingRef.current?.resolve(false)

    return new Promise<boolean>((resolve) => {
      const nextPending = { ...options, resolve }
      pendingRef.current = nextPending
      setPending(nextPending)
    })
  }, [])

  const settle = useCallback((confirmed: boolean) => {
    const current = pendingRef.current
    if (!current) return

    pendingRef.current = null
    setPending(null)
    current.resolve(confirmed)
  }, [])

  useEffect(() => {
    return () => {
      pendingRef.current?.resolve(false)
      pendingRef.current = null
    }
  }, [])

  return (
    <ConfirmDialogContext.Provider value={confirm}>
      {children}
      <AlertDialog
        isOpen={Boolean(pending)}
        onOpenChange={(isOpen) => {
          if (!isOpen) settle(false)
        }}
      >
        {/* Keep confirmations above TaskDetailDialog while the background is inert. */}
        <AlertDialog.Backdrop className="z-[80]" variant="blur">
          <AlertDialog.Container placement="center" size="sm">
            <AlertDialog.Dialog className="border border-border-default bg-overlay text-overlay-foreground shadow-2xl">
              <AlertDialog.Header>
                <AlertDialog.Icon status={pending?.tone === "default" ? "accent" : "danger"}>
                  {pending?.tone === "default" ? <Globe aria-hidden /> : <Trash2 aria-hidden />}
                </AlertDialog.Icon>
                <AlertDialog.Heading className="[overflow-wrap:anywhere]">{pending?.title ?? "削除しますか？"}</AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <p className="text-sm leading-6 text-text-secondary">{pending?.description}</p>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button className="action-secondary" onPress={() => settle(false)} variant="secondary">
                  キャンセル
                </Button>
                {pending?.tone === "default" ? (
                  <Button className="action-primary" onPress={() => settle(true)} variant="primary">
                    {pending.confirmLabel ?? "続ける"}
                  </Button>
                ) : (
                  <Button className="action-danger" onPress={() => settle(true)} variant="danger">
                    {pending?.confirmLabel ?? "削除する"}
                  </Button>
                )}
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </ConfirmDialogContext.Provider>
  )
}
