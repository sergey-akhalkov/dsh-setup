# Adding a plugin package

Every plugin lives in `packages/plugin-<name>` and is an ordinary DeepSeek Harness plugin package
that also declares a bundle patch, so it can be installed on its own or aggregated by the setup
bundle.

## Package layout

```
packages/plugin-<name>/
├─ package.json          # identity, dsh.bundle, dsh.client, engines.dsh, exports, peers
├─ cordis.fragment.yml   # the row ids this package mounts (source of truth)
├─ cordis.patch.yml      # GENERATED bundle patch; do not edit
├─ src/
│  ├─ host/index.ts      # Host plugin module (export name + apply)
│  └─ client/index.tsx   # optional Client half, compiled into lib/client.js
├─ test/                 # unit tests (Vitest)
├─ locale/en.json        # display metadata used by Plugins and the market
├─ icon.svg              # package icon referenced from package.json
├─ lib/                  # GENERATED host output and client bundle; committed
└─ tsconfig.json         # composite project for Host compilation
```

Generated files are committed because the package is installed from git and must not need an
install-time build. CI rebuilds and rejects a commit whose generated files do not match.

A configuration-only MCP adapter omits `src/`, `lib/`, `test/`, and `tsconfig.json`; see
[Configuration-only MCP adapter](#configuration-only-mcp-adapter).

## package.json contract

- `engines.dsh` must equal the range in `dsh.json`; the manifest validator rejects a mismatch.
- `dsh.bundle.patch` points at the generated bundle patch.
- `dsh.client` is present only for packages with a Client half:
  - `platform: "web"`,
  - `inject` lists Client packages whose slots or services the plugin uses,
  - `external` lists non-baseline runtime imports that must not be bundled.
- `exports["./client"]` must exist whenever `dsh.client` exists.
- `peerDependencies` pin the shared DSH packages (`@deepseek-ai/cordis`); the same versions appear
  in `devDependencies` for type checking.
- `files` must include `lib/`, both YAML files, `locale/`, and the icon. A package may also list exact
  asset paths (for example a vendored upstream prompt); the setup generator vendors those files the
  same way.
- No `prepare`, `preinstall`, `install`, or `postinstall` scripts: git installs cannot run them.
- A plugin may declare an exact-pinned third-party runtime dependency. The generator hoists it into
  the setup manifest and does not vendor it; the profile installation fetches that exact version.
  See [`packages/plugin-hindsight`](../packages/plugin-hindsight) and
  [Hindsight](hindsight.md).

## Composition fragment

The fragment names the row ids the package mounts. A row mounts the package itself, or names the
approved Harness-provided adapter package, currently only `@deepseek-ai/dsh-mcp-client`. One fragment
may do both: an adapter bundle can also mount its own Host module. Generation rejects any other
foreign name, so a fragment cannot mount arbitrary package code.

```yaml
rows:
  - id: dsh-studio-<name>
```

An adapter row names the approved package instead of the owning one:

```yaml
rows:
  - id: dsh-studio-<name>
    name: "@deepseek-ai/dsh-mcp-client"
```

Rules:

- Row ids start with `dsh-studio-` and are globally unique across the repository.
- Unknown fragment or row fields are errors, not warnings.
- Optional `name` is allowed only with the approved adapter target; omit it for a row that mounts
  the package itself.
- Optional `config` on a row maps to the Loader row configuration.
- Optional `disabled: true` ships the row mounted but inactive; a profile patch enables it with
  `disabled: false`. The Telegram bridge row ships disabled from the setup's owner defaults; the
  field remains for standalone bundles that must stay installable without paying a per-step cost.

`pnpm gen` writes both this package's `cordis.patch.yml` and the aggregated
`packages/setup/cordis.patch.yml` from every fragment. Run it after changing a fragment.

## Source conventions

Host half: export the plugin `name` and an `apply(ctx)` function. Keep the plugin object free of
side effects at module scope.

Client half: export `inject` (services it needs) and `apply(ctx)`; register into an existing slot
through `ctx.slots.inject(...)` and `ctx.slots.register(...)`. The Client build emits the
`window.__ModuleLoader__.load({ id, factory })` format the Harness expects. React and its runtime
come from the browser module table and are never bundled.

Verify the slot name and props against the running Harness (`cordis_inspect_query` with the Client
`Slots` provider) before relying on them, and route visible text through the Client locale service.

## MCP adapter and guidance bundles

A bundle that owns an external MCP server mounts the Harness-provided
`@deepseek-ai/dsh-mcp-client` row, so the loader never imports the package for that row. In its
smallest form the package contains `package.json`, `cordis.fragment.yml`, `locale/en.json`, and
`icon.svg` and nothing else handwritten: the manifest omits `main`, `types`, `dsh.client`, and the
`./client` export, lists only those four files plus the generated patch in `files`, and keeps the
usual `engines.dsh` and `dsh.bundle.patch`. The generated `cordis.patch.yml` is the only build
artifact.

The adapter capability remains available, but the setup no longer uses it: a bundle may ship a Host
module that contributes guidance while the server itself is configured elsewhere. That is the shape
of [`packages/plugin-serena`](../packages/plugin-serena) and
[`packages/plugin-nuphus-mcp`](../packages/plugin-nuphus-mcp): one guidance row mounting their own
module, the `serena-discipline` / `nuphus-discipline` skill (and, for Serena, the always-on trigger),
and no adapter row. The setup's `dsh-studio-mcp-lazy` row carries the servers; a standalone user adds
a lazy entry or a static adapter row. A bundle that owns its server may still combine the two row
shapes: the adapter row mounts the approved package and the guidance row mounts its own module, and
the rows stay independent.

The adapter's configuration is static and machine-independent: it names the executable and arguments,
not a project path. Project activation happens at runtime, and the shared MCP client instance serves
the whole profile, so switching the active project in one session changes it for the others. An
adapter that needs an external runtime documents it in its locale description and
[docs/install.md](install.md) instead of installing or vendoring it; the package must ship no
install-time script, and its configuration must keep the Harness bootable when the runtime is
unavailable.

To change the configuration or turn an adapter row off, override its row in the profile's own
`cordis.patch.yml`; a patch replaces the whole `config` object, so restate every field the row needs.
Disabling it takes only the row id:

```yaml
- id: dsh-studio-my-adapter
  disabled: true
```

Do not install the setup bundle and an individual plugin bundle for the same plugin at once: the same
row id would mount twice.

A server that should stay dormant until the model needs it has its own bundle instead of a static
adapter row: [`packages/plugin-mcp-lazy`](../packages/plugin-mcp-lazy) mounts no per-server tools and
reaches configured stdio servers through `mcp_tools` and `mcp_call`, so the model-facing tool set
never grows with the server count. See [lazy-mcp.md](lazy-mcp.md).

## Host-only behavior bundle

A Host-only bundle that changes runtime behavior rather than adding skills or UI needs the standard
package shape (`package.json`, a fragment row, `src/host/index.ts`, tests, locale, icon). Its `apply`
registers lifecycle listeners and keeps module scope free of side effects; it ships no Client half and
no prompt section. [`packages/plugin-loop-guard`](../packages/plugin-loop-guard) is the reference: it
observes `llm/stream` and `session/event`, delivers recovery through agent steering and cancellation,
and carries its documented defaults in the fragment row. Its behavior is documented in
[loop-guard.md](loop-guard.md).

## Telegram bridge

[`packages/plugin-telegram`](../packages/plugin-telegram) is a Host-only external-transport bundle:
one private Telegram forum group with a topic per root session. It mirrors streamed assistant
messages and error notices, echoes each direct GUI prompt once as a quoted `You:` message with an
at-most-once durable watermark, carries actionable question and approval messages, admits remote
prompts and `/stop`, and starts a root session from `/new <idea>` in the General topic — recording
the Host's returned session id, verifying durable admission before the confirmation, and stopping
with one General recovery notice on an ambiguous create. It long-polls the Bot API over HTTPS and
opens no inbound listener. Its `apply` registers the session observer, the `session/event`,
`agent/error`, and `workspace/session-archived` listeners, and both answerer waterfalls with
`{ prepend: true }`; no Client half or prompt section ships. The setup bundle mounts
`dsh-studio-telegram` with `disabled: true`, and a profile patch enables it with the machine-local
token, owner id, group id, and `instanceId`. One instance is one bot and one private group: never
share a token between machines, and two distinct bots in one group fail the owner-and-bot-only
audience check. A pre-instance state file is adopted only when its stored bot, owner, and group ids
are all present and match; otherwise delivery stays suspended until `/start`; changing the instance
id or group id also requires `/start`, changing the token or owner resets routing, and the token or
state file is never copied between machines. The served group must contain only the owner and the
bot, and the owner binds it with `/start`. The full security model, setup, limits, shared-token
`409` backoff, migration, and the pending live transport spike are in [telegram.md](telegram.md).

| Bundle                                                       | Row                   | Setup default | Guide                      |
| ------------------------------------------------------------ | --------------------- | ------------- | -------------------------- |
| [`@dsh-studio/plugin-telegram`](../packages/plugin-telegram) | `dsh-studio-telegram` | disabled      | [telegram.md](telegram.md) |

| Key              | Default  | Meaning                                                                                                                   |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `enabled`        | omitted  | Optional mirror switch; omit it. The setup ships the row `disabled: true`, and an explicit `false` keeps the bridge inert |
| `token`          | —        | Bot token from @BotFather; never committed or logged                                                                      |
| `ownerId`        | —        | Numeric Telegram user id of the only human member                                                                         |
| `chatId`         | —        | Numeric private forum group id (negative)                                                                                 |
| `instanceId`     | —        | Machine-local instance name; one bot and group per instance                                                               |
| `pollTimeoutSec` | `30`     | `getUpdates` long-poll timeout, capped at 60                                                                              |
| `debounceMs`     | `400`    | Reserved; currently unused — typed text is admitted immediately                                                           |
| `maxTextChars`   | `3500`   | Per-part assistant-message/completion budget; longer text is split, capped at 4096                                        |
| `approvalWaitMs` | `120000` | Bounded approval wait before the fail-closed outcome                                                                      |
| `questionTtlMs`  | `900000` | How long an actionable question message stays answerable                                                                  |

## Answer pages

[`packages/plugin-answer-page`](../packages/plugin-answer-page) ships two prompt contributions: one
model-invoked skill from a pinned upstream release, with its vendored skill directory as the resource
base so the skill's own `scripts/am.mjs` resolves, and one short always-on system-prompt section
(`dsh-studio:answer-page`, order 140) that triggers a page for a diagram-shaped reply. The section is
bounded by a 150 estimated-token budget; the registered text measures 592 bytes (148 estimated
tokens), checked by the package budget test. `alwaysOn: false` keeps the skill and drops only the
section. It ships no tool and no Client half. The upstream renderer, prompt, references, and licenses
are vendored byte-identically under `assets/answer-me-with-html/` and pinned by
`answer-page.lock.json`. Because the vendored prompt carries one upstream example Windows path,
`scripts/lib/scan.ts` exempts exactly the lock-listed files from the machine-path check while secret
scanning still runs. Usage, policy, and attribution are in [answer-pages.md](answer-pages.md).

## Refactoring method

[`packages/plugin-refactoring`](../packages/plugin-refactoring) is the on-demand-method shape: one
Host module registers the `refactoring` skill (bundled rank 600, model- and user-invocable) with
`assets/refactoring/` as the resource base, and the method body loads only when the skill is invoked.
It ships no always-on section, no tool, no Client half, and no configuration, so disabling the
`dsh-studio-refactoring` row removes it from the catalog and costs nothing per step.

The method is a cycle, not a single change: a read-only `audit-*` change records the project brief,
the baseline evidence, and a nine-factor ROI register; the user approves one path (gate 1); the
`refactor-*` change proves a green baseline, behavior oracles, a mutation proof, and a performance or
data baseline before the first production edit (gate 2); small green steps restructure the code; and
the change closes with an enforcement ratchet. A behavior change discovered mid-refactor is split into
its own red-test-first change, and a refactor change declares `skip_specs: true` unless a contract or
an enforceable rule actually changes — the spec-less support comes from the
[`plugin-exploratory-testing`](../packages/plugin-exploratory-testing) platform work, so this bundle
adds no platform edit and no fake delta. Evidence is the host project's own git, compiler, test, lint,
and dependency tools; Serena is optional for symbol-level work, and no tool is installed without
approval. Acceptance evidence: [refactoring-method-acceptance.md](refactoring-method-acceptance.md).

## Issue triage

[`packages/plugin-issue-triage`](../packages/plugin-issue-triage) reuses the on-demand-method shape:
one Host module registers the `issue-triage` skill (bundled rank 600, model- and user-invocable) with
`assets/issue-triage/` as the resource base, and the method body loads only when the skill is
invoked. It ships no always-on section, no tool, no Client half, and no configuration, so disabling
the `dsh-studio-issue-triage` row removes it from the catalog and costs nothing per step.

One run turns the open GitHub issues into one verdict each — `tracked`, `shipped`, `fixed`,
`duplicate`, `invalid`, `needs-info`, `deferred`, or `needs-change` — and every verdict carries the
command or the canonical issue number that proves it. Only duplicates and already-fixed issues close,
each with a comment; an `invalid` verdict waits for the owner's recorded answer. The valid
`needs-change` issues are clustered by the paths they touch and capped at three change drafts per
run, written under `.dsh/workflows/drafts/`; promotion invokes `openspec new change <name>` through
the Harness shell, so the normal intake decides the spec before implementation. The lead makes every
GitHub write, marked `<!-- dsh-studio:change=<name> -->` and skipped on a rerun (a legacy
`<!-- dsh-setup:change=<name> -->` comment counts as the same marker); a subagent writes
only its own draft directory. The run needs an authenticated `gh` and the `openspec` CLI, and stops
with one line naming the remedy when either is missing. Acceptance evidence:
[issue-triage-acceptance.md](issue-triage-acceptance.md).

## Goal continuity

[`packages/plugin-goal-continuity`](../packages/plugin-goal-continuity) is the Host-only supervisor
for a root-agent goal. It adopts a goal for an eligible substantial turn that has none, reconciles an
active but disarmed goal after recoverable harness stops, re-arms an idle goal from a watchdog,
prevents the goal driver's pause and hands a loop-guard reset to the guard's own follow-up, extends a
reached round cap under a bounded budget, and records a visible `continuity-stopped` block on real
stops. It carries the authenticated decision outcomes and the work checkpoint with it. Notices are
non-waking (`agent.inject`); the supervisor forks nothing and calls the model only for one bounded
compaction recovery and the question/block reviewer. It starts no turn except the one wall-question
follow-up at the changed-route retry bound: that `agent.followup` wakes the driver to ask the required
question, the documented exception to the otherwise non-waking notices.

Automatic continuation is a decision, not a reflex. A user Stop writes a durable marker that only a
later direct message clears, and the supervisor otherwise reads the session's latest successful
`work_checkpoint` plan before it resumes:

- adoption is eligibility first: no current goal, no user abort, no `done` checkpoint, no marker or
  withholding, and either a `continue` checkpoint or the substantial threshold (the configured call
  count, writes under two path groups, and an open todo); a worker start alone never qualifies, and a
  one-line or done turn adopts nothing;
- a fresh plan (recorded in the settled turn or the one before it, and after the most recent direct
  user message) that declares `outcome: done`, or names a `user_decision` bottleneck with no
  authenticated `answered` or eligible `assumed` decision, stops the run: an armed goal is
  **disarmed** so the driver admits no further round, a disarmed one is not resumed, and one bounded
  notice names the plan. The goal phase never changes, so a message or `/goal resume` continues;
- a timed `ask_user_question` that returns `pending` on a single-question, goal-scoped,
  agent-initiated ask is settled by a host-recorded assumption when the effective
  `assumptionPolicy` admits the review's `resource`: `workspace` under either policy, `granted` only
  under `reversible` with the unchanged covering grant. The record is
  `.dsh/goal-continuity/<hashed-session>/assumptions/<safe-ask-id>.json`, where `<safe-ask-id>` is the
  filesystem-safe form of the ask call id (unsupported characters become `_`, truncated to 80
  characters); the host confirmation notice prints the exact relative path; only the in-process
  confirmation releases the next round, so the file alone never does. The next checkpoint merges it
  as an `assumed` decision with the goal epoch. An ask with no admissible default writes the
  `pending-decision` withholding and holds only the next round; the current turn continues its
  independent lane and closes withheld with the visible UNCHECKED notice. When the pending ask is the
  final tool result, the `retro` close is skipped for that turn (no checkpoint request or refusal) and
  the next round is still withheld. The same decision is denied
  at dispatch while its reservation or outcome is current, including across goal rounds and a
  restart; after a restart the restored agent-initiated ask is re-reviewed once, charged to the
  review bound, and an armed goal is disarmed until that review succeeds. A restored direct-user ask
  consumes no review and stays withheld for the user's answer;
- two consecutive no-effect goal rounds — no write, no worker start, no checkpoint — stop the run;
  an effective round or a direct user message resets the count;
- a loop-guard reset stops the run: the goal stays active and disarmed, one notice names the guard
  follow-up, and the follow-up's resumable settlement releases the suppression and lets the ordinary
  rules resume. A below-threshold follow-up with no checkpoint records one visible stop;
- a `loop-guard` final stop, an unrecognized hook cancellation, `max-tokens`, an agent error, or an
  exhausted transport claims one compaction recovery; when compaction is unavailable or the resume
  fails the supervisor retries with a changed-route directive up to `recovery.maxContinuityStops`
  (0-10, default 3; 0 blocks as before). The count is keyed by goal id and reset by an effective
  round; at the bound the supervisor steers one wall question with 2-4 options and a recommended
  reversible default. A done plan, an outstanding decision without an authenticated outcome, a user
  Stop, a spent budget or round cap, and `recovery.enabled: false` are never retried and follow their
  own block, withholding, or marker;
- a user-aborted goal round is the exception: it already ends through the driver's durable pause, so
  the supervisor never disarms it.

The durable local state sits under `.dsh/goal-continuity/state/<hashed-session>/`: the versioned
`known-clear` record, the user-stop marker, the per-reason withholding, the consumed resume and
extension counters, the recovery claim, and the bounded `status.json` lines. The
`.dsh/goal-continuity/<hashed-session>/assumptions/<safe-ask-id>.json` records the host writes for
confirmed defaults sit beside that `state/` directory, not inside it. A restored session
with missing state withholds rather than resuming. `resumeAfterRestart` is `false`, `true`, or
`unattended` (the shipped default); origin does not affect it.

`resumeAfterUserStop: never` (the shipped default) applies the first rule to a Stop on any turn;
`non-goal` stays an opt-in that submits the same Stop to the evidence rules.

The same row makes one bounded, read-only review call and delivers the work-checkpoint capability:

- a **user-decision review** gates both a proposed `blocked` update and an `ask_user_question` call
  through a `tools/pre-execute` decision, using the shared `goal-reviewer` preset: a `blocker`
  verdict allows the call, and a `not-blocker` verdict denies it with the reviewer's next action, so
  an unjustified question never holds the turn open. It reviews any agent-initiated turn of an active
  goal, not only a goal round; a direct-user turn, a subagent call, and an ask before the first
  adoption are not reviewed. An allowed operational question carries the reviewer's `classification`
  (the declared default and its `resource`, `workspace` or `granted`), persisted under
  `.dsh/goal-continuity/block-review/<goal-id>/questions/<safe-ask-id>.json` for the checkpoint
  tool's write-time authentication; the block and the question share the digest-bound record (which
  keeps the `block` or `question` subject), the per-goal review bound, and the error, unavailable,
  and exhausted policies. A question review that allowed the question unverified never authorizes an
  assumption;
