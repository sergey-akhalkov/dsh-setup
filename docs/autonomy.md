# Autonomy: release the turn with a timed question

`ask_user_question` holds the whole turn until the user answers, so one night-time question can hold a
turn for hours. The shipped `standard` agent preset declares a `tool-ask-user` row with no config,
which is the legacy behavior; the installed `@deepseek-ai/dsh-tool-ask-user` also offers a timed mode
that shows a countdown with a **Take time** button, returns `{pending: true, callId}` at the deadline,
and keeps the question answerable. The setup bundle enables that mode for every preset, states what a
pending result authorizes, and configures the wait; the policy is part of the always-on working
contract.

## What the setup configures

`@dsh-setup/plugin-question-timeout` (row `dsh-setup-question-timeout`) carries `timed` (default
`true`) and `timeout` in seconds (default `300`), read from the profile-local settings file
`.dsh-setup-question-timeout.json`. On activation and on every save of that file it reads every
installed `preset-*` declaration, rewrites that declaration's `tool-ask-user` child row to
`mode: timed` with the timeout, and commits the result through the profile's config editor. Every
derivation reads the installed declaration — never its own persisted row — so a DSH upgrade cannot
leave a stale copy behind. Disable or remove the row to stop managing the presets.

## Configure the wait

The wait lives in the profile-local file `.dsh-setup-question-timeout.json`:

```json
{ "timed": true, "timeout": 300 }
```

The bundle watches that file: save it and the **next** session uses the new value, without a
Harness restart; the current session keeps the tool schema it composed with. `timed: false` restores
the shipped row, so a question blocks the turn again. The file also carries the `managed` ownership
record the bundle maintains — leave that object intact.

A preset that already carries its own `cordis.patch.yml` override keeps it — the bundle logs that
preset and leaves it alone, because a local override stays authoritative. Remove that override to let
the setup manage the preset.

## The row itself

```yaml
- id: tool-ask-user
  name: "@deepseek-ai/dsh-tool-ask-user"
  config:
    mode: timed
    timeout: 300
```

`mode` is `legacy` (the default) or `timed`; `timeout` is in seconds, defaults to `120` in the
Harness tool, and accepts `-1` for no timeout.

### Manual fallback

When the bundle is not installed, or the profile provides no configuration editor, set the row by
hand. The Web UI does not edit presets: Settings → "Agent presets" shows the roster, a read-only
"View configuration", and "Set as new task default"; its Creator entry ("Let the agent help me create
a preset") starts a Creator-mode task that authors or overrides a preset as a bundle. Editing the
shipped Standard composition means overriding the Loader row `preset-standard` by id with the
complete child plugin list, through a bundle patch or the profile's `cordis.patch.yml` override
layer. The override replaces the complete `config`, so the whole child list must be restated; the
shipped list is `presets/standard.patch.yml` inside the installed `@deepseek-ai/dsh-web-app` package
(`node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml` under the DSH install directory).
A DSH upgrade can change that list and the override does not merge, so re-apply the row after an
upgrade.

A session's composition is fixed when it starts: existing sessions keep theirs, and a new session
uses the change.

## What a pending result means

At the deadline the tool returns `{pending: true, callId}` with a message and the turn continues; the
question stays answerable, so a pending result is not a lost question. It is neither a pause nor
permission:

- a question that offers a default marks it `(Recommended)`, declares that the choice is reversible,
  and names its `resource`: `workspace` for a reversible means inside the agent's own workspace (an
  equivalent tool, order, retry timing, test-only flag, helper, or fixture), or `granted` for a
  reversible restore-after change to a user-owned resource a dated standing grant covers. A grant
  that does not name the resource and scope is not coverage;
- on a single-question, goal-scoped, agent-initiated `pending` result the **host** records the
  assumption and confirms it for that ask when the effective `assumptionPolicy` admits the resource:
  `workspace` under either policy, `granted` only under `reversible` with the unchanged covering
  grant. The record is `.dsh/goal-continuity/<session-hash>/assumptions/<safe-ask-id>.json`, where
  `<safe-ask-id>` is the filesystem-safe form of the ask call id (`goalDirectoryName`: unsupported
  characters become `_` and the name is truncated to 80 characters); the host confirmation notice
  prints the exact relative path; only the in-process
  confirmation releases dependent work, so the file alone never does. The next `work_checkpoint`
  merges it as an `assumed` decision with the goal epoch (goal id, objective digest, material-change
  counter). Continue without restating the assumption, and never ask the same decision again;
