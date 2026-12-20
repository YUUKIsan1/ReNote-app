"use client"

import NextLink from "next/link"
import { createContext, useContext, type ComponentProps } from "react"

// Keep an underlying Task editor in place when the toolbar opens over it.
export const BotRequestSeparateNavigation = createContext(false)

export default function BotRequestLink(props: ComponentProps<typeof NextLink>) {
  const separate = useContext(BotRequestSeparateNavigation)
  return <NextLink {...props} {...(separate ? { target: "_blank", rel: "noopener noreferrer" } : {})} />
}
