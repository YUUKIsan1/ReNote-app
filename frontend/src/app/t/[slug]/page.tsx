import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { PublicTemplatePage } from "@/components/templates/PublicTemplatePage"
import { resolveConfiguredApiBaseUrl } from "@/lib/api/api-routing"
import type { PublicTemplate } from "@/lib/api/project-templates"

export const metadata: Metadata = {
  title: "Project テンプレート | ReNote",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

async function readTemplate(slug: string): Promise<PublicTemplate | null> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{24}$/.test(slug)) return null
  const path = `/api/v1/public/templates/${slug}`
  try {
    const response = await fetch(resolveConfiguredApiBaseUrl(path) + path, {
      cache: "no-store", redirect: "error", credentials: "omit",
    })
    if (response.status === 404) return null
    if (response.ok) return await response.json()
  } catch {
    // Do not log fetch errors containing the share URL.
  }
  throw new Error("テンプレートを取得できませんでした")
}

export default async function TemplatePage({ params, searchParams }: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ auto_clone?: string; from?: string }>
}) {
  const { slug } = await params
  const template = await readTemplate(slug)
  if (!template) notFound()
  const query = await searchParams
  return <PublicTemplatePage key={slug} slug={slug} template={template} returning={query.auto_clone === "1"} fromGallery={query.from === "gallery"} />
}
