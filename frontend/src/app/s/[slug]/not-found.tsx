import Link from "next/link"

export default function ShareNotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-primary px-5 py-8 text-center text-text-secondary">
      <p>このリンクは使えないか、期限が切れています</p>
      <Link href="/" prefetch={false} referrerPolicy="no-referrer" className="action-primary min-h-11">
        ホームへ
      </Link>
    </main>
  )
}
