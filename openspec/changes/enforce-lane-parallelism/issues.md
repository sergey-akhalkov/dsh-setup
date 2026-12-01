# Issues and deferred findings

Spec-review FINDINGS at 32082e4a, filed for the follow-up round:

- D2 tail eligibility vs the lead: completing the last predecessor can make an owned tail request a worker; design must say the lead may take it without a worker.
- D3 fingerprints omit the numbered task text, so replacing a task's instructions under the same heading keeps a stale assignment.
- Checkout reuse verifies only the branch name, so a replacement worker can read the previous lane's tasks.
- A plan-tag checkpoint lane may name paths outside its heading's owned paths.
- Section 5 is no longer the final level-2 heading (Review rounds owed follows it).
- The shipped OpenSpec task-lanes guidance still recommends rejected serial forms.
- A host interruption between reservation and dispatch can reserve a worktree indefinitely.

Later task/spec rounds, filed for the fix pass:

- 2.4: post-dispatch ABORTED releases a live writer's root; resolve mode from the accepted call and deny when unverifiable; the guard misses a write lane from the preceding turn.
- 2.5: an expired checkpoint can close with an unassigned worker lane; the close counts a decision-blocked lane as runnable.
- 3.1: an absolute checkpoint scope is not resolved against the workspace, so a blocked lane still gets a worker call.
- 3.3: a heading owning only `VERSION` yields no owned paths without the ownership context.
- 3.4: checkout reuse never verifies the new checkpoint commit, so a retry dispatches from an obsolete plan.
- 3.5: the retro close compares a pre-redaction fingerprint with a stored display scope.
- 3.2: resource names match by prefix; the tail tests pass when the tail is excluded forever.
- Single-tag fail-open: a start whose one tag does not resolve still passes the guard, so a typo'd`n  tag at cwd `.` launches with no reservation. Closing it is a separate behaviour decision.

## Resolved in code

- Per-lane serial decisions: the note write keeps one decision per session and lane under.dsh/workflows/notes/serial/, the gate revalidates every decision against runnable peers, and each decision expires with its lane (c70df05, 8c077d9; three-state test in owned-gates).
- The workflows delta's lane-assignment state is therefore session-scoped per lane; the single note file remains the newest legacy note only.
- Worker payload redaction: workspace-owned absolute paths render relative, any other absolute path becomes `[path]` (6ba98ca).
- Stale checkout retry: reuse of a registered sibling is valid only when it already contains the
  newest checkpoint commit; otherwise the guard creates a fresh sibling from that commit and keeps
  the old branch. Regression: worker exits, the lane's task text changes, and the retry must not
  read the previous `tasks.md`.
- Ownership clause: only `owns`/`owned`/`owning` introduces a filename list; a bare prose "own" is
  never a declaration, the list runs to the clause's closing parenthesis, and a token without the
  clause still needs a path separator or a known root filename to be owned (845b21b, d4b8098).
- Serial-note steer: the emitted `workflows note` call addresses the task by its stable 16-hex id,
  never by task text, so a path inside a task line cannot reach the payload (31f46d6).
- Path-valued resources: a `resource:` entry that names a drive, UNC, or root path is not a usable
  shared identifier and never becomes a lane resource, so the serial-note reason cannot carry a
  machine path (0ce7f30). Such a lane simply cannot be serialized through that entry.
- Future-commit checkout: resolved in 1c53ab4 — the steer names the sibling and branch for the HEAD
  the printed checkpoint commit extends (`-<sha8>`) and creates them from the post-commit HEAD, so an
  occupied path is reused only when it proves that ancestry; the stale-branch re-add is gone. The
  integration test now executes the printed checkout and asserts the worker cwd (4c3ba4d).
- Ownership clause detection: the clause must start its parenthetical group with the keyword, so a  prose group like "(the old service formerly owned X)" never hides the declaration; a colon
  (`owns:`), `files:`, comma-separated lane metadata (including backticked `mode:`/`resource:` tokens),
  quoted keyword occurrences, and the `owns/owned/owning` forms all resolve to the real list; a bare
  declaration needs an explicit boundary (start, dash, colon, semicolon) and never matches prose like
  "locally owned X" (ef99523, 39bc899, 3b409a4, b2a64e6). A bare `owns` after a space or dash keeps
  its list, backticked metadata before the keyword is allowed, and every rendered owned entry is
  re-redacted so a network path cannot ride in through the list (3f40db5). The metadata prefix may
  repeat: only recognized chunks (one word, `lane N`, or a backticked token) separated by commas are
  consumed before the keyword, so combined `mode:`+`resource:` metadata keeps the list while
  comma-bearing prose never hides the declaration (eb44e98). The recognized prefixes include
  `serial`, unquoted `mode:`/`resource:` tokens, and backticked forms, so a serial middle lane keeps
  its owned file (64adfea, 1dbf56d, c49ee31). A 23-case table covers every form and negative,
  including `aria-owns`, quoted `owns`, and prose prefixes (dee418a); workspace-owned scopes in the
  overlap refusal render relative (1460ac5). A mixed pair — one absolute path under the lead root and
  one workspace-relative path — is compared by the relative path against the absolute tail, so
  overlapping writes are refused instead of dispatched to two writers (9ba606f). A glob scope covers
  everything below its prefix, and two plain paths overlap only with identical segments, so the
  nested source file needs a merge while two distinct README files stay parallel (2c6d08d).
- - Cold resume write-safety (open, next block): a send_message to a settled tagged writer restores its checkout; when another live writer now holds that root both writers can edit it. Fix: keep a retired-child root map, resolve the target with the subagent catalog, and deny the resume in 	ools/pre-execute in both plugins; cover finish, reuse, and resume.
Lane annotations are backticked only: a plan heading declares ` `mode: read` ` / ` `resource:stand` `; unquoted mode:/esource: text is prose and never changes the lane. The unquoted forms were an untracked addition and are deferred (see the freeze re-landed in 0e5eaeb lineage); a field-level grammar can revisit them later.
- Unquoted lane metadata: a heading may spell `mode: read|write` and `resource:<id>` without
  backticks; the lane parser reads those forms once (backticked spans are blanked first), so a read
  lane gets the lead root and a serial tail with an unquoted resource is held (56cd0b6). A
  parent-directory glob overlaps rather than dispatching two writers. Still open: goal-continuity's
  own heading copy (`index.ts` checkpoint lanes) reads backticked annotations only, so an unquoted
  mode is not yet reflected in the recorded lane.
