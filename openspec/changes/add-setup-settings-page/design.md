# Design

## Context

See `proposal.md` for motivation. These facts were verified in the running installation and in this
repository, and they shape the design:

- `dsh-settings` projects the settings surface through `volatileForm` and `projectForm`: the form
  schema, `value`, and `user` contain only volatile subtrees; ordinary configuration is dropped before
  the client sees it. The client therefore cannot see ordinary overrides or prove their absence.
- `plainSchema` strips the volatile marker and secret defaults; `redactSecrets` removes secret values
  from `value`, `base`, and `user`, leaving presence markers — but that redaction is a client-view
  rule and does not restrict a Host write.
- An unevaluated `!!js` expression in `user` is kept whole (`{ __jsExpr: "…" }`) rather than resolved.
- A single-path `unset` writes the inherited value back instead of deleting the key. The config editor
  deletes a row's profile config when the resulting row equals its inherited config, which can drop
  explicit defaults the write did not name.
- `SettingsForms.replace` resets every projected volatile field to its base, secrets included; the
  settings controller exposes `replace(ns, section, expectedRevision)`.
- The client `configForms.mutate` returns a boolean on refusal and may reject on transport failure; it
  carries no structured refusal, and a lost response may follow a persisted write.
- Schemastery object schemas accept extra keys, a literal enum is a union schema, and
  `Schema.resolve` can treat `null` as absent for an optional field and substitute the default before
  type or enum validation, so client validation alone does not reject `null`.
- Hindsight creates its export timer during `apply`; the machine-local `hindsight-export.json`
  overrides those fields. Goal continuity creates its watchdog timer during `apply`, installs
  checkpoint tools, guards, and the close listener from `checkpoint.enabled` and `automation`, and
  returns before registering the step observer when both `automation` and `periodic` are false;
  `evaluateStep` does not read `periodic`. The workflows host caches definitions after the legacy
  ownership decision.
- The accepted workflows spec requires `checkpointApplicability` to mirror the goal-continuity
  checkpoint settings, so the two rows' thresholds are one operator contract.
- The worktree sweep makes a second policy decision in `removeCandidate`, immediately before removal.
- `plugin-worktrees` uses a Standard Schema and does not depend on `@deepseek-ai/schemastery`; the
  other converted packages also lack it, while the setup bundle vendors it transitively.

## Goals / Non-Goals

**Goals:**

- One page, generated from the projected form schema, so any row that later declares a volatile
  field appears without new UI code.
- Live application tied to the schema declaration, not to a custom transport.
- A portable, deterministic file that is safe to commit and safe to re-import, with an import that
  can never erase a value it does not carry.
- Reuse the shipped shell, mirror, revision guard, validation, and persistence.

**Non-Goals:**

- Editing ordinary (non-volatile) configuration from the page.
- Removing a row's profile config or arbitrary ordinary overrides from the page.
- Preserving stored explicit defaults across an import that makes the row equal to its inherited
  config; import preserves effective values.
- Live re-arming of timers, preset derivation, or gate registration in this change.
- Secrets, credentials, or per-browser preferences.
- A Host service, wire endpoint, or storage addition.

## Decisions

### One package with a generated page

`@dsh-setup/plugin-settings` inserts row `dsh-setup-settings` and mounts a client half that
registers `settings.section` (id `dsh-setup`, order after `agent-presets`) and renders a list plus one
form per namespace from the projected schema.

Alternatives: per-plugin pages like the four official ones (one package and one form per row), a raw
JSON text area (no discovery, labels, validation, or reset), and a custom Host Remote (duplicates the
settings seam and its revision guard). Rejected because each either multiplies the work or loses the
live requirement.

The list is filtered by the `dsh-setup-` id prefix and pinned by a test.

Controls keep absence out of committed values: an absent optional string renders empty with the
absence in a placeholder, an absent literal choice gets an empty placeholder option, and clearing an
optional number to an absent effective value commits nothing, while clearing a number that still has
an effective value stays invalid until corrected. A text or number edit stays local while typing and
commits on blur; a checkbox or choice commits on change, so one user edit is one revision-fenced
mutation. The write carries the revision read at the first local change, so a concurrent writer
produces a conflict instead of being overwritten, and a field that is focused and blurred without a
change writes nothing. Returning a field to its effective value before committing clears the local
edit and writes nothing. Discovery stops at a hidden schema root: the row stays known for import
classification and its stored value counts as an exclusion, but no child control is built. A hidden
object root counts only when its projected user layer holds a stored value; an inherited-only empty
object counts zero.

