# session-live-jobs Specification

## Purpose
The Session list shows which Sessions own live background jobs, so a Session whose agent is idle is distinguishable from a Session whose background work keeps running.

## Requirements

### Requirement: Idle Session rows mark owned live background jobs
A rendered Session row SHALL show a non-interactive ongoing indicator when the row is idle and its Session owns at least one background job whose status is `running` or `stopping`. The indicator's accessible name SHALL include the live job count.

#### Scenario: Idle row with a live owned job
- **WHEN** a Session row is idle and the Session owns a job with status `running` or `stopping`
- **THEN** the row shows the ongoing indicator and assistive technology reads the live job count

#### Scenario: No live owned job
- **WHEN** the Session owns no running or stopping job
- **THEN** the row shows no live-job indicator

#### Scenario: Jobs owned elsewhere
- **WHEN** the roster contains only settled jobs, jobs owned by another Session, or unowned jobs
- **THEN** the row shows no live-job indicator

### Requirement: Non-idle rows keep their primary marker
The live-job indicator SHALL occupy only the row's leading seat. A pending interaction, running activity, or unviewed completion SHALL keep its own status dot and SHALL NOT be replaced by the live-job indicator.

#### Scenario: Pending interaction wins
- **WHEN** the Session awaits an approval, plan review, or answer while a live owned job exists
- **THEN** the row shows the pending-interaction warning dot and no live-job indicator

### Requirement: Indicator follows the roster and fails open
The indicator SHALL update from the Session's jobs roster while its row is mounted, SHALL release the roster watch when the row unmounts, and SHALL register no occupant when the Client jobs service is unavailable.

#### Scenario: Last live job settles
- **WHEN** the Session's last live owned job settles while the row is mounted
- **THEN** the indicator disappears without a page reload

#### Scenario: Row unmounts
- **WHEN** the row unmounts
- **THEN** the roster watch is released

#### Scenario: Jobs service unavailable
- **WHEN** the Client host does not provide the jobs service
- **THEN** the plugin registers no indicator and does not throw
