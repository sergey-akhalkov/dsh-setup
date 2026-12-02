# Design

## Context

See `proposal.md` - Why. Constraints that shape the approach, each owned by a verified fact or an
accepted requirement:

- `openspec-skills` requires the OpenSpec CLI to be a documented prerequisite the setup never installs.
  The dashboard displays and copies a command; it must not run one.
- `packaged-skills` requires shipped bundles to work offline at installation and at runtime. The
  inventory is bundled and rendered offline; only a check reaches a registry, and a failed check
  degrades rather than adopts a wrong state.
- `add-setup-settings-page` claims a `DSH setup` section on the same seam for configuration values.
  This change adds a different section with no shared data and no shared code.
- The live client slot catalog confirms `settings.section` is root-scoped, renders in the panel content
  column, has `replaceRisk: none`, and re-reads its `label` thunk on every projection.
- The composer handoff the OpenSpec panel uses calls `conversation.input.for(actx).setDraft(text)`,
  which replaces the composer contents and needs a resolvable live session.
- `install.ps1` owns a second Hindsight pin (`$ToolVersion = '1.1.0'`, installed with
  `uv tool install hindsight-embed==…` from PyPI), and `Find-EmbedExecutable` accepts `~/.local/bin`,
  the uv tool bin and venv directories, and `PATH`.
- `packages/plugin-codex-subagent/NOTICE` records a fork of `@deepseek-ai/dsh-subagent-codex`
  `0.2.1-rc.3` that bundles `@openai/codex` `0.170.0`.
- The shipped plugins declare production dependencies of their own (`fflate` `0.8.3` imported by the
  Hindsight export, `@modelcontextprotocol/client` `2.2.0`, `yaml` `2.9.1`, `@deepseek-ai/schemastery`
  `~3.18.5`, the `@deepseek-ai/dsh-*` pair at the engine version), and `docs/install.md` documents
  Python, Playwright, and `ffmpeg` as feature prerequisites.
- `scripts/build.ts` bundles a client half with esbuild and builds Host halves through the root
  `tsconfig.json` project references; a Host package without its root reference builds nothing and a
  stale `lib/client.js` can hide it.
- `scripts/update-answer-page.ts` resolves a release tag to a commit by reading the tag ref and, for an
  annotated tag, the tag object, so one request is not enough for a commit-shaped row.
- The plugin runs inside a profile, so everything it imports at runtime is vendored with it.

## Goals / Non-Goals

**Goals**

- One list a reader can trust: every third-party upstream, where its pin lives, and what refreshing
  costs, including pins that live only in an installer script, a NOTICE fork, or a plugin manifest.
- A check whose worst outcome is `could not check`, never a false `current`.
- A primary action that cannot break the repository, the machine, or the user's unsent message.
- No new runtime dependency, no process spawn at render time, and no automatic update.

**Non-Goals**

- No automatic update, scheduler, or background timer.
- No disk-cached check result in this change (in memory per application run).
- No installed-version probing that needs a process spawn.
- No row for each repository build dependency (the npm devDependencies). They are developer tooling;
  `pnpm outdated` answers that question.
- No row for host shell requirements that carry neither a version nor a command the setup runs
  (Windows PowerShell 5.1+). Excluded by scope and stated in the inventory.
- No changelog retrieval or release-note parsing; rows link to the release page.
- No market-index generation: `market/` belongs to the release workflow and is gitignored.

## Decisions

### D1: The seat is a root-scoped settings section

`settings.section` with id `dsh-setup-dependencies`, `order: 17`, and a `label` thunk returning
`Dependencies · <count>`.

Alternatives: `conversation.view` replaces the conversation while open and carries no label outside
itself; a right-sidebar tab costs a tab type, address grammar, start card, and close handler for data
with no session or workspace dimension.

### D2: A hand-written inventory whose completeness is derived and proven

The inventory is one committed document. Its non-version fields exist nowhere else. Completeness is
proven from the repository, not claimed; validation fails when a derived upstream has no row. Derived
classes:

1. every `packages/plugin-*/*.lock.json` provenance upstream,
2. every `dsh.json` -> `installBundles.git` specification,
3. every `name==version` (PyPI) or `name@version` (npm) pin inside
   `packages/setup/defaults.yml`, with the row's registry matching the syntax,
4. the engine range in `dsh.json`, plus the Node and pnpm engines and `packageManager` in
   `package.json`,
5. every `NOTICE` fork's upstream package and version, plus the runtime dependency that notice declares,
6. every production dependency in every `packages/*/package.json` that is not `@dsh-setup/*`; a
   dependency is satisfied by its own row or by a row that lists it in `covers` (used for the
   `@deepseek-ai/dsh-*` packages that move with the engine),
