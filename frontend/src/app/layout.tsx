import type { Metadata, Viewport } from "next"
import "@/app/globals.css"
import { AppShell } from "@/components/layout/AppShell"
import { AppSplash } from "@/components/layout/AppSplash"
import { ConfirmDialogProvider } from "@/components/common/ConfirmDialogProvider"
import { OfflineScreen } from "@/components/common/OfflineScreen"
import { PwaProvider } from "@/components/pwa/PwaProvider"
import { SentryInit } from "@/components/observability/SentryInit"
import { AppLockBoundary } from "@/components/security/AppLockBoundary"
import { APP_SPLASH_SKIP_SCRIPT } from "@/lib/splash"

export const metadata: Metadata = {
  title: "ReNote | 公開まで進めるクリエイターコックピット",
  description: "プロジェクト、作業、ドキュメントをひとつの流れにし、投稿の公開まで進めるワークスペース。",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "ReNote",
  },
}

export const viewport: Viewport = {
  themeColor: "#0b0d0c",
  // Let the software keyboard shrink the layout viewport so bottom-fixed
  // actions (quick memo save, task save) stay visible on Android Chrome.
  interactiveWidget: "resizes-content",
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="ja" className="h-full" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: APP_SPLASH_SKIP_SCRIPT }} />
      </head>
      <body
        className="min-h-full bg-primary text-text-primary font-sans antialiased"
        suppressHydrationWarning
      >
        <SentryInit />
        <PwaProvider>
          <ConfirmDialogProvider>
            <AppLockBoundary>
              <AppShell>{children}</AppShell>
            </AppLockBoundary>
          </ConfirmDialogProvider>
        </PwaProvider>
        <AppSplash />
        <OfflineScreen />
      </body>
    </html>
  )
}
