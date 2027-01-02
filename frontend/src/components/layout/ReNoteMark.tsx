export function ReNoteMark({ className = "h-8 w-8", variant }: { className?: string; variant?: "pages" }) {
  if (variant === "pages") {
    return (
      <svg viewBox="0 0 32 32" className={className} fill="currentColor" aria-hidden="true">
        <path d="M2 10 14 3a4 4 0 0 1 4 0l12 7-12 7a4 4 0 0 1-4 0Z" />
        <path d="m2 16 4-2.3 8 4.7a4 4 0 0 0 4 0l8-4.7 4 2.3-12 7a4 4 0 0 1-4 0Z" opacity=".78" />
        <path d="m2 22 4-2.3 8 4.7a4 4 0 0 0 4 0l8-4.7 4 2.3-12 7a4 4 0 0 1-4 0Z" opacity=".52" />
      </svg>
    )
  }
  return (
    // Brand mark is a raster mascot; next/image is not needed for this tiny asset.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      alt=""
      aria-hidden
      className={`shrink-0 rounded-[22%] object-cover ${className}`}
      src="/brand/renote-icon.png"
    />
  )
}
