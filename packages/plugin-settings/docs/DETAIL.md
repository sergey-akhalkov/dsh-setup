# DSH setup settings page

The `@dsh-setup/plugin-settings` bundle adds one `DSH setup` section to
**Settings**. The section lists every profile row whose id starts with `dsh-setup-` and that the
settings mirror exposes: rows with at least one live (volatile) field render their fields in a card
under **Live settings**, and every other known setup row is a card under the collapsed **Managed in
the profile file** section. Rows outside that prefix are never listed, exported, or written.

The page is generated, not hand-built per plugin: a setup row that later
declares a live field appears without new page code. Rows whose fields cannot
apply live stay visible in the profile-file group with a one-line reason, and
the file-only note names their categories.

## What the page shows

- The page title and one-line purpose, then a toolbar with **Export settings**, **Import settings**
  (a labeled button over a hidden file input that shows the chosen filename), and a live status
  naming the rows with unsaved changes, the rows that failed to apply, or the last applied result.
  A failed row hidden by the current search gets a one-click **Show** action that clears the filter.
- A search field with a `Showing X of Y rows` count; a search that matches nothing shows
  `No setup rows match` with a **Clear search** action.
- One card per live row under the `Live settings` group header: the row display name in bold, the
  exact row id (monospace, truncated with the full id in a title), an `Editable` or `Read-only`
  status chip, a short description, an `Explicit value` marker when the profile layer carries at
  least one field, and an `Unsaved` marker while a draft differs.
- A form with boolean, bounded-number, string, and scalar-literal-choice
  controls, plus one nested plain-object group, laid out as labeled controls in a grid capped at two
  columns on wide layouts that becomes one column at narrow width. A field control shows its
  inherited value and whether the profile records an explicit value. An absent
  optional string renders as an empty input with the absence in a placeholder,
  and an absent literal choice shows an empty placeholder option; typing or
  selecting stages a real value, never an absence marker. Clearing an optional
  number back to an absent effective value removes the staged path instead of
  leaving an invalid draft; clearing a number that still has an effective value
  stays invalid until corrected.
- Read-only entries with their reason for arrays, maps, object unions, other
  unsupported schema shapes, secret slots, schema-disabled fields, and
  unevaluated `!!js` expressions. The page counts the expressions and
  unsupported values it had to leave out. A row whose schema declares an
  editable field stays in the live group when a current expression makes that
  field read-only. A hidden schema root exposes no child control; its stored
  value is counted as an exclusion, and a child import is refused.
- The collapsed **Managed in the profile file** section always renders its file-only category
  guidance, even when the profile exposes no profile-file row card; it lists one card per such row
  otherwise.
- A sticky footer with one status line, the primary **Apply changes**, and **Discard**, aligned on
  32px controls with an 8px gap. The status line names the ready count, the failed rows, or the
  disabled reason; a read-only profile disables both actions, reset, and import, and a staged draft
  survives that transition. Per-row **Reset values** stays in the card.
- A compact **Import result** with one count per status and one line for every missing, rejected, or
  unconfirmed row.
- A collapsed **How import and export work** disclosure with the import and export semantics.
- Saving applies every staged row through the shared
  `configForms.get(id).mutate` service, in one revision-fenced mutation per row that
  carries the revision the edit started from. The staged controls are
  disabled until the writes settle, and a later edit binds to the confirmed
  revision. A refusal is reported as a conflict when the revision advanced and
  as a generic refusal otherwise; a request that raises is reported as
  unconfirmed, with a fresh read when the mirror exposes one and otherwise the
  last observed revision. The draft stays visible in every failure case.
  Returning a path to its current effective value removes that path from the
  draft and deletes an empty row draft, so the next edit captures the revision
  current at that edit. Apply and the row both skip an unchanged value before
  numeric validation: a cleared number that the refreshed row also reports
  absent cannot block a sibling write, which still carries the draft's original
  revision and surfaces the Host conflict.
- When the profile is read-only the footer, the reset buttons, and the import control are disabled
  with a visible notice and reason; export remains available.

## The visible layer is the limit

The settings seam projects only the volatile subtrees of a row. Ordinary
configuration is dropped before the client sees it, so the page cannot show,
edit, reset, or export it. This is intentional: a field whose live change
cannot be honored is not rendered, and the page states which configuration
stays in the profile file.

