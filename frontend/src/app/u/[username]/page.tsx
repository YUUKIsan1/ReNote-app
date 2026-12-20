import { Suspense } from "react"
import { PublicProfileClient } from "@/components/profile/PublicProfileClient"
import { PublicLegalLinks } from "@/components/legal/PublicLegalFooter"

export default async function PublicProfilePage({
  params,
}: {
  params: Promise<{ username: string }>
}) {
  const { username } = await params
  return (
    <>
      <Suspense fallback={null}>
        <PublicProfileClient username={username} />
      </Suspense>
      <footer className="mx-auto w-full max-w-3xl border-t border-border-default px-4 py-4 text-center text-[11px] text-text-muted sm:px-6">
        <PublicLegalLinks />
      </footer>
    </>
  )
}
