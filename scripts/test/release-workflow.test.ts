import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface Step {
  uses?: string
  with?: Record<string, unknown>
  run?: string
  env?: Record<string, string>
}

interface Job {
  needs?: string | string[]
  permissions?: Record<string, string>
  steps?: Step[]
}

const root = join(import.meta.dirname, '..', '..')
const document = parse(readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8')) as {
  jobs?: Record<string, Job>
  permissions?: Record<string, string>
}

describe('release workflow closeout', () => {
  it('reaches the Release step only after the gate and the publication', () => {
    const jobs = document.jobs ?? {}
    // The Release must never exist for a tag whose validation or deployment failed.
    expect(jobs.release?.needs).toBe('publish')
    expect(jobs.publish?.needs).toBe('validate')
    // Only the release job gets a write scope; the workflow default stays read-only.
    expect(jobs.release?.permissions).toEqual({ contents: 'write' })
    expect(document.permissions?.contents).toBe('read')
  })

  it('leaves an existing Release and its notes unchanged', () => {
    const step = document.jobs?.release?.steps?.find((entry) => entry.run !== undefined)
    const lines = (step?.run ?? '').split('\n').map((line) => line.trim())
    // The guard must be the positive check: an inverted `if ! gh release view` would create
    // a second Release for an existing tag and skip a missing one.
    const guard = lines.indexOf('if gh release view "$TAG" > /dev/null 2>&1; then')
    const branch = lines.findIndex((line) => line.startsWith('elif'))
    expect(guard).toBeGreaterThanOrEqual(0)
    expect(branch).toBeGreaterThan(guard)
    expect(lines.slice(guard, branch).some((line) => line.includes('leaving it unchanged'))).toBe(
      true,
    )
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the value is GitHub's expression syntax, not a template.
    expect(step?.env?.GH_REPO).toBe('${{ github.repository }}')
  })

  it('appends the tracked migration note after the generated notes in the v2.0.0 Release body', () => {
    // The note lives in the tagged commit, so the release job must check it out before `gh`
    // reads it. GitHub prepends a supplied body, so the job creates the Release with the
    // generated notes first and then edits the body to generated-notes followed by the note.
    const checkout = document.jobs?.release?.steps?.find(
      (entry) => entry.uses === 'actions/checkout@v4',
    )
    expect(checkout).toBeDefined()
    const step = document.jobs?.release?.steps?.find((entry) => entry.run !== undefined)
    const lines = (step?.run ?? '').split('\n').map((line) => line.trim())
    const guard = lines.indexOf('if gh release view "$TAG" > /dev/null 2>&1; then')
    const branch = lines.indexOf('elif [ "$TAG" = "v2.0.0" ]; then')
    const create = lines.indexOf('gh release create "$TAG" --generate-notes --verify-tag')
    const view = lines.findIndex((line) =>
      line.startsWith('gh release view "$TAG" --json body --jq .body >'),
    )
    const combine = lines.findIndex((line) =>
      line.startsWith('cat "$RUNNER_TEMP/generated-notes.md" docs/release-notes/v2.0.0.md'),
    )
    const edit = lines.findIndex((line) => line.startsWith('gh release edit "$TAG" --notes-file'))
    expect(branch).toBeGreaterThan(guard)
    expect(create).toBeGreaterThan(branch)
    expect(view).toBeGreaterThan(create)
    // The generated notes are the first input of the combined body, so they open the Release.
    expect(combine).toBeGreaterThan(view)
    expect(edit).toBeGreaterThan(combine)
    const note = readFileSync(join(root, 'docs', 'release-notes', 'v2.0.0.md'), 'utf8')
    expect(note).toContain('# dsh-studio 2.0.0')
    expect(note).toContain('@dsh-setup/setup')
  })

  it('creates a later tag Release with generated notes only', () => {
    const step = document.jobs?.release?.steps?.find((entry) => entry.run !== undefined)
    const lines = (step?.run ?? '').split('\n').map((line) => line.trim())
    const branch = lines.indexOf('elif [ "$TAG" = "v2.0.0" ]; then')
    const otherwise = lines.indexOf('else', branch)
    const create = lines.findIndex(
      (line, index) =>
        index > otherwise && line === 'gh release create "$TAG" --generate-notes --verify-tag',
    )
    expect(otherwise).toBeGreaterThan(branch)
    expect(create).toBeGreaterThan(otherwise)
    expect(lines[create]).toBe('gh release create "$TAG" --generate-notes --verify-tag')
  })

  it('runs the closeout after the index publication and the GitHub Release only', () => {
    const jobs = document.jobs ?? {}
    const closeout = jobs['close-issues']
    // The `release` job belongs to add-releases-and-discover-screenshot; without it a
    // closeout comment would name a Release URL that does not exist.
    expect(jobs.release?.needs).toBe('publish')
    expect(closeout?.needs).toEqual(['publish', 'release'])
    expect(closeout?.permissions).toEqual({ contents: 'read', issues: 'write' })
    const checkout = closeout?.steps?.find((step) => step.uses === 'actions/checkout@v4')
    expect(checkout?.with?.['fetch-depth']).toBe(0)
    const step = closeout?.steps?.find((entry) => entry.run?.includes('scripts/close-issues.ts'))
    expect(step?.run).toContain('--apply --version "$GITHUB_REF_NAME"')
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the value is GitHub's expression syntax, not a template.
    expect(step?.env?.GH_TOKEN).toBe('${{ github.token }}')
  })
})