7. every prerequisite the inventory declares in its `prerequisiteCoverage` list: each entry must be a
   row, and each such row must name a document that still contains its command as complete tokens,
   so a command that survives only inside a longer token fails,
8. every tool version the installer pins: `$ToolVersion = '<x.y.z>'` and the daemon
   `$ApiVersion = '<x.y.z>'` assignments, paired with a `tool install <name>==` invocation in
   `install.ps1`. Both constants must be present, be versions, and agree with each other and with the
   `hindsight-embed` row; the profile records the second as `HINDSIGHT_EMBED_API_VERSION`.

A package is excluded only when its role is build-time alone: it appears in the root `devDependencies`
and in no package's production dependencies. A package that appears in both keeps its production row.
The Windows PowerShell host requirement is a named host exclusion; validation fails when it is absent.
Each row's registry must match its install identity: npm for a production dependency or an `@` pin,
PyPI for a `==` pin or the installer's `uv tool install`.

Alternatives: generating the document from the locks cannot own the non-pin fields; reading owning
documents at request time needs a checkout path and changes the answer from "what is running".

### D3: The report describes the running bundle's pins, and installation only changes the input

The Host serves the inventory bundled with the installed package. Installing a release changes the
pinned value; the row is then re-evaluated by its shape's normal rules (D5), so an installed pin can
still report an available update or a required decision. Confirming the primary action changes no state
either: any later completed check defines what the page displays, and the previous snapshot stays
available under its own timestamp. The page states that an update becomes effective only after the
release is installed, never that installing makes a row current. That message is scoped to bundled pins:
a `range` row is evaluated from the running runtime on the next check, so a runtime moved back inside its
window turns current with the bundle version unchanged.

Each result carries three values, not two: `current` (the installed pin, the running runtime, or the
fork version), `target` (what the plan may install, or null), and `latest` (the newest upstream value
the source reported even when it is outside the admissible range or older than the pin). `latest` is a
version for release, fork, and range rows and the newest release tag for a commit row; a presence row
has none. It is null when the source did not answer, and the page says `Latest unavailable` rather
than repeating `current`. A commit row keeps the observed release tag as `latest` once its release
list answered, even when the tag object or ancestry comparison fails afterwards; `target` stays null
in that case. The Host validates `latest` against the wire display contract before emitting it, so an
over-long or unsupported upstream value becomes unavailable at that row instead of rejecting the whole
snapshot. This separates "what upstream has" from "what this plan would install": a release row can
show the compatible patch as its target and a newer major as the checked latest, and a fork ahead of
upstream shows the older upstream value while staying current.

### D4: Rows have one of five shapes, and each shape defines its comparison and eligibility

| Shape      | Used for                                   | Compared against                                        | Selectable |
| ---------- | ------------------------------------------ | ------------------------------------------------------- | ---------- |
| `release`  | OpenSpec assets and CLI, Ponytail, answer-me-with-html, serena-agent, both Hindsight pins, `@openai/codex`, pnpm, `fflate`, `@modelcontextprotocol/client`, `yaml`, `@deepseek-ai/schemastery` | newest release satisfying the declared range; a range-only declaration takes its baseline from the shipped copy's concrete version | yes, when it reports an update |
| `commit`   | huashu-design                              | the newest upstream release tag's commit, compared by ancestry | yes, only when that commit is a strict descendant of the pin |
| `fork`     | the `subagent-codex` fork                  | newest published version of its upstream package        | yes, when it reports an update |
| `range`    | DSH engine, Node                           | the running version against the declared window         | never |
| `presence` | uv, Nuphus, rtk, Python, Playwright, `ffmpeg` | the declared installation locations            | never |

A `range` row offers nothing to install: the engine's action is updating the application, the Node row's
is the runtime installer. Its state needs no network — the running version and the bundled window decide
it locally, and the newest upstream release is reported separately as available or unavailable. When the
running version is outside the window the row reports **needs attention** with that action, so Node
25.0.0 against `>=24.18.0 <25` is visibly unsupported instead of silently current. A `commit` row never compares a branch head, and it decides ordering by ancestry — the
GitHub compare status of pinned to tag — because git timestamps are not monotonic and a child commit can
predate its parent. Only a strict descendant is an update; a diverged history reports a decision. A
`fork` row offers a rebase only when the newest upstream package version is strictly greater than the
version the fork declares; an older upstream version reports current with a note that the fork is ahead,
and an equal one reports current.

Consequence: selection eligibility is a property of the shape, not of the update state alone, so a test
with a release update and a fork update selects both and a `range` update never enters the plan.

### D5: An admissible update outranks a decision notice, and the doc says which

For a `release` row the check computes `newestAdmissible` (highest release inside the declared range)
and `newest` (highest overall).

1. `newestAdmissible > pin` -> **update**, target `newestAdmissible`; when `newest` is newer and outside
   the range, the detail names it as requiring a decision.
