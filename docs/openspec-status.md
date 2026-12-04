# OpenSpec status

The accepted requirements live in `openspec/specs/*/spec.md`; this page records how they got there,
which archive entry holds the history, and the owner follow-ups that outlive a change.
[AGENTS.md](../AGENTS.md) carries the workflow summary. Active changes under `openspec/changes/` are
not part of this history until they are archived.

## Accepted requirements and change history

`openspec/config.yaml` requires **English** for all artifacts and keeps structural headings and
SHALL/MUST keywords in English. The main specs under `openspec/specs/` hold the accepted
requirements: `portable-setup` and `plugin-market` were synced from the parent change on 2026-10-25,
the archived `2026-10-25-add-ponytail-skill-plugin` change added `packaged-skills` plus its
`portable-setup` amendment, an earlier change added `mcp-adapters` and amended `portable-setup`'s
dependency-containment requirement, the archived `2026-10-26-add-nuphus-mcp-plugin` change added the
strict-confirmation requirement to `mcp-adapters`, the archived
`2026-10-26-add-working-ruleset-plugins` change added `session-guidance` and relaxed `mcp-adapters`'
approved-adapter-target rule so a code-bearing bundle may mount the approved adapter row, the
archived `2026-10-26-add-openspec-skills-plugin` change added `openspec-skills` and the packaged
`@dsh-setup/plugin-openspec` bundle, the archived `2026-10-26-add-delegation-rules` change added
`delegation-rules` and `codex-subagent`, the archived
`2026-10-26-add-codex-bundle-and-target-options` change bundled the Codex CLI and added per-target
model/reasoning effort, the archived `2026-10-26-fix-delegation-thread-scope` change scoped the gated
reviews to the change's owning thread, and the archived
`2026-10-26-fix-delegation-async-and-review-session` change made review delegation asynchronous with
explicit task selection, stable reviewed inputs, and Codex review-thread reuse. The archived
`2026-10-27-add-one-line-installer` change added the one-line install and update contract to
`portable-setup`: the documented pipeline form must not terminate the caller's session, rerunning the
command updates to the newest release, and the installer verifies the resolved version against the
installed one. The archived `2026-10-27-fix-delegation-foreign-change-digest` change made the
turn-start baseline and the turn-end snapshot owner-only and moved missing or unreadable change
artifacts out of the worktree digest into a per-change hint that names the change and its owner. An
archived 2026-10-28 change added the optional `disabled` fragment row field and amended
`session-guidance` and `mcp-adapters`, and the archived `2026-10-28-add-goal-continuity` change added
`goal-continuity`, the loop-guard machine-readable abort cause, and the goal-round guidance in
`session-guidance`. The archived `2026-10-28-lazy-only-mcp-servers` change made both MCP bundles
guidance-only and configured `nuphus-mcp` and `serena` in the shipped lazy row: no static
`@deepseek-ai/dsh-mcp-client` row is mounted, the dogfood check treats the retired
`dsh-setup-nuphus-mcp`/`dsh-setup-serena` rows as absentable, and the Serena trigger is narrowed to
large-file/cross-file refactors at 200 estimated tokens. Its live one-home guard check (task 6.4) is
deferred to a future throwaway-profile session.

The latest archived changes on 2026-10-29 are `add-hindsight-memory`, which added the bundled Hindsight
memory integration and the `hindsight-memory` spec, `add-goal-block-review`, which added the
goal-continuity block-review gate, the read-only `goal-reviewer` preset, and the user-only blocker
guidance to `session-guidance`, `adopt-agent-best-practices`, which added the `verification-gate`
bundle, the AGENTS.md instruction budget and its split into `docs/contributing.md` and this page, the
plan checkpoint, and the parallel-writer isolation guidance, and `fix-delegation-review-build-inputs`,
which made the reviewed worktree inputs the git-visible set. `add-hindsight-memory` tasks record 25/28
and the three live owner checks (clean-machine install, isolated-profile acceptance, live desktop
install) remain open. Earlier archived changes on 2026-10-28 are `add-goal-continuity`, `add-lazy-mcp`,
and `ship-serena-disabled`. Archived changes on 2026-10-27 are `add-admin-indicator` (authenticated
shortcut POST with native Toast; restart behind the default-off `restart` row flag pending live UAC
verification), `add-loop-guard`, `fix-delegation-session-scope`, `fix-delegation-test-run-flake`, and
`publish-first-market-index`. Cite `openspec/specs/` for accepted requirements and an archived
change's delta specs for its history.

The `add-task-lane-guidance` change added the portable task-lane guidance addendum to
`openspec-skills`: the propose, update-change, and apply-change bodies append a plugin-owned asset
outside the pinned directory before the adapter note, the release-pinned update contract now
distinguishes vendored upstream content from plugin-owned runtime additions, and the change carries
9/9 portable task approvals. The temporary project-local lane rule in `openspec/config.yaml` was
removed.

The archived `2026-10-30-add-lane-boundary-gate` change carries 8 tasks and 8/8 portable task
approvals; it extends `@dsh-setup/plugin-delegation-rules` inside the existing plugin rather than
adding a row or a plugin: `lane-boundary` becomes the seventh trigger, the shipped `lane-fanout`
note rule turns a completed `tasks.md` lane into a fan-out decision, the steer prints one ready
`subagent` call per remaining lane, and the ordinary `task_progress` note is the serial escape.
Lane shape comes from the level-2 headings the task-lane guidance already requires, and parsing
fails open on a plan without lanes. The setup composition is unchanged.

The archived `2026-10-30-add-snapshot-task-review` change carries 9 tasks and 9/9 portable task
approvals; it moves a task-scoped review onto an immutable detached-worktree snapshot built from the
exact review input set and a frozen change directory, so a write during a run no longer discards the
verdict. The digest is the content tree plus the frozen artifact digest, the lease-backed snapshot
lifecycle removes the checkout on settle and sweeps leftovers, and the live-worktree mutation guard
remains for whole-scope reviews and the fallback. It ships inside
`@dsh-setup/plugin-delegation-rules` with no composition change.

The archived `2026-10-30-fix-delegation-review-fallback` change carries 5 tasks and 5/5 portable task
approvals; it keeps the reviewed change's `reviews/` approval directory out of the Git-visible
reviewed input set, so a portable task `PASS` can no longer discard a concurrent live or fallback
review with `reviewed inputs changed`. A skipped task snapshot now names its bounded reason in the run
detail while it runs and after it settles, including the missing `.dsh/` ignore rule and its fix, and
the default `timeouts.review` rises from 10 to 20 minutes. It ships inside
`@dsh-setup/plugin-delegation-rules` with no composition change.

The 2026-10-29 changes archived with release v0.13.2 are `add-review-approval-gate`, which added
portable task approvals, change-level coverage, the archive gate, and the pre-push/CI audit
(`review-approval` spec and `delegation-rules` amendments; 24/24 portable PASS records),
`add-hindsight-export`, which added the default-on durable export to a private Git repository and the
manual restore path (`hindsight-memory` amendments; 18/18 records), and `add-codex-advisor-rule`,
which added the manual advisor rule and the shipped strong Codex targets (`delegation-rules`
amendments; 6/6 records). The Hindsight change's owner acceptance used a throwaway Hindsight home and
a dedicated pg0 database, and the live configuration exported and pushed three banks; the installed
desktop profile remains at 0.12.0 until the owner installs 0.13.2.

Release workflow retries: the v0.13.0 tag failed the CI unit tests on the restore short/long
checksum walk and the missing push-rebase identity; v0.13.1 fixed the identity but the restore tests
still failed on short (8.3) Windows paths; v0.13.2 derives archive-relative entries from the bank
folder name and is the published release. The v0.13.0 and v0.13.1 tags remain failed, unpublished
tags.

Before archiving, the parent delta restated `Dependency-contained plugins` and `No secrets or machine
data` as MODIFIED with the current main-spec text (the later amendments), so the archive applied
without spec changes.

The changes archived on 2026-10-30 are `add-answer-page-skill`, which added the `answer-pages`
capability and the `@dsh-setup/plugin-answer-page` bundle (the vendored `answer-me-with-html` v0.5.10
skill with its `am.mjs` runtime and license, workspace-only `.tmp/answers/` output, an offline render
with the update check disabled, and a scan exception bounded by the provenance lock) and amended
`packaged-skills` so an always-on ruleset is optional and the vendored runtime and license are part of
the pin; `add-effort-tiers`, which added the shipped `reasoningEffort: max` owner default and the
`worker-fast`/`worker-deep` in-process worker targets with two manual `answer` rules and a selection
policy in the bundled skill; `add-goal-round-retro`, which added the goal-continuity speed review
(round cost metrics, one read-only review child per qualifying goal round, a bounded next-round brief,
a follow-through gate, the shared `goal-reviewer` preset, and the `speedReview` off switch); and
`add-lane-assignment-ledger`, which added the `lane-assignment` trigger with a session-scoped lane
ledger, `lane-tag` worker evidence, a per-lane `task_progress` serial escape, and the deprecation of
`lane-boundary` while the shipped `lane-fanout` rule moves to the new trigger.

The archived `2026-10-31-add-observability` change carries 19 tasks and 19/19 portable task
approvals; it added the `observability` capability and the `@dsh-setup/plugin-observability` bundle: a
Conversation dashboard derived on demand from session logs (health verdict, KPI strip, activity/error
chart, plugin health cards grouped by attention, tool distribution, collapsed blind spots, and at most
five metadata-only recent traces per row), the shipped per-plugin signal map in the setup owner
defaults, and the abort-token rule that keeps streamed model text out of row ids and labels. It amends
`portable-setup` with the signal-map default and adds no telemetry pipeline or second log.

The archived `2026-10-31-add-observability-outcomes` change carries 35 tasks and 35/35 portable task
approvals (the owner verified the view in the running Desktop app after an external install); it
extended the `observability` capability from a signal dashboard into an outcome view derived from the
same session logs: episodes from human messages with the configurable idle gap and joined subagent
children, window accounting by start versus work by event time with cutoff labels, token and cost
metrics with coverage, quality/speed/autonomy summaries, scorecards with goals and eligibility matched
cohorts, baselines (previous equal window or previous completed session), the declarative hypothesis
catalog with guardrails and per-window evaluation, data-quality coverage, the serial-long-run attention
finding, and the four sub-views (Overview, Plugins, Tasks, Hypotheses). It also added the shipped row
goals, eligibility predicates, and two default hypotheses to the setup owner defaults, and bounded the
view's cost: the hypothesis windows load only for their tab, the session baseline probe stops at the
first completed candidate, and a short-lived report cache serves a repeated view switch. The delta
added 16 and modified 7 requirements in `openspec/specs/observability/spec.md`; the owner follow-up is
the archive index entry below.

