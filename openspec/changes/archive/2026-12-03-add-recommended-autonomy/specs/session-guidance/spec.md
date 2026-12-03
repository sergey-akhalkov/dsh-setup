# Spec Delta

## MODIFIED Requirements

### Requirement: Pending question policy

The always-on working contract SHALL state that a question with a reversible default marks the
declared default and a reversibility statement, and that a timed `ask_user_question` result of
`pending` authorizes that declared default only when the host confirmed an assumption for that
specific ask: the host records it, the agent continues without restating it, and it does not ask the
same decision again; a late answer supersedes it. On a direct-user turn, a turn without an active
goal, or a failed assumption write no host confirmation exists, so the agent continues independent
work and leaves the dependent action waiting. A `resource: workspace` default is admitted under
either policy; a `resource: granted` reversible restore-after fixture is admitted only under
`reversible`; a call carrying several questions takes no default, so each reversible question is
asked on its own; scope, product, new-feature, publication, credential, destructive, and
user-performed physical choices have no default and use `timeout: -1`. The effective
`defaultOnPending` value SHALL be visible before the call and SHALL name the active assumption policy.

#### Scenario: Reversible operational pending keeps the work moving

- **WHEN** a timed question with a reversible operational default returns `pending`, the host records
  the assumption, and independent work remains
- **THEN** the agent continues without restating the assumption and does not re-ask

#### Scenario: Reversible operational choice takes the recommendation

- **WHEN** a pending question declared a reversible operational default such as an equivalent tool, order, or retry timing, and the host confirmed the assumption
- **THEN** the agent continues on the recorded default and the question stays answerable

#### Scenario: Grant-covered fixture takes the recommendation under reversible

- **WHEN** the policy is `reversible` and a pending question declared a `resource: granted` reversible restore-after fixture on a grant-covered resource
- **THEN** the host records the default and the agent continues the work

#### Scenario: No host confirmation withholds

- **WHEN** the question is on a direct-user turn, a turn without an active goal, or the assumption
  record write failed
- **THEN** the agent continues independent work but does not take the default for dependent work

#### Scenario: Scope decision stays open after pending

- **WHEN** a pending question changes scope, product behavior, or adds a feature outside the request
- **THEN** the agent leaves the dependent action unauthorized and the question stays answerable

#### Scenario: Destructive or credential choice stays open

- **WHEN** the question asks for a destructive action, a credential, a user-performed physical action, or a publication
- **THEN** the agent uses `timeout: -1`, waits, and leaves the action unauthorized until the answer

#### Scenario: No-default question does not use the timed path

- **WHEN** a question has no reversible default
- **THEN** the agent asks with `timeout: -1` and the turn blocks instead of returning `pending`

#### Scenario: Duplicate ask is refused

- **WHEN** the same decision was asked before and its outcome is assumed or pending
- **THEN** the agent does not ask it again and uses the recorded outcome

#### Scenario: Multi-question ask takes no default

- **WHEN** the agent wants to ask a reversible question together with a user-only question
- **THEN** it asks them as separate calls and the reversible one is the only one that can take a default

#### Scenario: Late answer supersedes the assumption

- **WHEN** the user answers a pending question after its default was assumed, including custom text or a multi-selection
- **THEN** the next checkpoint records the actual answer form and it overrides the assumption

#### Scenario: Contradictory answer changes the next route

- **WHEN** the late answer selects a different option and the reversible work already restored itself
- **THEN** the next round performs the selected route as a new action and records the correction

#### Scenario: Policy is visible before the call

- **WHEN** the profile configures `defaultOnPending` and `assumptionPolicy`
- **THEN** the rendered contract names both values before the agent asks

#### Scenario: Indefinite wait is chosen before the call

- **WHEN** the agent knows before asking that the decision has no reversible default and no independent work can proceed
- **THEN** it asks with `timeout: -1` and waits for the answer or cancellation