2. otherwise `newest > pin` -> **needs a decision**, target null, latest `newest`; the assessment action
   names the newer release from `latest`.
3. otherwise -> **current**.

Only case 1 is selectable for a `release` row: a required decision and a current row are both excluded, so
a current row can never be added to a plan by hand. A decision row never reports a plan target, so an
unapproved major can never be installed by accident; the checked value lives in `latest`. `range` rows
never enter this ladder: they report current while the running version is inside the window, and show the
newest inside-window release as information, so a newer in-window release does not make a supported
runtime stale.

### D6: Comparison is local, ranges are normalized, and prereleases follow semver

The package carries a comparator for `x.y.z` with an optional prerelease, a range normalizer, and
node-semver's prerelease rule. The evaluator accepts only `>=a <b` after normalization, and the
normalizer converts exactly the shapes the owning documents use: a major-only bound (`<25` ->
`<25.0.0`), a major.minor bound (`>=24.18` -> `>=24.18.0`), a tilde range (`~3.18.5` ->
`>=3.18.5 <3.19.0`), and a caret range (`^3.18.5` -> `>=3.18.5 <4.0.0`). Any other syntax fails
validation instead of being evaluated.

A normalized bound alone would be wrong for prereleases: `<25` and `<25.0.0` differ for `25.0.0-rc.1`,
which node-semver rejects because no comparator in the set names that tuple with a prerelease. Measured
against the repository's `semver`: `25.0.0-rc.1` fails `>=24.18.0 <25` with and without
`includePrerelease`, `3.19.0-rc.1` fails `>=3.18.5 <3.19.0`, `0.2.2-rc.5` passes the engine range either
way, and `0.3.0-rc.1` passes it only with `includePrerelease: true`.

The evaluator therefore keeps the gate by default and admits prerelease candidates only for a row that
declares the include mode — today only the DSH engine row, because `scripts/ci-versions.ts` matches its
range with `includePrerelease: true`. The repository's existing `semver` devDependency is the oracle: a
conformance test compares the local evaluator with `satisfies` over that fixture matrix, so the plugin
stays dependency-free without re-deriving semver by eye.

Alternative: adding `semver` as a runtime dependency is correct for arbitrary ranges but would be
vendored into every profile for a handful of normalized comparators. A row that needs an OR-range or an
exclusion is the trigger to adopt it and record it as a row here.

### D7: Presence is resolved from declared locations, and absence needs evidence