The archived `2026-10-31-add-observability-outcomes` change carried the performance follow-ups as
commits on top of the reviewed tasks (lazy hypothesis windows, the bounded baseline probe, the report
and client caches, and the Overview's masonry layout), so its review records cover the change text
while the follow-ups are recorded in the git history (`a7143ad`, `d24ccee`, `16a6dd6`).

The changes archived on 2026-10-31 are `improve-observability-actionability`, which sharpened
`observability` into an action surface: a failure list with severity (`turn failure`, `turn cut`, `tool
failure`) and per-turn recovery, session titles, per-tool call outcomes that keep the failing share
inside the call count, inspector/session/prefilled-draft actions with copy-only degradation, declared
`trigger` sentences and `mounted` readiness for shipped rows checked against the live prompt and skill
registries, and proportional stacked tool bars (15 tasks, 15/15 portable approvals; the owner verified
the view in the running Desktop app), and
`replace-rare-triggers-with-work-checkpoints`, which removed the goal-continuity speed review and the
shipped `task-progress`/`lane-fanout` delegation rules, and added the `work-checkpoints` capability
delivered by the existing goal-continuity bundle: the substantial-pause trigger and bounded non-waking
request, the `work_checkpoint` tool with its atomic local record, the close gate with the shared
`UNCHECKED` cap, the parallel-action gate with the tagged-worker or serial-reason escape, the
goal-as-work-unit and checkpoint clauses in the always-on contract within the 1500 estimated-token
budget, and the `work_checkpoint` observability attribution (19 tasks, 18/19 portable approvals).

The change archived on 2026-11-19 is `fix-review-run-liveness`, which made review liveness the
executor's state: a review run is live only while the scheduler holds its attempt or the advance is
admitting it, a run whose executor returned early is a waiter that stays open and is re-advanced at
its session's next close, a duplicate admission settles `cancelled` naming the covering run, a start
covers only a live run, `status` names `live`/`waiting on <runId>`/`orphaned`, and restart recovery
reconciles a published verdict from its authoritative record (the portable approval stands in when the
local record was interrupted), supersedes interrupted predecessors, and reclaims a completion whose
approvals arrive after startup (16/16 portable approvals; the whole-worktree and whole-spec reviews
passed). The `workflows` main spec carries the three added requirements and the updated restart and
model-interface requirements.

The change archived on 2026-11-19 after it is `show-review-status`, which made review state visible
on every surface: the workflows summaries service and the live read (with the waiting and orphaned
states), the OpenSpec change-list `review` field, the card's spec/task review line with its live and
waiting units, the four-second workspace liveness read that pauses while hidden and re-reads the list
once on a settlement, and the sidebar session-row review indicator (16 tasks, 16/16 portable
approvals; the indicator and the card line were verified live in a throwaway `DSH_HOME`). It added
the `openspec-panel` review-state requirements and the `workflow-observability` indicator and
liveness-read requirements.

Follow-up `show-review-status` card layout (v0.48.1, no new requirement): the phase tag moved out of
the card head into one labels row under the progress bars, the `Review` heading disappeared, settled
task coverage became a second progress bar (`10/16 tasks reviewed`) beside the implementation bar, the
review bar appears once a task is checked and keeps the missing task numbers in its tooltip, and the
card's plugin-drawn border ring was replaced with the shipped loading glyph. The labels row carries
the phase and the review units only; `reviewUnits` no longer returns the settled task unit. The
existing `Review state on a change row` and `Visual hierarchy and theme conformance` requirements
still hold, so no spec delta was needed.


## Archive queue (ROI order)

The unarchived changes, cheapest first by remaining open tasks. Each needs its own adoption receipt
(`/workflows adopt <change>`) and the current reviews; a batch of verified changes releases once.

| Change                          | Open | Next step                                       |
| ------------------------------- | ---- | ----------------------------------------------- |
| add-reviews-panel               | 1    | final task/spec reviews, then adopt and archive |
| enforce-lane-parallelism        | 0    | adopt and archive (valid, two task approvals)   |
| add-autonomy-loop               | 1    | full gate in a quiet window, then adopt         |
| add-recommended-autonomy        | 2    | gate, confirm autonomy archived, then adopt     |
| add-worktree-cleanup            | 2    | gate, then adopt                                |
| add-setup-settings-page         | 2    | gate, then adopt                                |
| add-dependencies-dashboard      | 3    | gate, then adopt                                |
| fix-review-autostart            | 3    | gate, then adopt                                |
| resume-review-run-after-restart | 8    | implement the remaining tasks                   |
| add-telegram-assistant-stream   | 10   | implement the remaining tasks                   |
| add-telegram-bridge             | 11   | implement the remaining tasks                   |
| fix-decision-acknowledgment     | 6    | implement from the proposal                     |
| add-session-notifications       | 9    | implement from the proposal                     |
| add-telegram-owner-and-instance | 27   | implement from the proposal                     |
| rebrand-to-dsh-studio           | 40   | implement from the proposal                     |

## Archive index

Every directory under `openspec/changes/archive/`, with its recorded task count at the time this page
was written (2026-11-10). Read the entry's `proposal.md` and `design.md` for what it changed, and its
`tasks.md` for the open boxes.

| Change                                                   | Recorded tasks |
| -------------------------------------------------------- | -------------- |
| `2026-10-25-add-ponytail-skill-plugin`                   | 15/15          |
| `2026-10-26-add-codex-bundle-and-target-options`         | 15/19          |
| `2026-10-26-add-delegation-guidance`                     | 6/6            |
| `2026-10-26-add-delegation-rules`                        | 51/61          |
| `2026-10-26-add-nuphus-mcp-plugin`                       | 8/8            |
| `2026-10-26-add-openspec-skills-plugin`                  | 16/16          |
| `2026-10-26-add-portable-dsh-setup`                      | 32/35          |
| `2026-10-26-add-rtk-token-workflow-guidance`             | 12/12          |
| `2026-10-26-add-serena-always-on-guidance`               | 11/11          |
| `2026-10-26-add-serena-mcp-plugin`                       | 11/11          |
| `2026-10-26-add-working-ruleset-plugins`                 | 21/21          |
| `2026-10-26-fix-delegation-async-and-review-session`     | 8/10           |
| `2026-10-26-fix-delegation-thread-scope`                 | 6/8            |
| `2026-10-27-add-admin-indicator`                         | 12/12          |
| `2026-10-27-add-loop-guard`                              | 19/19          |
| `2026-10-27-add-one-line-installer`                      | 8/8            |
| `2026-10-27-fix-delegation-foreign-change-digest`        | 4/4            |
| `2026-10-27-fix-delegation-session-scope`                | 14/14          |
| `2026-10-27-fix-delegation-test-run-flake`               | 4/4            |
| `2026-10-27-publish-first-market-index`                  | 8/8            |
| `2026-10-28-add-goal-continuity`                         | 22/24          |
| `2026-10-28-add-lazy-mcp`                                | 29/29          |
| `2026-10-28-lazy-only-mcp-servers`                       | 25/26          |
| `2026-10-28-ship-serena-disabled`                        | 5/5            |
| `2026-10-29-add-goal-block-review`                       | 17/18          |
| `2026-10-29-add-hindsight-memory`                        | 25/28          |
| `2026-10-29-add-codex-advisor-rule`                      | 6/6            |
| `2026-10-29-add-hindsight-export`                        | 18/18          |
| `2026-10-29-add-review-approval-gate`                    | 24/24          |
| `2026-10-29-adopt-agent-best-practices`                  | 20/21          |
| `2026-10-29-fix-delegation-review-build-inputs`          | 11/11          |
| `2026-10-29-add-task-lane-guidance`                      | 9/9            |
| `2026-10-30-add-lane-boundary-gate`                      | 8/8            |
| `2026-10-30-add-answer-page-skill`                       | 15/16          |
| `2026-10-30-add-effort-tiers`                            | 11/11          |
| `2026-10-30-add-goal-round-retro`                        | 10/10          |
| `2026-10-30-add-lane-assignment-ledger`                  | 8/8            |
| `2026-10-30-fix-delegation-review-fallback`              | 5/5            |
| `2026-10-31-add-observability`                           | 19/19          |
| `2026-10-31-add-observability-outcomes`                  | 35/35          |
| `2026-10-31-improve-observability-actionability`         | 15/15          |
| `2026-10-31-replace-rare-triggers-with-work-checkpoints` | 18/19          |
| `2026-11-05-guarantee-work-gates`                        | 14/14          |
| `2026-11-05-add-openspec-panel`                          | 18/18          |
| `2026-11-05-widen-dsh-support-to-engine-range`           | 5/5            |
| `2026-11-05-redesign-openspec-panel`                     | 14/14          |
| `2026-11-07-add-workflow-observability`                  | 23/25          |
| `2026-11-07-harden-review-queue`                         | 17/17          |
| `2026-11-07-add-openspec-live-list`                      | 7/7            |
| `2026-11-07-learn-from-review-findings`                  | 23/23          |
| `2026-11-09-add-workflow-obligations`                    | 36/36          |
| `2026-11-09-add-section-scoped-task-review`              | 10/10          |
| `2026-11-09-add-workflow-editor`                         | 24/27          |
| `2026-11-10-retire-legacy-gates`                         | 17/21          |
| `2026-11-13-simplify-codex-subagent`                     | 13/13          |
| `2026-11-13-widen-answer-page-policy`                    | 8/8            |
| `2026-11-19-fix-review-run-liveness`                     | 16/16          |
| `2026-11-19-show-review-status`                          | 16/16          |

## Review approval: the v0.12.0 exception and the pre-cutoff baseline

The repository opts in to the archive approval gate with `openspec/review-approval.json`
(`archiveGate: true`, `taskRule: task-review`, cutoff `v0.12.0`). `pnpm reviews:check --all` reports
two accepted, non-enforced categories and enforces everything else:

- **The v0.12.0 exception**: the three changes archived at the `v0.12.0` tag carry no per-task
  portable records and are not backfilled: `add-goal-block-review` (17 checked tasks),
  `adopt-agent-best-practices` (20), and `fix-delegation-review-build-inputs` (11) — 48 checked tasks
  in total. Their evidence is a post-hoc integration review `PASS` for each change (verdict `PASS`,
  target `codex-subagent`) in the `review-v0-12-0` git worktree's
  `.dsh/delegation/integration-review/<change>/integration.json`, after the fixes on branch
  `review-v0-12-0` (`6b4e4f9 fix: address v0.12.0 integration review findings`). The worktree
  evidence is not copied into this repository.
- **The pre-cutoff historical baseline**: every archive whose first archive commit is an ancestor of
  the `v0.12.0` tag is reported with its checked-task count and no retroactive records, and is not
  enforced. `add-hindsight-memory` (25 checked tasks) is the most recent of these; the `--all` output
  lists the whole baseline.

A change archived after the cutoff, or a later modification of any archive, is checked under the
normal rule and fails without a portable task-review `PASS` for every checked task. The three
v0.13.2 archives are post-cutoff and carry 24/24, 18/18, and 6/6 portable PASS records; later
2026-10-29 archives, including `add-task-lane-guidance` (9/9), are checked under the same rule. The
rule, the portable record, and the audit commands are in [review-approval.md](review-approval.md).

## Open owner follow-ups

Release B (`retire-delegation-rules`) completes the two-release review-runtime migration:
`workflows` is the only review and gate owner. It deletes the delegation plugin, its row, its docs
page, skill, observability row, legacy prompt copies, and local-store approval fallback, folds the
plugin's requirements into `workflows` and `review-approval`, and keeps the committed approvals and
audit modes unchanged. A profile that still carries an orphaned patch entry for the removed row loads
with that entry ignored and mounts no such row, and migrates its intent to the workflow `reviewers` map
and the shipped definitions; a local `.dsh/delegation/**` record cannot become an approval; rollback is
a version downgrade to the last Release A build. See
[workflows.md](workflows.md#migration-and-rollback).

The Release B spec gate is `openspec validate retire-delegation-rules --strict`. `openspec validate
--all --strict` still reports 12 pre-existing capabilities whose requirement bodies exceed 500
characters (the repository baseline, not introduced by Release B), so the 3.3 verify records that
baseline here instead of rewriting unrelated accepted specs.

The archived parent change (`2026-10-26-add-portable-dsh-setup`) tasks record 32/35. Open owner
follow-ups: 7.1 first published release/tag verification, 7.4 second release update visibility, 8.1
clean-machine rehearsal. (7.2 dogfood verification, 7.3 commit-pinned throwaway-profile install, and
9.4 the committed `pnpm dogfood` command are done.) Keep `docs/` consistent with spec changes; the
design's D8 layout is stale about the Client bundle path (actual: `lib/client.js`, not
package-root `client.js`). Trust the code and [plugins.md](plugins.md).

The archived `2026-10-27-add-one-line-installer` tasks record 8/8; its remaining owner step is a live
run of the documented one-liner from an external PowerShell window, after the dogfood round-trip
against a copy of the desktop profile passed.

The archived `2026-10-27-fix-delegation-foreign-change-digest` tasks record 4/4; its Host fix is in
the committed `lib/` and the vendored setup copy, so a linked profile picks it up after a full
restart, while other machines need a separate release of the setup bundle.

The archived `2026-10-28-add-goal-continuity` tasks record 22/24; the open 8.2 live owner acceptance
was partially run (post-restart load, pause/resume, and goal-driver continuation passed; the non-goal
Stop, restart-default, and terminal-stop checks were not all exercised) and the optional 8.3
forced-reset check was not run. The plugin is in the setup bundle; completing live acceptance remains
an owner follow-up.

The archived `2026-10-26-add-delegation-rules` tasks record 51/61; the open 8.x tasks are the live
DSH-profile acceptance (real review/patch/gate/non-Codex target). Codex sign-in, a completed
app-server turn, and the standalone `.cmd`/`.exe`/PATH/status probe are verified.

The archived `2026-10-29-add-hindsight-memory` tasks record 25/28; the open 4.7, 6.2, and 6.5 checks
are the clean-machine install, isolated-profile live acceptance, and live desktop install
respectively.

The archived `2026-10-29-add-goal-block-review` tasks record 17/18; the open 6.3 live owner acceptance
needs a full quit and relaunch after the release: a real goal with an authorized code alternative
continues on a denied block, a genuine restart block is allowed with the exact action, a standing grant
prevents a repeated permission block, a premature goal-round block spends no review, a below-threshold
direct-human continue turn is reviewed, the reviewer allowlist excludes global mutation tools, and the
local record is present.

The archived `2026-10-29-adopt-agent-best-practices` tasks record 20/21; the open 5.3 live owner
acceptance needs a full quit and relaunch plus `commands` on the profile row: a source edit without a
successful check is refused with the named command, a successful check allows the close, and the ninth
consecutive refusal closes with the unverified notice.

The archived `2026-10-29-fix-delegation-review-build-inputs` tasks record 11/11; the remaining owner
step is the live re-acceptance on the affected Rust repository. After a release and install, run two
task-review delegations while `cargo check` runs and confirm two `PASS` results with the second reused
from its record.

The archived `2026-10-29-add-review-approval-gate` tasks record 24/24; the full audit, the portable
records, the hook installer, and the CI steps are committed. After installing 0.13.2 externally, run
the live archive-gate acceptance in a throwaway workspace (deny without a portable PASS, allow with
one, and confirm the pre-push/CI refusal), then archive the next change through the live guard.

The archived `2026-10-29-add-hindsight-export` tasks record 18/18. The first real export and push are
recorded at export-repository commit `8178372` (three banks); the owner acceptance used a throwaway
Hindsight home and a dedicated pg0 database and passed. After installing 0.13.2, confirm the automatic
exporter runs in a real session and pushes the project bank; the machine-local export configuration
and the private remote are already validated.

The archived `2026-10-29-add-codex-advisor-rule` tasks record 6/6. After installing 0.13.2, smoke-test
one `delegate(rule: "advisor", ...)` call and confirm the account can use the shipped `codex` /
`codex-write` defaults (`gpt-6-astra`, `xhigh`); override those targets in the profile if the model is
unavailable, leaving `codex-astra` for the advisor.

The archived `2026-10-29-add-task-lane-guidance` tasks record 9/9. After installing v0.15.0, load
`openspec-propose` in a workspace and confirm the task-lane addendum appears before the adapter note;
this live check remains an owner step.

The four changes archived on 2026-10-30 shipped in v0.17.0 (tag on commit `73ae017`) and were
installed on the desktop profile the same day. The live acceptance passed: the profile lists
`@dsh-setup/setup` 0.17.0 and keeps its own `cordis.patch.yml` untouched; the `dsh-setup-answer-page`
row mounts and its `answer-me-with-html` skill appears in the catalog; a real page rendered with the
installed CLI into `.tmp/answers/` (132 KB, presented as a card, with no write under the home or
temporary directory); the delegation status lists `worker-fast` / `worker-deep` and a live
`worker-fast` answer returned; and the installed patch carries `speedReview`, the `goal-reviewer`
preset row, and `lane-fanout` with `lane-assignment`. That satisfies the intent of
`add-answer-page-skill` task 6.2; its archived box stays unchecked because editing an archive would
need its own task-review record. The remaining owner step is the goal-continuity live acceptance: a
real goal with an expensive round that shows the brief, the worker start and the follow-through gate.
The v0.17.0 release workflow passed the published-CLI `validate:composition` and `validate:installer`
steps after one re-run of a flaky `hindsight` export-push test, so the earlier local registry failure
did not affect the release and needs no follow-up.

The `2026-10-30-fix-delegation-review-fallback` change shipped in v0.17.1 (tag on commit `4dd1e0b`)
after the release workflow passed both supported DSH versions and the publish job. The published index
at https://sergey-akhalkov.github.io/dsh-setup/index.json returns HTTP 200, lists
`@dsh-setup/setup` and `@dsh-setup/plugin-delegation-rules` at 0.17.1 with the release commit, and
retains the earlier versions. The owner install of v0.17.1 remains the step that activates the 20-minute
review default and the fallback detail; the live fallback text needs a repository that does not
gitignore `.dsh/`, so it is verified by the shipped tests and awaits the next such repository.

The `2026-10-31-add-observability` change shipped in v0.18.0 (tag on commit `56c5590`) after the release
workflow passed DSH 0.2.1-rc.3 and 0.2.1-rc.5 and the publish job. The published index returns HTTP 200,
lists `@dsh-setup/setup` and the new `@dsh-setup/plugin-observability` at 0.18.0 pinned to that commit,
and retains every earlier setup version. The owner installed the dashboard during the change and
accepted it; installing the published 0.18.0 from the market is the step that keeps the desktop profile
on the tagged build.

The archived `2026-10-31-replace-rare-triggers-with-work-checkpoints` tasks record 18/19; the open 10.3
is the post-install measurement for one to two weeks (eligible turns by the trigger definition, the
checkpointed share, the parallel share and worker-start conversion, the serial rate, UNCHECKED cap hits,
and median steps and wall time against the pre-change baseline), with the keep/tune/revert decision
recorded in its task review. The comparison baseline is `.dsh/work-checkpoint-baseline.json` (gitignored
local scratch): 12 root sessions over 14 days, 21 closed substantial pauses, 10 followed by a next turn,
5 next-turn worker starts, median 51 steps and 967,566 ms. The installed build was verified live before
archiving: the close gate refused a substantial pause with the evidence and the five questions, a
`work_checkpoint` call recorded (and replaced) the same turn file, the parallel gate refused a parallel
declaration by naming its id, and the serial amendment was accepted. The cap and the block-review
coexistence were covered by the shipped tests, as the owner accepted.

The `2026-10-31-improve-observability-actionability` and
`2026-10-31-replace-rare-triggers-with-work-checkpoints` changes shipped in v0.19.0 (tag on commit
`b920e18`) after the release workflow passed DSH 0.2.1-rc.3 and 0.2.1-rc.5 and the publish job. The
published index returns HTTP 200, lists every setup and plugin package at 0.19.0 pinned to that
commit, and retains the earlier versions. The owner's desktop profile runs the code through the linked
setup bundle; installing the published 0.19.0 from the market (or re-running the installer from an
external PowerShell with the app closed) is what makes the tagged build the installed one.

The `2026-10-31-add-observability-outcomes` change shipped in v0.20.0 (tag on commit `0e20823`) after
the release workflow passed DSH 0.2.1-rc.3 and 0.2.1-rc.5 and the publish job, and the `validate`
workflow on `main` passed. The published index returns HTTP 200, lists every setup and plugin package
at 0.20.0 pinned to that commit, and retains the earlier versions. The release also carries the
installer fix that selects the setup bundle last when the CLI adds only the dependency. The owner's
desktop profile runs the code through the linked setup bundle; installing the published 0.20.0 from the
market (or re-running the installer from an external PowerShell with the app closed) is what makes the
tagged build the installed one.

The `2026-10-31-add-goal-question-review`, `2026-10-31-add-process-timeline` and
`2026-10-31-decompose-before-apply` changes were implemented in one session by five parallel lane
workers and committed as `40c0ca8`; the archived tasks record 11/11, 7/7 and 16/16, every checked task
carries a portable task-review PASS (11, 7 and 16 of them), and `openspec archive` synced the deltas
into `goal-continuity` (+3 requirements, 3 modified), `observability` (+2), `delegation-rules` (+2),
`openspec-skills` (1 modified), `session-guidance` (+2) and `work-checkpoints` (+1, 5 modified). The
goal-continuity review now has a second subject: an `ask_user_question` in an active goal round is
denied when an authorized route lets the agent decide (new `blockReview.reviewQuestions`, default
true), records keep the `block` or `question` subject, and the mid-turn checkpoint counts steps per
turn, asks once per `stepInterval` (default 40), requires a `bottleneck` for `continue`, and accepts
only a fresh checkpoint at the close. The observability change adds a pure process timeline, the
process summary, and the Overview panel with its concurrency axis, step-rate strip and summary table.
The gate was green before archiving: `pnpm check` (1469 tests), `pnpm gen:check` (324 files),
`validate:repo`, `validate:composition`, `validate:installer`, `pnpm dogfood`, and a repeat
`pnpm build` plus `pnpm gen` left no diff. Four review rounds returned 12 P1 findings in total, all
fixed with regression tests before their PASS. No release followed; installing the next release from
the market (or re-running the installer from an external PowerShell with the app closed) is the owner
step that activates the shipped defaults.

Those three changes shipped in v0.21.0 (tag on commit `cc178fd`) after the release workflow passed
DSH 0.2.1-rc.3 and 0.2.1-rc.5, the publish job and the Pages deployment, and the `validate` workflow
on `main` passed. The published index returns HTTP 200, lists all 18 setup and plugin packages at
0.21.0 pinned to that commit, and retains the earlier versions. The owner's desktop profile runs the
code through the linked setup bundle; installing the published 0.21.0 from the market (or re-running
the installer from an external PowerShell with the app closed) is what makes the tagged build the
installed one, and it is also the first live check of the question gate and the Process panel.

The `2026-11-02-add-plan-bottleneck-checkpoints` change was implemented in one session by three
lanes (goal-continuity in the lead, the always-on working contract, and observability) and archived
after ten task-review rounds; the archived tasks record 20/20 and every checked task carries a
portable task-review PASS. `openspec archive` synced the deltas into `work-checkpoints` (+4
requirements, 6 modified), `session-guidance` (3 modified) and `observability` (+1, 1 modified).
The checkpoint tool is now v2: a lane plan with owners, scopes, states and blocking ids, a bottleneck
with an executable remedy, a parallel obligation computed from the plan, a bottleneck-age refusal
with a route-change escape, stalled-lane evidence in the request, and a session-wide record revision
that a failed write cannot fake. The `work_checkpoint` schema break rejects `parallel`,
`serialReason`, `remaining` and `speedup` with the replacement named; local v1 records stay
readable. The observability row now derives parallel share, blocked-lane rate, remedy resolution and
dispatch per checkpoint, and exposes `parallel-share` and `remedy-resolution` in the hypothesis
catalog. The gate was green before archiving: `pnpm test` (1600 tests), `pnpm build` with no
diff, `pnpm gen:check` (324 files), `validate:repo`, `validate:composition`,
`validate:installer`, and the change's `openspec validate --strict`. Each review round's P1
findings (path normalization across dot segments, the UNC share and drive roots, redaction versus
match identity, the age rule over owner, blocking set and lane state, failed-write persistence, and
bounded steer content) were fixed with regression tests before their PASS. `openspec validate --all
--strict` still reports long-requirement warnings across existing specs, including
`admin-indicator`; they predate this change and the repository's CI does not run that command.

It shipped in v0.22.0 (tag on commit `e05b8a6`) after the release workflow passed DSH 0.2.1-rc.3
and 0.2.1-rc.5, the publish job and the Pages deployment, and the validate workflow on `main`
passed. The published index returns HTTP 200, lists all 18 setup and plugin packages at 0.22.0 pinned
to that commit, and retains the earlier versions. The owner's desktop profile runs the code through
the linked setup bundle; installing the published 0.22.0 from the market (or re-running the installer
from an external PowerShell with the app closed) is what makes the tagged build the installed one,
and it is also the first live check of the breaking `work_checkpoint` v2 schema and the plan panel.

An installer-only bugfix shipped in v0.22.1 (tag on commit `69cbaa2`). A Hindsight daemon that owned
`127.0.0.1:8888` with a dead embedded database made the Hindsight phase throw "does not answer as
Hindsight. Stop that process", which told the owner to kill the daemon the installer manages and made
every rerun fail the same way; the supplied daemon log showed a competing start stopping the shared
`pg0` while the surviving API kept serving. `install.ps1` now resolves the listener first: an
identified Hindsight daemon is reused when healthy and stopped and started again when unhealthy; a
listener that cannot be identified as Hindsight is still never terminated, and its error now names
the owning process and path. No OpenSpec delta: this restores the documented provisioning behavior
rather than changing a requirement. The release workflow passed DSH 0.2.1-rc.3 and 0.2.1-rc.5, the
publish job and the Pages deployment; the validate workflow on `main` passed; the published index
returns HTTP 200 and lists all 18 packages at 0.22.1 pinned to `69cbaa2`, retaining 0.22.0. The
recovery path is covered by `install.ps1 -SelfTest` and a stub harness over the real
`Start-HindsightDaemon`; the live rerun on the affected PC is the remaining acceptance, since
reproducing the poisoned state here would require stopping the owner's live `pg0`.

An exporter bugfix shipped in v0.22.2 (tag on commit `4a20cab`). Every export cycle left its
transfer archive in the server's `file_storage` because the completed `export_bank` operation that
names the blob was never deleted: the live database held 6,929 archive rows (16 GB) when measured.
The exporter now deletes each completed export operation right after the download and before
unpack, commit and push; a failed delete is reported and retried by the next cycle; each cycle
sweeps completed export operations older than an hour, one page of 100 deletions per bank, walking
past recent pages; and a server without the operation routes is reported once as archive cleanup
unavailable. The change is archived as `2026-11-03-fix-hindsight-export-archive-leak` and its two
requirements are merged into the `hindsight-memory` spec. Review found and the change fixed a
NaN-timestamp sweep case, a full page of recent operations blocking the backlog, and a 404
classification that could swallow a missing route. Acceptance ran on a throwaway `pg0` instance
(archive rows returned to zero after every cycle, the relation stayed flat at 32 kB, a 150-operation
backlog drained 100 then 50, and the documented prune went 88 kB -> 88 kB -> 16 kB); the owner's
live database was only read. The release workflow passed DSH 0.2.1-rc.3 and 0.2.1-rc.5, the publish
job and the Pages deployment; the validate workflow on `main` passed; the published index returns
HTTP 200 and lists all 18 packages at 0.22.2 pinned to `4a20cab`, retaining 0.22.1. Installing the
published 0.22.2 from the market (or re-running the installer from an external PowerShell with the
app closed) is what makes the tagged exporter the installed one; until then the live daemon keeps
accumulating archives, and the manual prune documented in `docs/hindsight.md` reclaims the storage
already consumed.

An export-size change shipped in v0.23.0 (tag on commit `a088a3f`). On the owner's PC the durable
export repository had grown to 3.29 GB while the memory it protects was about 235 MB: `.git` carried
9,065 loose objects (2.85 GB) because every five-minute cycle re-committed the 187 MB
`mental_model_history.json` in full and nothing packed it, and the private remote had been frozen
since 2026-10-31 because that file crossed GitHub's 100 MB blob limit — the last pushed snapshot
carried it at 99.6 MB, the next commit at 101.0 MB, so 398 commits queued locally and every cycle
retried a multi-gigabyte push. The default export scope now drops the per-model refresh history and
the operation log unless `includeHistory` is set, every cycle that holds the repository lock packs
loose objects above 500, and a push whose range carries an over-100 MB blob — or cannot be inspected
— is skipped and reported instead of retried. The change is archived as
`2026-11-03-bound-hindsight-export-growth` and its two modified requirements are merged into the
`hindsight-memory` spec. Review found and the change fixed commit-only packing that skipped failed
and empty-bank cycles, an object-inspection failure that bypassed the guard, and a post-rebase range
that can merge two fitting files into an oversized one. Operational cleanup on the owner's PC:
7,364 orphaned transfer archives deleted and `file_storage` vacuumed (database 19.4 GB -> 292 MB and
19.4 GB -> 1.3 GB on disk at cleanup time), the export repository reset to the last pushed snapshot
and repacked (3.16 GB -> 61 MB), and the still-installed 0.22.0 exporter paused with the export
lock so it stops re-creating either problem. The release workflow passed DSH 0.2.1-rc.3 and
0.2.1-rc.5, the publish job and the Pages deployment; the validate workflow on `main` passed; the
published index returns HTTP 200 and lists all 18 packages at 0.23.0 pinned to `a088a3f`, retaining
0.22.2. Installing the published 0.23.0 (or re-running the installer from an external PowerShell
with the app closed) is what makes the bounded exporter the installed one and resumes the export;
until then the live 0.22.0 keeps its lock, and the new sweep deletes the 51 archives the paused
exporter left in `file_storage`.

The `2026-11-05-guarantee-work-gates` change carries 14 tasks and 14/14 portable task approvals; it
was implemented in one session by three parallel lane worktrees merged into `main`, with the lead
integrating the generated setup tree. It makes the three advisory guarantees machine-checked: the
shipped defaults gain the strict `lane-fanout` rule on `lane-assignment` (one tagged worker per
unassigned multi-lane lane, or a per-lane serial note naming a shared hot file, generated output, or a
serial gate); a `continue` checkpoint with a non-`lead` bottleneck must use `worker_start` or
`user_decision`, a worker start must carry both the checkpoint id and the bottleneck id, and a
checkpoint lane covering a worker-assigned task lane must be non-`lead`; and a portable task-review
PASS is bound to the marker's reviewer (`reviewerProvider: codex-subagent` here), with a `--staged`
archive audit and a tracked pre-commit hook backed by the existing pre-push and CI `--all` audits.
The gate was green before archiving: `pnpm check` (93 files, 1678 tests), `pnpm gen:check` (324
files), `validate:repo`, `validate:composition`, `validate:installer`,
`openspec validate guarantee-work-gates --strict`, and `pnpm reviews:check --all`. Seven review
rounds fixed P1 findings (user_decision remedy evidence, JSON-escaped id matching, completed-lane fire
conditions, unreadable-marker fail-closed and reviewer-bound task selection, staged-audit deletions,
rename sources and non-ASCII paths, and worker-lane path bases) with regression tests before their
PASS. Open owner follow-ups: install the published release so the shipped rule and marker binding are
live, then set `interventionAt` to the archive date and read the Observability process summary after
at least 20 episodes on each side (record the association, not proof). The review-start queue, retro
command, and all-tasks-checked policy remain separate decisions.

It shipped in v0.24.0 (tag on commit `36c356a`) after the release workflow passed DSH 0.2.1-rc.3 and
0.2.1-rc.5, the one-command installer exercise, the publish job and the Pages deployment, and the
validate workflow on `main` passed. The installer round-trip (`pnpm dogfood`) passed against a copy
of the live desktop profile without touching the live profile or the running Harness. The published
index returns HTTP 200, lists all 18 setup and plugin packages at 0.24.0 pinned to that commit, and
retains the earlier versions. The owner installs the published 0.24.0 from the market (or re-runs the
installer from an external PowerShell with the app closed); that install is what activates the shipped
strict lane-fanout rule, the stricter checkpoint remedy, and the reviewer-bound approval audit. Until
then the live desktop profile still runs the pre-change plugin, whose archive and completion gates
cannot parse the new `reviewerProvider` marker field.

The `2026-11-05-add-openspec-apply-picker` change carries 10 tasks and 10/10 portable task approvals.
It adds the plugin's first Client half: `/openspec-apply` opens DSH's native `popupSelect` shell with
one row per unfinished change in the open session's workspace, labeled with the change name and its
`completed/total` task progress, and a pick writes `/openspec-apply-change <name>` into the composer
draft without submitting. The rows come from the read-only, session-scoped
`GET /plugins/dsh-setup-openspec/changes` route, which runs the documented `openspec list --json` CLI
in the session workspace under a 10-second process-tree timeout and reports an ancestor root, a
declared store, or a default store as the no-root error instead of listing another root's changes.
The client half is inert without the client command service and the route stays unregistered on
non-Web hosts, so the six skills still ship everywhere; the new `openspec-apply-picker` spec holds the
requirements. The gate was green before archiving: `pnpm validate` (95 files, 1708 tests),
`pnpm gen:check` (327 files), `pnpm reviews:check --change add-openspec-apply-picker` (10/10 PASS,
archive-ready), `pnpm build && git diff --exit-code` on the committed tree, and `pnpm dogfood`. Review
rounds fixed a missing `lib/change-list.js` packaging entry, a client typecheck error, stale-PID
taskkill safety, cross-platform timeout tests, and a `"root": null` mapping on a non-zero exit. The
live profile's 0.22.0 delegation plugin cannot parse the marker's `reviewerProvider` field, so the
archive used the repository's 10/10 portable audit plus a temporary local marker parse workaround; the
committed marker is unchanged. Open owner follow-up: install the release that carries the picker and
open `/openspec-apply` in a workspace with an `openspec/` root.

It shipped in v0.25.0 (tag on commit `2d87c9b`) after the release workflow passed DSH 0.2.1-rc.3 and
0.2.1-rc.5, the one-command installer exercise, the publish job and the Pages deployment, and the
validate workflow on `main` passed. The first release run failed only the rc.3 unit-test job on two
pre-existing `plugin-hindsight` export-end-to-end timeouts; a full re-run passed and deployed. The
installer round-trip (`pnpm dogfood`) passed against a copy of the live desktop profile without
touching the live profile or the running Harness. The published index returns HTTP 200, lists all 18
setup and plugin packages at 0.25.0 pinned to that commit, and retains 0.24.0 and earlier versions.
The owner installs the published 0.25.0 from the market (or re-runs the installer from an external
PowerShell with the app closed); that install is what makes the picker and the reviewer-bound
delegation plugin live.

The picker route was fixed in v0.25.1 (tag on commit `fa73c09`). The 0.25.0 route was registered on
`webServer`, which the desktop shell host does not mount, so the desktop picker showed
`The OpenSpec change list request failed (404)` while the Web GUI worked. The route now registers on
the carrier-neutral `connection.fetch` registry under
`/api/plugins/dsh-setup-openspec/changes`, and the Client addresses it document-relative, the same
contract the shipped feature Fetch routes use; the Web `/api` bridge and the desktop shell carrier
both serve it, and the carrier admits origin and cookie before dispatch. A regression test covers a
host with `connection.fetch` but no `webServer`. The release workflow passed DSH 0.2.1-rc.3 and
0.2.1-rc.5, the publish job and the Pages deployment; the published index returns HTTP 200, lists all
18 packages at 0.25.1 pinned to that commit, and retains 0.25.0 and earlier. The owner installs
0.25.1 the same way; the picker then opens on both carriers.

The `2026-11-05-add-openspec-panel` change carries 18 tasks and 18/18 portable task approvals; it was
implemented in one session by two lane workers (host reads, Client panel) with the lead integrating
the generated setup tree. It adds the plugin's second Client surface and the `openspec-panel`
capability: one right-sidebar tab type opened from a Start-page guide card, a `Changes | Specs` root
view, one address-keyed tab per change with Why/Design/Specs/Tasks Markdown and per-capability delta
switching, capability tabs, the `/openspec-apply-change <name>` and `/openspec-propose ` composer
drafts without submitting, the native `page.refresh` binding, and live updates through the shipped
`file` resource provider over `workspaceFiles.changes` (300 ms debounce, last-updated fact, no polling
or plugin-owned watcher). Two read-only session-scoped Host routes serve one change's
artifacts/progress/last-modified times and the capability inventory or one spec, guarded by the
CLI-reported item plus canonical-path containment. The integration check found and fixed a real
late-service defect: the routes now register through cordis `ctx.inject`, so a Web profile whose
`connection` service appears after the row mounts still serves them. The `openspec-apply-picker`
requirement is scoped so another client surface may use the shipped component library. The gate was
green before archiving: `pnpm validate` (97 files, 1794 tests), `pnpm build` with no diff,
`pnpm gen:check` (329 files), `pnpm reviews:check --change add-openspec-panel` (18/18 PASS,
archive-ready), `pnpm dogfood`, and `openspec validate add-openspec-panel --strict`. Live checks in
throwaway rc.5 and rc.3 web Harnesses passed the Start card, change list, change tab, and the native
`Ctrl+Alt+R` refresh; rc.5 also passed live updates, the exact Apply draft, and the 480 px layout, while
rc.3 lacks the standard `useResource` hook so its live observation degrades to manual refresh as
designed. Open owner follow-up: install the release and smoke the panel in the desktop app.
The `2026-11-05-widen-dsh-support-to-engine-range` change (5/5 approvals) removed the manual DSH
version list: `enginesDsh` is now the installer's only allowlist, `install.ps1` compares the
installed version against the range with a Windows PowerShell 5.1-safe SemVer check, and both CI
workflows resolve their matrix at run time (range floor, runtime, and the newest published matching
version) with a tested and visibly reported fallback when the registry is unavailable. `validate:repo`
keeps `install.ps1`'s embedded `$DshEngineRange` equal to `dsh.json`; `supportedVersions` no longer
exists. The motivating case was the desktop app moving to DSH 0.2.2-rc.1: every plugin row and
observable surface already worked there, but the exact list refused the install. v0.26.1 (tag
`v0.26.1`, setup 0.26.1 pinned to `e9b4dd6`) validated 0.2.1-rc.3, 0.2.1-rc.5 and 0.2.2-rc.1 in one
release run and published the index; an in-range DSH update now needs no `dsh.json` or `install.ps1`
edit.

The `2026-11-05-redesign-openspec-panel` change carries 14 tasks and 14/14 portable task approvals; it
lifts the shipped read-only OpenSpec panel into a reading surface without adding a package, row,
dependency, or write. The main `openspec-panel` spec gained 8 and modified 6 requirements: a counted
`Changes | Specs | Archive` root with remembered segmentation, change cards with derived phase,
proposal `Why` summary, progress, last-updated time and git commit, openable archived changes, a
capability purpose/provenance/History view, structured requirement and scenario cards with
SHALL/MUST marking, a grouped task checklist parsed with the pinned CLI grammar, and optional
read-only git provenance. Host reads stay workspace-scoped and additive — the apply picker's
active-only `changes` contract is untouched — and the client decodes every new field defensively; a
`git` failure or an absent `connection.fetch` never fails a route. The serial tail regenerated the
bundles and vendored setup and passed `pnpm validate` (98 files, 1877 tests), `pnpm build` with no
diff, `pnpm gen:check` (329 files), `pnpm dogfood`, and `openspec validate --strict`. Live acceptance
ran in a throwaway Web Harness and recorded eight screenshots under the archive: the full light
checklist, the empty Changes state, dark appearance, the real 0.2.1-rc.3 floor host (which serves
the routes, so no supported host lacks `connection.fetch`), and the defensive missing-route
degradation (panel 404 state and picker error strip). Open follow-ups: the advisory
integration-review findings (proposal-only renames, nested task-file live updates, mixed unparsed
archived deltas, capability acceptance dates, per-spec requirement filtering) were accepted
unresolved by the owner for this release, and the desktop install smoke remains an owner step.

v0.28.0 raises the supported DSH floor to `0.2.2-rc.1` because the installer now selects two bundles
that first ship in 0.2.2: `@deepseek-ai/dsh-experimental-forge-bundle` (Change requests & worktrees)
and `@deepseek-ai/dsh-experimental-session-titles-bundle` (Conversation-following titles).
Personalized recommendations stays out of the shipped selection. DSH 0.2.1 is refused with the
update message; `enginesDsh`, `install.ps1`, every plugin manifest, and the client devDependencies
moved together, and the vendored setup was regenerated. The gate was green before the release:
`pnpm validate` (98 files, 1883 tests), `pnpm build` with no diff, `pnpm gen:check` (329 files),
`pnpm validate:repo`, `pnpm validate:composition`, and `pnpm validate:installer` on DSH
0.2.2-rc.1, whose composed profile contains every shipped bundle. Open owner follow-up: run the
installer on the second machine from an external PowerShell with the app closed and confirm the
Experimental plugins page shows the same on/off set.

On 2026-11-07 four planned changes were archived together. `add-workflow-observability` created the
`workflow-observability` capability and shipped `@dsh-setup/plugin-workflows`: a read-only Workflows
conversation view, a bounded per-session event journal with redaction and retention, a shadow trigger
catalog with a fixed Why-not vocabulary, a unified checkpoint/delegation/review timeline, and listener
health. `harden-review-queue` added the queue, typed failure classification and retries, timeout
quarantine, restart reconciliation and queue facts to `delegation-rules`. `add-openspec-live-list` made
the OpenSpec panel's Changes segment follow its active rows' files through the shipped observation with
one 300 ms debounced re-read. `learn-from-review-findings` added finding classes, the bounded finding
history, the `review-learning` capability (lesson store, user-approved decisions, deterministic retro
report) and bounded prompt injection. Their serial integration regenerated the setup and passed
`pnpm check` (2247 tests), `pnpm build` with no diff, `pnpm gen:check` (365 files), `validate:repo`,
`validate:composition` and `validate:installer`; the archived task counts are 23/25, 17/17, 7/7 and
23/23. Open owner follow-ups: `add-workflow-observability` 5.1 real-carrier verification (the routes
are unit-tested; the desktop Fetch carrier and browser admission matrix needs a throwaway installed
host) and 7.3 live Workflows view smoke; `harden-review-queue` live queue-under-shortage smoke;
`add-openspec-live-list` owner smoke on the installed setup; `learn-from-review-findings` one real
classed review plus `/review-retro` acceptance.

On 2026-11-09 `add-workflow-obligations` added the `workflows` engine to
`@dsh-setup/plugin-workflows` and extended `workflow-observability`: stored JSON definitions with
host-signed approvals, a durable run store, deterministic triggers evaluated through the same journal,
the `main`, `subagent`, `tool`, `human`, `branch` and `loop` executors, file/record/tool/check/human
and recursive `all` evidence, turn-close and pre-execute gates, host-authenticated receipts, the
`workflows` tool and the `/workflows` command family, the shipped `change-intake` definition, and the
deferred `task-review`/`retro` definitions. Its serial integration regenerated the setup, passed the
full gate (135 files / 2576 tests, build with no diff, `gen:check` 404 files, `validate:repo`,
`validate:composition`, `validate:installer`, `openspec validate --strict`), and normalized 15 legacy
portable review records to the portable schema (verdicts and digests unchanged). Open owner
follow-ups: install the generated setup in a throwaway profile and exercise the refusal -> draft ->
create-change -> strict spec -> whole-spec review -> approval receipt path, adopt a pre-existing
change, restart after `create-change` without recreating the directory, and confirm the deferred
`task-review`/`retro` definitions add no second steer; the live 5.1-style carrier check for the
workflow routes remains owner scope.

On 2026-11-09 `add-section-scoped-task-review` added section-scoped task review to `delegation-rules`:
a `delegate` call can name a `tasks.md` section (for example `1` or `1.x`), one run reviews all its
checked tasks in one frozen snapshot with one prompt and verdict, and a PASS publishes the existing
per-task portable approvals transactionally — matching approvals preserved byte-identically,
nonmatching ones replaced, failures rolled back, and section/per-task publications serialized under
the shared lock. A section ERROR is visible to the turn gate but grants no approval, and the archive
gate is unchanged. The change's six requirements were added to `delegation-rules`; per-task review
remains the live gate until the owner installs the regenerated setup, and the workflow follow-up runs
one real section review on an installed profile.

On 2026-11-09 `add-workflow-editor` added the Design mode to `@dsh-setup/plugin-workflows`: a React Flow
canvas bundled into the single client artifact (pinned 12.12.1, single-artifact budget documented and
enforced at 539,493 B bundle / 591,739 B artifact), an equivalent List form editor, templates and local
definitions through the revision-checked host write API, a layout sidecar, the run overlay with the
recorded definition name/version, structured evidence, failure class, violations and an orphan badge,
and keyboard/screen-reader support. Every save goes through the host-signed install/approve path, create
is create-only, and a conflict returns 409 without a write. The `workflows` spec gained 10 requirements;
the serial integration passed the full gate (146 files / 2750 tests, build with no diff, `gen:check`
407 files, validators, strict OpenSpec validation) and archived 24/27. Open owner follow-ups: the
rendered DesignMode accessibility interaction check (7.1/7.2 are covered by pure logic until the 8.4
owner browser pass) and the live visual check (8.4); the client bundle budget is documented as the
single-artifact trade-off.

On 2026-11-10 `retire-legacy-gates` switched the shipped setup to the workflow-owned gates: the setup
defaults disable the task-review and archive legacy signals, turn off the checkpoint automation, and
keep the verification-gate row installed but disabled, while the retained spec-review, task-progress
and lane-boundary rules stay strict. The workflow definitions `task-review`, `retro` and `verify` load
from the tracked parity report (all gate cases pass; `pnpm workflows:parity --check` runs after every
build in both CI workflows), the verify settings accept profile command/cap overrides (including a
cap above 128), and the verification-gate capability spec was retired. The serial integration passed
the full gate (153 files / 2840 tests, gen 411, validators, strict validation) and archived 17/21.
Open owner follow-ups: the four held gaps — bottleneck-target normalization (4.2), preserving a
pending verification obligation across turns (5.1), and the installed-runtime activation test with
the lane-fanout assertion (6.2/6.5) — plus the one-release owner steps: install the release into a
throwaway DSH_HOME, exercise the retired and retained gates, delete the legacy verification row
after one release, and use the documented per-signal switch to roll back. The gates are switched on
by default in this release, so the throwaway-DSH_HOME check is the first post-install verification.

On 2026-11-10 `redesign-workflows-ui` turned the Workflows tab into the session's run history and moved
authoring to a right-sidebar page: one status line (StateDot plus a details tooltip), the session's
attributed runs newest first with composed titles, trigger, relative start time and duration, a run
detail page whose Back control restores the list scroll and focus, and a Journal segment whose trigger
evaluations render inline with a run link only for an evaluation carrying a run id. The view reloads on
open, on demand and on visibility, re-reads the pages already loaded, resolves the open run by id
through the runs route's `run=` lookup, and keeps the loaded rows on a failed background refresh. The
editor moved to the `Workflow design` page opened from its Start guide card (kept mounted across
hiding, list mode below the shipped narrow threshold, an `Add step` menu, a collapsible property panel,
and a per-tab dirty close guard); that page also shows the definition list, trigger catalog and
receipts. Host projection gained the recorded trigger, a terminal time derived only from settled steps,
and titles composed from the definition name and subject; the runs route gained `order=newest` and the
session-scoped `run=` lookup. The integration passed the full gate (155 files / 2881 tests, gen 411,
build with no diff, validators, strict validation) with 19 portable task-review PASS records and
shipped in v0.30.0; the two delta specs are synced into the main specs and the change is archived.
Open owner follow-up: 5.2, the installed-build visual check of both surfaces.

On 2026-11-10 `add-workflow-overview` replaced the session view's journal with a workflow overview: two
segments, `Workflows` (definitions grouped by trigger kind, each workflow's own mode/filter, the group
firing count as the sum of its bound definitions' `definition:<id>` matched/total evaluation counts,
and `completed / all runs` with separate failed/running/cancelled/interrupted/blocked counts) and
`Runs` (the all-runs feed); selecting a workflow opens its page with the description, ordered
architecture chain, trigger binding, its runs newest first, and its definition-scoped evaluation
history where only a run-carrying evaluation links to the run. The session-wide `Journal` segment was
removed as a breaking change. The host read API gained `counts {matched,total}` on the trigger
entries, an additive `lifecycle` field on projected runs and the `stats=1` per-definition status
buckets. The integration passed the full gate (156 files / 2941 tests, gen 411, build with no diff,
validators) with 9 portable task-review PASS records and released in v0.31.0, archived 9/11 (the
archive and release steps were completed after the tick). Open owner follow-up: the installed-build
visual check of both segments and the workflow page.

On 2026-11-11 `redesign-workflow-design-surface` turned the `Workflow design` page into a workbench:
a left rail listing the installed workflows (name, description, trigger, step count, source, last
run) and the building blocks (trigger kinds and step executors), a center canvas opening on the
selected or first installed workflow (a blank canvas beside the rail when none is installed), and an
inspector. The read-only definitions table is gone and the trigger catalog and receipts moved into a
secondary `Diagnostics` disclosure; the narrow-width list fallback and the dirty-document guard stay.
The definition schema gained an optional 500-character `description` that the editor, the workflow
list, the inspector and the session workflow page show, the four shipped definitions carry one, and
the parity report was regenerated. The session workflow page renders the ordered steps as the same
node canvas in read-only mode with a selected-run overlay (latest by default, an older run changes
only the overlay) and keeps the ordered step table as the fallback. The change shipped in v0.31.5
(`c2b291b6` fixed each workflow's trigger in the design rail) with 15 portable task-review PASS
records, the delta specs are synced into the main specs (the archive reported them already in sync),
and it archived 15/16. Open owner follow-up: 4.5, the live-session visual check of the workbench at
wide and narrow sidebar widths.

On 2026-11-11 `add-agent-requested-adoption` added the user-confirmed `adopt` action to the
`workflows` tool: one `change` argument reaching the same `adoptChange` path as the
`/workflows adopt <name>` command, which keeps the four-artifact and current whole-spec `PASS`
verification, the host question, the post-answer re-verification with the same digest, and the
host-signed receipt, so the model may request adoption but cannot supply the confirmation answer
and cannot write a receipt without the user's yes. The `userStarted` flag is gone because the
user's host-UI answer is the authorization; the command's behavior, the receipt format, and the
archive gate are unchanged. A change whose directory, or any path beneath it, is a symbolic link —
including one that becomes a link while the question is open — is refused, because the evidence
reader follows an in-workspace link while the spec digest skips it. It released in 0.31.6/0.31.7
with 7/8 tasks, and the delta spec is synced into `workflows` (the archive reported it already in
sync). Open owner follow-up: 2.4, the end-to-end adopt check in a live installed profile.

On 2026-11-11 `plugin-owned-workflow-definitions` was archived from the OpenSpec panel. v0.32.0
shipped the state-based `Apply change`/`Archive` action on change cards and the detail page: a
complete change offers Archive, the click is the user's confirmation, and the host verifies the
change artifacts and the current whole-spec `PASS`, writes the host-signed adoption receipt, and
runs `openspec archive`; the agent's chat command keeps the full pre-execute gate (v0.32.1 made
the click the final authorization, so an open review run or a pending portable approval no longer
blocks the user). The same release fixed the `/workflows` command's missing `input.hint` so the
composer keeps the line open for `adopt <name>` instead of executing on Tab. The change archived
19/19 tasks. `add-change-card-actions` was archived on 2026-11-12 with 12 of 14 tasks checked: the
pre-execute fallback now refuses a compound archive invocation or move with one conservative
textual rule (no shell parser), quoted and commented mentions included, with a host test for each
bypass form. Its 1.3/1.8 task reviews still returned FINDINGS when the owner force-released, so
those two stay unchecked in the archived record; the shipped code carries their implementation.

On 2026-11-12 `redesign-workflow-workbench` finished the right-sidebar Workflow design workbench: the
installed workflows render as compact rail rows over the six trigger bricks and six executor bricks,
each with its shipped icon; a step brick adds a step on click and drops at the canvas position, while
a trigger brick sets the trigger kind as a single choice. The canvas fills its column with a dot grid
and zoom/fit controls, draws executor-icon node cards with run-state decoration, labels only the
branch and loop edges, and the property inspector moved beside the canvas: the third column at a
pane width of at least 980 px, an overlay drawer from the shipped 720 px threshold to that width, and
inline under the list below it. The header has one primary `Save`, the definition name with trigger
and source tags, the dirty state and version, a compact run-overlay selector, and an overflow menu
holding new, template, draft, reload, the list/canvas switch, and delete, which is confirmed in an
in-page banner. The page keeps the editor state machine, the revision/approval save path, the layout
sidecar, the diagnostics disclosure, the list fallback, and the accessibility contract; the client
artifact grew to 647,594 esbuild bytes (708,752 shipped, 338,098 minified, 98,468 gzip), recorded in
`test/canvas-budget.test.ts`. All 17 tasks passed their five section task-reviews (portable PASS
records), the whole-spec review passed, and the change archived 17/17 with its delta spec synced
into `workflows`. Open owner follow-up: install the build and check the workbench at wide and narrow
sidebar widths, the same live visual check (4.5) the previous change left open.

On 2026-11-13 v0.36.0 fixed issue #5: DSH 0.2.2-rc.2 flattened `SubagentActivationSpec` (the nested
`request` field is gone, so `prompt`, `parent`, `cwd`, `agentPreset`, `agentOptions`, and
`outputSchema` travel on the spec itself) and removed `SubagentService.list()`. Every delegation
call failed before its provider started, because all three Host call sites still passed the nested
shape: the delegation-rules `startTarget`, the goal-continuity `runReviewChild`, and the workflows
host subagent runner. All three now pass the flat spec, and `delegation_status` no longer lists
known providers (the API cannot enumerate them any more): it reports each configured target as
`available` or `MISSING` with the provider it names, and the missing-provider error names the
target instead of a provider list. The supported floor moved to `0.2.2-rc.2` in `dsh.json`,
`install.ps1`, every plugin manifest, and the client devDependencies together, so the code is now
typed against the flat API and `pnpm typecheck` fails on the next signature removal instead of the
runtime failing in the user's profile; DSH 0.2.2-rc.1 is refused with the update message. The root
devDependencies gained `@deepseek-ai/dsh-error`, which 0.2.2-rc.2 makes a peer of
`@deepseek-ai/dsh-llm`, because the loop-guard test loads the real Session store. `pnpm dogfood`
now probes the shipped bundles at the runtime version, because 0.2.2-rc.2 no longer publishes
`@deepseek-ai/dsh-experimental-agent-team-profile`; the installer keeps the union and skips it as
documented, and the check stopped expecting it. The gate was green before the release: `pnpm
typecheck` against the 0.2.2-rc.2 types, 161 test files / 3039 tests, `pnpm build` with no diff,
`pnpm gen:check` (430 files), `pnpm validate:repo`, `pnpm validate:composition` and `pnpm
validate:installer` on DSH 0.2.2-rc.2 (7 of 8 shipped bundles), and `pnpm dogfood`. Open owner
follow-up: install 0.36.0 into the desktop profile from an external PowerShell with the app closed
and run one real delegation (for example the `spec-review` rule or `delegation_status`) on
0.2.2-rc.2, because this checkout cannot replace the engine the running profile mounts.

