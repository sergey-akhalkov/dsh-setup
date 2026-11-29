/**
 * The dependency dashboard's local version evaluator: a strict `x.y.z` with an
 * optional prerelease, range normalization for the four shapes the owning
 * documents use, and node-semver's prerelease gate. No runtime dependency:
 * the conformance test compares this evaluator with the repository's `semver`
 * devDependency over the boundary fixture.
 */

/** One parsed semantic version without build metadata. */
export interface Version {
  readonly major: number
  readonly minor: number
  readonly patch: number
  /** Dot-separated prerelease identifiers; empty for a release. */
  readonly prerelease: readonly string[]
}

/** One normalized comparator: `>=`/`>` floor or `<` ceiling. */
export interface Bound {
  readonly operator: '>=' | '>' | '<'
  readonly version: Version
  /**
   * True for a partial bound (`<25`, `<25.0`) and a tilde/caret ceiling: its
   * filled tuple excludes prereleases of that tuple, like semver's `-0` form.
   */
  readonly partial?: boolean
}

/** A normalized `>=a <b` window; the ceiling is always exclusive. */
export interface NormalizedRange {
  readonly floor: Bound
  readonly ceiling: Bound
}

const VERSION_TEXT = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u

/** Numeric identifiers must be canonical (`0`, never `01`). */
function canonicalNumber(text: string): boolean {
  return text === '0' || !text.startsWith('0')
}

/** Parse a semantic version's exact text, rejecting anything else. */
export function parseVersion(text: string): Version | undefined {
  const match = VERSION_TEXT.exec(text)
  if (match === null) return undefined
  for (const numeric of [match[1] ?? '', match[2] ?? '', match[3] ?? '']) {
    if (!canonicalNumber(numeric)) return undefined
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (![major, minor, patch].every(Number.isSafeInteger)) return undefined
  const prerelease = match[4] === undefined ? [] : match[4].split('.')
  for (const identifier of prerelease) {
    if (/^\d+$/u.test(identifier) && !canonicalNumber(identifier)) return undefined
  }
  return { major, minor, patch, prerelease }
}

/** True when the text is one accepted version string. */
export function validVersionText(text: string): boolean {
  return parseVersion(text) !== undefined
}

/** Render a parsed version back to its canonical text. */
export function formatVersion(version: Version): string {
  const base = `${String(version.major)}.${String(version.minor)}.${String(version.patch)}`
  return version.prerelease.length === 0 ? base : `${base}-${version.prerelease.join('.')}`
}

/** Compare prerelease identifier lists by semver precedence. */
function comparePrerelease(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 && right.length === 0) return 0
  if (left.length === 0) return 1
  if (right.length === 0) return -1
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    const aNumeric = /^\d+$/u.test(a)
    const bNumeric = /^\d+$/u.test(b)
    if (aNumeric && bNumeric) {
      const difference = Number(a) - Number(b)
      if (difference !== 0) return difference
    } else if (aNumeric) {
      return -1
    } else if (bNumeric) {
      return 1
    } else if (a !== b) {
      return a < b ? -1 : 1
    }
  }
  return 0
}

/** Standard semver precedence: negative, zero, or positive. */
export function compareVersions(left: Version, right: Version): number {
  if (left.major !== right.major) return left.major - right.major
  if (left.minor !== right.minor) return left.minor - right.minor
  if (left.patch !== right.patch) return left.patch - right.patch
  return comparePrerelease(left.prerelease, right.prerelease)
}

/** True when either version is a prerelease. */
export function isPrerelease(version: Version): boolean {
  return version.prerelease.length > 0
}

/** True when two versions share the `x.y.z` tuple, prerelease aside. */
function sameTuple(left: Version, right: Version): boolean {
  return left.major === right.major && left.minor === right.minor && left.patch === right.patch
}

/** Fill a partial numeric version (`24.18` -> `24.18.0`) when a bound omits parts. */
function partialVersion(text: string): Version | undefined {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/u.exec(text)
  if (match === null) return undefined
  for (const numeric of [match[1] ?? '', match[2] ?? '', match[3] ?? '']) {
    if (numeric !== '' && !canonicalNumber(numeric)) return undefined
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? '0'),
    patch: Number(match[3] ?? '0'),
    prerelease: [],
  }
}