A `presence` row declares its locations: `PATH`, plus the directories the setup installs into (for
Hindsight the installer's `~/.local/bin`, uv tool bin, and venv scripts directory). PATH is the only
location that honours `PATHEXT`; the installer's directories are probed by the installer's explicit
file names (`.exe` under `~/.local/bin` and the uv tool bin, plus the extensionless venv script under
`bin`), so a restricted PATHEXT cannot hide `hindsight-embed.exe`. Resolution uses a guarded async
`stat` outside the event loop and reads the error: `ENOENT`/`ENOTDIR` confirms that location absent,
`EACCES`/`EPERM`/anything else makes it indeterminate. Candidates are probed in order and the shared
deadline stops the loop before another probe starts. Precedence across all candidates: a confirmed
executable at any location makes the row **installed**; otherwise an indeterminate location makes it
**could not check**; only when every location is confirmed absent is it **not installed**.
`existsSync` is not used, because it collapses denial and absence into one boolean. No process is
spawned.

### D8: One throttled check per run, per-shape request caps, and no redirects

The Host serves the whole snapshot. The check runs at most once per application run, started by the
client registration, and again only for an explicit `GET /list?refresh=1`; a plain `GET /list` shares
that run's snapshot. Caps per check: one request for a `release`, `fork`, or `range` row and at most four
for a `commit` row (release list, tag ref, tag object when the tag is annotated, and one compare), none
for a `presence` row; at most four requests in flight, ten seconds per request, twenty seconds in total.
A versioned row starts its source evaluation and its presence lookup independently, so a stalled
filesystem lookup cannot discard a completed version result: at the deadline each completed part is
kept and only the unresolved lookup reports could not check. Rows unresolved at the deadline report
could not check.

Every request uses `redirect: 'manual'`; the `Location` origin is never contacted, so a registry cannot
move the check outside its declared origins or spend more of the budget than the cap allows. A redirect
fails its request, and the row's outcome follows the same rule as any other failure: when that request
determines the row's state the row reports **could not check**, and when the state comes from a local
fact — a `range` row's running version, a `presence` row's lookup — that state stands and the unavailable
upstream information is marked as such. A check is complete only when every version source answered
and every presence lookup was determinate; an indeterminate presence keeps the last fully successful
snapshot available with its timestamp while the fresh rows, including the failed lookup, stay visible.
The snapshot lives in Host memory and a failed later check keeps the previous snapshot with its
timestamp.

Alternative: a snapshot file under the Harness home survives a restart but adds a format, a location, a
corruption path, and a migration for a value that is cheap to recompute.

### D9: The draft write preserves an occupied composer and needs a live session

The plan handoff reuses the composer draft mechanism, whose write replaces the composer contents. Both
draft actions therefore

- read the target composer before writing, and when it holds text, append the plan after a blank line
  and say so in the confirmation step before the user confirms;
- resolve the session at activation and again at write time, and when no live session resolves, disable
  both draft actions with the reason, keep the plan visible and selectable, and report nothing as
  handed off;
- report the plan as handed to the session only after the write succeeded.

The page has no other write route: no install, no pin write, no restart, no state mutation.

### D10: The plan text is deterministic

Generated from the sorted selected rows: repository work first, then machine work, each line carrying
the current value, the target, the exact command or edit, and the row's documented follow-up steps,
followed by the two effects the plan will not cause (nothing installed yet; a global install needs an
application restart). The follow-ups include the matching `dependencies.yml` pin edit before any
`gen`/`build`/`validate` step. The vendored OpenSpec assets row names the `openspec-cli` inventory row,
its `prerequisiteCoverage` command, and the documented install command even when the CLI row is not
selected; selecting only the CLI row also names the assets inventory entry and the update script, so
the CLI never moves without its assets. The Codex CLI row names the `codex-fork` row's bundled
`@openai/codex` version and NOTICE. Every version string is validated against its row's shape and
every link against an `https` allowlist before it can reach the text, and the text never carries a
command an upstream supplied.

## Risks / Trade-offs

- **An occupied draft could be overwritten** -> append plus a stated confirmation (D9), with a test that
  text entered before confirmation survives.
- **GitHub's unauthenticated limit (60 requests/hour per IP)** -> a `commit` row costs four and two
  `release` rows share the host; the check is once per run, and a rate-limited response is
  `could not check` with a retry. A commit row that runs out of its allowance or cannot complete the
  compare reports could not check; `needs a decision` is reserved for a confirmed divergence.
- **Ancestry is the only ordering authority** -> the compare call may fail, exceed the deadline, or hit
  the API's commit-depth limit; the row then reports could not check or a decision rather than ordering
  by timestamps, which are not monotonic.
- **Prerequisite coverage is declared, not scanned** -> the coverage list is maintained by hand, so
  validation proves every listed prerequisite has a row and that its document still names its command; a
  brand-new prerequisite written into a document alone is caught by review, not by the validator. That is
  the accepted limit of this class, and it is why the list, the rows, and the documents are reviewed
  together.
- **A hand-maintained range can be wrong** -> validation catches pin drift and normalizes bounds, not a
  too-wide range; each range is reviewed in the change that bumps its pin.
- **The count can be stale by design** -> the label carries the last completed check and the page states
  its timestamp; before the first check the label says none has run.
- **A fork's rebase drifts silently** -> the `fork` row compared against the upstream package version
  makes the drift visible, and the refresh command is the fork's documented procedure.
- **Upstream metadata is untrusted** -> versions are shape-validated, links are `https`-only, redirects
  are refused (D8), and no upstream-supplied command reaches the draft (D10).

## Risk posture

- **Deployment model**: one owner-operated Windows machine; the plugin runs inside that machine's DSH
  profile Host and serves one local UI origin. No remote service, no multi-tenant surface, no shared
  database.
- **Threat model**: outbound HTTPS to four public read-only endpoints (npm registry, PyPI, GitHub
  releases and tag refs, nodejs.org) with no credentials and no user data in the request, redirects
  refused; responses are untrusted input used only for displayed versions, links, and plan text; the
  single write path is one composer draft in the user's own session.
- **Data loss here**: an unsent composer draft replaced by the handoff. Nothing else persists: the
  snapshot is in memory and the inventory is committed source.
- **Security exposure here**: a registry redirect to an unlisted origin, a malicious response rendered
  as markup or injected into the draft as a command, and a copied global-install command that installs
  something other than the named package. Constrained by `redirect: 'manual'`, shape validation, an
  `https` link allowlist, and by never putting an upstream-supplied command in the text.
- **P1 defect budget**: this change intends to fix three P1 defects (partial-failure rendering, budget
  exhaustion behavior, occupied-draft preservation) and introduces no new P1 intent beyond them.

## Migration Plan

Additive and reversible: one new package, one fragment row, one root project reference, one generated
setup patch, one validator, documentation. Rollback is a version downgrade or disabling the row;
nothing persists, so no cleanup. `pnpm gen` regenerates the setup bundle and its vendored tree;
`pnpm validate:repo` then enforces pin agreement and inventory completeness for every derived class.