On 2026-11-13 `simplify-codex-subagent` archived with 13 of 13 tasks and 13/13 portable task
approvals (the last one recorded for the owner's live check). It removed the Serena integration from
the forked provider — the `-c mcp_servers.serena...` overrides, the throwaway `SERENA_HOME`, the
disabled-tool and `activate_project` policy, the failure path, and the status `serena` field — and
narrowed the worktree-confinement guarantee to operations inside the Codex sandbox, because MCP
servers the user configures in `~/.codex` run with their own approvals outside it. The fork also
registers a `codex_subagent` tool: it starts a parent-delivered activation on the read-only
`codex-subagent` provider and returns the child name, so the run is cataloged as an external leaf in
the delegating Session's subagent list with the task description and the answer arrives as a
settlement notice; it starts no local Session and accepts no follow-up, and `delegate` gate reviews
stay out of the list by design. The bundled CLI moved to `@openai/codex` `0.169.0`, and the delta spec
synced into `codex-subagent` (1 added requirement, 6 modified, 3 removed). The gate was green before
archiving: `pnpm typecheck`, `pnpm build` with no diff, `pnpm gen:check`, `pnpm check` (161 files /
3035 tests after a clean repeat of two flaky journal tests), `pnpm validate:repo`, `pnpm
validate:composition`, `pnpm validate:installer`, `openspec validate --strict`, and `pnpm
reviews:check --change simplify-codex-subagent` (13/13 PASS, archive-ready). The live acceptance ran
the manual harness with the owner's real login: the status tool resolved the bundled `0.169.0` binary,
one authenticated turn completed the app-server sequence, and a signed-out run with an isolated Codex
home still reported the login next action. The owner installed the regenerated setup into the desktop
profile and confirmed the visible `codex_subagent` row, which closed the last task. It shipped in
v0.37.0 (tag on commit `1c9678f`; the published index lists the setup and plugin bundles at 0.37.0
pinned to it).

On 2026-11-13 `widen-answer-page-policy` archived with 8 of 8 tasks and 8/8 portable task approvals.
It widened the `answer-pages` policy: the catalog description now prefers a page proactively for a
complex explanation (a flow, comparison, hierarchy, ranked list, or state machine) while keeping the
simple-answer exclusions and disabling the upstream always-on reminder, and the adapter text makes the
deployment's workspace render flow authoritative over the vendored body's stdin and default-home flow.
The provider test pins the full exclusion clause and the new description; `docs/answer-pages.md`,
`docs/plugins.md`, `README.md`, and `locale/en.json` follow. The gate was green before archiving:
`pnpm build && git diff --exit-code`, `pnpm gen:check` (430 files), `pnpm validate:repo`, `pnpm
validate:composition`, `pnpm validate:installer`, `openspec validate --strict`, the release workflow
on both DSH versions (a known real-timer flake needed one rerun), 8/8 task reviews, and an
integration-review PASS. It shipped in v0.38.0 (tag on commit `44825ec`); the owner installed it, the
catalog showed the proactive description, and an unrequested complex explanation rendered a
140580-byte page under `.tmp/answers/` with no home-directory writes.

The `focused-rereview-and-section-steer` change shipped in v0.41.0 (tag `v0.41.0`, commit `56d7ece4`)
with 13/13 portable task-review PASS records: a task re-review after `FINDINGS` now confirms every
prior finding by its stable record id against the bounded diff from the previously reviewed tree, and
the owned task-review gate reviews a related `tasks.md` section as one unit with coverage-aware
duplicate suppression. Its delta is synced into `openspec/specs/workflows/spec.md`. The change could
not be archived: the archive gate requires an authenticated completed `change-intake` run or an
adoption receipt, while `verifyAdoptionEvidence` still reads the legacy
`.dsh/delegation/spec-review/<change>/spec.json` that the native review owner no longer writes, so
`/workflows adopt` refuses with `record-mismatch` on the stale legacy PASS. Owner follow-up: make
adoption read the active review owner's whole-spec record, then adopt and archive the change. Per
design D4 a section `FINDINGS` reopens the review obligation and never deletes an existing approval.

The 0.41.1 patch fixes the archive path this change exposed: `adoptChange` and the archive gate read
the whole-spec `PASS` only from the legacy `.dsh/delegation/spec-review/<change>/spec.json`, which the
native review owner no longer writes after Release A, so a natively reviewed change could not be
adopted or archived. Both now read the native store first and keep the legacy store as the
compatibility fallback. It also raises the composed acceptance harness bound to the test timeout after
a CI-only 10 s flake. Verified with `pnpm validate`, `pnpm dogfood`, the adoption tests (142/142) and a
successful release workflow; the published index lists 0.41.1. The native whole-spec review, adoption
receipt and archive for `focused-rereview-and-section-steer` are still pending the owner's install of
0.41.1.

A second engine defect blocked the same archive on the installed 0.41.1: the native `spec-review`
trigger never matched in this workspace. Every turn close evaluated `definition:spec-review` as
`condition-false` although the session's involvement record existed and read correctly. Root cause:
the condition context builder's traversal guard treated any two dots as a filesystem path, and task
2.3 of this change names the prior-finding ids as `f1`..`fn`; the context build threw, and the caller
turned the failure into a false condition. Fixed in 0.41.2: `..` counts as a traversal only as a path
segment (`../x`, `x/..`, a leading or trailing segment), and a context build failure is published as a
listener error instead of a false condition. The native whole-spec review, adoption receipt and archive
for `focused-rereview-and-section-steer` are still pending the owner's install of 0.41.2; once the
trigger fires, the spec review, `/workflows adopt` and the archive move complete the flow. Owner
follow-up: the composed review-host and delegation queue tests still show real-timer flakes on the
4-core Windows runner (a release rerun was needed for 0.41.2), so a stable retry or harness bound is
worth a follow-up.

The first native whole-scope reviews of this change returned three findings, all fixed in the same
change before the re-review:

- A section re-review focused only the diff from the prior tree even when the section's covered task
  set had grown. A newly checked task can predate that tree, so its defects would be approved unread.
  A focused section review now requires the same checked-task set; an expanded section is a full
  review (delta spec scenario, design D1, `review.ts` guard, regression test).
- The asynchronous review preparation could outlive scheduler disposal: the reviewer started after
  the checkout was released. Preparation now observes the fence and the scheduler's disposal, and the
  scheduler drops a disposed attempt before publishing (regression test).
- The integration-review run reported `reviewed inputs changed during the run` while the fixes were
  being written; it and the spec-review record were removed and both reviews re-run on the committed
  artifacts.

Section 4 answered the scheduler finding with its own review: the section record passed at digest
`1706e56f63e234ad5394f167c48853d8041fc331bafe8768f133c8b71401a9c0`, and
`pnpm reviews:check --change focused-rereview-and-section-steer` now reports 15 of 15 checked tasks
approved with no missing record. The remaining archive prerequisites were the native whole-spec PASS and
the adoption receipt.

The whole-spec review passed (digest `03148a7908008277ec12f6dacc13f4344e3471a9e1dcb592b049ac8f5b053450`),
the change was adopted, and it was archived as
`2026-11-17-focused-rereview-and-section-steer`. Later whole-worktree reviews raised three more findings
that are fixed on `main` and recorded here as owner follow-ups:

- A focused tree diff silently omitted the active change's artifacts, which the digest also binds;
  the prompt now names that gap and requires reading the artifacts in the current snapshot (`9fa3315`).
- Section selection could name a key that `resolveTaskSection` later rejects as ambiguous (a bare title
  collides case-insensitively with a numbered heading). `reviewUnits` and the parity gap lines now use
  that resolver and fall back to per-task units (`b9bb994`, regression in `owned-gates.test.ts`).
- Open: a checked task with a matching `ERROR` record is omitted from `reviewUnits`, so re-checking it
  as the final task of a new session creates no task-review run and the completion gate can close
  without a portable `PASS`. Fix by keeping a per-task bookkeeping run for that task and settling it
  from the record, or by enforcing final portable coverage independently of run creation, with a
  regression for re-checking the final task over a stored `ERROR`.
- Also open from the same change: the native `spec-review` trigger's `dedupe: turn` key was released
  only by the 0.41.4 fix; a cancelled or failed run no longer holds it (`7da60ce`).

The `review-until-pass` change is being completed, not released. v0.43.0 shipped its core: lane-owned
review units, one reviewer thread per unit key with the stable snapshot path, uncapped review gates,
immediate parallel admission, the required integration review, and the retired soft integration
parity entry. The change also adds four source behaviors that are not in v0.43.0: the silent waiting
close (no message to the agent, no step, and no `VIOLATION`, so the turn ends for the verdict), the
user-stop contract (an aborted turn starts no review and submits no message, and a submitted gate
message is revoked from the inbox in the workflows turn-close gate, goal-continuity's checkpoint
close gate, and the installed-but-disabled verification-gate steer), the integration record's git
content-tree digest (stale after a later code change), and the persisted attempt count and failure
class on a retried review's step and record. The parity report
(`packages/plugin-workflows/assets/parity/retire-legacy-gates.json`) declares the retired soft
integration scenario as a difference (`differences.integration-review`) and replays no soft
settlement sequence; the remaining scenarios, the template hashes, and
`pnpm workflows:parity --check` stay green. The installed profile runs v0.43.0, the next release
ships the four behaviors, and the change's acceptance, live Codex, and spec-review durability checks
remain open before the archive.

**Restart handoff (v0.44.0, 2026-11-17).** The working tree is committed as
`feat(workflows): review until PASS with lane-owned reviewer threads` with version 0.44.0 built and
generated; the full gate (tests, typecheck, lint, build, `gen:check`, the three validators, parity)
was green at that commit. The desktop profile still runs v0.43.0, whose review loop could not settle
the lane reviews, so the same tree must be installed before the reviews are re-run. Install it from a
full checkout with the installer script in an external PowerShell, with the app closed; the script
installs this checkout's `packages/setup` and restarts the app, which ends the session that ran it.
After the restart, apply the change again from the new session: the remaining tasks are 6.1
(acceptance in a throwaway `DSH_HOME`), 6.3 (live Codex `threadReuse=resumed`), and 6.4
(spec-review durability), then the lane task reviews, the whole-spec review, and the integration
review must each be a current `PASS` before `pnpm reviews:check --change review-until-pass` reports
the change archive-ready.

The owner installed 0.44.0 on 2026-11-17; the new engine recovered the review store and marked the
previous runs `interrupted`, so no old review is live and the next turn close dispatches fresh
rounds. Everything before this point is committed, and the remaining work is the three tail tasks
plus those review rounds; continue from the change's apply workflow rather than from this session:
run `/openspec-apply-change review-until-pass` in a new session.

## review-until-pass: lane-review fixes and the tail verification (2026-11-17)

The five lane reviews the 0.44.0 restart dispatched settled `FINDINGS` on 2026-11-17; the fixes stay on the same lane threads:

- Lane 1 (`1.2`, `1.4`): the close and dispatch coverage is the union of the live runs, so an oversized section's per-task fallback runs suppress duplicates and count as live coverage; the delivered `/workflows status` is no longer cut at 1200 characters and names every due lane with its covered tasks, missing tasks, and live run.
- Lane 2 (`2.2`): the durable reviewer-thread map is written under one serialized chain per workspace, a cleanup merges only its own unit key, the checkout is owned across review rules so a second rule cannot rebuild or delete an active unit's snapshot, and a whole-scope run whose step is pending waits on a successor run's live review of the same identity instead of steering.
- Lane 3 (`3.1`, `3.2`, `3.7`): the provisional-`ERROR` exemption is suppressed by the reached owned review obligation rather than the local `gate` metadata, a dispatch failure is named even when another review refuses, and the turn's abort signal reaches `advanceRun`, which checks it after each preparation await and before dispatch, record publication, completion, or persistence.
- Lane 4 (`4.4`): a lifecycle write preserves the stored review step's attempt count and failure class, so the retry facts survive admission and stay visible in the settled record.
- Lane 5 (`5.3`): the Runs recovery paragraph states that an `ERROR` never needs a record deletion or a run cancellation, and that a `PASS`-only step leaves the close refused until its retried round is live.

Tail verification (tasks 6.1, 6.3, 6.4):

- `pnpm exec vitest run packages/plugin-workflows/test/acceptance.test.ts` runs the lane loop in a throwaway `DSH_HOME` and temp git workspace: two lanes start in one close with the whole-spec and integration reviews, the waiting close submits no message and records no `VIOLATION`, a scripted `FINDINGS` then `PASS` keeps the same lane unit key across rounds, the per-task approvals are written, the whole-spec `PASS` stays current after the parallel worktree fix, and a stale integration `PASS` refuses the agent archive. A second case refuses a close, queues its gate steer in a modeled pending inbox, aborts it, and asserts the exact queued ids are revoked, the inbox is empty, and no turn resumes. Its report is written to `.tmp/acceptance-report.json`.
- Live Codex check (real provider, 2026-11-17): `packages/plugin-workflows/test/live-review.manual.ts` loads the built `packages/plugin-workflows/lib/index.js` and `packages/plugin-codex-subagent/lib/index.js` into a throwaway `DSH_HOME` and temp git workspace with the host seams stubbed exactly as the unit tests stub them. It starts a section review through the `workflows` tool, waits for the real verdict, ticks the second task, and starts the same section unit again: the second round returns `threadReuse=resumed` with the first round's thread id, and both rounds write the local record and the committed approval. `pnpm validate:composition` packs and installs the built setup into a throwaway profile and composes it on DSH 0.2.2-rc.2 independently; the desktop profile is not touched. Task 6.3 was amended to this verified scope (the design's Test Plan already calls for the provider-metadata check), and the booted-profile confirmation of the installed release is the owner's post-install follow-up: the vendored installed bundle is host-loaded, so its review rounds are driven here with the built bundle files rather than through a booted host process.
- Spec-review durability: `review-host.test.ts` now runs a host-level whole-spec review whose frozen verdict publishes while the live artifacts change (no `reviewed-inputs-changed`; the record is stale against the edit), a live-fallback run that discards a changed-artifact verdict as `reviewed-inputs-changed`, and the digest split: a task tick and a portable approval leave the normalized change-artifact digest unchanged, while an edit to `proposal.md`/`design.md`/`specs/**` moves it. The integration record binds the worktree content tree, so a later code change stales it. A creation spec `PASS` obtained while the task was unchecked, with its adoption receipt, still authorizes the archive after the task is ticked and approved, with no spec re-review or new receipt.