The page is one column at most 880px wide: a `DSH setup` title row with the one-line description and
a ghost `Open configuration file` action when the host exposes it, an Export/Import toolbar, and one
card per live row. A card has a header (name, monospace id, status chip), one quiet hint line, the
fields in a two-to-one responsive grid with muted `Inherited …` hints, an inline saving/saved/
conflict/error line, and a compact footer with a ghost Reset values action and its disclosure. There
is no sticky footer, Apply, Discard, staged batch, or whole-page save; the page scrolls normally.

### Volatile only where a consumer reads the field per operation

A listed field is declared `.volatile()` and every consumer reads `.get()` at use time. Converted:

| Row | Fields |
|---|---|
| `dsh-setup-worktrees` | `staleDays`, `minIdleMinutes`, `autoRemove` |
| `dsh-setup-goal-continuity` | `defaultOnPending`, `checkpoint.maxMessageChars`, `checkpoint.laneStaleCheckpoints` |
| `dsh-setup-workflows` | `reviewQueue.maxAttempts`, `baseDelayMs`, `maxDelayMs`, `timeouts.review` |

Excluded, each with the reason the page states:

- `dsh-setup-question-timeout` (`timeout`, `timed`): the timeout is derived into preset rows during
  `apply` and on a watched-file save; the ask reads that file, so a row edit reaches no consumer.
- `dsh-setup-hindsight` (`export.*`, `serverMode`, `apiUrl`, `autostart`): the export timer is created
  during `apply`, and the machine-local `hindsight-export.json` overrides these fields, so a
  successful save would not describe the effective behavior.
- `dsh-setup-goal-continuity` (`checkpoint.enabled`, `automation`, `periodic`, watchdog fields): the
  first two install tools, guards, and the close listener during `apply`; `periodic` gates the step
  observer's registration and is not read per step; the watchdog timer is created only when its
  initial value is positive.
- `dsh-setup-goal-continuity` (`checkpoint.maxBlocks`): the shipped composition sets
  `checkpoint.automation: false`, so the goal-continuity close never reads this refusal cap; the
  active close is the workflows `retro` run, whose cached `settings.maxBlocks` (default `3`) owns the
  budget. A goal-continuity live edit would reach no consumer, so the field stays file-only until a
  profile with checkpoint automation enabled is supported as a live surface.
- Mirrored checkpoint thresholds (`goal-continuity.checkpoint.minToolCalls`, `requireWrite`,
  `stepInterval`, `bottleneckAge`, `enforceParallel`, and the workflows `checkpointApplicability.*`
  copies): the accepted workflows spec requires the two rows to agree, so both sides stay file-only.
- Structural or restart-bound rows: the workflow checkpoint mirror, `workflows.verify.commands`,
  `workflows.reviewers`, `mcp-lazy.servers`, `observability.rows`/`hypotheses`, `worktrees.sweepAt`
  (timer re-arm).

No change-notification subscription is needed for the converted fields: each is read per operation
(per sweep decision including the final removal check, per close, per ask answer, per review attempt).
Live timer re-arm is a named follow-up change.

### Reset is a value reset that never touches a secret

`replace(ns, {}, revision)` is the wrong primitive: it resets every projected volatile field,
including a configured secret, because redaction is a client-view rule.

Copying the mirror's `base` into set operations is also wrong: the revision is derived from the
entry's schema and stored config, not from the inherited layer, so a base change masked by an active
override leaves the revision unchanged and a copy would write a stale value.

Reset submits one `mutate` with an `unset` operation for every editable, non-secret path that carries
an explicit value. The Host resolves each path against the inherited config inside the write, so the
effective value becomes the current inherited value, or absent when the inherited layer has none (an
optional field without a schema default). Secret paths are never named. The result is a value reset:
the effective values return to the current defaults. The page does not claim the row's profile entry
disappears, and it labels a field still recorded equal to its inherited value as an explicit default.

A reset is immediate: it submits one mutation with the row's current revision and no drafts exist to
discard. The card shows the reset status, a conflict refreshes the mirror, and a refusal leaves the
reset action available for another try. When a reset's acknowledgement is lost, its Retry re-reads
the row and reports whether inherited values are now in effect, issuing no further mutation and
naming no cause.

