"use client"

import { createContext, useCallback, useContext, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react"
import type { ProjectStatusOption } from "@/types/task"

type ProjectStatusOptionsContextValue = {
  options: ProjectStatusOption[]
  setOptions: Dispatch<SetStateAction<ProjectStatusOption[]>>
}

const ProjectStatusOptionsContext = createContext<ProjectStatusOptionsContextValue | null>(null)

export function ProjectStatusOptionsProvider({
  children,
  initialOptions,
}: {
  children: ReactNode
  initialOptions: ProjectStatusOption[]
}) {
  const [localOptions, setLocalOptions] = useState<{
    source: ProjectStatusOption[]
    value: ProjectStatusOption[]
  } | null>(null)
  const options = localOptions?.source === initialOptions ? localOptions.value : initialOptions
  const setOptions = useCallback<Dispatch<SetStateAction<ProjectStatusOption[]>>>((next) => {
    setLocalOptions((current) => {
      const currentOptions = current?.source === initialOptions ? current.value : initialOptions
      const value = typeof next === "function" ? next(currentOptions) : next
      return { source: initialOptions, value }
    })
  }, [initialOptions])

  const value = useMemo(() => ({ options, setOptions }), [options, setOptions])

  return <ProjectStatusOptionsContext.Provider value={value}>{children}</ProjectStatusOptionsContext.Provider>
}

export function useOptionalProjectStatusOptions() {
  return useContext(ProjectStatusOptionsContext)
}

export function useProjectStatusOptions() {
  const context = useOptionalProjectStatusOptions()
  if (!context) throw new Error("ProjectStatusOptionsProvider が必要です")

  return context
}
