# @dsh-studio/plugin-goal-continuity

Host goal supervisor for DeepSeek Harness. It adopts a goal for an eligible substantial root turn,
re-arms an active idle goal from a watchdog, reviews goal blocks and agent-initiated questions with one
independent read-only `goal-reviewer` child, records and authenticates a recommended default when a
timed question returns `pending`, requires an authenticated `work_checkpoint` at a substantial pause,
hands a loop-guard reset to the guard's own follow-up, and recovers a terminal agent stop with one
bounded compaction followed by a bounded changed-route ladder. It starts no turn except the one
wall-question follow-up at the retry bound, which wakes the driver to ask the required question — a
deliberate documented exception to the otherwise non-waking notices — and it never fabricates a
human answer.

## Shipped defaults

These are the setup defaults in `packages/setup/defaults.yml`; a profile patch replaces the whole
`config` object, so restate every option it needs.

| Option                                                        | Default                                                           |
| ------------------------------------------------------------- | ----------------------------------------------------------------- |
| `enabled`                                                     | `true`                                                            |
| `resumeAfterRestart`                                          | `unattended` (`false`/`true`/`unattended`)                        |
| `resumeAfterUserStop`                                         | `never`                                                           |
| `autoGoal` / `autoGoalMinToolCalls`                           | `substantial` / `20`                                              |
| `watchdogSeconds` / `watchdogGraceSeconds`                    | `30` / `60`                                                       |
| `defaultOnPending`                                            | `true`                                                            |
| `assumptionPolicy` (`operational` / `reversible`)             | setup `reversible`; standalone plugin `operational`               |
| `recovery.enabled` / `recovery.maxContinuityStops`            | `true` / `3` (`0` restores the immediate block)                   |
| `maxSessionResumes` / `roundExtension` / `maxRoundExtensions` | `20` / `1000` / `2`                                               |
| `hardMaxGoalRounds`                                           | `5000`                                                            |
| `blockReview`                                                 | enabled, `reviewQuestions: true`, reviewer preset `goal-reviewer` |
| `checkpoint`                                                  | enabled, `minToolCalls: 4`, `requireWrite: true`, `maxBlocks: 3`  |

The setup also ships `checkpoint.automation: false` and `checkpoint.periodic: true`: the `retro`
workflow owns the close while the plugin keeps the bounded mid-turn request.

## Local records

All state is machine-local scratch under the ignored `.dsh/` root; none of it is tracked.

- `.dsh/goal-continuity/state/<session-hash>/status.json` — bounded status lines;
- `.dsh/goal-continuity/state/<session-hash>/stop-marker.json` — a user Stop/pause/clear, cleared only
  by a later direct message;
- `.dsh/goal-continuity/state/<session-hash>/withholding.json` — the per-reason stop and its bounded
  decision identity;
- `.dsh/goal-continuity/state/<session-hash>/consumed.json` — reserved resume and extension counters;
- `.dsh/goal-continuity/state/<session-hash>/known-clear.json` — the versioned safe-to-resume record;
- `.dsh/goal-continuity/state/<session-hash>/recovery.json` — one claimed compaction recovery;
- `.dsh/goal-continuity/<session-hash>/assumptions/<safe-ask-id>.json` — one host-recorded
  assumption (`<safe-ask-id>` is the filesystem-safe form of the ask call id; the confirmation notice
  prints the exact relative path) with its decision, question digest, bounded options, assumed option,
  policy basis, classification, review digest, goal revision, and goal epoch (outside the `state/`
  directory);
- `.dsh/goal-continuity/block-review/<goal-id>/…` — review records and question classifications;
- `.dsh/work-checkpoints/<session-hash>/<turn>.json` — the checkpoint plan, its authenticated
  `decisions`, the tool `callId`, the goal epoch of an assumed decision, and the write-time digest.

Only the in-process assumption confirmation releases dependent work; a record file alone, a forged
file, or a model-restated `assumed` decision does not. After a restart the supervisor re-reviews a
restored **agent-initiated** ask once, charged to the per-goal review bound, and an armed goal is
disarmed until that review succeeds. A restored direct-user ask stays withheld for the user's answer
and consumes no review. `assumptionPolicy: operational` (the plugin default) admits only `resource:
workspace`; the setup ships `reversible` so a reversible restore-after fixture on a grant-covered
resource may be assumed. A late answer supersedes the assumption, and a close after an objective edit
requires an amended checkpoint because the recorded epoch is stale.

## How a withheld turn closes

- A pending ask that is the final tool result skips the `retro` close in every outcome (no checkpoint
  request or refusal runs for that turn). The next round is withheld only while the ask lacks a
  trusted outcome; an applicable `work_checkpoint` merges a still-eligible trusted assumption into
  `decisions` when the model omits it.
- When a later applicable checkpoint names an unresolved `user_decision`, the current turn's
  independent lane continues and the close ends withheld with the visible UNCHECKED notice after the
  bounded refusals.

A corrupt or unreadable safety record withholds continuation instead of being treated as absent.
See [docs/goal-continuity.md](../../docs/goal-continuity.md) and
[docs/autonomy.md](../../docs/autonomy.md) for behavior and the timed-question policy.
