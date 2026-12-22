"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import dynamic from "next/dynamic"
import { ProjectDetailProvider } from "./ProjectDetailProvider"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { useSearchParams } from "next/navigation"
import { ProjectBoardClient } from "@/components/projects/ProjectBoardClient"
import { ProjectInboxClient } from "@/components/projects/ProjectInboxClient"
import { ProjectOverviewClient } from "@/components/projects/ProjectOverviewClient"

const ProjectDocumentsClient = dynamic(
  () => import("./ProjectDocumentsClient").then((module) => module.ProjectDocumentsClient),
  { loading: () => <LoadingRows label="ドキュメント画面を読み込み中…" className="p-6" /> },
)

export function ProjectWorkClient({ projectId }: { projectId: string }) {
  return <ProjectDetailProvider projectId={projectId}><ProjectViewClient projectId={projectId} /></ProjectDetailProvider>
}

function ProjectViewClient({ projectId }: { projectId: string }) {
  const isDesktop = useIsDesktop()
  const searchParams = useSearchParams()
  const view = searchParams.get("view")

  if (view === "documents" || view === "outputs") {
    return <ProjectDocumentsClient key={projectId} projectId={projectId} />
  }

  if (view === "overview") {
    return <ProjectOverviewClient key={projectId} projectId={projectId} />
  }

  return view === "board" && isDesktop ? (
    <ProjectBoardClient key={projectId} projectId={projectId} />
  ) : (
    <ProjectInboxClient key={projectId} projectId={projectId} />
  )
}
