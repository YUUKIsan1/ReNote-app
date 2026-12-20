import { redirect } from "next/navigation"

export default function PostDraftsPage() {
  redirect("/posts/manage")
}