**Handoff after the review loop (2026-11-18).** The tree is green at `7f20871` (158 host-wiring tests, full `pnpm check` exit 0, `lib/` and the vendored setup copy rebuilt). Remaining before the change is archive-ready:

1. **Finish the cancellation chain.** `writeRun` now checks its predicate before the rename and `writeCommit` accepts it, but `persistRun`'s three `writeCommit` calls (the merged write and both replacement writes) and `recordReviewFailure`/`writeErrorRecord`/`writeLocalReviewRecord` still drop it. Forward the predicate from `persistRun` into every `writeCommit` call, and thread it through the error-record writers so an abort during target resolution cannot publish the record; keep the current durable run when a write is cancelled. Add regressions for an abort during writer preparation and during error-record target resolution (the two existing regressions cover the authenticated-read pauses only).
2. **Final rounds.** Start a fresh task-review section-3 round and a fresh integration-review round on the final tree; their current `PASS` gives 32/32 plus the integration record and makes `pnpm reviews:check --change review-until-pass` print archive-ready yes (spec-review is already a current PASS).
3. **Archive prerequisites from the audit.** The archive gate also needs change-intake evidence (`workflows { action: "adopt", change: "review-until-pass" }`, owner-confirmed, or an intake run) and no non-cancelled related run with an open/blocked/failed required step: settle or cancel the blocked integration run and the three legacy task-review runs whose `complete-review` step is open.
4. Then `openspec archive review-until-pass`, run the release gate (`pnpm check`, `gen:check`, `validate:repo`, `validate:composition`, `validate:installer`, `workflows-parity --check`, `reviews:check --all`), and release.

