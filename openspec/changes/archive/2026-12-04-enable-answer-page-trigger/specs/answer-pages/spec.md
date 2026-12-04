# Spec Delta

## ADDED Requirements

### Requirement: Always-on trigger section

The plugin SHALL register one always-on system-prompt section named `dsh-studio:answer-page` at order 140 that, before the reply is composed, tells the agent to load the `answer-me-with-html` skill and render one page for a flow, architecture, request path, comparison of three or more options, hierarchy, ranked findings, or state machine, even when the user did not ask. A row configured `alwaysOn: false` SHALL register the skill and no section.

#### Scenario: Default prompt

- **WHEN** the answer-page row is active with default configuration
- **THEN** the assembled system prompt contains the section and the skill catalog lists `answer-me-with-html`

#### Scenario: Proactive page

- **WHEN** the user asks a complex explanation without asking for a page
- **THEN** the agent renders one page and returns a short reply that links it

#### Scenario: Configuration opt-out

- **WHEN** the row is configured with `alwaysOn: false`
- **THEN** the prompt contains no section and the skill remains cataloged and loadable

### Requirement: Section suspension and upstream boundary

The section SHALL state that "stop answer pages" suspends it for the rest of the session and MUST NOT enable the upstream `[answer-me-with-html always-on]` reminder.

#### Scenario: Suspension

- **WHEN** the user says "stop answer pages"
- **THEN** the agent stops using the section for the rest of the session

#### Scenario: Upstream reminder stays off

- **WHEN** the section text is present in the prompt
- **THEN** it does not enable the upstream `[answer-me-with-html always-on]` reminder

## MODIFIED Requirements

### Requirement: Page from a drafted source

When the user asks for a page, or an explanation is complex enough that a flow, comparison, hierarchy, ranked list, or state machine carries the answer, the agent SHALL write a compact Markdown draft and render it with the bundled CLI, without waiting to be asked. The CLI MUST produce one self-contained HTML file. The agent MUST NOT hand-write HTML, CSS, or SVG coordinates for that page.

#### Scenario: Requested page

- **WHEN** the user asks for a visual explanation or a page
- **THEN** the agent renders the drafted page with the bundled CLI and returns the rendered file

#### Scenario: Proactive page for a complex explanation

- **WHEN** the answer explains a flow, architecture, comparison of three or more options, hierarchy, ranked findings, or state machine, and the user did not ask for a page
- **THEN** the agent renders the page and returns it with a short reply that links the page

#### Scenario: Simple answer stays text

- **WHEN** the answer is a one-line fact, a code-change reply that is only a diff, a delegated report, or a request for plain text
- **THEN** the agent answers in text and renders no page
