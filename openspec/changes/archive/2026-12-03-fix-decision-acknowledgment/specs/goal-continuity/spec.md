## ADDED Requirements

### Requirement: Explicit resume acknowledges an answered decision

When continuation is withheld for an answered ask with no amended checkpoint, a successful explicit
owner `/goal resume` SHALL write a replayable acknowledgment scoped to the goal, the ask named by
the persisted hold, and that ask's observed answer event, covering that ask only, and SHALL persist
it in every case. If another wait remains, the goal finishes disarmed with zero new rounds; if this
was the last wait, the resume releases the hold and the resumed round runs. An automatic or stale
resume, a newer answer, another ask or goal, and a remaining wait MUST NOT release.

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

#### Scenario: A pending second ask admits no round

- **WHEN** the goal is withheld for an answered ask and a second ask is still pending, and the owner
  runs an explicit `/goal resume`
- **THEN** the acknowledged ask is covered, the driver admits zero new rounds for that command, and
  the goal arms only after the second ask resolves

#### Scenario: Replay covers only the ask the hold names

- **WHEN** the persisted hold names ask A, ask B answers afterwards, and the owner then runs one
  genuine explicit resume
- **THEN** only A receives coverage, B stays outstanding, and the command admits no round while B
  remains