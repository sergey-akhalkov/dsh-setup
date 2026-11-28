# @dsh-setup/plugin-goal-continuity

Host goal supervisor for DeepSeek Harness. It adopts a goal for an eligible substantial root turn,
re-arms an active idle goal from a watchdog, reviews goal blocks and goal-round questions with one
independent read-only `goal-reviewer` child, requires an authenticated `work_checkpoint` at a
substantial pause, hands a loop-guard reset to the guard's own follow-up, and recovers a terminal agent
stop with one bounded compaction. It never starts a turn and never fabricates a human answer.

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
| `recovery.enabled`                                            | `true`                                                            |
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
- `.dsh/goal-continuity/block-review/<goal-id>/…` — review records and question classifications;
- `.dsh/work-checkpoints/<session-hash>/<turn>.json` — the checkpoint plan, its authenticated
  `decisions`, the tool `callId`, and the write-time digest.

A corrupt or unreadable safety record withholds continuation instead of being treated as absent.
See [docs/goal-continuity.md](../../docs/goal-continuity.md) and
[docs/autonomy.md](../../docs/autonomy.md) for behavior and the timed-question policy.
