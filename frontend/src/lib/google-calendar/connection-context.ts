"use client"

import { createContext } from "react"
import { fetchGoogleCalendarConnectionShared } from "@/lib/api/google-calendar"

// The calendar page overrides this loader for the lifetime of one signed-in user.
export const GoogleConnectionContext = createContext(fetchGoogleCalendarConnectionShared)
