export function ReNoteMark({ className = "h-8 w-8" }: { className?: string }) {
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
