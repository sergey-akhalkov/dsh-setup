## ADDED Requirements

### Requirement: Explicit resume releases an answered decision withholding

When the goal is active and continuation is withheld because an answered `ask_user_question` has no
amended `work_checkpoint`, an explicit `update_goal` resume SHALL release that withholding for the
answered ask, record one notice naming the ask, and leave the goal armed. The resume MUST NOT
fabricate a decision or release a still-pending ask; a different or stale goal id MUST NOT release
the withholding.

#### Scenario: Resume after an answered ask clears the pause

- **WHEN** the owner resumes a goal whose withholding subject is an answered ask and no amended
  checkpoint recorded it
- **THEN** the withholding is cleared, one notice names the ask, and the next round runs

#### Scenario: Resume does not release a pending ask

- **WHEN** the owner resumes a goal whose withholding subject is an ask that is still pending
- **THEN** the withholding remains and the goal stays disarmed
