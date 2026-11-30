## ADDED Requirements

### Requirement: Explicit resume acknowledges an answered decision

When continuation is withheld for an answered ask with no amended checkpoint, a successful explicit
owner `update_goal resume` SHALL write a replayable acknowledgment scoped to the goal, ask, and
answer digest and leave the goal armed. Continuation evidence SHALL treat it as coverage for that
ask only; an automatic or stale resume, a newer answer, another ask or goal, and a remaining wait
MUST NOT release.

#### Scenario: The resumed round settles without re-holding

- **WHEN** the owner resumes after an answered ask and the resumed round settles with no amendment
- **THEN** the acknowledgment covers that ask and the next close does not recreate the hold

#### Scenario: An automatic resume does not release

- **WHEN** the supervisor resumes the goal without an explicit owner resume
- **THEN** the answered-ask hold remains and no acknowledgment is written

#### Scenario: A still-pending second ask keeps the hold

- **WHEN** one answered ask is acknowledged but another ask in the session is still pending
- **THEN** the acknowledgment of the answered ask is persisted while continuation stays withheld until
  that second ask resolves, and settling the second ask does not recreate the first hold

