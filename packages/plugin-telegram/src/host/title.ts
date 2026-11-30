/** The human label for a session that has no usable host title. */
export const UNTITLED = 'Untitled'

/** A bare "Session" plus at most one token. */
const LEGACY_TITLE = /^session(?:\s+(\S+))?$/i
/** The old bridge stored `sessionId.slice(0, 8)` as the token. */
const LEGACY_FRAGMENT = /^[0-9a-f]{8}$/i

/**
 * A stored fallback from an older bridge or a host-provided bare legacy id.
 * The session identity pins the fragment; without it, only the old eight-hex
 * fragment shape is legacy, so ordinary titles such as "Session timeout" stay.
 */
export function isFallbackTitle(title: string | undefined, sessionId?: string): boolean {
  const trimmed = title?.trim() ?? ''
  if (trimmed === '') return true
  const match = LEGACY_TITLE.exec(trimmed)
  if (match === null) return false
  const fragment = match[1]
  if (fragment === undefined) return true
  if (sessionId !== undefined && sessionId !== '') {
    return sessionId.toLowerCase().startsWith(fragment.toLowerCase())
  }
  return LEGACY_FRAGMENT.test(fragment)
}

/** Resolve one user-visible session title; never expose a raw session-id fragment. */
export function displayTitle(title: string | undefined, sessionId?: string): string {
  const trimmed = title?.trim() ?? ''
  return isFallbackTitle(trimmed, sessionId) ? UNTITLED : trimmed
}