- a **work checkpoint** requires one structured `work_checkpoint` decision at a substantial root
  turn close: it steers a bounded request naming the turn's tool calls, written paths, last shell
  result, failed tool, and worker starts, refuses the close until a successful checkpoint exists for
  the turn (at most `maxBlocks` refusals, then a visible UNCHECKED notice), and, when the decision
  declares parallel remaining work, requires a tagged worker start. The request is non-waking, and the
  record stays local under `.dsh/work-checkpoints/`. A checkpoint may carry authenticated `decisions`
  (`answered` or `assumed`); the tool merges an in-process trusted assumption the model omitted,
  requires the same trust for a model-supplied `assumed` entry, and records the goal epoch with an
  assumed decision. A `user_decision` remedy needs one of them, never a dispatched or pending
  question alone; a `resource: granted` entry under `operational` is rejected at write time, so the
  close never sees it.

How long a question may hold the turn is a preset setting, not the review's: the setup's
`dsh-studio-question-timeout` row derives the timed `ask_user_question` of every preset, its watched
settings file is the supported knob, and the policy for a pending result is in
[autonomy.md](autonomy.md).

The row ships enabled with `resumeAfterRestart: unattended`, `resumeAfterUserStop: never`,
`autoGoal: substantial`, `autoGoalMinToolCalls: 20`, `watchdogSeconds: 30`,
`watchdogGraceSeconds: 60`, `defaultOnPending: true`, `assumptionPolicy: reversible` in the setup
bundle (the standalone plugin default is `operational`), `recovery.enabled: true`,
`recovery.maxContinuityStops: 3`, `maxSessionResumes: 20`, `roundExtension: 1000`,
`maxRoundExtensions: 2`, `hardMaxGoalRounds: 5000`, `blockReview.enabled: true`,
`blockReview.reviewQuestions: true`, and `checkpoint.enabled: true`. The
checkpoint defaults to `minToolCalls: 4`, `requireWrite: true`, `maxBlocks: 3`, `enforceParallel:
true`, `stepInterval: 40`, `maxMessageChars: 1200`, and `periodic: false`. The setup ships
`checkpoint.automation: false` with `checkpoint.periodic: true`: the `retro` definition owns the
close, and the plugin keeps the bounded mid-turn request. Set `resumeAfterRestart: false` to keep a
restored goal disarmed, `autoGoal: off` to supervise only user-created goals, `defaultOnPending:
false` to forbid assumptions, `assumptionPolicy: operational` to admit only workspace defaults,
`recovery.maxContinuityStops` to `0` for the immediate block instead of the shipped changed-route
ladder, or `recovery.enabled: false` to block terminal stops instead
of compacting. Set `blockReview.reviewQuestions: false` to review
only blocks and leave questions unexamined, set `checkpoint.periodic: false` to silence only the
mid-turn request, set `checkpoint.enabled: false` to keep continuity and the review while disabling
only the checkpoint, or set `enabled: false`/disable the row to restore stock DSH goal behavior with
no adoption, watchdog, recovery, disarm, resume, extension, block, suppression, notice, question
review, or checkpoint.

