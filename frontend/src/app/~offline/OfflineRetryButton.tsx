"use client"

import { RetryLabel } from "@/components/common/ActionFeedback"
export function OfflineRetryButton() {
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="action-secondary"
    >
      <RetryLabel />
    </button>
  )
}