- a late answer supersedes the assumption: the next checkpoint records the actual answer form as an
  `answered` decision and the assumption is marked superseded. A contradictory answer changes the
  next round's route; it is not a repeat of the already-restored action;
- a direct-user turn, a turn with no active goal, a failed assumption write, and a multi-question call
  get no host confirmation: do independent work and leave the dependent action waiting. A call
  carrying several questions takes no default, so ask each reversible question on its own;
- a question without a reversible default: use `timeout: -1` and leave the dependent work withheld;
- scope, product, new-feature, publication, credential, destructive, and user-performed physical
  choices never take a default.

An armed goal that restarts with an unresolved pending ask is disarmed before the withholding is
written; the supervisor runs one fresh review for the restored agent-initiated ask (charged to the
per-goal review bound, never restored from the cached file alone) and re-arms only after it succeeds.
A restored direct-user ask consumes no review and stays withheld for the user's answer. A pending ask
that is the final tool result skips the `retro` close in every outcome: the turn closes without a
checkpoint request. That ask withholds the next round only while it lacks a trusted outcome; a host
assumption for it continues normally. When a later applicable checkpoint names an
unresolved `user_decision`, the turn's independent lane continues and the close ends withheld with
the visible UNCHECKED notice after the bounded refusals.

The effective policy is rendered into the always-on contract before the call as
`enabled (operational)`, `enabled (reversible)`, or `disabled`: enabled only when the row allows it,
the question review is on, the checkpoint tool is registered, and the reviewer service is available;
otherwise the contract directs `timeout: -1`. The rule lives in the `Recover instead of repeating`
section of the
[working contract](../packages/plugin-working-principles/assets/working-principles/contract.md), so a
profile that mounts that plugin follows it in every session; [principles.md](principles.md) describes
the plugin.

## Adoption and the idle watchdog

A multi-step task runs under a goal. A root turn with no goal can be adopted when it was not stopped,
has no `done` or one-line outcome, and records either a `continue` checkpoint or the substantial work
threshold (the configured tool-call minimum, writes under two path groups, and an open todo); a worker
start alone never qualifies. A cleared goal, a current withholding, or `autoGoal: off` blocks
adoption.

The supervisor re-arms an active, idle, disarmed goal after `watchdogGraceSeconds` when the local
`known-clear` state is present and no user-stop marker, withholding, or recovery claim applies. A user
Stop, pause, or clear writes the durable marker and only a later direct message clears it. Missing
state on a restored session withholds instead of resuming; `resumeAfterRestart` is `false`, `true`, or
`unattended` (shipped `unattended`). A terminal stop attempts one compaction; when compaction is
unavailable or the resume fails, the supervisor retries with a changed-route directive up to
`recovery.maxContinuityStops` (0-10, shipped `0`, which blocks immediately with `continuity-stopped`
instead of resuming), with the count keyed by goal id and reset by an effective round. At the bound it
steers one wall question with 2-4 options and one recommended reversible default; a pending default
continues the work, a failed steer blocks once with the options in the reason, and a terminal stop
that recurs after a dispatched wall question without progress blocks with the options.

## Acceptance check

In a new session, ask the agent to ask a question **without** a `timeout` parameter: the composed tool
uses the configured wait, the card shows a countdown and a **Take time** button, and when the wait
expires the tool returns `{pending: true, callId}` with a message while the turn continues. Answer a
second question late: the reply arrives as a steering user message identified as
`answer_to_pending_question`.

`timeout: -1` is the explicit indefinite wait; use it only when an answer is required before
proceeding. An already-returned pending result is never converted into an indefinite wait.

## Limits

- In `legacy` mode, or on a preset with its own profile override, the turn still blocks until the
  user answers; the pending policy describes only the timed result.
- The goal-continuity question review applies to any agent-initiated turn of an active goal, not only a
  goal round; a question on a direct-user turn is not reviewed, and an ask made before the first
  adoption stays unguarded.
- A `loop-guard` reset is still owned by the guard's automatic follow-up; the supervisor starts no
  second turn. A final stop, token limit, agent error, or exhausted transport gets one compaction
  resume, then the bounded changed-route ladder above.
- An assumption is a recorded assumption, never a fabricated human answer; the question stays
  answerable and a late answer supersedes it. A stale goal epoch (an objective edit, including an edit
  and revert) makes the merged decision stale: the close refuses until an amended checkpoint.
- The setup ships no auto-answer plugin: nothing selects an option on the user's behalf.