/** Parse one comparator bound, filling omitted numeric parts. */
export function normalizeBound(text: string): Bound | undefined {
  const match = /^(>=|>|<)(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/u.exec(text)
  if (match === null) return undefined
  const operator = match[1] as Bound['operator']
  const textVersion = match[2] ?? ''
  const version = parseVersion(textVersion) ?? partialVersion(textVersion)
  if (version === undefined) return undefined
  const numeric = (textVersion.split('-')[0] ?? '').split('.')
  return { operator, version, ...(numeric.length < 3 ? { partial: true } : {}) }
}

/** The next major after a version's tuple. */
function nextMajor(version: Version): Version {
  return { major: version.major + 1, minor: 0, patch: 0, prerelease: [] }
}

/** The next minor after a version's tuple. */
function nextMinor(version: Version): Version {
  return { major: version.major, minor: version.minor + 1, patch: 0, prerelease: [] }
}

/** The caret ceiling: the leftmost nonzero component's next value, else the patch. */
function caretCeiling(version: Version): Version {
  if (version.major > 0) return nextMajor(version)
  if (version.minor > 0) return { major: 0, minor: version.minor + 1, patch: 0, prerelease: [] }
  return { major: 0, minor: 0, patch: version.patch + 1, prerelease: [] }
}

/**
 * Normalize one range to `>=floor <ceiling`. Accepted forms are the two-bound
 * comparator form and the tilde/caret shorthands; any other syntax is refused.
 */
export function normalizeRange(text: string): NormalizedRange | undefined {
  const trimmed = text.trim()
  const tilde = /^~(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(trimmed)
  if (tilde !== null) {
    const floor = parseVersion(tilde[1] ?? '')
    if (floor === undefined) return undefined
    return {
      floor: { operator: '>=', version: floor },
      ceiling: { operator: '<', version: nextMinor(floor), partial: true },
    }
  }
  const caret = /^\^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(trimmed)
  if (caret !== null) {
    const floor = parseVersion(caret[1] ?? '')
    if (floor === undefined) return undefined
    return {
      floor: { operator: '>=', version: floor },
      ceiling: { operator: '<', version: caretCeiling(floor), partial: true },
    }
  }
  const parts = trimmed.split(/\s+/u)
  if (parts.length !== 2) return undefined
  const first = normalizeBound(parts[0] ?? '')
  const second = normalizeBound(parts[1] ?? '')
  if (first === undefined || second === undefined) return undefined
  if (first.operator !== '>=' || second.operator !== '<') return undefined
  return { floor: first, ceiling: second }
}

/**
 * Test a version against a normalized range with node-semver's prerelease
 * rule: a prerelease candidate satisfies only when a comparator names the same
 * `x.y.z` tuple with a prerelease, unless the row declares the include mode.
 */
export function satisfiesRange(
  version: Version,
  range: NormalizedRange,
  includePrerelease = false,
): boolean {
  if (isPrerelease(version) && !includePrerelease) {
    const named = [range.floor.version, range.ceiling.version].some(
      (bound) => isPrerelease(bound) && sameTuple(bound, version),
    )
    if (!named) return false
  }
  const floor = compareVersions(version, range.floor.version)
  if (range.floor.operator === '>=' ? floor < 0 : floor <= 0) return false
  if (compareVersions(version, range.ceiling.version) >= 0) return false
  // A partial upper bound expands to semver's `<tuple-0`, so it excludes the
  // ceiling tuple's prereleases even in include mode.
  if (
    isPrerelease(version) &&
    range.ceiling.partial === true &&
    sameTuple(version, range.ceiling.version)
  ) {
    return false
  }
  return true
}

/** The running version's position against a declared window. */
export type RangePosition = 'below' | 'inside' | 'outside' | 'at-or-above' | 'invalid'

/** Classify a running version against the declared range text. */
export function rangePosition(
  running: string,
  rangeText: string,
  includePrerelease = false,
): RangePosition {
  const range = normalizeRange(rangeText)
  const version = parseVersion(running)
  if (range === undefined || version === undefined) return 'invalid'
  if (compareVersions(version, range.ceiling.version) >= 0) return 'at-or-above'
  if (compareVersions(version, range.floor.version) < 0) return 'below'
  return satisfiesRange(version, range, includePrerelease) ? 'inside' : 'outside'
}

/** True for a display-safe Git tag: slash and plus allowed, bounded length. */
export function validTagText(text: string): boolean {
  return text.length > 0 && text.length <= 100 && /^[A-Za-z0-9._+/-]+$/u.test(text)
}

/** True only for an `https` URL without credentials or whitespace/control text. */
export function validHttpsUrl(text: string): boolean {
  // URL parsing strips embedded line breaks; reject the original text so a
  // multiline upstream link can never contribute a second draft line.
  if (/\s/u.test(text)) return false
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return false
  }
  try {
    const url = new URL(text)
    return (
      url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === ''
    )
  } catch {
    return false
  }
}

/** The highest version in a list, or undefined for an empty/invalid list. */
export function newestVersion(versions: readonly string[]): Version | undefined {
  let newest: Version | undefined
  for (const text of versions) {
    const version = parseVersion(text)
    if (version === undefined) continue
    if (newest === undefined || compareVersions(version, newest) > 0) newest = version
  }
  return newest
}