Configuration that stays in the profile file (the same list rendered inside the
**Managed in the profile file** section, whose row cards carry the `Profile
file` chip and a one-line reason):

1. The question timeout and its preset switch: the timeout is derived into the
   preset rows during apply.
2. The Hindsight server address, server mode, autostart switch, and export
   timers: the export timer is created during apply, and the machine-local
   `hindsight-export.json` overrides these fields.
3. The goal-continuity checkpoint enable, automation, and periodic switches:
   they install tools, guards, and listeners during apply.
4. The goal-continuity `checkpoint.maxBlocks` refusal cap: the shipped
   composition sets `checkpoint.automation: false`, so the active close is the
   workflows retro, whose `settings.maxBlocks` owns the refusal budget; a
   goal-continuity edit reaches no consumer.
5. The goal-continuity idle watchdog timers: the timer is created only when its
   initial value is positive.
6. The mirrored checkpoint thresholds: goal-continuity
   `checkpoint.minToolCalls`, `requireWrite`, `stepInterval`, `bottleneckAge`,
   `enforceParallel`, and the workflows `checkpointApplicability` copies must
   agree, so both sides stay file-only.
7. The workflow checkpoint mirror and the verify commands and reviewers: the
   engine caches these structural definitions.
8. The worktree sweep time: changing it cannot re-arm the running daily timer.
9. The MCP server fleet: the lazy proxy resolves its servers when it starts.
10. The observability rows and hypotheses: they are the shipped signal map, not
    user preference.

Live fields are the worktree cleanup thresholds (`staleDays`,
`minIdleMinutes`, `autoRemove`), three goal-continuity decision fields
(`defaultOnPending`, `checkpoint.maxMessageChars`,
`checkpoint.laneStaleCheckpoints`), and four workflows review fields
(`reviewQueue.maxAttempts`, `baseDelayMs`, `maxDelayMs`, `timeouts.review`).
`checkpoint.maxBlocks` stays file-only because the shipped composition disables
`checkpoint.automation`, leaving the workflows retro as the active close and
its cached `settings.maxBlocks` as the refusal budget.

## Value reset

**Reset values** submits one revision-fenced mutation whose `unset` operations
name every editable, non-secret path that carries an explicit value. The Host
resolves each path against the current inherited configuration inside the
write, so the effective value becomes the current inherited value — including a
base change that an active override had masked — or becomes absent when the
inherited layer has no value. A path the Host reports as secret is never named,
so its effective value is unchanged. An explicit secret record equal to the
inherited value can
still be dropped with the rest of the stored row config when the reset makes the
row equal to its inherited config; the effective secret value then follows a
later inherited change. A hidden root expression counts as one exclusion, not as
a hidden value plus an expression.

Reset is a value reset, not a row removal claim: the profile stores whole row
configs, so when the result equals the inherited config the Host may remove the
stored config, including explicit defaults the reset did not name. Their
effective values are unchanged. A field still recorded equal to its inherited
value is labelled `Explicit default (same as inherited)` instead of pretending
the record is gone.

An open draft supplies the reset's revision fence, so a concurrent write is
reported as a conflict instead of being overwritten. A confirmed reset discards
every unsaved draft for that row, target and sibling fields alike; the refreshed
mirror is the source of truth afterwards and no draft is carried across or
rebound to an observed revision. A refused or unconfirmed reset keeps the drafts.
A configured secret nested inside a read-only container is shown as a path-level
configured marker, never as a value.

## Export

**Export settings** downloads `dsh-setup-settings.json`, a deterministic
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

- Only `dsh-setup-` rows are read. Entries and keys are sorted; the formatting
  is stable, so two exports without a change are byte-identical. Excluded
  values are counted across every known setup row, including a disabled-only
  row that the form list intentionally hides.
- Only the mirror's explicit (`user`-layer) values travel; a listed row with
  only inherited values produces no entry. The file never contains a secret the
  Host reports, an unevaluated expression, an array, a map, an object union, a
  timestamp, or a host name. Arrays, maps, object unions, expressions, disabled
  fields, schema-hidden fields with an explicit user value, and configured
  secrets at any depth are counted and reported as excluded values,
  independently of whether a control renders them. The accepted ancestor-role
  exception under issue #29 (see below) is the only case where a child the
  schema marks secret can travel as a projected non-secret value.
