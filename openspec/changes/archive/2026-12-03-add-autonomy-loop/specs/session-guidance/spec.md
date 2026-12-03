# Spec Delta

## ADDED Requirements

### Requirement: Effective default policy in the prompt

The setup SHALL render the effective `defaultOnPending` value into the always-on working contract
through the prompt registration, including when goal-continuity is absent, and the rendered section
MUST stay within the 1500 estimated-token budget. With the policy disabled, the contract SHALL direct
the agent to use `timeout: -1` and withhold dependent work.

#### Scenario: Policy enabled is rendered

- **WHEN** the profile enables `defaultOnPending` and the question review and checkpoint tool are available
- **THEN** the assembled contract names the enabled policy before the agent asks

#### Scenario: Prerequisites disabled render false

- **WHEN** `defaultOnPending` is configured true but the question review or checkpoint tool is disabled or absent
- **THEN** the assembled contract names the effective disabled policy and the `timeout: -1` route

#### Scenario: Policy disabled is rendered

- **WHEN** the profile disables `defaultOnPending`
- **THEN** the assembled contract names the disabled policy and the `timeout: -1` route

#### Scenario: Goal continuity is absent

- **WHEN** goal-continuity is not installed
- **THEN** the working-principles section still renders the policy without the plugin

#### Scenario: Budget preserved

- **WHEN** the rendered section is measured
- **THEN** it stays within the documented 1500 estimated-token budget

## MODIFIED Requirements

### Requirement: Pending question policy

The always-on working contract SHALL state that a goal-round question with a default marks the
declared default and a reversibility statement, and that a timed `ask_user_question` result of
`pending` authorizes that declared default only for a reversible **operational** choice: the agent
continues, records the assumption with the question's `askCallId` and declared default in its next
checkpoint, and does not ask the same decision again; a late answer supersedes the assumption. A
question without a reversible default MUST use `timeout: -1` and block. Scope, product, new-feature,
publication, credential, physical, and destructive choices never take a default. The effective
`defaultOnPending` policy SHALL be visible to the agent before the call.

#### Scenario: Reversible operational pending keeps the work moving

- **WHEN** a timed question with a reversible operational default returns `pending` and independent work remains
- **THEN** the agent continues independent work until the authenticated assumption checkpoint succeeds; it does not use the default before that and does not re-ask

#### Scenario: Reversible operational choice takes the recommendation

- **WHEN** a pending question declared a reversible operational default such as an equivalent tool, order, or retry timing
- **THEN** the agent records the authenticated assumption before acting on the default and may do independent work while the question remains pending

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

- **WHEN** the question asks for a destructive action, a credential, a physical intervention, or a publication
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

- **WHEN** `defaultOnPending` is disabled
- **THEN** the contract and the prompt variable direct the agent to ask with `timeout: -1` and withhold the dependent work

#### Scenario: Indefinite wait is chosen before the call

- **WHEN** the agent knows before asking that the decision has no reversible default and no independent work can proceed
- **THEN** it asks with `timeout: -1` and waits for the answer or cancellation

### Requirement: Goal as the work unit

The always-on working contract SHALL state that a multi-step task runs under an active goal: the
agent creates a goal before the first step and treats each pause as a goal round. A substantial turn
that records a `continue` checkpoint or reaches the configured work threshold with writes under two
groups plus a `continue` checkpoint or an open todo SHALL be adopted by the supervisor only when the
turn was not aborted, not a done or one-line fix, and no withholding is current. A worker start alone
MUST NOT qualify. A single-turn, one-line, or purely informational request MUST NOT create a goal. The
clause MUST stay in the existing section and within the 1500 estimated-token budget.

#### Scenario: Multi-step task

- **WHEN** a request needs more than one working turn
- **THEN** the contract directs the agent to create a goal before the first step

#### Scenario: Adoption covers an omitted goal

- **WHEN** an eligible substantial turn records a continue checkpoint and the agent created no goal
- **THEN** the supervisor adopts the goal and the contract does not require a restart of the work

#### Scenario: Stopped or finished work is not adopted

- **WHEN** the user aborts the turn or the turn records a done checkpoint or completes a one-line fix
- **THEN** no goal is adopted and the contract does not reopen the work

#### Scenario: Single-turn request

- **WHEN** the request is a one-line fix or an informational answer
- **THEN** the contract does not require a goal

#### Scenario: Pause is a goal round

- **WHEN** a goal round ends
- **THEN** the contract treats the pause as a goal round rather than a silent stop

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1500 estimated-token budget
