import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { alwaysOnFooter } from '../lib/index.js'

/**
 * The always-on contract is paid on every model step of every session, so its
 * size is a hard budget rather than a preference. A token is estimated as one
 * quarter of the UTF-8 byte count, the same metric the documentation uses. The
 * registered section includes the footer, so both are measured.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const contractPath = join(packageDir, 'assets', 'working-principles', 'contract.md')
const contract = readFileSync(contractPath, 'utf8')
// Every value the goal-continuity provider can render; the longest is the budget worst case.
const POLICY_VALUES = ['disabled', 'enabled (reversible)', 'enabled (operational)'] as const
const longestPolicy = POLICY_VALUES.reduce((longest, value) =>
  Buffer.byteLength(value, 'utf8') > Buffer.byteLength(longest, 'utf8') ? value : longest,
)
const renderedContract = contract.replace('{{goal_default_on_pending}}', longestPolicy)
const sectionBytes = Buffer.byteLength(`${renderedContract}${alwaysOnFooter()}`, 'utf8')
const contractBytes = Buffer.byteLength(contract, 'utf8')
const estimatedTokens = sectionBytes / 4

const BUDGET_TOKENS = 1500
const MINIMUM_BYTES = 3200
// Derived from the same two inputs the token check uses, so the caps cannot drift.
const MAXIMUM_BYTES = BUDGET_TOKENS * 4 - Buffer.byteLength(alwaysOnFooter(), 'utf8')

describe('always-on contract budget', () => {
  it('stays inside the documented per-step budget', () => {
    expect(
      estimatedTokens,
      `the registered working-principles section with "${longestPolicy}" is ${sectionBytes} bytes (~${Math.round(estimatedTokens)} estimated tokens), over the ${BUDGET_TOKENS}-token budget`,
    ).toBeLessThanOrEqual(BUDGET_TOKENS)
  })

  it('stays within the reviewed contract size range', () => {
    expect(
      contractBytes,
      `contract.md is ${contractBytes} bytes, outside the ${MINIMUM_BYTES}..${MAXIMUM_BYTES} byte range`,
    ).toBeGreaterThanOrEqual(MINIMUM_BYTES)
    expect(
      contractBytes,
      `contract.md is ${contractBytes} bytes, outside the ${MINIMUM_BYTES}..${MAXIMUM_BYTES} byte range`,
    ).toBeLessThanOrEqual(MAXIMUM_BYTES)
  })

  it('states the quiz rule for a user decision', () => {
    expect(contract).toContain('`ask_user_question` tool')
    expect(contract).toContain('(Recommended)')
    expect(contract).toContain('its plus and its minus')
    expect(contract).toContain('upside is marginal')
  })

  it('names no invocation the Harness does not provide', () => {
    expect(contract).not.toMatch(/`\/[a-z-]+/)
  })

  it('states the goal-round continuation policy in the existing section', () => {
    const section = contract.split('## Recover instead of repeating')[1] ?? ''
    expect(section).toContain('`job_output(wait: true)`')
    expect(section).toContain('three consecutive rounds')
    expect(section).toContain('user-only')
    expect(section).toContain('not a menu')
    expect(section).toContain('permission the runtime grants')
    expect(section).toContain('evidence for every requirement')
    expect(section).toContain('max_goal_rounds')
    expect(section).toContain('independently reviewed')
    expect(section).toContain('continuation')
    expect(section).toContain('grants.json')
  })

  it('states the pending-question policy and forbids a continue question', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/gu,
      ' ',
    )
    expect(section).toContain('`pending`')
    expect(section).toContain('A reversible default is marked `(Recommended)`')
    expect(section).toContain('host confirms that ask')
    expect(section).toContain('late answer supersedes')
    expect(section).toContain('a multi-question ask takes no default')
    expect(section).toContain('Work independently and wait')
    expect(section).toContain('`workspace` under either policy')
    expect(section).toContain('a `granted` reversible fixture only under `reversible`')
    expect(section).toContain(
      'Scope, product, publication, credential, destructive, and physical choices never default: `timeout: -1`',
    )
    expect(section).toContain(
      'Effective `defaultOnPending`/`assumptionPolicy`: {{goal_default_on_pending}}',
    )
    expect(section).toContain('Never ask whether to continue')
  })

  it('states the configuration-over-constants rule', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain('Give a real operational knob')
    expect(section).toContain('a documented configured default, not a constant')
    expect(section).toContain('leave unrelated behavior fixed')
  })

  it('bounds verification cost by commit, handoff, and one launch', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/gu,
      ' ',
    )
    expect(claims).toContain('Check cost: a narrow check per commit')
    expect(claims).toContain('one full gate per handoff that changed code or an asset')
    expect(claims).toContain('launch an expected overrun once and recheck that handle past a timeout')
    expect(claims).toContain('a configured command outranks')
  })

  it('states the user-only blocker, means, and scope rules', () => {
    const scope = contract.split('## Scope belongs to the user')[1]?.split('## Delegate')[0] ?? ''
    expect(scope).toContain('is a means')
    expect(scope).toContain('test-only activation')
    expect(scope).toContain('production behavior change')
    expect(scope).toContain('scope decision')
    expect(contract).toContain('never converted into a permission request')
    expect(contract).toContain('foreign or stale grant')
  })

  it('makes a multi-step task a goal and exempts single-turn requests', () => {
    const normalized = contract.replace(/\s+/gu, ' ')
    expect(normalized).toContain(
      'A multi-step task runs under an active goal created before the first step',
    )
    expect(normalized).toContain('A `continue` checkpoint adopts one')
    expect(normalized).toContain('two written path groups')
    expect(normalized).toContain('a worker start alone is not enough')
    expect(normalized).toContain('Stopped, done, one-line, and single-turn requests adopt nothing')
  })

  it('names the workflow as the review owner while the tools and records remain', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(claims).toContain('The workflow owns the review close')
    expect(claims).toContain('tools and records remain')
  })

  it('carries the lane plan, bottleneck, remedy, and next action in a checkpoint', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(contract).toContain('`work_checkpoint`')
    expect(section).toContain(
      'the lane plan, `verified`, `bottleneck`, its owner, blocking lanes, remedy, `next`',
    )
    expect(section).toContain('Execute the remedy before the close; the workflow checks it')
    expect(section).toContain(
      'Every independent runnable non-lead lane starts its tagged worker before the close',
    )
    expect(section).toContain('integration in the main agent')
    expect(contract).not.toContain('serialReason')
    expect(contract).not.toContain('speedup')
  })

  it('requires a route change for a bottleneck surviving a second checkpoint', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain('bottleneck surviving a second checkpoint needs a route change')
    expect(section).toContain('new owner, changed blocking lane, or user decision')
    expect(section).toContain('not a wait')
  })

  it('names independent lanes with owners and scopes and refreshes the plan', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain('One agent is the default')
    expect(delegation).toContain('A multi-file or multi-step task')
    expect(delegation).toContain('independent lanes, owners, and scopes')
    expect(delegation).toContain('in the plan before the first edit')
    expect(delegation).toContain('refreshes them at each checkpoint')
    expect(delegation).toContain('one tagged worker per other independent lane')
    expect(delegation).toContain('verify in a fresh context')
  })

  it('expresses serial work as a shared resource tail, never a single owner or prose reason', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain('at most one runnable lane')
    expect(delegation).toContain('`lane-tag: <change>#<n>`')
    expect(delegation).toContain('`checkpoint-lane: <checkpointId>/<laneId>`')
    expect(delegation).toContain('in its name or description')
    expect(delegation).toContain('final heading carries `serial` and a `resource:`')
    expect(delegation).toContain('never an owner')
    expect(delegation).toContain('A `mode: write` lane')
    expect(delegation).toContain('default including a new file')
    expect(delegation).toContain('gets a sibling outside the lead tree')
    expect(delegation).toContain('a `mode: read` lane may share the lead root')
  })

  it('exempts a one-line fix from the plan and worker rule', () => {
    expect(contract).toContain('one-line fix needs no plan or worker')
    expect(contract).toContain('one-line, and single-turn requests adopt nothing')
  })

  it('checks in at the configured step interval with a bottleneck and its remedy', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain(
      'A substantial pause and each configured step interval end with the workflow checkpoint',
    )
    expect(section).toContain('`bottleneck`')
    expect(section).toContain('blocking lanes, remedy')
  })
})