- Portable values are scalars, scalar literal choices (including a numeric or
  boolean menu choice, not only a string enum), and scalar leaves of nested
  plain-object groups.
- Export needs a successful mirror read; a loading or failed initial read
  cannot produce an empty file. A later refresh failure keeps the last
  successful snapshot exportable (with a stale notice). With no explicit
  portable value the document is `{ "version": 1, "settings": {} }` and the page
  states that no value exists along with any excluded count.

The file is a personal preferences artifact, not a backup of the profile: it
can never reproduce expressions, container values, secrets the Host reports, or
ordinary configuration.

## Apply-only import

**Import settings** validates the whole document before writing
(`version` exactly `1`, a `settings` object), then per named row:

- Reject the row when any supplied path is not an editable field the Host
  reports as non-secret and portable (Schemastery accepts extra keys, so the
  key check is strict and segment-exact), when the whole row value is an
  unevaluated expression, when a field is disabled, or when a value's shape
  fails before schema validation: `null` is always rejected,
  booleans/numbers/strings are type-checked, a number must be finite, within the
  schema's minimum and maximum and on its step, and a literal choice must equal
  one of the schema's literals. A setup namespace that is not listed (a root
  secret, or a row with no editable field) is still classified and rejected
  rather than reported missing.
- Compute only `set` operations for values that differ from the current
  effective value, and submit one atomic revision-fenced mutation per row.
  Import never emits `unset` and never touches a row or value the document does
  not name, so re-importing an unchanged export is a no-op and a sparse
  document cannot erase configuration except the accepted volatile-sibling
  rebuild exception under issue #29 (see below).
- Report every named row as `applied`, `unchanged`, `missing` (the profile has
  no such setup row), `rejected` (a conflict when the revision advanced, a
  refusal otherwise), or `unconfirmed` (the write raised, so the outcome is
  unknown). Before reporting a row `unchanged`, re-read its named values from
  the current snapshot and report a conflict instead when they diverged while
  an earlier row's write was pending. A rejected row does not block the others.
- The import always plans from the mirror snapshot current when the file read
  finishes, not the preview captured at selection. A stale snapshot must
  complete a successful refresh before any import; a failed refresh or a
  refreshed read-only profile refuses without writing. Writability is also
  rechecked before each row write: a profile that turns read-only mid-import
  keeps the rows already completed and refuses every remaining row without a
  mutation, including one that would otherwise be unchanged. A foreign id is
  classified from the profile snapshot alone; its row controller is never read. The file control is locked from selection through read, refresh, and
  apply, and an unreadable file replaces the previous report with a file-read
  refusal and writes nothing.

Import preserves **effective values**, not stored override records. When a
write makes a row equal to its inherited config, the Host may drop explicit
defaults recorded equal to the default; their effective values stay the
inherited ones and the row is reported as applied.

## Accepted Host exceptions (issue #29)

On the supported DSH 0.2.2-rc.5 the Host has two owner-accepted exceptions,
restated in `design.md`, the delta spec, and `docs/plugins.md`:

- **Ancestor secret role.** The settings projection drops an ancestor
  `role: secret` when it rebuilds a non-volatile parent around volatile
  children, so a child under a secret-declared parent can be displayed,
  exported, imported, or named by a reset as a non-secret field. Every role the
  Host preserves stays secret, and the page still shows only whether such a
  secret is configured.
- **Volatile sibling rebuild.** `SettingsForms.write` rebuilds every volatile
  object from the projected fields, so a write can drop an unnamed sibling
  property of a volatile object. Import still emits only `set` operations for
  paths the document names and never an `unset`.

The page refuses nothing it cannot preserve and adds no client workaround it
cannot enforce. Both exceptions are tracked in
https://github.com/sergey-akhalkov/dsh-setup/issues/29 and are removed when a
supported Host preserves ancestor secret roles and untouched sibling properties
respectively.

Imported values can change destructive behavior: worktree cleanup
(`staleDays`, `autoRemove`), review retry budgets, and checkpoint limits are
real configuration. Treat the file as untrusted input even when it is
self-authored.

## Installation

A setup installation already ships this bundle through `@dsh-setup/setup`.
Update the setup bundle; do not also select `@dsh-setup/plugin-settings` for the
same profile, because both mount the `dsh-setup-settings` row. A profile
without the settings stack never shows the section, and disabling the row (or
downgrading the set) turns the page off while written values stay valid.