The checkpoint was added by the `replace-rare-triggers-with-work-checkpoints` change, which removed
the earlier goal-round speed review; a leftover `speedReview` object in a profile is accepted, warns
once, and runs nothing. The row `dsh-studio-goal-continuity` and the accepted requirements in the
`goal-continuity` and `work-checkpoints` specs describe the behavior. The shipped observability map
attributes the checkpoint request through the `goal-continuity` source kind and the tool call through
a `tool: work_checkpoint` match.

## Session notifications

[`packages/plugin-notifications`](../packages/plugin-notifications) is a client-only bundle mounted as
row `dsh-studio-notifications`; it adds no Host service, no network call, and no stored session text.
It reads the client `uiSession` status that already drives the sidebar state dot (the `sessions.list`
catalog is the fallback for a finished turn) and delivers on both the Web GUI and the Desktop app.

**Two triggers.** A root session that goes from running to not running signals after a 2 s debounce.
Every observed restart cancels the pending signal and the next stop gets a new full window, so a turn
continued inside the window stays quiet; a goal resumed only after the 60 s `goal-continuity` watchdog
can signal again, which bounds the finished guarantee. A pending approval, question, or plan review
signals immediately, keyed by the session and the interaction key; replacing one interaction with
another keeps one actionable notice, and answering it in another tab or client closes the notice and
its title contribution without a new signal. Only catalog roots signal: a session with a parent or a
subagent origin is ignored, while a seeded fork carries no lineage and is therefore treated as a
root.

**Four channels with one job each.** An in-app notice in the frame-wide overlay, a synthesized
two-tone sound, a system notification, and an `(n)` page-title counter. A focused client that shows
the affected session's conversation stays silent. A focused client showing another session or another
panel (Settings, for example) uses the in-app notice and the sound, never the system notification. An
unfocused or hidden window (`document.visibilityState === 'hidden'` counts as hidden) uses exactly
one system notification and no in-app notice; when the browser permission is unset or denied, the
system switch is off, or the interface is missing, the in-app notice takes that path instead. One
path per signal, never both. The sound plays only when enabled, unlocked, and either the system
channel did not deliver or the turn ran longer than 15 s (a turn already running when the page loaded
counts as long). With no visible notice and no sound delivery the title trace alone carries the
signal. Waiting notices are sticky and survive viewing until the interaction is answered or gone;
finished notices expire, while the title trace remains until the session is viewed. Escape dismisses
a finished notice and is ignored on a waiting one. A waiting notification requests persistence where
the platform supports it; dismissing it clears neither the pending state nor the title trace, and
answering the interaction closes its tagged notification.

**Session title and fixed event body.** The system notification uses the session title as its title
— the same title the window already shows — and one fixed event line as its body: approval, question,
plan review, or turn finished. A summary uses only an integer count. The body never adds message
text, tool output, a path, or a credential; a generated title can repeat prompt content, the same
exposure as the window title. The session id travels in the activation handler, not in the visible
payload. A click calls `window.focus()`; for a single-session signal it then opens that session when
the client's `uiWorkspace.openSession` service is available, and fronts only the window otherwise. A
summary click only fronts the window and opens nothing. Showing a replacement for the same tag closes
the previous notification, so a duplicated signal yields one notification. On the Desktop, a window
hidden in the tray is restored by the tray, not by the page, so activation changes what the window
shows when it returns.

**Coalescing and rechecks.** Finished signals inside 5 s coalesce into one summary; waiting signals
never coalesce. One sound plays per 5 s rate-limit window when at least one member qualifies, and a
mixed burst shows one finished summary plus separate waiting notices. A session observed as viewed is
removed from a queued burst immediately, and before any coalesced burst is emitted the master switch
and the visible conversation are rechecked, sessions now viewed are dropped, the count is recomputed,
and an empty batch delivers nothing.

**Preferences.** Settings → General gets one row with the master, sound, and system switches, plus
one control that requests the browser permission while it is unset and the denied reason when it is
blocked. Turning the system switch off leaves a signal that fires while the window is away to the
in-app notice. All three default on and persist in the page under `dsh-setup-notifications`; a malformed
value resets, and a blocked or missing page store falls back to the three in-memory defaults so
delivery and changes keep working for the current page. The sound stays silent until the first click
or key press unlocks the audio context.

**Limits.** Clients of one origin are not coordinated: each open tab decides and delivers
independently, so two tabs may notify for the same event; keep one client open. A closed page
delivers nothing, and remote or phone delivery belongs to the [Telegram bridge](telegram.md). The row
is enabled by default and needs no configuration; disabling it is the rollback.

## Observability view

[`packages/plugin-observability`](../packages/plugin-observability) adds an **Observability** tab
beside Chat and Trajectory. It answers two kinds of question from the session event logs DSH already
writes: whether a rule fired and a plugin still works, and whether the **work itself** improved quality,
token cost, speed, or autonomy. It adds no telemetry pipeline, no second log, and no file of its own.
The Host reads through `ctx.sessionQuery`, aggregates in memory, and serves
`GET /plugins/dsh-studio-observability/report?range=<range>&session=<id>` to the Client. A bounded
in-memory cache keyed by session id plus event count and newest event time makes a repeated request
cheap, including the baseline read; a 10-second report cache per range answers a repeated view switch
without recomputing, and the Client keeps the last report for 30 seconds to paint before the fresh one
arrives. The baseline and hypothesis windows are read in parallel, and sessions are opened eight at a
time. A plain view request skips the hypothesis windows (they may span the whole week); the Hypotheses
tab asks for them with `&hypotheses=1` and states that it is reading the comparison windows while the
rest of the view is already usable. Nothing survives a Host restart.

**Ranges.** `session` is the open session and its descendant sessions, drawn as a time-based timeline;
`day`, `week`, and `month` are 24 hourly, 7 daily, and 30 daily buckets. Wider ranges cover every
session in the open session's workspace whose events fall in the window, subagent children included,
and a seed's copied prefix is skipped at `inheritedEventCount`, so an event counts once. When a child
overlaps a window without its parent, the parent chain is read too, so the human message that started
the episode is available.

**Task episodes are the unit.** An episode starts at a `user/message` whose source kind is `user` and
keeps machine messages and tool activity inside it. It ends before the next human message, at session
end, or after the configured idle gap (default 30 minutes); activity after the gap stays outside every
episode until the next human message. Events before the first human message are preamble. A session may
hold several episodes (`sessionId#index`, index by start time) and a session without a human message
contributes none. A child session never becomes a top-level episode: it is joined to the parent episode
its time overlaps most, its tokens and tools are counted there once, and a child whose parent chain
leaves the corpus or whose time overlaps no episode is reported as unlinked rather than dropped.

**Window accounting.** Episodes are reconstructed from complete session records before filtering. An
episode joins the cohort of the window that contains its start, exactly once; its tokens, steps, and
active intervals are attributed by event time, so a spanning episode is split at the boundary and
adjacent windows reconcile. Cohort outcomes are observed at the window end, and a baseline never sees a
completion after its cutoff. Per-episode cost is measured through the cutoff by default and labelled
(`through cutoff`; the session range has no cutoff and reads `full episode`). The Tasks detail also
shows the full-episode cost, labelled.

**Token metrics.** Every assistant message's recorded usage contributes input, output, cache read,
cache write, and total tokens. Context load is input plus cache read; context per step is the mean of
context load across the window's assistant messages; the cache hit ratio is cache read over input plus
cache read and is absent when both are zero. A message without usage contributes zero and lowers the
stated coverage instead of being estimated: the view reports step coverage and message coverage
separately and never calls them complete when either is partial. Cache reads dominate token totals, so
the view shows context per step and the cache mix beside the totals and prefers p50/p90 over a mean.

**Quality, speed, and autonomy.** The outcome map is `completed` for a completed final turn end,
`failed` for a turn failure or a tool failure no completed turn recovered (an unrecovered failure
outranks the closer), `cut` for `aborted`/`max-tokens`/`interrupted`, `blocked` for `blocked`, `other`
for an unmapped terminal kind, and `open` when no final turn end was recorded — including a later turn
that started without an end. A completed checkpoint with a non-empty verified list marks the episode
verified; `continue` is not a close, and the lists' text never reaches the report. Active time is the
union of step and tool intervals clipped to the episode, so a tool inside a step counts once, idle gaps
are excluded, and commands are not intervals; wall-clock span is never used. Autonomy reports steps per
human message, machine injections per human message, episodes per session, goals, completed goals,
rounds, and human messages per completed goal, following each goal by its opaque id from create to
complete; a human-message-per-episode count is not reported because the episode definition makes it
constant.

**Checkpoint plan metrics.** The checkpoint extraction keeps only the plan's metadata: the lane
count, the blocked-lane count, the computed parallel flag (any runnable non-lead lane outside a
`resource:` group), the bottleneck action and age, and whether the remedy was matched before the next
checkpoint. The report derives four counters
from it: parallel share (checkpoints whose plan computes parallel work over the window's
checkpoints), blocked-lane rate (blocked lanes over all lanes), remedy resolution (resolved
`continue` checkpoints over `continue` checkpoints; evidence completed after the window cutoff is
not counted), and dispatch per checkpoint (successful worker
starts between the previous checkpoint and that one, or the turn start for the first). A zero
denominator leaves its share absent, and a window with no checkpoint reports no plan instead of
`0/0`. Only counts and shares reach the report; lane ids, owners, scopes, targets, and arguments
never do, and no new log is written. The plugin gate matches a worker start tagged with the
checkpoint id; this metric counts any successful worker start in the window.

**Subagent work.** A child session's tokens, tools, and active intervals belong to the parent episode
and are observed at the window cutoff: a child that starts after the cutoff is not counted, and a child
whose failure lies after the cutoff still reads open. The report carries delegate calls, episodes with a
child, parallel width, parent wait between a delegate call and its result, child tokens, child
outcomes, and the unlinked count.

