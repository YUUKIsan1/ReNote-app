import type { Metadata } from "next"
import { ReNoteLandingPage } from "@/components/landing/ReNoteLandingPage"
import { localeData } from "@/components/landing/locale-data"

export const metadata: Metadata = {
  title: localeData.ja.metadata.title,
  description: localeData.ja.metadata.description,
}

export default function LandingPage() {
  return <ReNoteLandingPage />
}