**Stop-contract tail (2026-11-18, lane 3).** The lane-3 round now asks for two deeper cancellation points: the run writer itself (`writeCommit` → `writeRun` publishes after an abort during directory preparation/temp file write, index.ts ~:3182 / runs.ts ~:283-295) and the error-record publication (`recordReviewFailure` / `writeErrorRecord` / `writeLocalReviewRecord`, index.ts ~:3500/:3522/:3963, review.ts ~:1193/:1414). The right shape is one cancellation token threaded through the write layer (checked immediately before the rename) instead of a predicate per call site, plus regressions that abort during writer preparation and during error-record target resolution. Everything else in lane 3 is fixed and green; the remaining test-coverage regressions (advance/close persistence cancellation) are with a worker.

**Final verification state (2026-11-18).** At `b03a556`: task approvals 25/32 (lane 3 due), spec-review `PASS`, integration-review `FINDINGS`; every lane-3 code finding is fixed and the shipped runtime regenerated, and the full gate is green. The lane-3 and integration rounds are re-running against this tree. Their `PASS` gives 32/32 and a current integration record, which makes `reviews:check` archive-ready; the archive and release decision then belong to the owner.

**Lane-3 round and integration (2026-11-18).** Cancellation now reaches every turn-bound write: `persistRun` takes the turn predicate and rechecks it after its locked read, so a stop during persistence leaves run states, refusal counts and violations untouched (`1c828f1`, `77b6c60`); the advance not-applicable writes and the close's reopened/superseded/retro-block writes pass it. Fallback reasons survive settlement and appear in the projected and client run view. The lane-3 and integration rounds run against this tree; a `PASS` for lane 3 puts task approvals at 32/32 and a `PASS` for integration closes the second whole-scope record, which makes `reviews:check` archive-ready. The last open item is a host regression proving the persistence cancellation guard (pending retro/verify runs, abort during the authenticated read, unchanged states).