### Export is the visible portable layer

The file is `{ "version": 1, "settings": { "<row id>": <portable visible values> } }`, entries and
keys sorted, two-space indent, trailing newline, no timestamp, host name, or secret. It covers only
what the settings surface exposes — the volatile subtrees of setup rows. A scalar literal union is a
portable value (the worktree cleanup policy is one), while arrays, maps, object unions, and
unevaluated expressions cannot be reproduced and are excluded with a count. A nested plain-object
group is exported because its scalar leaves are portable. Schema-hidden fields never render, but an
explicit user value there still contributes one exclusion; a hidden root expression counts once, as
an expression rather than also as a hidden stored value. JSON rather than YAML: native to the
client, already the wire shape, and diffable.

### Import applies effective values and never removes them

The document is a set of values to apply, not a full state: rows absent from it stay untouched, and so
does every stored value the document does not name. This makes a re-import of an export a no-op and
erases no expression the export had to omit.

Import preserves **effective values**, not stored override records. The config editor deletes the
row's profile config when the result equals its inherited config, so a write that makes a row equal to
its inherited config can drop explicit defaults recorded equal to the default. Their effective values
are unchanged by definition, and the page reports the row as applied. This limitation is stated in
the docs and on the page.

Steps: parse and shape-check the whole document (`version` exactly 1, a `settings` object); for each
named row, reject the row if any supplied path is not an editable, non-secret, portable field of that
row (strict key check, because Schemastery accepts extra keys); check the supplied JSON value's shape
against the field before schema validation — `null` is always rejected, a boolean must be a boolean, a
number must be a finite number, a string must be a string, and a literal choice must be one of the
schema's literals (this order matters because schema resolution can normalize `null` to the default);
compute set ops only for values that differ from the current effective value; submit one atomic
`configForms.mutate` with the revision read. No `unset` is ever emitted. Writability is rechecked
against each row's current controller before its mutation: a profile that turns read-only mid-import
keeps completed results and refuses every remaining row, including one that would be unchanged. An
An imported foreign id is classified from the profile snapshot; its row controller is never read.

Before an unchanged report, import re-reads the row's named values from the current mirror, not a
cached controller value: a row that left the mirror, or a diverged value, is a conflict. If an earlier
write lost its response and its refresh failed, a successful fresh read must be established before
any unchanged report, otherwise the row is refused. The value comparison uses the planner's scalar
equality, so `-0` over `0` is unchanged and issues no mutation.

Classification: `applied` on success; `unchanged` when no value differs; `missing` for an unknown row;
`rejected` on any validation, shape, or write refusal (a conflict when the revision advanced,
otherwise `refused`); `unconfirmed` when the write raises — the page re-reads the row and keeps the
uncertainty. Every other row still receives a report.

### Dependencies, migration, and rollback

The three converted packages declare `@deepseek-ai/schemastery` in their manifests; the lockfile is
regenerated once in the serial integration step so no two lanes own it. The page adds no dependency.

An existing setup installation updates the setup bundle and must not also select the individual
`@dsh-setup/plugin-settings` bundle, because both mount the same row. Rollback is disabling the row or
downgrading the set; written values stay valid. The export file is versioned; a future bump must keep
reading version 1.

## Risk posture

- **Trust model**: the exported document is owner-authored but treated as untrusted input. Import is
  the trust boundary; it can only change values the page exposes, never structural configuration.
- **Destructive and external effects**: imported values still change worktree cleanup (`staleDays`,
  `autoRemove` → deletions), review retry budgets, and checkpoint limits that can block turns. The
  change adds no network, publication, credential, or production effect; Hindsight timers and Git
  push paths are out of the editable set.
- **Secrets**: never exported or imported; reset names only non-secret paths; the import refuses a
  secret path. A configured secret's effective value survives a reset and an import; an explicit
  record equal to the inherited value can still disappear with a whole-row cleanup.
- **Defect budget**: P0 in posture. A converted field that keeps a cached value after a live change is
  P0; an import that removes or alters a value it does not name is P0; any other defect is P1 and
  outside this change's posture.

