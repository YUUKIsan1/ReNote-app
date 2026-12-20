import { ChannelInviteClient } from "@/components/channels/ChannelInviteClient"

export default async function ChannelInvitePage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  return <ChannelInviteClient token={token} />
}
