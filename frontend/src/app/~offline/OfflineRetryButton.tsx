"use client"

export function OfflineRetryButton() {
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="action-secondary"
    >
      再読み込み
    </button>
  )
}
