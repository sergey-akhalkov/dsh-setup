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
 *     rule: string,                          // the review rule the probe activates
 *     expectedResult: string,                // the successful caller's stop reason
 *     catalog(): readonly string[],          // subagent catalog labels currently present
 *     notices(): number,                     // service-authored settlement notices so far
 *     start(delivery): Promise<{ childId, stopReason }>,  // one external activation
 *     forwardToIdleParent(): Promise<{ woke, noticed }>,  // the idle turn and its notice
 *     drainDuringPending(): Promise<boolean>,             // true when a turn starts
 *   }
 *
 * The caller start is checked immediately: no catalog row, no service notice,
 * and a non-empty child id. The parent start must add exactly one
 * `delegation:<rule>` row and one service notice, and the forwarded notice must
 * start a turn on an ordinary idle parent. A failed control stops the probe
 * with no outcome and exits non-zero, because the delivery mechanism must
 * change (task 1.4). Only after all controls pass is the drain observed, and a
 * drain wake is the unsafe case (`drainSafe: false`, parent delivery); a clean
 * drain lets the owner record a new version with `drainSafe: true`.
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
import { type ProbeHost, runProbe } from './lib/review-quiet-probe.ts'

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
  const run = await runProbe(host)
  const failed = run.failures.length > 0
  emit(
    {
      ...base,
      ran: true,
      version: run.version,
      callerCatalogRows: run.callerCatalogLabels,
      callerServiceNotices: run.callerServiceNotices,
      ...(run.parent === undefined
        ? {}
        : {
            parentCatalogRows: run.parentCatalogLabels,
            parentServiceNotices: run.parentServiceNotices,
            idleWake: run.idleWake,
          }),
      ...(run.drainWake === undefined ? {} : { drainWake: run.drainWake }),
      ...(run.outcome === undefined ? {} : { outcome: run.outcome }),
      ...(failed ? { failures: run.failures } : {}),
      testkit,
      missing: [],
      note: failed
        ? `${run.stage === 'caller' ? 'the caller delivery controls failed; the parent start and drain were not observed' : 'the parent or idle-wake controls failed; the drain was not observed'}; no outcome is recorded and the delivery mechanism must change (task 1.4): ${run.failures.join('; ')}.`
        : `caller activation ${run.caller.childId} (${run.caller.stopReason}); parent activation ${run.parent?.childId ?? 'unknown'} (${run.parent?.stopReason ?? 'unknown'}); ${run.outcome === 'quiet' ? 'the probe passed and quiet may be recorded' : 'a drain wake selects parent delivery'}.`,
    },
    recordPath,
  )
  return failed ? 1 : 0
}

process.exitCode = await main()
