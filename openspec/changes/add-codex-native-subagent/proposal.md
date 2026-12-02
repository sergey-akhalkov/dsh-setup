# Proposal

## Why

The visible `codex_subagent` tool currently starts an external activation. Its catalog entry is a
non-navigable leaf: no live status, no token or duration metrics, and no transcript. The owner cannot
see what Codex is doing or what it did, even though the final answer and the settlement notice work.
The external shape is right for silent workflow reviews, not for an inspectable delegation.

## What Changes

- Add an internal `codex-cli` LLM adapter that runs the pinned Codex CLI app-server and maps its
  stream to DSH assistant text, usage when reported, and a terminal finish. It uses the existing
  `~/.codex` login and makes no direct OpenAI API call; it needs no API key.
- Register the adapter with an empty public model catalog. Codex does not appear in the root Session
  model picker or `/model`; the visible child pins the exact internal provider/model route.
- Change the visible `codex_subagent` tool from an external activation on `codex-subagent` to a
  **native local spawn child** whose model route is `codex-cli`. The child becomes an ordinary DSH
  Agent/Session: native catalog row, running/completed status, duration, token usage when reported,
  openable conversation, native completion notice, Stop, and cold resume.
- Project Codex assistant messages, command executions, and file changes into the child's assistant
  stream as readable Markdown text. The first change does not emit native tool-call cards and does
  not expose DSH tools to Codex.
- Keep the external `codex-subagent` and `codex-subagent-write` providers, the status tool, review
  thread reuse, review display, and the write-work worktree guidance unchanged.
- Document the remaining boundary: the transcript is text, Codex keeps its own read-only sandbox and
  non-interactive approvals, DSH's system prompt/tools are not forwarded, and token metrics exist only
  when the app-server reports usage.

## Capabilities

### New Capabilities

- `codex-model-provider`: the internal `codex-cli` LLM adapter, its hidden catalog, exact-route
  execution, app-server streaming/usage/cancellation, thread persistence, and its failure and
  security boundaries.

### Modified Capabilities

- `codex-subagent`: the visible `codex_subagent` tool starts a native local child on the `codex-cli`
  model route instead of an external activation; the external provider and review behavior stay.

## Impact

- `packages/plugin-codex-subagent`: the visible tool body, a new LLM adapter and app-server runner,
  the thread store, tests, README/NOTICE local-change record, and the package metadata if needed.
- `openspec/specs/codex-subagent/spec.md` and the new `openspec/specs/codex-model-provider/spec.md`
  after archive.
- `docs/codex-subagent.md`, the package README, and the setup's vendored copy of the package.
- The existing external review path, status tool, and write provider must not regress.
- No new external dependency; the package already depends on the DSH LLM, subagent, and subprocess
  packages. No setup row change: the same `dsh-setup-codex-subagent` row registers the adapter and the
  tool.
