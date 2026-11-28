# Spec Delta

## ADDED Requirements

### Requirement: Live review header indicator

The plugin SHALL contribute one read-only session-header indicator that shows an ongoing state and `Reviews · N` while at least one review the session owns is starting, live, or waiting, and SHALL render nothing when no review is live. The count SHALL appear in the indicator's accessible name and the live reviews in its tooltip.

#### Scenario: Live review shows the indicator

- **WHEN** the session has at least one review that is starting, live, or waiting
- **THEN** the header shows the ongoing state and `Reviews · N` with `N` the number of those reviews, and the accessible name names the states and the count

#### Scenario: No live review renders nothing

- **WHEN** the session has no review that is starting, live, or waiting
- **THEN** the header seat renders no element and occupies no space

### Requirement: Indicator read-only and shared

The indicator MUST NOT steer, block a turn, or start a review, and MUST reuse the existing live review read instead of adding a second polling loop. The header SHALL identify its session as the active subscription; the bounded read SHALL reserve that session's place in the next batch and rotate the remaining places, so no subscribed session is starved. The indicator MUST keep its last state when a read fails.

#### Scenario: Active session is never starved

- **WHEN** the header session subscribes after at least one hundred other sessions, or is already subscribed through a sidebar row
- **THEN** its live reviews are read in the next batch, and later batches rotate the remaining sessions so none is starved

#### Scenario: Read failure keeps the last state

- **WHEN** the live review read fails
- **THEN** the indicator keeps the entries it last received instead of disappearing
