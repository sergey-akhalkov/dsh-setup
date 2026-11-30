/** The human label for a session that has no usable host title. */
export const UNTITLED = 'Untitled'

/** A stored fallback from an older bridge or a host-provided bare legacy id. */
export function isFallbackTitle(title: string | undefined): boolean {
  const trimmed = title?.trim() ?? ''
  if (trimmed === '') return true
  // Only a bare "Session" or one legacy id token is a fallback; a real title such
  // as "Session timeout investigation" is preserved.
  return /^session(?:\s+[0-9a-z][0-9a-z_-]*)?$/i.test(trimmed)
}

/** Resolve one user-visible session title; never expose a raw session-id fragment. */
export function displayTitle(title: string | undefined): string {
  const trimmed = title?.trim() ?? ''
  return isFallbackTitle(trimmed) ? UNTITLED : trimmed
}
