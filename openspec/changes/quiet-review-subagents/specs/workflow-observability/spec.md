# Spec Delta

## ADDED Requirements

### Requirement: Live review header indicator

The plugin SHALL contribute one session-header review trigger showing `N reviews` (singular `1 review`). It SHALL render nothing when no review the session owns is visible. `N` SHALL be the open count (starting, running, waiting, due) when any exists, otherwise the retained settled count. The spinner SHALL show only while a review is starting or running; other sets SHALL show the static glyph. Its accessible name and tooltip SHALL carry the count and the states present.

#### Scenario: Live review shows the indicator

- **WHEN** the session has at least one review that is starting or running
- **THEN** the header shows `N reviews` with the ongoing spinner, `N` the number of starting, running, waiting, and due reviews, and the accessible name names the states and the count

#### Scenario: Waiting-only reviews keep the static glyph

- **WHEN** the session's only visible reviews are waiting
- **THEN** the header shows `N reviews` without the ongoing spinner, and the accessible name names the waiting count

#### Scenario: Due-only reviews keep their start command reachable

- **WHEN** the session's only visible reviews are due units
- **THEN** the header shows `N reviews` with the static glyph, and opening the panel lists the due rows with their start commands

#### Scenario: Retained settled rows keep the seat

- **WHEN** no review is open (starting, running, waiting, or due) and one retained settled review is visible
- **THEN** the header shows `1 review` with the static glyph, and the accessible name names the settled count

#### Scenario: Open due units outrank the settled tail

- **WHEN** two due units and one retained settled review are visible
- **THEN** the header shows `2 reviews` with the static glyph, because the due units are open work and the settled tail never changes the count

#### Scenario: No visible review renders nothing

- **WHEN** the session has no starting, running, waiting, or due review and no retained settled row
- **THEN** the header seat renders no element and occupies no space

### Requirement: Indicator read-only and shared

The indicator MUST NOT steer, block a turn, or start a review, and MUST reuse the existing live review read instead of adding a second polling loop. The header SHALL identify its session as the active subscription; the bounded read SHALL reserve that session's place in the next batch and rotate the remaining places, so no subscribed session is starved. The indicator MUST keep its last state when a read fails.

#### Scenario: Active session is never starved

- **WHEN** the header session subscribes after at least one hundred other sessions, or is already subscribed through a sidebar row
- **THEN** its live reviews are read in the next batch, and later batches rotate the remaining sessions so none is starved

#### Scenario: Read failure keeps the last state

- **WHEN** the live review read fails
- **THEN** the indicator keeps the entries it last received instead of disappearing
