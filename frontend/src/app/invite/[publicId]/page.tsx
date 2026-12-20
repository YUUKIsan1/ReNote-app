import { InviteClient } from "@/components/people/InviteClient"

export default async function InvitePage({
  params,
}: {
  params: Promise<{ publicId: string }>
}) {
  const { publicId } = await params
  return <InviteClient publicId={publicId} />
}
