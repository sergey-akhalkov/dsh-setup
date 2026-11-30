## ADDED Requirements

### Requirement: Review autostart is explicit

The engine SHALL start review runs only on an explicit `workflows` start call unless the
`reviewAutostart` setting is true. When it is false, a change-tree event SHALL refresh the due state
and the close gate but MUST NOT create a review run. When it is true, one event batch SHALL start
at most one run per due unit and SHALL skip a unit whose settled record still matches its unit
digest. Explicit starts, the queue, the turn-close gate, and the archive gate keep their current
behavior.

#### Scenario: Disabled autostart starts no reviewer

- **WHEN** a change-tree edit makes a review unit due and `reviewAutostart` is false
- **THEN** no review run is created, the unit is reported due, and an explicit start runs it

#### Scenario: Enabled autostart is coalesced

- **WHEN** `reviewAutostart` is true and several edits land in one debounced batch
- **THEN** at most one review run starts per due unit and a unit with a matching settled record
  starts no run