**Lane-3 code complete (2026-11-18).** All lane-3 findings are addressed in code: PASS-only stored reuse for task and whole scope (`017c2f7`), whole-scope retry plus the dispatch coverage (`026eb60`), the newest-record lane verdict (`2109c98`, regression `553c199`), cancellation through the stop observer and `recordNow` including the completion persist (`8e5ddc6`, `b8a9f82`, `2731bce`), and the snapshot fallback cause kept across settlement and shown in the run view (`5382826`, `ddb1f64`). Remaining before the lane-3 round: two test-only host regressions (abort during trigger evaluation, failed lane start under a whole-spec refusal), being written by the worker. A new lane-3 round and the integration round then run against the current tree; their `PASS` with 32/32 task approvals makes `reviews:check` archive-ready.

**Snapshot fallback reason (2026-11-18, lane 3).** Commit `2109c98` makes the newest record naming a task authoritative, so a newer section FINDINGS reopens a lane an older per-task PASS covered. The remaining lane-3 item is the fallback reason: both `createReviewSnapshot` calls pass no `onUnavailable`, and a settled review step does not keep a plain `reason`. Design: store the bounded reason in a run-id keyed map in the host at both prepare sites, and have `persistRun` annotate the review step whose state became `done` with `ran on the live worktree: <bounded reason>` (a step field, not the ephemeral `reason`), so the cause survives settlement and shows in status. Add a host regression proving a run whose snapshot could not be built carries the reason in its persisted step. Also outstanding: the abort-during-evaluation host regression, the failed-start host regression, and the lane-masking regression.

**Task-scope ERROR retry (2026-11-18, lane 3).** Commit `026eb60` fixed the whole-scope retry and the dispatch coverage (a this-session run covers a unit only while its review step is still open or blocked; a foreign run only while scheduler-live). The remaining P0 is the task-section counterpart: the intake still consumes a predecessor's matching ERROR (settles the step failed and returns the waiting close) instead of starting a reviewer, so a task section whose review keeps failing never advances. The plan: for a fresh task-section run whose step carries no matching evidence, a stored matching ERROR must not settle the advance; the review step starts a reviewer and its publication settles the attempt (the recorded `PASS|ERROR` contract stays, and only a PASS approves the lane). Keep the same-run retry guard so one run cannot loop on its own ERROR.

**Whole-scope ERROR retry (2026-11-18, lane 3).** Commit `5518dcc` fixed two of the lane-3 findings: an explicit `attempts: 0` reset is preserved instead of merged upward (the non-review refusal budget is not refilled), and a foreign run counts as live coverage only while its reviewer is scheduler-live. The remaining P0 is the whole-scope retry loop: the shipped `PASS|ERROR` evidence contract lets a matching ERROR settle a _new_ whole-scope run's step as done, so successive runs complete without calling a reviewer and the next close never starts a live round. The plan: for a whole-scope step, reuse only a `PASS` record when settling from stored evidence (a matching ERROR becomes a retryable failed attempt and the scheduler starts the reviewer); keep the declared `PASS|ERROR` settlement for task-scope steps as task 1.1 requires. Also outstanding: the early stop observer applies no cancellation signal before creating review runs, and the host regression for a failed lane start under a whole-spec refusal is still missing.

**Next review rounds (2026-11-18).** The engine fixes through `58f11ee` are committed and the full gate is green. The remaining obligations are the lane-2 findings (ownership through cleanup for an immediate start failure, plus the stale-sweep and abort-after-lease regressions), the lane-3 findings (unstarted foreign runs as live coverage, stop-observer cancellation, the non-review refusal budget), the lane-1 lane-masking case where a newer section record must reopen an older per-task `PASS`, and the snapshot-fallback reason in run status. The next rounds run against `58f11ee` on the existing unit threads; the archive gate stays closed until every checked task and both whole-scope records are a current `PASS`.

**Review coverage rule (2026-11-18).** Commit `58f11ee` makes the dispatch and the close use one coverage predicate: an ordinary section unit is covered only by a single live run naming every checked task (approved included), while the missing-task union counts only for the oversized fallback and per-task units. Before it, two live per-task runs suppressed the required section start while the close refused the unit, so the section review could never start. `review-until-pass` is not archive-ready at this point: `reviews:check` reports task-review PASS 17/32, and lanes 1–4 plus the whole-spec and integration records still stand on `FINDINGS`/`ERROR`, so the archive gate refuses.

**Run-limit root fix (2026-11-18).** Commit `3f232f4` stops dead-session history from filling the shared admission limit: capacity counts only `running`/`blocked` runs, so an `interrupted` run stays resumable through `workflows resume` without occupying a slot. A crashed host's 29 interrupted runs once filled the 20-slot limit and refused the intake for a new change; the boot recovery already converts a dead process's running runs to interrupted, so the store now self-heals and new runs start. `runs.test.ts` holds the rule (19 interrupted + 1 live does not exceed `maxRuns` 20). The same day `5a5dd49` reconciled the ERROR settlement with the declared `PASS|ERROR` contract: an ERROR completes its attempt so the run advances, while the close treats a done whole-scope step whose record verdict is not PASS as a failed review and refuses it, and a live successor of the same unit keeps the waiting close. Gate fixtures seed a current whole-spec PASS so a reviewer-less test host does not fail the spec review before a lane gate steers.


**Review-loop handoff (2026-11-17, after the restart).** Commit `10271c5` makes a settled or idle-session run stop counting as live coverage, so an abandoned session can no longer stall the loop; commit `2a0e23c` reserves a unit before snapshot preparation, discards a prepared checkout on abort, protects a live run's shared snapshot from a duplicate admission, merges only the owning unit's thread entry (the lease carries the key), keeps the higher attempt count across lifecycle writes, names a failed lane start in a whole-spec refusal, and counts only the unit's missing tasks for oversized/duplicate coverage; `db3a197` clears an old retry failure class on a successful settlement and skips thread preservation when the lease names no unit; `52a5e37`/`c307640`/`eef0e70` accept a serial progress note for a checked task and carry its delta. The full gate is green at `db3a197`. Review state at this handoff: 12/32 task approvals (sections 5, 6, 7 PASS); lanes 1, 3, 4 and both whole-scope reviews remain `FINDINGS`, with these queued: an `ERROR` record must never complete a shipped review step (needs the reviewer-less unit-test harness updated in the same change), unstarted foreign runs must not count as live coverage (require a scheduler entry or an active preparation reservation), a newer section `FINDINGS` must reopen a lane an older per-task `PASS` covered, snapshot-fallback reasons must reach run status, the attempt merge must not lengthen the non-review refusal budget (restrict it to review steps), a stale-sweep/missing-lease thread regression, an aborted-preparation cleanup regression, and a host regression for a failed lane start while a whole-spec review refuses.

## ignore-archived-change-involvement (2026-11-18)

**Archived change leaves the close.** A session's durable involvement outlived `review-until-pass`'s archive: the close treated the archived name as involved, started a whole-spec round that failed on unreadable artifacts, and the review gate then refused every close with no refusal budget, so each close started one more round. The trigger path now filters the involvement union with `activeChangeNames`, and the close gate skips a run whose recorded change is no longer active, so an archived change starts no round, refuses nothing, and needs no manual `.dsh` cleanup. An active change keeps the review-until-pass behavior: a round starts at the close and only a current `PASS` ends it. Regressions in `host-wiring.test.ts` cover the stored archived involvement, a round that fails before its change is archived, an unresolved archived run that is settled cancelled once, a terminal archived run that stays unchanged, and the active-change canary; the mutation check fails the first three without the fix and fails the canary under an over-filter. The portable-approval writer refuses a change that is no longer active, so a late reviewer verdict cannot resurrect an archived change by recreating its directory.

**Archived (2026-11-18).** The owner clicked the OpenSpec panel's Archive after the task reviews reached 9/9 and a current whole-spec `PASS` existed; the delta is synced into `openspec/specs/workflows/spec.md`, and the entry lives at `openspec/changes/archive/2026-11-18-ignore-archived-change-involvement/`. The agent archive path had refused on a leftover blocked review run owned by another session, which the user-clicked path overrides by design. Release is the owner's next decision.

## update-codex-cli-and-reviewer-model (2026-11-18)

**Current CLI and strong reviewer.** The bundled `@openai/codex` moved from `0.169.0` to `0.170.0` (the stable release; `0.169.1` has no Windows platform package), and the shipped `reviewers.codex` default moved to `gpt-6.2-astra` at `xhigh`. The three bundled review instructions gained a `## Review posture` section: the reviewer decides, does not ask or wait, and finishes with the single JSON verdict; incomplete input is a P0/P1 finding only under the rubric. The live acceptance completed one authenticated turn on `0.170.0` with `gpt-6.2-astra` and reported the login next action for a signed-out home; the full gate ran green in a clean worktree at `d2261c7` after a concurrent session's uncommitted edits had failed it in the shared checkout. Archived (2026-11-18): the deltas are synced into `openspec/specs/codex-subagent/spec.md` and `openspec/specs/workflows/spec.md`, and the change lives at `openspec/changes/archive/2026-11-18-update-codex-cli-and-reviewer-model/`.

## add-exploratory-testing (2026-11-18)

**Opt-in exploratory testing and spec-less workflow gates.** The archived change added the `exploratory-testing` capability and the `@dsh-setup/plugin-exploratory-testing` bundle: one on-demand skill (state scan, focus register, two user gates, A/B cycle changes, regression/spec proof, knowledge capture) with copy-ready templates, no always-on prompt, tool, dashboard, or custom schema. It also made spec-less changes first-class: the contributed `change-intake` spec step accepts a delta spec or `skip_specs: true`, adoption and user-click archive recheck that eligibility, the effective marker is bound into the change-artifact digest, the whole-spec review scope includes `findings/**/*.md`, and the live-worktree fallback tracks `.openspec.yaml` so a marker change or edit-read-restore discards the verdict (`reviewed-inputs-changed`). The marker reader uses the `yaml` parser (hoisted and vendored by the setup) so duplicate, escaped, quoted, and alias spellings match OpenSpec. Acceptance is committed: the fixture-based intake/adoption/archive test, the behavioral decision-gate run, the cycle-A lifecycle run, and the executed final digest comparison in [exploratory-testing-acceptance](exploratory-testing-acceptance.md). Deltas are synced into `openspec/specs/exploratory-testing/spec.md`, `openspec/specs/openspec-workflows/spec.md`, and `openspec/specs/workflows/spec.md`; the entry lives at `openspec/changes/archive/2026-11-18-add-exploratory-testing/`. Release and the first real exploratory cycle are the owner's next decisions.

## add-huashu-design-bundle (2026-11-22)

**A pinned third-party skill bundle becomes a default.** The one-command installer now installs
`huashu-design` (MIT, `github:alchaincyf/huashu-design#9371131…`, 3.5.0) from a commit-pinned git spec
and selects it ahead of the setup bundle, so the skill is cataloged in every session without a
per-request prompt cost. `dsh.json` gains `installBundles.git`; `install.ps1` mirrors it in
`$GitBundles`, warns instead of failing when the fetch fails, and takes the selection name from the
profile dependency that records the exact spec — a git spec names a repository, not a package, and a
scoped package name cannot be read off it at all. `validate:repo` rejects any spec that is not exactly
`<source>:<path>#<40-hex commit>`; `validate:installer` gained a stub-CLI step for the failed fetch,
the stale pin, the current pin, a dependency-only add, and a dropped selection, resolves the expected
name from the installed profile, and checks every row the installed bundle's own patch declares;
`dogfood` resolves the same way and reports an unresolved spec.

**Review rounds.** The first lane rounds returned five findings — the docs omitted why the bundle is a
separate dependency, the failure/stale-pin/verification paths had no covering check, validation derived
package identity from the repository basename, an unpinned spec was accepted, and the compose check
accepted a bundle header without its row. All are fixed in `7ff3395`..`8b7ba38`; the re-run gives 11/11
task approvals plus whole-spec and integration `PASS`, and `pnpm validate:installer` and `pnpm dogfood`
are green on DSH 0.2.2-rc.2 and the installed CLI. The change is archived as
`2026-11-22-add-huashu-design-bundle` with the `portable-setup` delta synced (`Pinned third-party
bundle installation`); the owner release follows.

## add-english-huashu-design-catalog (2026-11-22)

**The third-party skill reads English in the catalog.** The pinned `huashu-design` skill is
Chinese-only, so its catalog line and trigger words never routed an English or Russian request. The
new `@dsh-setup/plugin-huashu-design` registers the same skill name at rank 550 — below a project or
user skill (500) and above the filesystem provider's bundled root (600) — with an English description
and English trigger words, and loads the installed upstream body unchanged, with its frontmatter
removed, followed by a separated English directive to talk in the user's language and write the
deliverable's copy in English. It ships no upstream bytes: the package is resolved from the profile
(this module first, then `DSH_PROFILE_DIR`, then `DSH_HOME`/`DSH_PROFILE`, which covers a linked
checkout) and the entry disappears when it is absent.

**Review rounds and evidence.** The first rounds returned five findings — display metadata without the
pinned version, a directive test that agreed with itself, the pin-update procedure missing the
description re-sync, gate results unrecorded, and acceptance that never exercised the real registry or
a physical removal. The fixes mount the shipped `@deepseek-ai/dsh-skill` registry in a real context
(with the exported `BUNDLED_SKILL_RANK` and a user-rank candidate), remove the upstream from the
throwaway profile while the installed adapter stays and assert the entry disappears, and record every
gate result with its numbers. `7ff3395`..`4f6559e` carry the work; the re-run gives 7/7 task approvals
plus whole-spec and integration `PASS`. The change is archived as
`2026-11-22-add-english-huashu-design-catalog` with the `packaged-skills` delta synced (`English
catalog adapter for a Chinese-only third-party skill`); the owner release follows.

## add-plugin-dev-loop (2026-11-23)

