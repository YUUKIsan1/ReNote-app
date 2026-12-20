import type { ComponentType, ReactNode } from "react"

// Keep the old controls/handlers available without rendering them.
// Restore an individual block by replacing its wrapper with a fragment.
export const DeferredBotRequestUi: ComponentType<{ children: ReactNode }> = () => null
