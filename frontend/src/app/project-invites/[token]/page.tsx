import { ProjectInviteClient } from "@/components/projects/ProjectInviteClient"

export default async function ProjectInvitePage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  return <ProjectInviteClient token={token} />
}