**A one-command development loop for plugins.** `pnpm dev` prepares a `dev` profile (links
`packages/setup`; `--plugin <name>` links one workspace package), starts the build watcher and the Web
host it owns, prints the resolved Harness CLI line with the version it reports, and prints the page URL.
It reconciles a reused profile — removing the managed selection the requested mode does not want and
rewriting only the `hmr` patch entry it owns — and it never reads or writes the `desktop` profile. After
every Host rebuild it writes a standalone profile-patch trigger, so the change applies in place; the
restart path exists only for a failed trigger write. Live verification on DSH 0.2.2-rc.5 with the
installed Desktop CLI: the client `rebuilt` frame arrived after 0.23 s (plugin mode) and 2.31 s (setup
mode); the Host applied in place after 3.67 s and 5.90 s with one boot banner; recovery after a broken
build took 3.84 s; a failed replacement stays inactive and the Host prints no diagnostic of its own,
which the spec records as Host-owned. The full gate ran on a clean tree: 3242/3242 tests,
`validate:repo` scanned 1392 files and `gen:check` matched 686 generated files. The change is filed as
`2026-11-23-add-plugin-dev-loop` with the new `dev-loop` capability synced (five requirements).
Local working copies that still hold the ignored `.agents/worktrees` or `.huashu-design` directories
fail the scans (issues #15 and #17).

**Follow-up (2026-11-23): the development profile mirrors the Desktop profile.** `pnpm dev` now reads
the `desktop` profile's manifest and patch (read-only) and records the same bundle selection, the same
non-managed dependencies (`huashu-design`), and the same owner patch in the `dev` profile, then adds the
development entry it owns. Verified live: the `dev` profile's bundle list matches the Desktop one
byte-for-byte, `huashu-design` was installed, and the host booted with the Desktop settings. Rows the
Harness guards with `profileContext.name === 'desktop'` or the primary runtime (native pickers, the
browser tab, the primary-runtime Python, desktop telemetry) stay desktop-only by design.

**Follow-up (2026-11-23): page-written dev settings survive a restart.** Mirroring the Desktop patch on
every start erased the settings the running page writes into `profiles/dev/cordis.patch.yml`: the chosen
UI language fell back to the browser's (Russian on a Russian machine) and the "Preview Notice" modal
returned on every `pnpm dev`. The Desktop patch now seeds a development patch that holds no entries of
its own, and a populated one is kept; the `dev-loop` spec scopes the mirror to a first start. Released
in 0.54.6.

**Follow-up (2026-11-23): the change card speaks in status dots and readiness.** The facts row mixed two
grammars — a dotted phase beside coloured text — and the `not reviewed` state had no dot and no CSS class
at all, so it read as furniture. The whole-spec unit now reads `AI spec review passed | not run |
outdated | failed | N findings`, the task and integration units read `AI task review - <unit>` and
`AI code review - N`, and every label stays neutral with the colour in a 6px dot. The gutter states
readiness as a percent over `N/T implemented` and `N/T reviewed`, counting each task twice so 100%
means implemented and reviewed; the value is reserved for a finished change and never rounded up to it.
Archived rows wear the same skeleton, and their artifact entries now open from the Archive segment as
well as from the empty-state recents. Released in 0.55.0.

## add-refactoring-method (2026-11-24)

**An opt-in refactoring method as a packaged skill.** `@dsh-setup/plugin-refactoring` registers the
on-demand `refactoring` skill (bundled rank 600, model- and user-invocable, `assets/refactoring` as
its resource base) with no always-on prompt, tool, Client half, or configuration: the catalog lists it
and the body loads only on invocation. The method is a cycle, not a change: a read-only `audit-*`
change with `skip_specs: true` records the brief, the raw baseline, a nine-factor ROI register
(H, C, D, A, M, B, E, R, F with
`value = (H + 1) * (C + D + A + M) * (B + 1)`, `cost = (E + 1) * (R + F + 1)`), and one
`findings/P-*.md` record per candidate; user gate 1 approves the path; the `refactor-*` change proves a
green baseline, oracles at the moved public seams, one mutation, and a performance or data baseline
where the path is hot or stateful; user gate 2 approves the net before the first production edit; one
behavior-preserving step per green commit keeps the suite green; and the close lands an enforceable
ratchet whose pre-existing violations are frozen in a baseline. A discovered behavior change is split
into its own red-test-first change, a refactor change carries a delta only when a contract or rule
really changes, and the method never installs a tool or assumes dsh-setup paths.

Acceptance is recorded in [refactoring-method-acceptance](refactoring-method-acceptance.md): a dry run
in a throwaway git workspace walked the whole cycle (audit A valid strict, no `src` edit before gate 1,
mutation broke two oracles then restored byte-identically, the step and the ratchet landed, final suite
7/7 with the baseline oracles unedited), and a real headless run in a throwaway `probe` profile — the
shipped bundle installed, a private `local-test` adapter serving the model route — proved the catalog
entry, the body's absence from the assembled request before invocation, and the invocation returning
the packaged body. The full gate ran at `7b2f6041`: 3289 tests, `gen:check` 696 files, `validate:repo`
1416 files, `validate:composition` clean, `pnpm dogfood` round-trip green. Review: whole-spec PASS,
16/16 task-review PASS, integration PASS; the four findings raised by the first rounds (the
adapter-note assertion, a missing refactor `tasks.md` template, an anti-repetition exception the spec
scenario does not allow, and missing 5.1/5.2 gate evidence) were fixed before the approvals. The
change is filed as `2026-11-24-add-refactoring-method` with the new `refactoring` capability (17
requirements) synced; the first real audit/refactor cycle is a separate change.

## add-question-timeout-autonomy (2026-11-25)

**A configurable timed question plus the pending-question policy.** The new Host bundle
`@dsh-setup/plugin-question-timeout` makes the question foreground wait configurable: on activation and
on every save of the watched `.dsh-setup-question-timeout.json` it derives the `tool-ask-user` row from
each installed `preset-*` declaration, never from its own persisted row, re-commits it through the
profile's config editor, leaves a preset with its own override untouched, and fails open with a warning
when the service is absent. `timed` defaults on and `timeout` to 300 seconds; a saved value applies to
the next session without a restart, and `timed: false` restores the shipped blocking row. The setup
ships the row in `packages/setup/defaults.yml`. The always-on working contract gained the pending policy
(pending is neither a pause nor permission; the recommended option only for a reversible operational
choice, recorded in the next checkpoint; scope, product, release, credential, and destructive choices
stay open; `timeout: -1` only before the call when the decision is irreversible and no independent work
can proceed) and the configurability rule, both inside the existing section and within its 1500-token
budget. `goal-continuity` now counts a timed `pending` result as a user signal that settles the ask
without deciding it, pinned by `resume-evidence.test.ts`, and `docs/autonomy.md` documents the row, the
settings file, the limits, and the acceptance check.

Acceptance was live on the dev profile: an explicit `timeout: 10` question returned `{pending: true}`
at the 10-second deadline while the turn continued (session `session-45a16113`), the card countdown was
confirmed and a late answer arrived as `answer_to_pending_question` (sessions `session-45a16113`,
`session-1d74c3d2`), a `timeout: -1` question waited for the answer, and with `timed: false` a new
session blocked on the question instead (session `session-67dfcf48`). Review: whole-spec PASS
(`c629c14a`), 18/18 task-review PASS, integration PASS (`b1adace3`); the earlier P1 findings (a
settings-file-only assertion and a missing runtime acceptance record) were fixed before the approvals.
The change is filed as `2026-11-25-add-question-timeout-autonomy`; `session-guidance` gained the four
pending-policy and configurability requirements and `goal-continuity`'s continuation-evidence
requirement now names the pending signal.

## add-issue-triage-skill (2026-11-25)

**An opt-in issue-triage method as a packaged skill.** `@dsh-setup/plugin-issue-triage` registers the
on-demand `issue-triage` skill (bundled rank 600, model- and user-invocable, `assets/issue-triage` as
its resource base) with no always-on prompt, tool, Client half, or configuration, so disabling the
`dsh-setup-issue-triage` row removes it from the catalog and costs nothing per step. One run verifies
`gh` authentication, the repository slug, and the OpenSpec root before any inventory; reads the whole
open backlog with `gh issue list --limit 1000` and raises the limit when a read returns exactly it;
checks each issue's `Fixes #` link; and attaches one evidence-bound verdict per issue (`tracked`,
`shipped`, `fixed`, `duplicate`, `invalid`, `needs-info`, `deferred`, `needs-change`). Only duplicates
and already-fixed issues close — a duplicate with `gh issue close --duplicate-of <canonical>`, a fixed
or shipped issue with `--reason completed` and the reproducing command — while `invalid` waits for the
owner's recorded answer. The `needs-change` issues are clustered by the paths they would touch and
capped at three change drafts under `.dsh/workflows/drafts/<name>/` (requirements, architecture,
interface, proposal, design, delta specs, tasks), with every issue beyond the cap deferred and
commented. A draft is promoted by the owner and then by `openspec new change <name>` through the
Harness shell, so the normal intake decides the spec; the run itself never creates a change. Every
GitHub write is the lead's, carries `<!-- dsh-setup:change=<name> -->`, and is skipped when the marker
or the closed state already exists; a worker writes only its own draft directory. The run ends with the
verdict table (issue, verdict, evidence, change or draft, next step) and the items-closed table.

Acceptance is recorded in [issue-triage-acceptance](issue-triage-acceptance.md): an offline `gh` stub
(records every argument, honors `--limit`, refuses the unsupported `--paginate`, persists comments and
closes) replayed the read-only run over the current eleven issues with 14 invocations and zero mutating
calls, the 101-issue completeness sequence, a duplicate close with `--duplicate-of 17`, an `invalid`
issue left untouched, and a rerun that posted nothing because the marker and the closed state were
found. The full gate on the final tree: 3367 tests in 183 files, `gen:check` 713 files for 22 plugins,
`validate:repo` 1462 files, `validate:composition` clean including the new enabled and disabled row
steps, and `pnpm build` followed by `git diff --exit-code` exit 0 on a committed tree. Review:
whole-spec PASS (`c30268ec`), 11/11 task-review PASS, integration PASS (`009d1b3d`); the five findings
of the first rounds were fixed before the approvals — the provider test's simulated loader behavior
(moved to `validate:composition`, which composes the row enabled and disabled through the real DSH
CLI), the missing `gh repo view` preflight read, a drift proof replaced by the real build-then-diff on
a clean tree, the duplicate close reason, and the unsupported `--paginate` inventory. The change is
filed as `2026-11-25-add-issue-triage-skill`; the new `issue-triage` capability (8 requirements) is
synced.

## add-early-lane-dispatch (2026-11-27)

**The owned lane-assignment gate steers at the first task tick.** The workflows engine evaluates the
owned lane gate at the first retained task tick of a root turn, before the close, and steers at most
once for that turn: the message is non-blocking, uses the same `workflows-gate` source and payload as
the close, and is removed from the inbox when the turn aborts. The evaluation reuses the close's
parity guard, session lane decisions, and retained ticks but never prunes lane decisions or the
progress note; the close keeps its behavior, ordering, and shared per-turn delivery bound as the
backstop. The delta adds the `Early lane-assignment steer` requirement to `workflows`, and
`openspec/config.yaml` gains `operations.apply.guidance` with the contract-first fan-out rule: commit
the change directory and the shared contract files before dispatch, and treat needing another lane's
interface as no dependency at all. The change carries 7 tasks and ships inside
`@dsh-setup/plugin-workflows` with no composition change. Implementation is complete and the full
gate on the committed tree is green: 3589 tests in 195 files (3 skipped), typecheck, lint, build with
`git diff --exit-code`, `gen:check` 736 generated files, `validate:repo` 1531 files,
`validate:composition`, `validate:installer`, `workflows:parity --check`, and `reviews:check --all`
(104 archived changes, every post-cutoff archive approved) all exit 0. The whole-spec review returned
two P1 findings (the shell-only tick trigger and the apply-guidance dispatch scope); a second
whole-change round and the section-1 task review returned the parity guard, the forked-session
predicate, the close's active-change and fingerprint evidence, the invalid-directory tick, the
missing gate-result record, and three tests that could not fail. All were fixed with regression
tests, an amended delta/proposal, scoped guidance, and a re-opened task 2.1 verification. The fresh
whole-spec review PASSed on the fixed digest
`109423044c50408177d90d927efa8052fa939524296bd7c58ecc9b40bd1aafd6` with no findings (run
`run-mwywc2cm-f11759d9`). After the section-1 rounds below, every checked task carries a task-review
PASS (`pnpm reviews:check --change add-early-lane-dispatch` reports 7/7, archive-ready); the
integration review, the spec sync, and the archive are the follow-up. The
section-1 review returned two P1 findings — the early evaluation awaited the implementation
fingerprint without the turn signal, and the shell-only-tick regression left task 1.1 unchecked on
disk — both fixed with a stopped-turn test and a corrected fixture. A further section-1 round added
four P1s: ordinary seeded forks could receive the steer, the fingerprint's dirty-file reads ignored
the turn signal, and the shell-tick and invalid-directory fixtures did not prove their negative. They
are fixed with a seeded-fork exclusion and test, an abortable controlled read, an in-turn disk tick
without a write observation, and an existing invalid-directory plan. The whole-tree build is green
again. A full-gate rerun on the combined revision passed typecheck, lint, and build once the
concurrent worktree test's `GitRunner` type was fixed, then failed 7 test files (9 failed tests):
three `plugin-worktrees` acceptance/pane/routes cases from the concurrent WIP, plus two
timing-sensitive `workflows` cases (the eight-live-review waiting close timed out at 40 s, and the
review-host liveness expected `orphaned` but saw `live (attempt 1)`) that passed in earlier clean
runs. The last complete full green gate remains the prior revision (3589 tests, 3 skipped); the
combined tree needs the concurrent change finished and a clean re-run. A clean linked worktree of the
last green revision (`10706e19`) still hangs the eight-live-review waiting-close test (it times out
even with a 120 s cap), so that failure predates this change and is filed as issue #23; the
review-host failure passes in the same clean checkout and is load-related. The archive-gate false
positive found while committing the approvals was filed as issue #22. The final section-1 round PASSed as
`run-mwywopux-1f36ec47` with no findings. The integration review returned one P1 finding — the lane-1
heading omitted `packages/plugin-workflows/src/host/git.ts`, the file task 1.2 now changes — fixed in
the heading; fresh whole-spec and integration rounds follow on the moved digest. The change is
archived as `2026-11-27-add-early-lane-dispatch` by commit `2208ef8`; `Early lane-assignment steer` is
synced into the `workflows` main spec. The owner chose to wait for a combined green gate before the
release; no tag or push was made.

The MAJOR release v1.0.2 (tag on commit `3086efc`; v1.0.0 and v1.0.1 were tagged first but their release workflows stopped on CI-only Windows 8.3-path test failures, so they were never published)
The review engine now suppresses a settled FINDINGS/ERROR unit whose digest has not changed, so reviews only rerun after a real edit. The first live proof is the pending settings spec-review on the fixed page. The post-release campaign has merged the dependencies dashboard, recommended-autonomy, and shorten-review-fix-cycle passes; the worktree-cleanup, review-restart, and Telegram fixes remain in review.
Next: re-engage the cleanup, workflows, and recommended fixers once host child slots free (a host build terminates live workers), then run the full gate. is the first release of the merged campaign set:
it archives `2026-11-29-fix-loop-guard-progress-budget` (9/9 portable approvals) and ships the
merged `quiet-review-subagents`, `add-telegram-bridge`, `add-dependencies-dashboard`,
`add-setup-settings-page`, `resume-review-run-after-restart`, `add-worktree-cleanup`, and
`add-autonomy-loop` code while those changes stay active for their remaining review rounds. The
settings integration review found two P0 findings in the installed DSH 0.2.2-rc.5 settings
projection/write behavior; the repository cannot fix that Host, the owner accepted the residual for
this release, and it is tracked in issue #29.

The `fix-decision-acknowledgment` spec review surfaced seven P0/P1 findings (alias interval for a
replacement goal and a goal-less session, the arming order of the remaining-wait check, conflicting
acknowledgment states in the second-ask scenario, replay evidence not bound to the acknowledged ask,
a resume clearing a hold without a subject match, the bounded acknowledgment ledger, and the
owner-entry naming). They are parked in issue #32 until `fix-review-autostart` is archived; no
review rounds run on that change meanwhile.

The `enforce-lane-parallelism` change (16 checked tasks, 16/16 portable approvals) makes lane fan-out
unconditional: at most one runnable lead-owned lane, one tagged worker per other independent runnable
lane, a serial tail only as the final `serial` heading naming a `resource:` entry, a positional
`lane-tag: <change>#<n>` binding, and a write lane's own sibling worktree root reserved in the shared
store. The portable approval marker now accepts a provider list, so the configured fallback reviewer's
PASS (the `spawn` provider) counts next to `codex-subagent`; the section-2 and section-3 task approvals
were published by that fallback after the Codex product limit. Review rounds fixed the two red
host-wiring tests (positional-tag reorder and bound-start reservation), added the final bare-serial and
peer-resource-drop tests, and restated the one-lead-lane rule in the user docs. Gate evidence:
`openspec validate --strict`, `pnpm reviews:check --change` 16/16, `pnpm typecheck`, the host-wiring
suite under its runtime budget, spec and integration PASS records from the fallback reviewer, and
`pnpm build`/`pnpm gen` with no generated drift.

The `add-reviews-panel` change adds the interactive review panel: a 28px `N reviews` header trigger,
the anchored grouped feed (live, due, finished) with per-row detail and dismissal, the retained
settled tail fed by the durable record scan, the workspace-aware route sanitizer, and the measured
placement and keyboard/focus rules. The delta replaces the old header-indicator requirements, so the
workflow-observability spec now carries the `Review header item` and `Review panel read-only and
shared` requirements instead of `Live review header indicator` and `Indicator read-only and shared`.
Review rounds fixed the grown client artifact budget (recorded 743,577 esbuild / 812,127 shipped /
390,962 minified / 113,368 gzip bytes) and the missing second removed requirement; the design records
both removals. Gate evidence: 18 checked tasks with 18/18 portable approvals, `openspec validate
--strict`, spec PASS `86d91156ea7b` on the fixed artifacts, integration PASS `f6e7a496027f` on tree
`8e76841`, and `pnpm typecheck` clean. Task 2.1 (start the pre-archive reviews) stayed unchecked: those
reviews are recorded and passed, and checking it would open a fresh task round that invalidates the
integration snapshot.

The add-setup-settings-page change added the setup-settings main spec (11 requirements / 61 scenarios synced from its ADDED-only delta) and the settings page itself: the DSH setup section, immediate revision-guarded writes, value reset with secret preservation, deterministic portable export, apply-only import with per-row reporting, and the file-only configuration note, plus the volatile-field declarations in the owning plugins. Live verification ran on an isolated throwaway host (port 3181, headless Edge): rows, inline saves, conflict, reset with a projected secret, export/import no-op, rejected and sparse documents, the equal-to-inherited import, and the 560px and 375px layouts. Gate evidence: 14 checked tasks with 14/14 portable approvals, a spec PASS and an integration PASS on the final tree, pnpm typecheck (the CI script), build, gen:check, lint, validate:repo and validate:composition. Three P1 items are deferred in the archived change directory.

