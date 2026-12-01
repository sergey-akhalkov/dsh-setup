# Issues and deferred findings

Spec-review FINDINGS at 32082e4a, filed for the follow-up round:

- D2 tail eligibility vs the lead: completing the last predecessor can make an owned tail request a worker; design must say the lead may take it without a worker.
- D3 fingerprints omit the numbered task text, so replacing a task's instructions under the same heading keeps a stale assignment.
- Checkout reuse verifies only the branch name, so a replacement worker can read the previous lane's tasks.
- A plan-tag checkpoint lane may name paths outside its heading's owned paths.
- Section 5 is no longer the final level-2 heading (Review rounds owed follows it).
- The shipped OpenSpec task-lanes guidance still recommends rejected serial forms.
- A host interruption between reservation and dispatch can reserve a worktree indefinitely.
