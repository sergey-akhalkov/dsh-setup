/**
 * Manual probe for the quiet review display against the REAL subagent service
 * and the real forwarder. It is deliberately outside `pnpm test`: it needs a
 * live DSH runtime and the official agent-loop testkit, neither of which is a
 * package dependency of this repository.
 *
 * Run (Node 24 type-stripping):
 *   node scripts/review-quiet-probe.ts
 *   node scripts/review-quiet-probe.ts --record .dsh/design/review-quiet-probe.json
 *
 * The probe checks the delivery facts the shipped `REVIEW_DELIVERY_PROBE`
 * records, then prints one JSON outcome:
 *   { version, callerCatalogRows, callerServiceNotices, parentCatalogRows,
 *     parentServiceNotices, idleWake, drainWake, outcome, failures }
 *
 * The real run requires `$DSH_PROBE_HOST` to point at a module exporting
 * `createHost({ repoRoot, pluginDir })`. The host must provide a real Cordis
 * application with the agent-loop testkit and return:
 *
 *   {
 *     version: string,                       // adjacent @deepseek-ai/dsh manifest version
 *     catalog(): readonly string[],          // subagent catalog labels currently present
 *     notices(): number,                     // service-authored settlement notices so far
 *     start(delivery): Promise<{ childId, stopReason }>,  // one external activation
 *     forwardToIdleParent(): Promise<boolean>,            // true when a turn starts
 *     drainDuringPending(): Promise<boolean>,             // true when a turn starts
 *   }
 *
 * The caller start must add no catalog row and no service notice; the parent
 * start must add exactly one `delegation:<rule>` row and one service notice; and
 * the forwarded notice must start a turn on an ordinary idle parent. Any failed
 * control reports no outcome and exits non-zero, because the delivery mechanism
 * must change (task 1.4). Only after the controls pass does the drain result
 * select the mode: a drain wake is the unsafe case (`drainSafe: false`, parent
 * delivery); a clean drain lets the owner record a new version with
 * `drainSafe: true`.
 *
 * In this repository environment the probe cannot run: the agent-loop testkit is
 * not a dependency, the installed @deepseek-ai/dsh-subagent devDependency is
 * 0.2.2-rc.2 while the recorded probe targets 0.2.2-rc.5, and the installed
 * rc.5 host is packed in app.asar with no importable testkit. The script reports
 * those missing pieces and exits 2 instead of claiming a result; the checked-in
 * rc.5 `drainSafe: false` record stays authoritative until a real run passes.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REVIEW_DELIVERY_PROBE } from '../packages/plugin-workflows/src/host/review-notice.ts'
import { judgeProbeFacts } from './lib/review-quiet-probe.ts'

interface ProbeHost {
  readonly version: string
  catalog(): readonly string[]
  notices(): number
  start(delivery: 'caller' | 'parent'): Promise<{ childId: string; stopReason: string }>
  forwardToIdleParent(): Promise<boolean>
  drainDuringPending(): Promise<boolean>
}

interface ProbeHostModule {
  createHost(options: { repoRoot: string; pluginDir: string }): Promise<ProbeHost>
}

interface ProbeReport {
  readonly probe: 'quiet-review-subagent-delivery'
  readonly recorded: { readonly version: string; readonly drainSafe: boolean } | undefined
  readonly ran: boolean
  readonly version?: string
  readonly callerCatalogRows?: readonly string[]
  readonly callerServiceNotices?: number
  readonly parentCatalogRows?: readonly string[]
  readonly parentServiceNotices?: number
  readonly idleWake?: boolean
  readonly drainWake?: boolean
  readonly outcome?: 'quiet' | 'parent'
  readonly failures?: readonly string[]
  readonly installedSubagentVersion?: string
  readonly testkit?: string
  readonly missing: readonly string[]
  readonly note: string
}

const repoRoot = resolve(import.meta.dirname, '..')
const pluginDir = join(repoRoot, 'packages', 'plugin-workflows')
const requireFromPlugin = createRequire(join(pluginDir, 'package.json'))

function packageVersion(specifier: string): string | undefined {
  try {
    const path = requireFromPlugin.resolve(`${specifier}/package.json`)
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

function findTestkit(): string | undefined {
  for (const specifier of ['@deepseek-ai/dsh-agent-loop', '@deepseek-ai/dsh-subagent/testkit']) {
    try {
      return requireFromPlugin.resolve(specifier)
    } catch {
      // Try the next known testkit entry.
    }
  }
  return undefined
}

function recordArg(argv: readonly string[]): string | undefined {
  const index = argv.indexOf('--record')
  return index === -1 ? undefined : argv[index + 1]
}

function emit(report: ProbeReport, recordPath: string | undefined): void {
  const text = `${JSON.stringify(report, null, 2)}\n`
  if (recordPath !== undefined) writeFileSync(recordPath, text, 'utf8')
  process.stdout.write(text)
}

/** The labels the second catalog read added, in order. */
function addedLabels(before: readonly string[], after: readonly string[]): string[] {
  const remaining = [...before]
  const added: string[] = []
  for (const label of after) {
    const index = remaining.indexOf(label)
    if (index === -1) added.push(label)
    else remaining.splice(index, 1)
  }
  return added
}