The esume-review-run-after-restart change made every review start resume an interrupted run of the same session, definition, stable review key and pending review step instead of starting a second round: the restart cleanup identity, the resume matcher with its recorded rule and store, load-time adoption of stranded runs, the durable review-thread evidence, and the startup recovery retry. The main workflows spec gained 17 requirements and 4 rewritten bodies. Review rounds fixed the cross-rule cleanup, the adoption ownership and ordering, unreadable and foreign publications, the completed-change settle, the watcher/reload turn binding (owner state sampled at the event, the comparison turn at entry, unbound starts deferred), the session-generation cancellation guard, and the recovery retry limited to failed ids. Gate evidence: 27/27 portable task approvals, a spec PASS and an integration PASS, host-wiring 272/272, the affected suites, pnpm typecheck (the CI script), build, gen:check, lint, validate:repo and validate:composition. Six P1 items are deferred in the archived change directory.

The add-worktree-cleanup change rebuilt the Worktrees panel around disk size, a per-workspace overview, a diff-before-delete review, revision-guarded force delete, and a persistent sweep report, with a new worktree-cleanup main spec (17 requirements / 75 scenarios). A live acceptance ran on an isolated throwaway DSH_HOME with a seeded three-workspace repository and twelve worktrees: measured sizes (including a partial over-20k-file scan), overview totals, staged and uncommitted diffs with fingerprints, force delete with a stale-confirmation 409 and a successful retry, every protection refusal, partial bulk removal, a sweep that removed only the merged clean lane while keeping branches, History, the in-use refusal, and the retained-workspace fallback, with five screenshots in the change directory. Review rounds fixed the report-store boundary (outside every checkout, including an unreadable marker), the force-delete final inventory (a complete read whose fingerprint, staged blobs, containment and completeness must match the confirmation, with the live-turn guard before any replacement confirmation), and the watcher/policy edge cases recorded in its issues.md. Gate evidence: nine of ten full-gate checks green (the full test suite stays red only on unrelated plugin-workflows timers and the known c9ef0834 review-host test, none in plugin-worktrees), 25/29 portable approvals, a spec PASS, and the complete-read route built and tested at 350/350. The change was finalized through the documented CLI path while section 3 kept a FINDINGS record for the accepted bounded-guarantee race, which the change issues.md states.

The fix-review-autostart change (active, parked 2026-12-02) makes plan and docs edits stop dispatching review runs unless review autostart allows them: the plugin default is true and the shipped setup default is false, the watcher and close paths share one admission and one sizing rule, and whole-scope rows bind the digest the gate uses. Its 18 tasks are checked and merged, but the change stays unarchived: section 3 record keeps one open P0 (a live integration review at an older digest can let a turn close) plus the deferred P1 list in its issues.md; the naive fix broke legitimate admission cases and was reverted, so the digest-coverage comparison needs a dedicated design pass.

The parked fix-review-autostart change keeps its worktree clean and its 18 checked tasks merged; a new section 3 round and the integration round run on the same tree while the digest-coverage P0 waits for its design pass.

The parked fix-review-autostart change runs its final spec round against the same merged tree; the digest-coverage P0 remains the only design-level blocker in its issues.md.

The dd-dependencies-dashboard change added the dependencies-dashboard main spec (19 requirements / 81 scenarios) and its plugin: one settings page answering whether any installed upstream is newer across npm, PyPI, GitHub, and the running runtime, with a per-row freshness state, a reviewed update plan, and a copyable refresh. The Host reads the inventory and four sources with shared budgets, degrades a source failure to a per-row could-not-check, and keeps presence lookups separate; the client groups rows, keeps selection and dismissal stable, and withholds any command whose target the check did not produce. Live acceptance ran in a throwaway DSH_HOME with a headless browser and a fault-injecting CONNECT proxy: the first-check label, four groups with per-row states, the partial-failure page where only the refused registry reported could-not-check while healthy, presence and runtime rows kept their local results, the all-source failure banner with Retry, and the exact single-refresh counter. Review rounds fixed the validator reading only active installer pins, registry identity against the documented install commands, command-token boundaries, the unapproved-major install command in the row disclosure, and the wildcard follow-up in the plan. Gate evidence: 20/20 portable task approvals, spec and integration PASS, validator tests 40/40, client tests 86/86, and validate:repo/gen:check clean; task 6.1 stays unchecked because the full test suite remains red only on unrelated plugin-workflows timers and the known c9ef0834 review-host test. Nine P1 categories are deferred in the change directory.

The ix-review-autostart change added the eviewAutostart setting (plugin default true, shipped setup default false) and split automatic admission from the due obligation: with autostart off, a plan or docs edit no longer starts a review run, the panel and the close gate report the due unit with its explicit start command, and an explicit start still runs one round. Eligibility keeps following the reviewed digest and the covered task set, the watcher and the close share one admission and one sizing rule, and a whole-scope close counts a live run only at its bound ordinary or scoped digest and its own definition or shared record store. The main workflows spec gained three modified requirements (restart eligibility restored its resume and publication scenarios). Gate evidence: 18/18 portable task approvals, a spec PASS, and the merged tree passing typecheck, build, gen:check and the targeted suites; the integration review kept returning the close-coverage classes that are filed as issue 36 and consolidated in the dd-autonomy-loop design-pass backlog, so the change was finalized through the documented CLI path with that deviation recorded in its issues.md. Review rounds fixed the reviewed-inputs digest coverage, the cross-rule and shared-store coverage, the completion-review retirement, and the P0s the rounds reproduced along the way.

The ix-decision-acknowledgment change made a pending decision acknowledgement replayably bind the owner's explicit /goal resume to the answer it released: the ledger entry is verified against the command, the hold identity and the answer digest, an evicted coverage is reconstructed from trusted session history, and a decision-bearing checkpoint keeps the goal withheld until its authenticated amendment exists. The main specs gained one requirement each in goal-continuity and work-checkpoints. Gate evidence: 684/684 plugin suites, the spec review PASS, and the merged tree passing typecheck/build/gen:check; the section reviews kept returning the replay-binding P0 recorded in the change's issues.md and filed in issue 37, so the change was finalized through the documented CLI path with that deviation. The nine-acknowledgment eviction regression was verified to fail before the fix.

The `add-recommended-autonomy` change made unattended goal continuation the recommended default and split the wall-question, grant revalidation, and close-refusal layers so each one has an explicit owner: a timed question can become a blocker only through the reviewer’s verdict, a standing grant covers a revalidated fixture and restores it after use, and an independent-work start no longer satisfies the close remedy. The main specs gained 13 requirements (goal-continuity, session-guidance, work-checkpoints, workflows) and ten existing requirements were clarified. Gate evidence: spec review PASS, lint and build green, suites at 5482/5503 with only load-flake failures, and the delta regrouped so new requirements are ADDED rather than replacing absent MODIFIED bodies. Tasks 4.1 and 4.2 stay open in the finalized change by design (batch gate, and the loop prerequisite which remains parked).

The `add-telegram-bridge` change introduced the private-group bridge: forum-topic routing, the durable state and journal, the group rate budget, approvals and questions, and the owner commands, creating the `telegram-bridge` capability with 26 requirements. It finalized through the documented CLI path at 27/38 tasks; the open tasks need a real bot token and chat (the live topic-slug spike, the long-poll/journal stream, the question listener, prompt journaling, and the packaged-host and two-machine acceptances).

The `add-telegram-assistant-stream` change streamed assistant text and completions into bound topics as ordered parts: one rate slot per part, visible Unicode code points as the configured budget with a separate 4096 UTF-16 ceiling, whitespace-only parts skipped, heading emphasis resolved before the bold wrapper, and a delivery-suspension epoch rechecked before every part and retry. The `telegram-bridge` spec gained 14 requirements and two were modified. It finalized through the documented CLI path at 68/71 tasks: the final full-gate handoffs and the fresh section reviews stay open, and the review audit covers only 3.1-3.4 and 13.1-13.7. The P0 review findings (heading escaping, suspension before part one, repair-time and retry-time suspension) were fixed with regressions and the suite passes 482/482.

The `add-session-notifications` change added the client-only `@dsh-setup/plugin-notifications` bundle (row `dsh-setup-notifications`): the attention engine for finished and waiting sessions, the four delivery channels with one path per signal (in-app notice, OS Notification, title trace, synthesized sound), the visibility and permission rechecks, the settings row with the blocked-storage fallback, and the setup composition and docs rows, creating the `session-notifications` capability with 19 requirements. It finalized through the documented CLI path at 7/9 tasks: the final full-gate handoff (2.3) and the browser live acceptance (2.4) stay open in the archived change; the package suite passes 85/85 and build/gen:check/validate:composition/validate:repo are green.

The `add-telegram-owner-and-instance` change made the bridge per-instance and two-way: a required `instanceId` joins the binding tuple `{instanceId, botId, ownerId, boundChatId}` with a raw-binding snapshot and mutually exclusive migration cases (complete legacy adopts once, missing/mismatched never adopts, retirement settles from durable receipts before identity writes), one quoted `<blockquote>You: …</blockquote>` echo per direct GUI prompt behind a durable per-session watermark, and `/new <idea>` creating a session from the General topic with returned-identity recording, ambiguous-create recovery, owner-recovery-only topic handling, durable-admission replay, and separate confirmation phases. The `telegram-bridge` spec gained four requirements and six were modified. Gate evidence: 570/570 package tests, typecheck, lint, build, gen:check with zero drift, and the three validators green; the full `pnpm check` was red only on two known load flakes (both isolated green). The change finalized through the documented CLI path with the review P0s/P1s recorded in its `issues.md`: an owner change erases the journal before migration finishes, a restart can discard the new instance's authorized `/start`, the watermark write-failure suppression limit, the request-id stream wording, the `/new` recovery-notice send policy, and the confirmation/rebind disagreement.

The `add-autonomy-loop` change hardened goal continuity across time: the restart table, the recovery claim lifecycle, the counter and decision holds, the owner-resume policy release, and the armed-restart durable gates. Landed commits: zero-charge paid journals, transient read failures withholding with named faults, the counter-write hold surviving user events with retry, the ambiguous legacy extension stop, the owner-resume policy release, the cleared-goal claim retirement, failed-block claim retention, the armed restart gating on durable records, the per-goal decision keys, and the replaced-goal paid journal. The `goal-continuity`, `session-guidance`, `work-checkpoints`, and `workflows` specs were updated (+5 requirements, ~15 modified). The remaining restart/replay state-persistence class (19 review findings) was deferred by owner decision to issue #40, recorded in the archived change `issues.md`; the change finalized through the documented CLI path with that deviation. Gate evidence on the final tree: 729/729 goal-continuity tests, typecheck, build, gen:check, and the three validators green.

The `add-codex-native-subagent` change made the visible `codex_subagent` tool a native local spawn child on the hidden `codex-cli` route: an internal LLM adapter (empty public catalog, exact model resolution, `codex-default` sentinel, zero retry), the app-server stream with text projection, per-turn usage, a child-Session-keyed thread store at `.dsh/delegation/codex-visible-threads.json`, child-cwd resolution through `workingDirectory`, cancellation/disposal, and the native spawn tool. The hidden-route hard gate passed on the real host (child `assistant/message` source `codex-cli`/`codex-default`, completed turn, usage, continuable catalog row, parent settlement notice, distinct child cwd). The new `codex-model-provider` spec was created (+9 requirements) and `codex-subagent` modified (~1). Gate evidence: 99/99 package tests, typecheck, build, `gen:check` 844, `validate:repo`/`composition`/`installer`, and `reviews:check` 21/21; the change finalized with the deviation recorded in its `issues.md`: five acceptance tasks (5.3/6.2/6.3/6.5/6.6) stay open for owner-gated live observations and the full flaky-suite check, and three section-2 P1 follow-ups remain.

**Post-archive acceptance (2026-12-03).** The committed host acceptance now runs all three phases: baseline, cold resume, and Stop. A throwaway-`DSH_HOME` run on DSH 0.2.2-rc.5 with Codex 0.170.0 passed 66/66 checks after the cold-resume fix (harness commits 1dc55999 and 8959613a), recorded in the follow-up issue comment; the cold resume keeps the same child thread and sends the agent follow-up as the second Codex task message, and Stop ends the child turn aborted by the user with no surviving app-server. That supersedes the archived `add-codex-native-subagent` clause that left the interactive Stop and cold-resume observations open, and the parent follow-up P1 is fixed and host-verified. Still open: the owner-login manual acceptance including the read-only write refusal, the full repository gate, the root-picker UI absence check, the two remaining section-2 P1s (context-limit mapping, empty delta fragment), the external-provider stderr startup race, and the acceptance rollout lookup assuming the default Codex sessions layout.

The `rebrand-to-dsh-studio` change moved the repository, package scope, row ids, prompt sections, installer, docs and release identity from `dsh-setup` to `dsh-studio` and bumped the repository to 2.0.0. The rename covers the `@dsh-studio/*` scope (28 manifests), `dsh-studio-*` row ids and four `dsh-studio:` prompt sections, the settings `SETUP_PREFIX`, the dev-loop mirror and legacy reconciliation, dual comment markers, the generated setup bundle and vendored tree, the docs identity, the 16 synced capability deltas (13 added and 23 modified requirements, no requirement or scenario dropped), and a host acceptance surface for the installer: legacy and mixed-profile refusal before any write, verified sources (directory, Git commit, packed archive, registry) with a case-sensitive `2.0.0` floor and exact version pin, a content-addressed retained-archive cache, `.dsh-studio-backups`, and a local fixture repository for the index/tag paths. The release workflow appends the tracked `v2.0.0` migration note once, from generated notes fetched through the API, and the release-note/installation guides cover the legacy removal, counterpart-bound row retargeting, the four observability section replacements, standalone installs and rollback from the saved manifest. Gate evidence: `validate:installer` 39/39, `gen:check` 844, `validate:repo`, `validate:composition`, typecheck, lint, the package suites, `reviews:check` 31/31, and an integration review PASS. The change archived with nine acceptance tasks open (5.5 dogfood packed-copy breadth, 6.7 copy-only Desktop rehearsal, 6.8-6.11 owner rename/tag/market/image steps, and 7.1-7.3), recorded in its archived `issues.md`; the `v2.0.0` tag and the live migration rehearsal remain owner steps.

Release note (2026-12-04): `v1.2.0` publishes the codex-subagent fixes, the three-phase host acceptance harness and the related docs from the pre-rebrand tree (branch `release-1.2.0` off the last 1.x commit). The `rebrand-to-dsh-studio` identity change stays on `main` as an unreleased 2.0.0 until the owner requests that major; the v1.2.0 market index continues to list the `@dsh-setup` identity.

Release verification (2026-12-04): the `v1.2.0` tag (branch `release-1.2.0`, commit e81c812) triggers the release workflow validate matrix, then the Pages/market publication and the GitHub Release. The pre-rebrand installer in that tree still names the retired `dsh-setup` raw/Pages URLs, so after publication the owner must confirm the resolved site URL and, if GitHub Pages follows the renamed repository, that the published index and the installer examples agree; otherwise the next release (the unreleased 2.0.0 on main) replaces the identity and the URLs. `v2.0.0` is not tagged.

Release check (2026-12-04, v1.2.0): the tag (`e81c812`, branch `release-1.2.0`) is pushed and its release workflow is still running its validate matrix; no v1.2.0 GitHub Release exists yet. The renamed repository serves the previous `@dsh-setup` index at the new `dsh-studio` Pages URL (HTTP 200, newest 1.0.2) while the old `dsh-setup` Pages URL is 404. After the workflow finishes, confirm the v1.2.0 Release, the index newest version and the install examples agree.

Release note (2026-12-04): `v2.0.0` publishes the `dsh-studio` identity, the always-on answer-page trigger section, and the workflows disposal/resume race fixes; the tag's release workflow builds the setup bundle and publishes the market index.

The archived `2026-12-04-enable-answer-page-trigger` change added the always-on answer-page trigger section (`dsh-studio:answer-page`, order 140) that tells the agent to render one page for a flow, architecture, request path, comparison of three or more options, hierarchy, ranked findings, or state machine even when the user did not ask, with the `alwaysOn: false` opt-out, the "stop answer pages" suspension, and the upstream `[answer-me-with-html always-on]` reminder kept off; it amended the `answer-pages` main spec (two added requirements and the simple-answer trigger set) and `session-guidance`'s bounded-prompt-cost budget (the answer-page trigger at 150 estimated tokens). Gate evidence: the mitigated full gate `pnpm check --maxWorkers=1` exit 0 after the workflows disposal/resume race fix, `validate:repo`/`composition`/`installer`, `reviews:check` 16/16, and an integration review PASS. The live acceptance rendered the proactive and requested pages inside `.tmp/answers/`; the one-line, diff-only, and suspension turns plus the profile `alwaysOn: false` and row-disable cases stay recorded as acceptance limitations in the archived change's `reviews/acceptance.md`.