**Process timeline.** A worker is a joined child session of an episode: its activation is its first own
record, its end is its last, and its span is clipped to the window. One time axis draws the number of
workers active over time, a decomposition marker where an episode's first worker activates while no
worker is already running (carrying the episode id and that episode's worker count), and a reflection
marker for every `work_checkpoint` call whose outcome word parsed (its time, episode id, outcome word,
and the steps since the previous reflection or the episode start). A malformed checkpoint call is not a
reflection: it never becomes a marker, does not reset the cadence, and does not count toward coverage,
though it remains in the raw checkpoint count. The step-rate strip below the axis counts recorded
`step/start` events per bucket: the range's own buckets for day, week, and month, and 24 equal parts of
the session timeline for the session range. Everything carried is a time, count, id, or outcome word;
message text, tool arguments, goal objectives, and checkpoint list text never enter the report. The
summary reports workers (distinct joined child sessions), episodes with a worker, worker activations,
maximum concurrency, time from episode start to the first worker (p50/p90), steps between reflections
(p50/p90), reflections per episode, and reflection coverage. An empty window reports zero workers and
states that no decomposition was observed; that is absence of evidence, not compliance.

**Intervention comparison.** The plugin accepts one optional `interventionAt` ISO date. When set, the
timeline splits the window's episodes by start at that instant, reports both summaries with their
episode counts, prints the date it used, and labels the comparison an association, not proof; below
`minEpisodes` on either side it reads insufficient data instead of an improvement. Without the date it
compares against the report's baseline — the previous equal window, or the previous completed session
for the session range — and names that baseline, or carries no comparison when there is none. The date
is configuration data, not a logged configuration history, and the panel states that it is the reader's
declared marker. The process view does not read prompts or skill text, decide whether the model chose to
decompose, or store an experiment registry.

**Scorecards.** Every signal row may declare a business `goal` and an `eligible` predicate list (signal
rows only). The scorecard shows eligible episodes, the share of them where the row fired (activation),
the error rate, and an outcome comparison between the treated cohort (fired and eligible) and the
control (eligible and not fired), matched by tool-call size bin and week; a size bin that cannot be
matched within one week is compared across weeks and the report says the week was relaxed. A fired
episode outside the eligibility predicate is shown separately and never enters activation. Below the
configured minimum episodes per side the comparison reads insufficient data, and every comparison is
labelled association, not proof, with its sample size.

**Comparisons and hypotheses.** Day, week, and month compare against the previous equal window; the
session range compares against the previous completed session in the same workspace, or reports no
baseline. Hypotheses are inert configuration: a metric id from a fixed catalog
(`verified-completion-rate`, `tokens-per-episode`, `context-tokens-per-step`,
`active-minutes-per-episode`, `steps-per-human-message`, `human-messages-per-completed-goal`,
`delegate-rate`, `checkpoint-coverage`, `failure-rate`, `parallel-share`, `remedy-resolution`), a
direction, a non-negative threshold, a window, an optional minimum sample count (default 20), and an
optional guardrail metric. A hypothesis is `collecting` below its minimum, `supported` when the
movement reaches the threshold and the guardrail does not worsen, `refuted` when the metric moves
opposite beyond the threshold, and `inconclusive` otherwise; unknown metric ids and fields are
rejected by name, descriptions are rendered as data, and no result claims causation. An example
over the plan metrics:

```yaml
- metric: parallel-share
  direction: increase
  threshold: 0.1
  window: week
  guardrail: failure-rate
```

**Attention findings.** The view derives findings from the metadata rather than waiting to be read.
The first rule is the serial long run: an episode with at least 40 steps or 20 active minutes whose
joined children never overlapped (parallel width at most one) becomes one finding naming the episode,
its steps, active minutes, and width, with a next action to name two to four independent streams and
their files or record why the work must stay serial. A long run with overlapping children is not
flagged and an empty window produces no finding. Findings are heuristics over counts and times, never
proof, and carry no message text. Further process rules (blocking waits, human corrections, untested
edits) are deliberately out of scope until this one is exercised.

**Views.** `Overview` shows the data-sufficiency verdict, the attention findings, four outcome tiles
(quality, cost, speed, autonomy) with their sample size and p50/p90, the token mix, the activity
timeline or range series, plugin scorecards, a compact silent group with triggers, the data-quality
strip, and failure access. `Plugins` keeps the row board and the failure list; `Tasks` lists episodes
newest first (capped at 200 while the counts stay uncapped) with sortable, outcome- and
plugin-filterable columns and a detail view carrying the episode timeline, full-episode cost, tokens per
step, subagents, goals, and checkpoints; `Hypotheses` shows one card per configured hypothesis with its
metric, baseline, current value, threshold, sample size, window, guardrail, and status. Charts render at
the container's measured width with no stretched aspect ratio, bars are bounded, the session range is a
time timeline rather than one bucket per turn, and the layout is two columns above 900 px and one column
below. Status is always written in words beside colour, and the charts use the published theme tokens
without adding a dependency.

**Failures are a list, not a number.** Every failed or cut record in the window is listed newest first,
independent of the configured rows: its time, session (title, or a short id when unavailable), turn,
step, tool, and the error identity the log records (`name`/`code`). Severity comes from the log's own
reasons: `turn failure` (`turn/end` with `error`), `turn cut` (`max-tokens` or `interrupted`), and
`tool failure` (`tool/result` with an error). A tool failure is `recovered` when its turn ended
`completed`; recovery is resolved by turn over the session's full record set, so a closer outside the
window still counts. The rendered list is bounded to the newest 200 entries while the counts cover the
whole window, and raw failure reasons, message text, and tool arguments never appear. An entry from the
open session focuses the Trajectory inspector on the recorded call; an entry from another session opens
that session; "Fix in a new session" opens a blank with a bounded draft naming the listed failures and
instructions to read their events and fix the root causes. The draft is never submitted automatically
and never replaces existing draft text.

**Status words.** `active` means traces in the period, `error` means at least one failed trace,
`not loaded` means a tool the row names is absent from the live tool registry, and `silent` means
configured but no traces — labelled explicitly as the absence of traces, not proof of a fault. A silent
row is compact and states what it waits for (its `trigger`, when configured) and its eligible-episode
count beside its zero. A guidance row has no activity status: it is `guidance only`, or its readiness
word when it declares a contribution. Every state is written in words as well as colour, and the tool
distribution draws each tool's failing share over the calls made inside the window, joined by call
identity, so the share never exceeds the call count.

**Nothing is persisted.** Aggregates are computed on demand. Any caching is in memory, keyed by session
identity and modification time, and no report or baseline writes a file. A Host restart recomputes the
same numbers from the sessions.

**Absence is explicit, never health.** A configured signal with no matches is shown as a row with no
traces, stating its trigger and its eligible-episode count beside its zero, or that eligibility is not
declared; absence alone never places a row in needs attention, and a window with no eligible episodes is
never reported as healthy. The verdict is the union of a turn failure, an unrecovered tool failure, a
configured tool that is not loaded, and a declared prompt contribution that is not mounted; thin data
reads insufficient data, not healthy. Rows are data: an `id`, a `label`, a `kind`, an any-of `match`
over event type, tool, injected-message source kind, turn-abort reason prefix, command name, and one
argument field/value, plus the optional `trigger`, `goal`, and signal-only `eligible` list. A guidance
row declares `mounted` section and/or skill names and must not declare eligibility. Readiness checks
those names against the live registries and reports `mounted`, `not mounted`, or `readiness unknown`;
only a confirmed absence needs attention. Unknown fields are rejected by name and configuration is never
executed.

**What it cannot see.** The view names these blind spots rather than implying full coverage: a plugin
that fails while loading and leaves no registered tool, prompt section, or skill; UI rendering effects;
and whether the model complied with a prompted rule. Delivery of a declared contribution is checked;
compliance with its text is not. It also states that whether a human accepted a completed result is not
recorded, that the configuration and version active in a past session are not recorded, and that every
plugin comparison is an association, not causal proof.

The shipped signal map lives in `packages/setup/defaults.yml` and maps each shipped plugin's tools,
message kinds, aborts, and commands to its own row; its test fails when a tool is renamed, a plugin is
removed, a row loses its goal, eligibility appears on a guidance row, or a declared section or skill is
no longer registered. The `workflows` row covers the `workflows` tool and `workflows-gate` messages.
The shipped configuration also carries one hypothesis (goal continuity on steps per human message)
over the fixed metric catalog.

The following remain out of scope (P2): diff churn and rework measured from git, price tables and
currency, per-session configuration or version snapshots, review verdicts, and CSV export.

To add a custom signal, override the row in the profile's `cordis.patch.yml`. A configuration patch
replaces the whole `config` object, so restate every row the profile needs **and** the plugin's other
fields (`idleGapMinutes`, `minEpisodes`, `hypotheses`, and the optional `interventionAt`) from the
shipped map in `packages/setup/defaults.yml`:

```yaml
- id: dsh-studio-observability
  config:
    rows:
      - id: my-tool
        label: My tool
        kind: signal
        trigger: a my_tool call runs
        goal: my tool shortens the task it serves
        match:
          - tool: my_tool
      - id: my-notes-writes
        label: My notes writes
        kind: signal
        trigger: a write targets notes.md
        goal: notes are updated with small writes
        match:
          - tool: write
            argument:
              field: path
              value: notes.md
        eligible:
          - tool: edit
          - tool: write
      - id: my-skill
        label: My plugin
        kind: guidance
        trigger: the my-plugin skill is loaded
        goal: my plugin's guidance is delivered
        mounted:
          skill: my-plugin
    idleGapMinutes: 30
    minEpisodes: 10
    hypotheses: []
```

## Workflows view

[`packages/plugin-workflows`](../packages/plugin-workflows) adds a **Workflows** conversation view
(order 30, directly after Observability), a **Workflow design** page in the right sidebar (opened from
the Start guide card when the sidebar services exist), and a read-only Host recorder. The session tab
has two segments, `Workflows` and `Runs`. `Workflows` groups the installed definitions by trigger kind
with each definition's own mode and filter, the group's firing count (`matched/total` summed over the
bound definitions' own evaluations) and each workflow's `completed / total` runs with separate
`failed`, `running`, `cancelled` and `interrupted` counts; selecting a workflow opens its page with the
definition's description, a read-only node canvas of its ordered steps and a run-overlay selector, the
ordered step table as the fallback, its trigger binding, its runs and its evaluation history. `Runs` is
the session's all-runs feed with one run's detail page. The design page is a workbench: a left rail
with the workflow list and the engine's building blocks, the editor canvas, the inspector, and a
secondary `Diagnostics` disclosure for the trigger catalog and the receipts. Neither surface steers,
injects, blocks, or runs a workflow. The overview renders each engine-owned gate (work-progress, lane
assignment, goal completion, and archive) as a read-only contract card with its trigger condition,
evidence, record path, and steer payload, and the workflow page renders each review step's contract
card with its instruction, scope and phase, digest scope, verdict schema, reuse policy, and record
path; neither kind is drawn as a definition. **Breaking:** the `Journal` segment is removed; its
content moved to the workflow page's evaluation history.

The Host records `agent/pre-step`, `agent/turn-stopping`, `tools/result`, `subagent/start` and
`subagent/end` events as one bounded JSONL record per event under
`.dsh/workflows/events/<sessionId>.jsonl`. A record is capped at 4 KB with a 600-character summary;
secret-shaped keys, bearer tokens and private-key blocks are redacted, and the append is atomic. The
workspace keeps at most 30 days and 50 MB total, pruning the oldest sessions first. A session file
rotates to `<sessionId>.jsonl.1` at 5 MiB and the rotation is retained beside the current file until a
later write prunes it; a failed write leaves the previous records intact. The shipped shadow catalog
lives in
`packages/plugin-workflows/assets/triggers/` (turn start/stop, subagent start/end)
and the OpenSpec plugin contributes the four OpenSpec entries from its `assets/workflows/` (below);
both are evaluated by a pure function whose reasons are exactly `would-fire`, `event-mismatch`,
`filter-mismatch`, `dedupe`,
`disabled`, `not-ready` and `error`. `matched` means the trigger would have fired in shadow mode; it
does not mean anything acted.

The view projects existing records without copying them: checkpoints from
`.dsh/work-checkpoints/<sha256(session) first 16 hex>/<turn>.json`, native review
records from `.dsh/workflows/records/`, and portable `openspec/changes/*/reviews/<taskId>.json`
approvals, merged into one time-ordered run timeline with explicit session attribution
(`unattributed` when no session resolves). Legacy `.dsh/delegation/**` scratch is not read.
Those files are read, never modified. Engine runs project a title composed from the
recorded definition name and the recorded subject (change, checkpoint turn, or task), expose the
recorded trigger and, once terminal, the latest settlement time of their recorded steps. A run row shows
the title, trigger (or legacy source), relative start time with the absolute time on hover, status and
duration; selecting it replaces the list with the detail page, and its back control restores the scroll
position and focus. The workflow page's evaluation history renders only that definition's
evaluations (`definition:<id>`) beside their events, with the event time, matched state and plain
reason, and links only an evaluation that carries a run id.

The read API is carrier-neutral and GET-only: `GET /api/workflows/events?session=<id>`,
`GET /api/workflows/runs?session=<id>`, `GET /api/workflows/triggers?session=<id>`,
`GET /api/workflows/health?session=<id>` and
`GET /api/workflows/evidence?session=<id>&path=<relative>` for redacted record links. Every trigger
entry carries `counts: { matched, total }` for the requesting session (`0/0` when it never
evaluated), and the `runs` route accepts `stats=1`, which skips paging and returns
`{ session, stats: { definitions: { <id>: { completed, failed, cancelled, interrupted, running,
blocked, total } } } }` so the overview reads one per-definition summary instead of every run. Each
projected run also carries an additive `lifecycle` field with the stored status behind the lossy
displayed one. Both extensions add reads only: every route resolves the workspace from the session,
scopes reads to it, refuses a path outside the workspace, and returns a bounded error body; a non-GET
method is 405. The `events` and `runs` routes accept `limit` (default 50, max 200) and a `cursor`;
`runs` also accepts `order=newest` (reverse after the source and definition filters, before paging)
and `run=<id>` (one attributed run, resolved after session attribution). `triggers`, `health` and
`evidence` return one unpaginated response. A host without the connection fetch registry registers no
API. The view performs only GET requests and writes nothing.

`health.json` beside the journal carries the listener count (5 expected), last event time, journal
writability, trigger count and last error. A 60-second self-check writes it, and the status line
distinguishes `healthy`, `waiting` (no event yet), `listener-down` (heartbeat older than 10 minutes) and
`journal-readonly`, with the counts and the error available in its tooltip, so silence is never mistaken
for success. The session tab loads on open, on demand and when the window becomes visible again; a
re-read follows the pages already loaded and resolves the open run by id, and only a confirmed lookup
miss says the run is no longer recorded. The plugin is inert when the conversation, resources, locale or
filesystem services are absent; without the right-sidebar services it registers the session view alone
and attempts no design page. It writes only under `.dsh/workflows/`, never steers a turn and never
changes `openspec/`; disabling the `dsh-studio-workflows` row removes both surfaces and the recorder
together.

## Workflow engine

The same bundle also hosts the obligation engine added by `add-workflow-obligations`. It stores JSON
definitions, runs them from a durable run store, evaluates deterministic triggers through the same
journal, executes `main`, `subagent`, `tool`, `human`, `branch`, `loop` and `review` steps, verifies
file, record, tool, check, human and recursive `all` evidence, and enforces the turn-close and
pre-execute gates. A trigger may declare a bounded JSONLogic `condition` over the event, the change's
tasks and lanes, the current records and digests, and the session's involvement; it is evaluated at
every turn close and a false condition starts no run. Every action comes from an owned or explicitly
deferred definition step; shadow triggers never steer. A local definition or override is active only
with a host-signed approval in `.dsh/workflows/approved.json`; the host key is held outside `.dsh` and
gives tamper-evidence against model-mediated writes, while a hostile same-user shell is outside the
threat model. Completed intake and adoption write authenticated receipts under
`.dsh/workflows/receipts/`. The engine ships `spec-review`, `task-review`, `integration-review`,
`retro`, and `verify`: the three review definitions are `own` with no legacy source, while `retro`
and `verify` keep their `goal-continuity` and `verification-gate` source references. The three review
definitions run on the `review` executor, and the OpenSpec plugin contributes `change-intake`
(active, see [OpenSpec workflow contribution](#openspec-workflow-contribution)).
The review executor resolves a reviewer from the workflows row's `reviewers` map, starts its provider
with the configured model, effort, and `agentOptions`, accepts one fenced JSON verdict that echoes the
prepared digest, and writes the local record and the portable task approval under
`.dsh/workflows/records/` and `openspec/changes/<change>/reviews/` (see
[workflows](workflows.md#review-executor)). The shipped `codex` reviewer is `spawn` with the internal
`codex-cli` route, so each review round runs a native reviewer child: one review unit keeps and
continues that child across rounds, and different units run in parallel with their own children. No refusal
budget ever releases a close for a due review: it delivers at most `maxBlocks` review refusals per
turn, then lets the turn end with the run and completion still open and the archive still blocked,
while an unrelated obligation still applies its own rule. The engine also
owns the work-progress, lane-assignment, goal-complete, and archive gates, each rendered as a
read-only contract card in the Workflows overview rather than a definition; `workflows` is the only
review and gate owner, and the archive gate keeps its intake, open-step, and whole-spec checks. The
`workflows` tool exposes list, start, resume, status, evidence, cancel, adopt and note;
`adopt` asks the user in the question UI and writes the host-authenticated receipt only after a yes.
The `/workflows` command family covers run, resume, install, adopt and status; `/workflows` itself
names the Workflows tab as the session entry and the `Workflow design` card as the editor entry and
opens nothing. The design page holds the definition list, the editor, the trigger catalog with its
last evaluation and the receipts; the session tab keeps the run detail with step state, evidence,
failure class and violations, and renders the engine gate cards and each review step's contract card.
The bundle also contributes a bounded `workflows-active-runs` system-prompt context (at most five
lines, and no section when none). The engine is inert without its host services. Its configuration
includes `checkpointApplicability` (`minToolCalls` default 4, `requireWrite` default true) for the
`retro` definition — the operator must mirror the installed `goal-continuity` checkpoint settings
because one plugin row cannot read another's config — plus `reviewers` (the shipped `codex`
provider, route, model, effort, and `flash` fallback), `reviewQueue` (admission retry and the off
switch; `concurrency`, `maxQueued`, and `waitTimeoutMs` are retired and ignored), and
`timeouts.review` (plugin default 600000 ms; the setup default row
raises it to 1800000 ms). Reviews are admitted immediately and due lane reviews start in parallel;
a provider's active-child limit, where it has one, is the only remaining bound. The setup default row is `- id: dsh-studio-workflows`. The full definition schema, evidence contract, gates, and
intake/adoption flow are documented in [workflows](workflows.md).

### Editor and Workflow design page

The editor lives in the right-sidebar **Workflow design** page, opened from its Start guide-card entry:
a three-pane workbench with a left column (the installed workflows as compact rows with their
description, trigger kind, source, step count and latest run, plus the trigger and executor bricks
with their shipped icons), a React Flow canvas bundled into the single client artifact, an inspector
beside the canvas, an equivalent List form editor (the narrow panel's default surface, below the
shipped 720 px threshold, with the rail stacked above it and the inspector inline), templates and
local definitions opened through the revision-checked host write API, a layout sidecar, and the run
overlay (the latest run per definition with step state, structured evidence references, failure class,
violations, and an orphan badge; the recorded definition name/version, evidence, failure class and
violations stay readable after the definition changes or is deleted). The page opens the selected or
first installed workflow, and shows a blank start surface with the rail when none is installed. A
step brick adds a step on click or drops it at the canvas position; a trigger brick sets the trigger
kind as a single choice. The rail and the inspector are resizable by dragging (or with the arrow keys)
their splitters, with the widths remembered in browser storage and a double-click reset; the canvas
keeps at least 360 px. The inspector follows the selection: the third column at a pane width of
at least 980 px, an overlay drawer between the 720 px threshold and that width, and inline under the list
below it. It edits the workflow-level name, description and settings plus the selected node's fields,
ordered by importance: title, executor, prompt and id first; ownership and flag checkboxes next;
connections and evidence after that; the raw JSON records and the workflow-wide fields behind
disclosures; delete last. Booleans use the shipped themed checkbox, and the definition view shows the
workflow and its settings as separate cards. The header has one primary `Save`, the
definition name with trigger and source tags, the dirty state and version, the run overlay as a popup
menu (the latest runs with status and version, or an explicit no-run entry),
and an overflow menu holding `New definition`, templates, drafts, reload, the list/canvas switch, and
delete (confirmed in an in-page banner). The trigger catalog and receipts are behind a
closed-by-default `Diagnostics` disclosure, not on the default surface. The tab type is kept mounted,
so hiding the sidebar or switching tabs does not discard a draft; an explicit tab close with unsaved
edits asks first through the sidebar's close-handler seam, and a declined prompt keeps the tab open.
The graph stays a projection of the definition: create is create-only, updates and deletes send the
revision from the last read, a mismatch returns 409 and leaves the file unchanged (reload or
save-as-copy), and every save goes through the host-signed install/approve path, so an editor save is
an authorized install. The session workflow page renders the same canvas read-only with the
deterministic auto-layout and the selected run's overlay, while the ordered step table remains the
accessible fallback; opening that page writes no definition or layout. Keyboard editing, the brick
buttons, focus order, a screen-reader summary, and the List fallback cover the canvas; the editor is
inert without the host write API, and the page is not registered when the right-sidebar services are
absent.

## OpenSpec apply picker

[`packages/plugin-openspec`](../packages/plugin-openspec) adds one Client command, `/openspec-apply`.
Typing it opens the native `popupSelect` shell with one row per unfinished change in the open
session's workspace, labeled with the change name and its `completed/total` task progress. Completed
changes are omitted, so a root whose changes are all closed shows the shell's empty state. The rows
come from `GET /api/plugins/dsh-studio-openspec/changes?session=<id>`: a read-only, session-scoped Host
fetch route registered on the carrier-neutral `connection.fetch` registry, so the Web `/api` bridge
and the desktop shell carrier both serve it. It runs the documented `openspec list --json` CLI in the
session's workspace under a 60-second process-tree timeout. A workspace without its own `openspec/`
root, or one whose CLI resolution returns an ancestor root or a store, reports the no-root error
instead of another root's changes; an absent CLI, a timeout, and unreadable output report their own
readable errors. The shell owns the search field, keyboard handling, empty state, error strip, and
styling.

Picking a row writes `/openspec-apply-change <name>` into the composer draft and never submits; the
user sends the line and the ordinary skill-invocation path runs it. The picker itself adds no React,
CSS, icons, bundle row, or install script, and a host without the Web services or without the Client
command service stays skills-only. The package's panel (below) uses the shipped component library as a
host-provided external module; a host without the right-sidebar services keeps the picker and the six
skills.

## OpenSpec panel

[`packages/plugin-openspec`](../packages/plugin-openspec) also contributes one OpenSpec tab type to the
right sidebar. A Start-page card, the sidebar's panel list, and client navigation open its root page
(`sidebar://openspec`): a workspace header with the workspace totals (`N changes · N specs · N
archived`), `Explore` and `Propose` actions that fill `/openspec-explore ` and `/openspec-propose `
without submitting, and three counted segments — `Changes`, `Specs` and `Archive`. The segment labels
carry the totals from the first `/changes` read, so all three are complete before Specs is opened.
`Changes` lists the workspace's active changes, unfinished first. Each card sets a fixed readiness
gutter beside the body: the percentile, centred in the free space above the two counts it
is made of — `58%` over `4/12 implemented` and `10/12 reviewed by AI`, each with a status dot and
aligned with the body row it answers (`implemented` with the facts row, `reviewed by AI` with the
navigation row) — or the plain `4/12` over `tasks` when this clone has no task-review state, or a
dash before any task is written. Every task counts twice in that percent: once for being checked in
`tasks.md` and once for carrying a task-review `PASS`, so only a fully implemented and fully reviewed
change reads 100%; the reviewed line names its missing task numbers in a tooltip. The body holds the
change name with its relative last-modified time, the proposal's `## Why` clamped to two lines with the
full text on its title, one facts row, and one navigation row. Every fact in that row is a static
status dot plus a neutral label: the colour lives in the dot alone, and it names one disposition —
green for a done state, amber for one that waits on the reader, red for a failed one, neutral for a
running or waiting one. The derived status (`planning`, `ready to apply`, `applying` or `complete`)
keeps its own dot and label. The whole-spec record reads `AI spec review passed` while the record
still matches the change artifacts, `AI spec review outdated` after a plan edit, `AI spec review: N
findings`, `AI spec review failed`, or `AI spec review not run` when this clone has no local record.
Every fact with the warning or error dot is a button whose tooltip names its click action; the click
fills the composer with a repair request for that change, without submitting it: `planning` asks for
the plan to be finished, `AI spec review outdated` for the review to be refreshed, `AI spec review:
N findings` for the findings to be fixed and the review re-run, `AI spec review failed` for the
review to be retried, and `AI spec review not run` for it to be started (archive still needs that
review). A passed review and the informational statuses stay plain facts. The row keeps one uniform
gap between facts. The navigation row holds one text button per artifact
the change carries (`proposal`, `design`, `specs N`, `tasks N`) beside both actions: `Apply` while the
change is not complete and `Archive` once every task is done, with the inapplicable one disabled and
its reason on the control. An active row states no commit fact — the change detail header carries it —
and draws no progress bar: the readiness percent is the progress fact. An archived card wears the same
skeleton — the gutter, the two-line purpose, the neutral `archived` dot and label, and the artifact
entries as text buttons — with its last commit where the actions sit, and shows no review state. The
line reads the workflows engine's `workflowsReviewStatus` service: a profile
without the engine, or a failed read, renders the card from the change list alone, and a commit-backed
audit of the approvals stays with `pnpm reviews:check`. While a review of one of the workspace's
changes is live, the facts row replaces that unit with its own label beside the shipped loading
spinner (`AI spec review running · N`, `AI task review · <unit>`, `AI code review · N`, or `Waiting
for the AI reviewer`), truncated to one line with the full label in its tooltip. The panel reads the
engine's live route every four seconds while `Changes` is visible, stops when that route is absent,
and performs one debounced change-list re-read when a previously live review settles so the new
verdict replaces the spinner without a manual refresh. The change list itself is never polled. An empty change list repeats both actions, shows the
workspace totals, and lists the three most recently archived changes with a link to the full archive.
The `Specs` segment (`dsh-resource://openspec/specs`, the address that opens the same root on that
segment) lists the accepted capabilities with their purpose, requirement count and provenance — the
newest archived change that touched the capability, its archive date and task completion, and the
spec file's last commit. Spec and Archive rows are filtered in memory by name or purpose. `Archive`
lists archived changes newest first with date, task completion, purpose and commit.

Choosing an active change opens its own tab at `dsh-resource://openspec/change/<name>` — one canonical
address per change, so reopening focuses the existing tab and two changes can sit side by side. An
archived change opens at `dsh-resource://openspec/archive-change/<name>`, so an active and an archived
change with the same name keep separate tabs and separate content. The change view header states the
derived status, purpose, overall task progress, last-updated time and last commit, with one
state-dependent action: `Apply change` while the change is not complete, and `Archive` once every
task is done. `Apply change` writes `/openspec-apply-change <name>` into the composer draft without
submitting. `Archive` is the click-as-authorization write: the panel POSTs one request for that
change, the Host refuses a change that is not complete, and the workflows engine's
`workflowsArchiveGate` service (when the engine is installed) verifies the change artifacts — the
three plan files plus a delta spec or the `skip_specs: true` marker — and the
current whole-spec `PASS`, writes the host-signed adoption receipt for the click, and reports
success. The click is the final authorization: an open run step, a missing portable task approval,
or a deferred/malformed review marker does not block it; the agent's chat command still passes the
full archive gate (authenticated completed intake run or receipt, current whole-spec `PASS`, an
eligible artifact set, no open required run step, and portable task-review coverage). A refusal
names its cause inline, the action stays available for a retry, and the change stays active; a
success clears the busy state, opens the CLI-reported archived tab when the Host can identify the
new row, and otherwise refreshes the list without opening a fabricated address. The same action appears on each active change card in the
`Changes` list (the card's click still opens the change), and a successful archive re-reads the list
so the change leaves `Changes` and appears in `Archive`. Its
`Why | Design | Specs (N) | Tasks` tabs follow the shipped keyboard model:
proposal and design render through the shared Markdown renderer, a missing artifact states that it is
not written yet, delta specs render one card per requirement with `ADDED`/`MODIFIED`/`REMOVED`/
`RENAMED` operation tags, a `RENAMED` from/to pair, capability pills when several are carried, and an
`Open accepted spec` action; a delta file the Host could not parse keeps its raw Markdown body. `Tasks`
is a grouped checklist parsed with the pinned CLI's exact task-line grammar, with per-group
`done/total` and the CLI overall counts in the header; if the parsed total differs from the CLI total,
a one-line note names the remainder.

Choosing a capability opens `dsh-resource://openspec/spec/<id>` with its purpose, requirement and
scenario counts, acceptance date, producing change and commit. `Requirements (N) | History (M)` tabs
show the accepted requirements as structured cards — normative `SHALL`/`MUST`/`MUST NOT` marked,
scenario `WHEN`/`THEN`/`AND`/`BUT` steps labelled, backticked code preserved — with a text filter when
a spec has more than twelve requirements, and a newest-first history of the archived changes whose
delta specs touched that capability. A history row opens its archived change tab. The panel is
read-only except for the `Archive` action: it never syncs, validates, ticks a task, edits a file, or
archives a change that is not complete.

The three read routes are `GET /api/plugins/dsh-studio-openspec/changes?session=<id>` (active
`changes`, additive `archived`, and `counts`; an active row carries the optional `review` field when
the workflows engine is installed),
`GET /api/plugins/dsh-studio-openspec/change?session=<id>&name=<change>` (add `&archived=1` for the
archive family), and `GET /api/plugins/dsh-studio-openspec/specs?session=<id>` (add `&id=<capability>`
for one spec). The one write route is `POST /api/plugins/dsh-studio-openspec/archive` with
`{ session, name }`: it resolves the workspace from the live session, requires a CLI-reported active
change whose tasks are all done, asks the engine gate when present, and runs the bounded
`openspec archive <name> --yes` CLI (no shell built from the name) before returning the CLI-reported
archived name. A CLI-reported name that a Windows `cmd.exe` could re-parse (`%VAR%`, quotes, other
punctuation outside the slug grammar) is refused before the CLI runs, with or without the engine.
After the CLI succeeds the route names only a row that was not in the pre-archive archive list and
whose date-stripped name matches; when it cannot identify one, the response is a success without an
address. All routes stay additive: the `changes` array keeps its active-only legacy contract
and `status` values, so the `/openspec-apply` picker and an already-loaded older client keep working.
Like the change list they resolve the workspace from the session, refuse a workspace without its own
`openspec/` root, and read artifact bodies only for items the CLI reports. Commit facts come from a
bounded read-only `git log` in the Host; when the workspace is not a git repository or git is
unavailable, rows and details render without commit facts and no error is shown. The DSH component
library is consumed as a host-provided external module, and a host without the right-sidebar services
registers no panel and keeps the picker and the six skills.

The `Changes` segment also follows its rows while it is open: for every active row it watches the
proposal, design, tasks and delta spec files through the same host file observation, and a version
bump schedules exactly one list re-read 300 ms after the last change, so task counts, artifact kinds
and the last-modified fact move without reopening the tab. Archived rows contribute no watch and the
`Archive` segment stays manual; a change created in the selected workspace while `Changes` is open is
not discovered through file observation alone and needs the native refresh or a hidden-to-visible
re-read to appear, and no polling timer or plugin-owned watcher exists. Leaving `Changes` disposes the
batch and cancels a pending debounce; returning with the same address set schedules one reconciliation
read.

An open change or capability view also follows its files through the host's shipped file observation:
the client `file` resource provider over the Host's `workspaceFiles.changes` feed. A change watches
`openspec/changes/<name>/proposal.md`, `design.md`, `tasks.md`, and every delta
`specs/<capability>/spec.md`; a capability watches `openspec/specs/<id>/spec.md`. The first observed
version is the baseline, and any later version, appearance, or disappearance schedules exactly one
re-read 300 ms after the last change, so artifact bodies, task counts, and the header's last-updated
fact move together. Subscriptions and the pending timer dispose with the tab body, and no timer runs
while nothing changes. Archived views are immutable by convention and skip observation; native refresh
re-reads them. A host without the provider reports no live resource, and the native refresh plus the
hidden-to-visible re-read remain the fallback. A failing read shows the Host's cause with a `Retry`
action rather than an empty workspace.

## OpenSpec workflow contribution

[`packages/plugin-openspec`](../packages/plugin-openspec) also contributes the `change-intake` workflow
definition and the four OpenSpec shadow triggers (`openspec-tasks-checked`, `openspec-review-recorded`,
`openspec-change-created`, `openspec-change-archived`) from its own read-only `assets/workflows/`. The
engine dependency is optional: the host half waits for the `workflowsDefinitions` host service through
`ctx.inject` and registers `{ source: '@dsh-studio/plugin-openspec', definitions, triggers }`; the
design page lists them with the source `plugin:@dsh-studio/plugin-openspec`. There is no bundle or
package dependency on the workflows engine, and a profile without it registers nothing while the
picker, panel and six skills keep working. The assets are read-only: editing the definition creates a
workspace-local copy through the engine's editor and approval flow, the plugin asset stays unchanged,
and the plugin never writes `.dsh/workflows/`.

## Worktrees panel

[`packages/plugin-worktrees`](../packages/plugin-worktrees) contributes one right-sidebar tab type
(`sidebar://worktrees`) with a Start-page guide card. It opens on the current workspace's
cleanup-first view: a measured linked size with a safe/review/in-use bar, a protected primary strip,
selectable rows, and a bulk bar. `All workspaces` opens a vertical overview with per-workspace sizes
and counts; `History` holds the sweep log and `Sweep now`; there is no peer `Report` segment and no
horizontal workspace tab strip. `View changes` opens a read-only review of the commits outside the
base branch and the working-tree changes, capped at 256 KiB / 2000 lines / 50 files across the
response. The
Host reads `git worktree list --porcelain` plus each checkout's status, merge-base, log, birth time,
and `git ls-files -v`; no plugin-owned registry is authoritative, so a checkout changed outside DSH
is reflected on the next read. It never modifies the existing workflow or OpenSpec plugins.

The short version is here; the exact configuration, protection matrix, report format, delete
contract, size cache, and routes are in [DETAIL.md](DETAIL.md).

| Key              | Default   | Meaning                                                        |
| ---------------- | --------- | -------------------------------------------------------------- |
| `staleDays`      | `7`       | Days without activity after which unfinished work is `stalled` |
| `sweepAt`        | `"04:00"` | Local wall-clock time of the daily sweep                       |
| `autoRemove`     | `managed` | `managed` (lane worktrees), `all`, or `off`                    |
| `minIdleMinutes` | `15`      | Coupling window after creation or last activity                |

**Disk usage.** The Host measures each checkout without following symlinks or junctions. It stops
descending into another registered checkout root (that subtree belongs to its own workspace) and
continues with the remaining files; a file count, elapsed-time limit, or unreadable directory marks
the scan partial with its reason and never reports it as zero. Nested ownership alone does not. The
last value stays visible until `Rescan sizes` replaces it. Per-workspace totals sum linked checkouts
only — the primary checkout has its own size and is never part of a reclaimable total.

**Safe automatic removal.** A sweep removes a checkout only when every commit of its branch is
reachable from the base branch (`main`, else the primary checkout's branch), the status read is
complete (`--untracked-files=all`, a bounded read that proves exhaustion, a per-command timeout),
there is no uncommitted or untracked file, no populated submodule, and no `assume-unchanged` or
`skip-worktree` file that differs from the index. It re-reads every condition immediately before each
`git worktree remove`, never passes `--force`, and leaves the branch and its commits in place. A
timed-out or truncated read, a populated submodule, and an unverified flagged file are unsafe: the
checkout is kept, never treated as clean. Ignored files (for example a local `.env` or database) are
not part of the status read and are not fingerprinted; an automatic sweep keeps a checkout that
contains one, and removing it requires an explicitly acknowledged force delete. The default
`managed` scope limits that exposure to agent-created lane worktrees, while `autoRemove: all`
extends it to manual worktrees.

**Permanent versus advisory protection.** Permanent protections refuse every removal, including a
confirmed manual delete: the primary checkout, a checkout under `.agents/worktrees/`, a Git-locked
checkout, a workflow review snapshot under `.dsh/workflows/snapshots/` (detached ones included), a
checkout whose directory contains another registered worktree or an independent Git checkout,
including one under an ignored directory (an incomplete containment scan also refuses), and a
workspace where an agent is executing a turn in this Host. A turn that starts after a confirmation
was issued also refuses the removal; the check runs again before every direct removal. Advisory
protections block only the automatic sweep and leave the explicit manual path: the `minIdleMinutes`
window, a detached checkout, and the `managed` scope for a non-`lane-` branch.

**Report path.** Every sweep attempts one report under the machine-local Host state directory
`~/.dsh-setup/worktree-reports/<stable repository id>/<YYYYMMDDTHHMMSSmmmZ>.json` (the full local
timestamp is in `at`, so the name is valid on Windows) with the trigger, base, and the removed, kept,
and failed worktrees with the reason for each. The stable id combines the enrolled Git common
directory's canonical path and filesystem identity; the Host writes no report files inside a checkout,
so no checkout path or junction can redirect publication, pruning, or History. The last 14 recognized
regular files are retained; a repository whose identity cannot be established writes nothing. A
failed write is logged, never changes a removal
decision, and stays in memory for the Host lifetime; History shows it even when no report file exists.

**Review and delete.** `View changes` lists the commits outside the base branch and the working-tree
changes with file stats and a unified diff, separates staged from unstaged content, marks truncated
output, and names files it cannot review (a binary, a submodule, or a path that escapes the checkout
through a symlink or junction). The review never writes to the checkout and stays readable when the
loss set cannot be fingerprinted (unknown base, over-limit content, or an unverifiable file); force
delete is then unavailable. A safe row — merged, clean, and outside every advisory protection — is
preselected in the cleanup preview and removed by its final Remove action. Any other removable row
opens the preview too: selecting it loads its review loss, the owner acknowledges the named loss, and
the final action is the fingerprint-bound force delete. A row with no changed files or unmerged
commits (for example a clean manual checkout) has no `View changes` control; select it in the preview
and acknowledge the loss there. The confirmation names its commits outside the base branch and its
uncommitted files, states that ignored files are also deleted, and warns when a detached checkout has
no branch to keep its commits. The Host recomputes the fingerprint and refuses a mismatch with
refreshed details. A permanent protection is applied before the confirmation and refuses even a
matching one. The preview preselects safe rows, leaves review rows explicit, disables in-use and
permanently protected rows, and reports each row's outcome for a partial bulk removal.

## Dependencies dashboard

[`packages/plugin-dependencies`](../packages/plugin-dependencies) adds a root-scoped **Dependencies**
section to Settings (order 17, after Plugins). It needs no session and no workspace, so it renders
before a chat exists; the section is absent from a profile whose row is disabled or whose bundle is
uninstalled.

**The inventory.** `packages/plugin-dependencies/dependencies.yml` is the one committed list of every
third-party upstream the setup relies on: each row names the upstream source, the document that owns
its value, the shape's comparison, an update class (`script`, `edit`, or `machine`), the exact
command or edit that refreshes it, the follow-ups, and a one-line risk. A release row compares
against the newest admissible release (the declared range, or the pinned major series when no range
is declared); a commit row against the newest published release tag's commit by ancestry; a fork row against
its upstream package version; a range row against the running runtime; and a presence row against
its declared installation locations. The installer-owned Hindsight row moves `$ToolVersion` and
`$ApiVersion` together, because the profile records the latter as `HINDSIGHT_EMBED_API_VERSION`.
Each row's registry matches its install identity: npm for a production dependency or `@` pin, PyPI
for a `==` pin or the installer's `uv tool install`. A prerequisite command must appear as complete
tokens, and Windows PowerShell 5.1+ must stay named as the host exclusion.
`pnpm validate:repo` derives the required set from the
lockfiles, `dsh.json`, `defaults.yml`, package manifests, the vendored copies, `install.ps1`, the
NOTICE files, and the inventory's prerequisite coverage, and fails when a derived upstream has no row
or a row disagrees with its owner.

**What the page shows.** One purpose line names the job, and the page installs nothing. Rows are
grouped by the decision each one needs — **Updates ready**, **Up to date**, **Needs attention**, and
**Could not check** — in that order, and a group with no rows is absent. Each row shows a checkbox
only when it is selectable, its name and monospace id on one line with truncation, a right-aligned
fixed-width status chip (current, update available, needs a decision, not pinned, installed, not
installed, needs attention, or could not check), the installed pin or running runtime and the newest
checked upstream value in monospace, and a versioned row's machine presence as a separate fact. When
the plan target differs from the newest checked value, both are named; when the source did not answer,
the row says `Latest unavailable` instead of repeating the installed value. A presence row has no
version values, and a decision row shows no plan target: its assessment action names the checked
newest release instead. A disabled reason is a quiet secondary line, not
a second status. Expanding a row shows its check result, owning document, refresh command, follow-ups,
release link, and risk. The sticky footer states the selected count, a secondary **Select all
eligible** action, and the one filled primary action; when the primary action is disabled because no
live session resolves or nothing is selected, the footer states that reason beside it. The navigation
label carries the count from the last completed check, or says that no check has run; the page shows
the check's timestamp and a last-check banner while a recheck runs, and a partial check names how many
rows could not be checked.

**The check.** The first client registration starts one check, and a plain read shares it; **Check
now** starts exactly one new check. Each check sends at most one request per release, fork, or range
row and at most four per commit row, at most four in flight, ten seconds per request, and twenty
seconds in total. Every request refuses redirects. A versioned row starts its source evaluation and
its presence lookup independently, so a stalled filesystem lookup does not discard an answered version
result; the lookup alone becomes `Could not check` at the deadline, and no further probe starts while
one is pending. A failed source makes the row that depends on it `Could not check`, never current; a
range row keeps its locally decided state and marks its release information unavailable; an
indeterminate presence makes the check incomplete while the fresh rows stay visible; and a check that
is incomplete keeps the previous successful rows with their timestamp. A commit row keeps the observed
release tag as its checked latest value even when the tag or ancestry read fails. An all-source failure
on the first check renders the degraded state with a retry; after a successful check it keeps that
snapshot and marks the latest attempt failed.

**Selection and handoff.** Release, commit, and fork rows reporting an update are selectable; current,
decision, unknown, unpinned, not-installed, and needs-attention rows, and every range or presence row,
are never selected by hand, by select-all, or by the announced count. The one primary action builds an
ordered plan — repository work first, then machine work — which stays visible and copyable on the
page with or without a live session and shows the effects it will not cause. Every line carries the
row's documented follow-up steps, including the matching `dependencies.yml` pin edit before any
regeneration, so the plan can be executed without failing the agreement check. Selecting the vendored
OpenSpec assets names the `openspec-cli` inventory row, its `prerequisiteCoverage` command, and the
documented install command; selecting only the CLI row also moves the assets and lock. A Codex CLI
update names the `codex-fork` row's bundled `@openai/codex` version and NOTICE. Confirming writes one
composer draft to the live session, appending after whatever the composer already holds, including
its reference chips; with no live session both draft actions are disabled with the reason while the
plan stays readable. The page never installs a package, writes a pin, restarts the app, or marks a
row current: the update happens in the agent turn the user sends, under the existing change, review,
and release flow. A release-shaped decision row offers one secondary action that routes through the
same confirmation and writes an assessment request, and nothing else.

The page is read-only against the repository and needs no network beyond its own check. The inventory
is validated offline; see the refresh recipe and the range, coverage, and exclusion rules in
[contributing.md](contributing.md#dependency-inventory).

## Setup settings page

[`packages/plugin-settings`](../packages/plugin-settings) contributes one Settings section (id
`dsh-studio`) that lists every `dsh-studio-*` row the settings mirror exposes, grouped as live settings
and profile-file rows. It is the setup's own surface: rows outside the id prefix are never listed,
exported, or written, and a profile without the Harness settings stack never shows the section.

**Page anatomy.** The page is one column at most 880px wide with a `DSH setup` title row: the
description and, when the host exposes it, a ghost `Open configuration file` action. Live rows are
cards under `Live settings`, one card per row: the display name in bold, the monospace row id
truncated with the full id on hover, an `Editable` or `Read-only` chip, one quiet hint line, and the
schema fields as labeled controls in a grid capped at two columns and one column below 640px. Each
field shows its inherited value as a muted inline `Inherited …` hint; an explicit profile value adds
only an inline marker. A card's footer is one compact line with a ghost `Reset values` action and its
reset-note disclosure, with no nested fieldset or full-width bordered sub-strip. Editing a field
writes its row immediately: a checkbox or choice on change, a text or number field on blur. The card
shows an inline saving, saved, conflict, or error status, with Retry where the write failed; the row's
controls are disabled while its write is in flight. There is no sticky footer, `Apply changes`,
`Discard`, staged batch, or whole-page save, and the page keeps a normal viewport scroll.

Every other known setup row is a flat row under the collapsed `Managed in the profile file` section
with a `Profile file` chip and a one-line reason; that section also names the file-only categories and
opens itself when a search matches a row in it, and it keeps the category guidance when the profile
exposes no profile-file row at all. A toolbar holds Export and Import (a labeled button over a hidden
file input that shows the chosen filename). Search shows `Showing X of Y rows`, and an empty match
offers Clear search. `How import and export work` is a collapsed help disclosure. Loading, an
initial-read failure with Retry, a read-only profile, and a per-row conflict all render as visible
text.

**Visible-layer limit.** The settings seam projects only the volatile subtrees of a row; ordinary
configuration never reaches the browser. The page therefore edits, resets, and exports only the
exposed fields and cannot see or directly edit ordinary overrides. A reset can still cause the Host
to drop the whole stored row: when every remaining value equals the inherited configuration, unnamed
explicit defaults may be removed with it, so a later change to the inherited value would take effect.
Three rows expose live fields:

- worktrees: `staleDays`, `minIdleMinutes`, `autoRemove` (the sweep reads them per plan and again in
  the final removal re-check; `sweepAt` stays file-only because changing it cannot re-arm the timer).
- goal-continuity: `defaultOnPending`, `checkpoint.maxMessageChars`,
  `checkpoint.laneStaleCheckpoints` (read per ask answer and checkpoint request). `checkpoint.maxBlocks`
  stays file-only: the shipped composition sets `checkpoint.automation: false`, so the active close
  is the workflows retro, whose `settings.maxBlocks` owns the refusal budget.
- workflows: `reviewQueue.maxAttempts`, `reviewQueue.baseDelayMs`, `reviewQueue.maxDelayMs`,
  `timeouts.review` (read per admission, retry, and review attempt).

Everything else stays in the profile file, and the page lists every such row the mirror exposes with
a `Profile file` chip and a one-line reason, then names the categories: the question timeout
and its preset switch; the Hindsight server address, server mode, autostart, and export timers; the
goal-continuity checkpoint enable, automation, and periodic switches; the goal-continuity
`checkpoint.maxBlocks` refusal cap (the shipped `automation: false` makes the workflows retro's
`settings.maxBlocks` the active budget); the goal-continuity watchdog
timers; the mirrored checkpoint thresholds (`checkpoint.minToolCalls`, `requireWrite`,
`stepInterval`, `bottleneckAge`, `enforceParallel`, and the workflows `checkpointApplicability`
copies); the workflow checkpoint mirror and verify commands and reviewers; the worktree sweep time;
the MCP server fleet; and the observability rows and hypotheses.

**Immediate writes and the value reset.** A committed field edit writes only its changed leaf path
as one revision-fenced row mutation; there is no page-level batch. A text or number field carries the
revision read on its first local change, so a concurrent writer produces a conflict instead of being
overwritten, and a field that was focused and blurred without a change writes nothing (an absent
optional value stays absent and never appears in an export). A conflict refreshes the mirror and
shows the conflict line; a refused or unconfirmed write keeps the attempted value visible with Retry,
which obeys the same read-only and importing guard as the field. A read-only profile disables every
field, reset, import, and field-write Retry action, with a read-only line on each card; export
remains available, and a lost reset acknowledgement keeps its Retry reachable because it only
re-reads the row and reports the outcome.

`Reset values` submits one mutation immediately, with `unset` operations naming every editable path
the Host reports as non-secret that carries an explicit value. The Host resolves each path against the
current inherited configuration, so the effective value becomes the current inherited value (a base
change masked by an active override is adopted) or absent when the inherited layer has no value. A path
the Host reports as secret is never named, so a configured secret stays configured. A reset conflict
refreshes the mirror and shows the conflict. When a reset's acknowledgement is lost, its Retry
re-reads the row and reports whether inherited values are now in effect, without issuing another
mutation or claiming a cause. Reset is a value reset, not a row removal: the profile entry can remain,
and a field still recorded equal to its inherited value is labelled
`Explicit default (same as inherited)`.

**Export and apply-only import.** Export downloads `dsh-setup-settings.json`, a deterministic
version-1 document:

```json
{
  "version": 1,
  "settings": {
    "<row id>": {
      "<field>": "<portable value>"
    }
  }
}
```

Entries and keys are sorted, repeated exports are byte-identical, and the file carries only portable
explicit values: scalars, scalar literal choices (for example the worktree cleanup policy), and
scalar leaves of nested plain-object groups. Secrets the Host reports, unevaluated `!!js` expressions,
arrays, maps, object unions, timestamps, and host names never appear; non-portable values are counted
and reported as excluded. With no explicit portable value, the document is
`{ "version": 1, "settings": {} }` and the page states that no value exists.

**Accepted Host exceptions (owner decision, issue #29).** On the supported DSH 0.2.2-rc.5 the Host
drops an ancestor `role: secret` when it rebuilds a non-volatile parent around volatile children, so
a child under a secret-declared parent can be displayed, exported, imported, or named by a reset as a
non-secret field; and `SettingsForms.write` rebuilds every volatile object from the projected fields,
so a sparse import can drop an unnamed sibling property of a volatile object. The page keeps every
secret role the Host preserves and refuses nothing it cannot preserve. Both exceptions are tracked in
[issue #29](https://github.com/sergey-akhalkov/dsh-studio/issues/29) and are removed when a supported
Host preserves ancestor secret roles and untouched sibling properties respectively.

Import validates the whole document (`version` exactly 1, a `settings` object) and then each named
row: every supplied path must be an editable field the Host reports as non-secret and portable;
expressions, `null`, wrong scalar types, wrong literals, arrays, maps, and object unions are rejected
before any write. Only `set` operations for values that differ from the current effective value are
submitted, one atomic revision-fenced mutation per row. Import never emits `unset` and never touches a
row or value the document does not name, so re-importing an export is a no-op and a sparse document
cannot erase configuration, except the accepted volatile-sibling rebuild exception above. Before
reporting a row unchanged, import re-reads its named values from the current snapshot and reports a
conflict if another writer changed them while an earlier row's write was pending. Each named row is
reported as applied, unchanged, missing, rejected (a conflict when the revision advanced, a refusal
otherwise), or unconfirmed; the page renders one compact result with a count per status and a line for
every missing, rejected, or unconfirmed row, and a rejected row does not block the others.

Import preserves **effective values**, not stored override records. When a write makes a row equal to
its inherited config, the Host may drop explicit defaults recorded equal to the default; their
effective values stay the inherited ones and the row is reported as applied. Imported values are real
configuration: they can change worktree cleanup, review retry budgets, and checkpoint limits, so
treat the file as untrusted input.

A setup installation already ships this bundle: update the setup bundle and do not also select
`@dsh-studio/plugin-settings` for the same profile, because both mount the `dsh-studio-settings` row.
Disabling the row or downgrading the set turns the page off while written values stay valid. The
exact record shape, refusal matrix, and file semantics are in
[packages/plugin-settings/docs/DETAIL.md](../packages/plugin-settings/docs/DETAIL.md).

## Adding a package

1. Copy the closest existing package shape (`packages/plugin-rust` for a Host-only bundle,
   `packages/plugin-admin-indicator` for a Host+Client bundle) and rename the package. For an MCP
   adapter without a Host module, keep only `package.json`, `cordis.fragment.yml`, `locale/en.json`,
   and `icon.svg` and skip the TypeScript project, build, and package-test steps; `pnpm gen` and the
   repository validation still apply.
2. Update `package.json` (`name`, `description`, `icon`, fragment, Client manifest) and
   `locale/en.json`.
3. Add the package to the root `tsconfig.json` references.
4. Run `pnpm gen` and commit the generated patches.
5. Run `pnpm check`; it type-checks, lints, builds, and tests the package.
6. Add a test under `test/` for each behavior the package promises.

## Development loop

One command owns a dedicated `dev` profile, the build watcher, and the Web host it starts:

```sh
pnpm dev                            # the whole setup, linked from packages/setup
pnpm dev --plugin plugin-openspec   # one workspace plugin, linked from its package
```

The command resolves the Harness CLI in one order (`DSH_CLI`, then an installed Harness command line,
then `pnpm dlx @deepseek-ai/dsh@<runtime>`), prints that line together with the version the command
reports (which can differ from the `dsh.json` runtime the download fallback would install), creates
`profiles/dev` from the shipped `web` template when it is absent (or on `--refresh`), reconciles the
managed selection it installed earlier, links the requested package, and prints the page URL. On a
machine with a Desktop profile it also mirrors that profile's bundle selection, its non-managed
dependencies, and — while the development patch has no entries of its own — its owner patch (read-only),
so the first start mounts the same plugins and uses the same settings; afterwards the development patch
is kept, so settings the running page writes there (the chosen UI language, an acknowledged notice)
survive every start. Without a Desktop profile it keeps the shipped `web` template. It writes only the
development profile: the `hmr` patch entry and the recomposition trigger it owns. The `desktop` profile
is never written.

Before the host starts, the command runs the installer's Hindsight-only phase on Windows, so the local
memory runtime gets the same setup prompts as `install.ps1`: a healthy runtime is skipped without a
prompt, and a non-interactive run prints the command instead of prompting.

Observed behavior on DSH 0.2.2-rc.5 (installed Desktop CLI, throwaway `DSH_HOME`, live verification
2026-11-23):

| change                               | reaches the running host                                                         | session  |
| ------------------------------------ | -------------------------------------------------------------------------------- | -------- |
| Client source (`src/client/**`)      | page swaps through `/plugins/events` (0.23 s plugin mode, 2.31 s setup mode)     | survives |
| Host source (`src/host/**`)          | profile recomposition replaces the linked module in place (3.67 s, 5.90 s setup) | survives |
| new plugin, bundle selection, config | rerun the command, or `--refresh` to recreate the profile                        | restarts |

Setup mode runs `pnpm gen` before the host boots and after each plugin rebuild, because the linked setup
loads the vendored copies under `packages/setup/node_modules`; the recomposition replaces those vendored
modules too, so a Host edit still applies in place instead of restarting the host.

The `hmr` module-watch root configured in the profile was not delivered by the installed Desktop CLI, so
the command writes a profile-patch trigger after every Host rebuild; treat that write as the apply point.
The restart path is the fallback when the trigger cannot be written.

A failed Host replacement stays inactive until the next successful rebuild; the host keeps running and
does not print the failure itself, so watch the page, fix the error, and let the next rebuild recover it.
A Client swap drops the plugin's React state. Interrupting the command stops its host and watcher trees;
remove the profile with `Remove-Item ~/.dsh/profiles/dev` (or wherever `DSH_HOME` pointed).
