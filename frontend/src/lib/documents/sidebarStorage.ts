export interface StoredSidebarFolder {
  id: string
  name: string
  parentId: string | null
}

export type DocumentFolderAssignments = Record<string, string>

export const DOCUMENT_ROOT_FOLDER_ID = "root"
export const DOCUMENT_SIDEBAR_STORAGE_EVENT = "renote:documents-sidebar-storage"

const FOLDERS_STORAGE_KEY = "renote:documents:sidebar-folders"
const FAVORITES_STORAGE_KEY = "renote:documents:favorites"
const ASSIGNMENTS_STORAGE_KEY = "renote:documents:folder-assignments"

function canUseStorage() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined"
}

function readJson<T>(key: string, fallback: T): T {
  if (!canUseStorage()) return fallback

  try {
    const value = window.localStorage.getItem(key)
    return value ? (JSON.parse(value) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson<T>(key: string, value: T) {
  if (!canUseStorage()) return
  window.localStorage.setItem(key, JSON.stringify(value))
  window.dispatchEvent(new Event(DOCUMENT_SIDEBAR_STORAGE_EVENT))
}

export function readSidebarFolders(): StoredSidebarFolder[] {
  return readJson<StoredSidebarFolder[]>(FOLDERS_STORAGE_KEY, []).filter((folder) => folder.id && folder.name)
}

export function writeSidebarFolders(folders: StoredSidebarFolder[]) {
  writeJson(FOLDERS_STORAGE_KEY, folders)
}

export function readFavoriteDocumentIds(): string[] {
  return readJson<string[]>(FAVORITES_STORAGE_KEY, [])
}

export function writeFavoriteDocumentIds(ids: string[]) {
  writeJson(FAVORITES_STORAGE_KEY, ids)
}

export function readDocumentFolderAssignments(): DocumentFolderAssignments {
  return readJson<DocumentFolderAssignments>(ASSIGNMENTS_STORAGE_KEY, {})
}

export function writeDocumentFolderAssignments(assignments: DocumentFolderAssignments) {
  writeJson(ASSIGNMENTS_STORAGE_KEY, assignments)
}
