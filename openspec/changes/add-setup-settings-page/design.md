# Design

## Context

See `proposal.md` for motivation. The current state that shapes the approach, verified against the
running installation:

- The Host settings service exposes one namespace per live profile entry id with a redacted
  `schema`, resolved `value`, composition `base`, raw `user`, `secrets`, `revision`, and
  `applies: 'live'`; it projects only fields declared `.volatile()`.
- The client settings base owns the shared `describe()` mirror, the per-entry `get(entryId)` write
  queue, and `ctx.settingsSchema` for draft validation; `settings.section` is the slot the shell
  renders as a page.
- Persistence goes through the config editor into the profile's `cordis.patch.yml`; the setup
  bundle's `defaults.yml` is the composition `base` layer, and the profile patch wins over it.
- The setup owns its rows by the global `dsh-setup-*` id convention; `@dsh-setup/plugin-worktrees`
  and `@dsh-setup/plugin-openspec` are the closest client-bearing package shapes.
- `.volatile()` in the vendored schemastery requires a fixed object path, forbids an enclosing
  volatile field, and is not usable inside array items; the reference is read with `.get()`.

## Goals / Non-Goals

**Goals:**

- One page, generated from schemas, so a new setup row with a volatile field appears without new
  UI code.
- Live application as a property of the schema declaration, not of a custom transport.
- A portable, deterministic settings file that is safe to commit and safe to re-import.
- Reuse the shipped shell, mirror, revision guard, validation, and persistence.

**Non-Goals:**

- Editing ordinary (non-volatile) configuration from the page.
- Secrets, credentials, or per-browser preferences.
- A Host service, wire endpoint, or storage addition.
- Localization of the page in this change.

## Decisions

### One package with a generated page

`@dsh-setup/plugin-settings` inserts row `dsh-setup-settings` and mounts a client half that
registers `settings.section` (id `dsh-setup`, order after `agent-presets`) and renders a list plus
one form per namespace, generated from the schema.

Alternatives: per-plugin pages like the four official ones (thirty packages and thirty hand-written
forms), a raw JSON text area (no discovery, labels, validation, or reset), and a custom Host Remote
that edits ordinary fields (applies by restarting the entry, duplicating the settings seam).
Rejected because each either multiplies the work or loses the live requirement.

The list is filtered by the `dsh-setup-` id prefix and pinned by a test. A generated manifest of row
ids was considered and rejected: it would add a generator and drift risk for a convention the
repository already enforces globally.

### Volatile is the live contract

A listed field is declared `.volatile()` and every consumer reads `.get()` at use time. Converted in
this change:

| Row | Fields |
|---|---|
| `dsh-setup-question-timeout` | `timeout` |
| `dsh-setup-worktrees` | `staleDays`, `minIdleMinutes`, `autoRemove` |
| `dsh-setup-hindsight` | `export.enabled`, `intervalMinutes`, `autoCommit`, `autoPush`, `includeHistory`, `includeAttachments`, `importOnEmpty` |
| `dsh-setup-goal-continuity` | `watchdogSeconds`, `watchdogGraceSeconds`, `defaultOnPending`, `checkpoint.*` |
| `dsh-setup-workflows` | `checkpointApplicability.*`, `reviewQueue.maxAttempts`, `baseDelayMs`, `maxDelayMs`, `timeouts.review` |

Excluded with reasons, and named on the page: `question-timeout.timed` rewrites preset rows during
`apply` and would need the preset sync re-run; `hindsight.serverMode`, `apiUrl`, and `autostart`
re-initialize a server connection; `mcp-lazy.servers` restarts a process fleet;
`observability.rows`, `observability.hypotheses`, `workflows.verify.commands`, and
`workflows.reviewers` are structural arrays whose form UX is not worth the risk in this change;
`worktrees.sweepAt` would need a timer re-arm path.

No change-notification subscription is needed: every converted field is read per operation (per
ask, per sweep, per export tick, per review, per close), so a new value is observed on the next
operation without an event. A future field that must re-arm a timer needs a subscription; that is
out of scope here and is why `sweepAt` is excluded.

### Export and import live in the client

Export reads the shared mirror and writes one file; import validates and submits per-row path ops
with the revision. No Host service is added, and no plugin code touches the profile patch.

Alternatives: a Host export endpoint (new surface for data the browser already has) and treating
`cordis.patch.yml` as the artifact (mixed install rows, comments, and expressions; unstable diffs;
not portable between profiles).

The import diff is computed against the raw `user` section, so an unchanged file produces
`unchanged` and writes nothing, and a removed key becomes an `unset` op that restores inheritance.

### Deterministic file

`{ "version": 1, "settings": { "<row id>": <user section> } }`, entries and keys sorted, two-space
indent, trailing newline, no timestamp or host name, secrets absent by construction (the mirror is
redacted; the exporter also skips declared secret paths and the importer refuses them). JSON rather
than YAML: it is native to the client, already the wire shape, and diffable; YAML would add a
dependency for no user-visible gain.

### The page is optional and isolated

The client half injects `configForms`; a profile without the settings stack never applies it, so no
section appears. Every read, write, and export is filtered to the `dsh-setup-` prefix, so an import
document naming another row is reported and never written.

## Risks / Trade-offs

- **A converted field silently stops updating** if a consumer cached it during `apply` → each
  conversion lands with a test that changes the field at runtime and asserts the next operation
  observes it.
- **The editable field set drifts** when a schema field is renamed → one test per converted plugin
  asserts its volatile field set against the interface table.
- **An import damages live configuration** → the whole document is validated before the first write,
  each row is one revision-guarded atomic write, and a refused row is reported without blocking the
  others; no row is created.
- **The page shows less than the user expects** → the section states the file-only categories, and
  the spec requires it.
- **Schema projection drops a field the page assumes** (a runtime reference or a non-serializable
  default) → the page renders what the projection returns and shows unsupported shapes read-only;
  a test covers an unsupported shape.
- **The client bundle grows** → one page and a small field generator; no dependency is added.

## Migration Plan

Additive and safe to ship: install the new bundle beside the setup, which inserts one row; existing
`defaults.yml` values remain the defaults, and no stored value is rewritten. Rollback is disabling
the `dsh-setup-settings` row or downgrading the set; settings already written live in the profile
patch and stay valid without the page. The export file is versioned (`version: 1`); a future format
bump must keep reading version 1.

## Open Questions

None. The one unresolved implementation detail — whether a volatile change can be observed by a
plugin that must re-arm a timer — does not affect this change because every converted field is read
per operation and `sweepAt` is excluded.
