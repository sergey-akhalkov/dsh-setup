## MODIFIED Requirements

### Requirement: Parallel review admission

Every distinct review SHALL be admitted immediately: the engine MUST NOT impose a concurrency limit,
a waiting list, or an admission timeout on review runs, and a review start MUST NOT be refused
because the generic open-run limit is reached. When `reviewAutostart` is true, every due unit of one
close SHALL start in the same pass, and one debounced change batch SHALL start at most one run per
due unit, skipping a unit whose settled record still matches its unit digest. When
`reviewAutostart` is false, neither a change event nor a turn close SHALL start a review run: the
engine still evaluates the due units, the review panel reports a due unit that has no run, and the
close gate keeps its bounded steering naming the explicit `workflows` start call. Only reviews that
share one unit's provider thread SHALL serialize. A provider active-child limit SHALL defer an
attempt as a transient failure, not as an engine queue.

#### Scenario: All due lanes start together

- **WHEN** several lanes and a whole-scope review are due at one close and `reviewAutostart` is true
- **THEN** every unit starts its review in that pass and no unit waits for another

#### Scenario: No queue position

- **WHEN** more reviews are admitted than ever ran at once
- **THEN** each one starts immediately and the status reports no queue position or waiting time

#### Scenario: Same unit serializes

- **WHEN** two reviews would share one unit's provider thread
- **THEN** the second waits for the first because the thread is shared, not because of an engine cap

#### Scenario: Provider child limit retries

- **WHEN** the provider reports its own active-child limit
- **THEN** the attempt is classified transient, retried with backoff, and no engine queue is created

#### Scenario: Disabled autostart starts nothing

- **WHEN** a change event or a turn close makes a review unit due and `reviewAutostart` is false
- **THEN** no review run starts, the due unit is reported without a run, and the close steer names
  the explicit start call

#### Scenario: Enabled batch coalesces

- **WHEN** `reviewAutostart` is true and two changed paths in one debounced batch select the same unit
- **THEN** one review run starts for that unit, and a later batch where it is due again may start another
