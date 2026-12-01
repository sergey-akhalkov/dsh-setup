# Proposal

## Why

A session that drives review-gated OpenSpec changes lists one subagent-catalog row per review attempt. A measured session held 107 direct children: 96 external review rows (`delegation:task-review`, `delegation:spec-review`, `delegation:integration-review`) and 11 real local subagents. The review rows are non-navigable leaves that bury the subagents the owner actually uses, and the catalog cannot group or filter them. On the pinned DSH runtime the subagent service reserves a child name and creates an external catalog entry only for parent delivery, so a caller-delivery review start already produces no row.

## What Changes

- External review activations start with **caller** delivery instead of parent delivery, so the subagent service creates no external catalog row for them. Existing rows stay; in-process providers and the parent-mode switch keep today's behavior.
- The workflows engine forwards **one settlement notice per published review activation**: the review answer for a completed activation, the actual stop reason, any supplied diagnostic, and any available partial reviewer text for a fulfilled non-completed one, and a generic error notice with stop reason `error` for a rejected one whose original rejection is rethrown unchanged and whose forwarded notice carries no raw exception text. Existing gate diagnostics are unchanged.
- The forwarded notice is gated on teardown safety and bound to the running host: the version comes from the host's `profileContext` install anchor (never the shell environment), and `quiet` becomes effective only when the probe passed for exactly that version; otherwise — including an explicit `quiet` request — the start resolves to parent delivery and the service owns the notice.
- A `reviewDisplay: 'quiet' | 'parent'` switch keeps the old delivery path as the rollback.
- The session header's review seat becomes the review panel's trigger and counts the full shared feed: `N reviews` (singular `1 review`) while any review of the session is visible — starting, running, waiting, and due when any exist, otherwise retained settled rows — with the ongoing spinner only while a review is starting or running. The shared live-review read reserves the header's session and rotates the rest, so no subscriber is starved.
- Review prompts, providers, scheduling, review keys, evidence, records, verdicts, gate rules, and the subagent tree's capacity and teardown are untouched.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: external review delivery changes to caller delivery (no catalog row), the engine forwards the settlement notice per published activation, and the quiet display is gated on a teardown-safe, runtime-bound probe.
- `workflow-observability`: adds the live review header indicator and the fair, active-session-aware bounded read.

## Impact

- `packages/plugin-workflows` host: review start delivery and the forwarded notice; `packages/plugin-workflows` client: one header-actions seat and the shared live-review store's subscription and bounded read.
- `packages/setup/defaults.yml` sets the owner default (`quiet` only after the probe passes for the installed version, otherwise `parent`); the generated patch follows `pnpm gen`.
- No DeepSeek Harness change, no new runtime or development dependency (the message type comes from the existing Agent type), no review provider change.
- Docs: `docs/workflows.md`, `docs/codex-subagent.md`, and the `plugin-codex-subagent` README, which still say reviews appear in the delegating session's catalog.
- Review runs, records, approvals, and gates keep their formats and semantics.
