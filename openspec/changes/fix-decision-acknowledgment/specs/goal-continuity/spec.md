## ADDED Requirements

### Requirement: Explicit resume acknowledges an answered decision

When continuation is withheld for an answered ask with no amended checkpoint, a successful explicit
owner `/goal resume` (the `update_goal resume` tool is its alias) SHALL write a replayable
acknowledgment scoped to the goal, held ask, and observed answer event, covering that ask only. It
SHALL arm the goal only when no other wait remains; otherwise the acknowledgment persists while
continuation stays withheld. An automatic or stale resume, a newer answer, another ask or goal, and a
remaining wait MUST NOT release.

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

#### Scenario: Replay covers only the ask the command acknowledged

- **WHEN** two answered asks of one goal precede one genuine explicit resume
- **THEN** only the ask whose answer event immediately precedes the command receives coverage, and
  the other stays uncovered until its own acknowledgment