- **Accepted platform residual (owner decision 2026-11-29, issue #29)**: on the supported DSH
  0.2.2-rc.5 the Host settings projection rebuilds a non-volatile parent around its volatile children
  and drops the parent's secret role, and `SettingsForms.write` rebuilds every volatile object from
  the projected fields. A child of a secret-declared parent can therefore be exposed, and a sparse
  import can drop an extra property of an untouched volatile object. The repository cannot fix the
  Host. The owner accepted this residual for the next release, tracked in
  https://github.com/sergey-akhalkov/dsh-setup/issues/29; the client keeps the strict projection and
  fit checks and the integration review's two P0 findings remain reported, not hidden.

  **Restated decision and affected requirements.** The owner's accepted residual is a platform
  limitation, not a client bug, and the client adds no workaround that it cannot enforce. It is
  carried into the plan itself: `proposal.md` "Accepted Host exceptions", the delta-spec
  `Secrets are never portable` and `Apply-only import with per-row report` requirements, `tasks.md`
  1.6, and the user-facing `docs/plugins.md` and `DETAIL.md`:
  - `Secrets are never portable` (`Export omits secrets`, `Hidden root-secret row is listed
    read-only`, `Import refuses a secret path`, `Accepted ancestor-role exception`) and `Value
    reset` (`Reset preserves a secret`): the page still renders no secret value, still redacts every
    configured secret slot the Host reports, still rejects a named secret import path, and still
    never names a Host-reported secret path in a reset, but the Host projection can expose a child
    of a secret-declared parent whose volatile subtree it rebuilds without the parent's role.
  - `Apply-only import with per-row report` and `Import preserves effective values` (`Absent values
    keep their effective value`, `Equal-to-inherited write drops explicit records only`): import
    still emits only `set` operations for paths the document names and never an `unset`, but the
    Host rebuild of every volatile object from its projected fields means a sparse import can drop
    an extra property of an untouched volatile object.
  These are the affected requirements; their client-facing guarantees stay as written for the roles
  and paths the Host preserves. The ancestor-role exception is removed when a supported Host
  preserves ancestor secret roles; the volatile-sibling exception is removed when a supported Host
  preserves untouched sibling properties. Until then the reported P0s stay visible in the review
  record instead of being closed by an unenforceable client patch.


## Risks / Trade-offs

- **A converted field silently stops updating** if a consumer cached it → each conversion lands with a
  test that changes the field at runtime and asserts the next operation observes it, including the
  worktree removal re-check that runs after the candidate refresh.
- **The editable field set drifts** when a schema field is renamed → one test per converted plugin
  pins its projected field set against the design table.
- **An import changes destructive behavior** → whole-document validation, strict per-row keys, value
  shape checks before schema normalization, no removals, and a per-row report that never blocks the
  remaining rows.
- **A write equal to the inherited config drops unnamed explicit defaults** → documented as
  effective-value semantics and covered by a test against the real editor behavior.
- **Another writer changes the row between read and write** → revision on every write; a conflict
  refreshes the mirror, and a refusal or unconfirmed outcome keeps the attempted value with Retry.
- **A text edit commits only on blur** → the typed value stays local while typing, the card shows its
  saving/saved status, and an unfocused local edit is never written by a page-level action.
- **The page shows less than the user expects** → the section names the file-only categories and the
  export states that it covers only exposed values.
- **The client bundle grows** → one page and a small field generator; no dependency is added there.

## Testing Strategy

- Unit: form-field mapping from a projected schema (primitives, enum, nested group, unsupported shape,
  expression value); export ordering, determinism, enum inclusion, and portability filtering with its
  count; import strict-key rejection, null and type rejection, value diff, set-only write, equal-row
  drop, classifications including `unconfirmed`, and an export-then-import no-op including a row whose
  export omitted an expression.
- Integration: fake `configForms` plus a fake settings controller; assert section registration, an
  immediate field write with its revision, a conflict refresh, a refused/unconfirmed retry, an
  immediate reset that leaves a configured secret's effective value untouched, read-only disabled
  edits, sparse re-import producing `unchanged` and no write, and that no non-setup row is read or
  written. Render tests pin the no-footer page, one card per row, the 2/1 field grid, the inline
  saving/saved/conflict/retry status, and the file-only guidance.
- Per plugin: a live-read test for every converted field, a worktree test that changes `autoRemove` to
  `off` during an in-flight candidate refresh and asserts the final check keeps the checkout, and a
  standalone-package test that each converted package loads without the setup bundle and projects its
  volatile form.
