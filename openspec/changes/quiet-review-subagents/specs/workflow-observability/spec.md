# Spec Delta

## ADDED Requirements

### Requirement: Live review header indicator

The plugin SHALL contribute one session-header review indicator that is the review panel's trigger. The indicator SHALL render nothing when no review the session owns is visible: starting, live, or waiting, or a retained settled row. `N` SHALL be the live and waiting count when any exists, otherwise the retained settled count, and the indicator SHALL show `N reviews` (singular `1 review`). The ongoing spinner SHALL show only while a review is starting or running; a waiting-only or settled-only set SHALL show the static glyph. The count SHALL appear in the indicator's accessible name and the review states in its tooltip.

#### Scenario: Live review shows the indicator

- **WHEN** the session has at least one review that is starting, live, or waiting
- **THEN** the header shows `N reviews` with the ongoing spinner and `N` the number of those reviews, and the accessible name names the states and the count

#### Scenario: Waiting-only reviews keep the static glyph

- **WHEN** the session's only visible reviews are waiting
- **THEN** the header shows `N reviews` without the ongoing spinner, and the accessible name names the waiting count

#### Scenario: Retained settled rows keep the seat

- **WHEN** no review is live or waiting and one retained settled review is visible
- **THEN** the header shows `1 review` with the static glyph and no ongoing state

#### Scenario: No visible review renders nothing

- **WHEN** the session has no starting, live, or waiting review and no retained settled row
- **THEN** the header seat renders no element and occupies no space

### Requirement: Indicator read-only and shared

The indicator MUST NOT steer, block a turn, or start a review, and MUST reuse the existing live review read instead of adding a second polling loop. The header SHALL identify its session as the active subscription; the bounded read SHALL reserve that session's place in the next batch and rotate the remaining places, so no subscribed session is starved. The indicator MUST keep its last state when a read fails.

#### Scenario: Active session is never starved

- **WHEN** the header session subscribes after at least one hundred other sessions, or is already subscribed through a sidebar row
- **THEN** its live reviews are read in the next batch, and later batches rotate the remaining sessions so none is starved

#### Scenario: Read failure keeps the last state

- **WHEN** the live review read fails
- **THEN** the indicator keeps the entries it last received instead of disappearing
