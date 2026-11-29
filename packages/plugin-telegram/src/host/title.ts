/** The human label for a session that has no usable host title. */
export const UNTITLED = 'Untitled'

/** A stored fallback from an older bridge or a host-provided "Session ..." value. */
export function isFallbackTitle(title: string | undefined): boolean {
  const trimmed = title?.trim() ?? ''
  if (trimmed === '') return true
  return /^session(?:\s+.*)?$/i.test(trimmed)
}

/** Resolve one user-visible session title; never expose a raw session-id fragment. */
export function displayTitle(title: string | undefined): string {
  const trimmed = title?.trim() ?? ''
  return isFallbackTitle(trimmed) ? UNTITLED : trimmed
}