async function main(): Promise<number> {
  const recordPath = recordArg(process.argv.slice(2))
  const testkit = findTestkit()
  const hostModulePath = process.env.DSH_PROBE_HOST
  const installedSubagentVersion = packageVersion('@deepseek-ai/dsh-subagent')
  const recorded =
    REVIEW_DELIVERY_PROBE === undefined
      ? undefined
      : { version: REVIEW_DELIVERY_PROBE.version, drainSafe: REVIEW_DELIVERY_PROBE.drainSafe }
  const base = {
    probe: 'quiet-review-subagent-delivery' as const,
    recorded,
    installedSubagentVersion,
  }

  if (hostModulePath === undefined || !existsSync(hostModulePath) || testkit === undefined) {
    const missing: string[] = []
    if (hostModulePath === undefined || !existsSync(hostModulePath)) {
      missing.push(
        'a real host factory: set $DSH_PROBE_HOST to a module exporting createHost({ repoRoot, pluginDir }) (see the header contract)',
      )
    }
    if (testkit === undefined) {
      missing.push(
        'the official agent-loop testkit (@deepseek-ai/dsh-agent-loop or an equivalent real-agent host) resolvable from packages/plugin-workflows',
      )
    }
    emit(
      {
        ...base,
        ran: false,
        ...(testkit === undefined ? {} : { testkit }),
        missing,
        note: `The recorded probe (${recorded?.version ?? 'none'}, drainSafe: ${String(recorded?.drainSafe ?? false)}) stays authoritative. Run this script in a DSH checkout whose agent-loop testkit and matching runtime are importable; do not edit REVIEW_DELIVERY_PROBE until a real probe passes.`,
      },
      recordPath,
    )
    return 2
  }

  const hostModule = (await import(pathToFileURL(hostModulePath).href)) as ProbeHostModule
  const host = await hostModule.createHost({ repoRoot, pluginDir })
  const catalogBefore = host.catalog()
  const noticesBefore = host.notices()
  const caller = await host.start('caller')
  const callerCatalogLabels = addedLabels(catalogBefore, host.catalog())
  const callerServiceNotices = host.notices() - noticesBefore
  const parentCatalogBefore = host.catalog()
  const parentNoticesBefore = host.notices()
  const parent = await host.start('parent')
  const parentCatalogLabels = addedLabels(parentCatalogBefore, host.catalog())
  const parentServiceNotices = host.notices() - parentNoticesBefore
  const idleWake = await host.forwardToIdleParent()
  const drainWake = await host.drainDuringPending()
  const facts = {
    callerCatalogLabels,
    callerServiceNotices,
    parentCatalogLabels,
    parentServiceNotices,
    idleWake,
    drainWake,
  }
  const decision = judgeProbeFacts(facts)
  emit(
    {
      ...base,
      ran: true,
      version: host.version,
      callerCatalogRows: callerCatalogLabels,
      callerServiceNotices,
      parentCatalogRows: parentCatalogLabels,
      parentServiceNotices,
      idleWake,
      drainWake,
      ...(decision.ok ? { outcome: decision.outcome } : { failures: decision.failures }),
      testkit,
      missing: [],
      note: decision.ok
        ? `caller activation ${caller.childId} (${caller.stopReason}); parent activation ${parent.childId} (${parent.stopReason}); ${decision.outcome === 'quiet' ? 'the probe passed and quiet may be recorded' : 'a drain wake selects parent delivery'}.`
        : `the delivery controls failed; no outcome is recorded and the delivery mechanism must change (task 1.4): ${decision.failures.join('; ')}.`,
    },
    recordPath,
  )
  return decision.ok ? 0 : 1
}

process.exitCode = await main()
