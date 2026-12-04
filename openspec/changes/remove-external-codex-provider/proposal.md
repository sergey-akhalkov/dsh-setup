# Proposal

## Why

Codex is wired into the studio twice: the visible `codex_subagent` tool runs a native local DSH
child on the internal `codex-cli` route, while every workflow review still starts the external
`codex-subagent` provider (with a second `codex-subagent-write` instance). The external path keeps
a duplicate process lifecycle, a review-thread store, provider-specific target options, its own
docs/spec requirements and tests for one capability. The owner wants a single Codex path: the
native child.

## What Changes

- **BREAKING** Remove the external `codex-subagent` and `codex-subagent-write` provider instances
  and every code path that exists only for them (provider class, target-option mapping, review
  thread store, prompt review-key parsing, registrations, tests, docs). The Codex write capability
  is dropped, not replaced; the visible child stays read-only.
- Workflow reviews run Codex as a native local child: reviewer `spawn` with
  `agentOptions.provider: codex-cli` and the configured model/effort. The workflows engine code is
  unchanged; the shipped setup defaults change.
- Adapter output split: the readable transcript becomes a reasoning block, and the selected final
  answer becomes the text block. This keeps the review verdict parseable (exactly one fenced
  block) and the settlement notice compact, while the child row still shows the transcript.
- The shipped reviewer stays `gpt-6.2-astra` at `xhigh`; every shipped review, including the
  change-intake `spec-review`, executes as a cataloged native child (`delegation:<rule>`) in the
  Subagents list with native status, duration, usage, transcript and Stop. The review panel remains
  the engine's review-state surface, not the execution surface.
- Approval compatibility: new review records name `target.provider: "spawn"`; the repository
  marker keeps accepting `codex-subagent`, so historical PASS records stay valid and the change
  rewrites no history.
- **BREAKING** A profile that still configures `provider: codex-subagent` or
  `codex-subagent-write` must switch that reviewer to `spawn` + `agentOptions.provider:
  codex-cli` (or remove the override); its review fails at run time with the target and provider
  named.
- Docs, README/NOTICE, the fork rebase procedure, manual acceptance harnesses and the spec set are
  updated to describe one Codex path.

## Capabilities

### New Capabilities

None. The change removes and narrows existing behavior; it introduces no new capability.

### Modified Capabilities

- `codex-subagent`: remove the external provider instances, review-thread reuse and conversation
  confinement requirements; keep discovery, status, app-server execution and the read-only
  visible child, and restate the visible tool without the external provider or write path.
- `codex-model-provider`: the assistant stream carries the readable transcript as reasoning and
  the final answer as text, so the model result and settlement notice are the answer only.
- `workflows`: the shipped `reviewers.codex` entry runs on `spawn` with the internal
  `codex-cli` route; review thread continuity is provider-supplied evidence, and the shipped
  reviewer starts a fresh thread per round.

## Impact

- `packages/plugin-codex-subagent`: `lib/**` (fork, hand-edited per its README), tests,
  README/NOTICE/description.
- `packages/plugin-workflows`: no source change; tests and docs only.
- `packages/setup/defaults.yml`, generated `cordis.patch.yml`, vendored setup tree;
  `scripts/validate-composition.ts`, `scripts/test/setup-release.test.ts`.
- `docs/codex-subagent.md`, `docs/workflows.md`, `docs/review-approval.md`,
  `docs/contributing.md`, `docs/install.md`, `docs/plugins.md`, `README.md`; `scripts/manual/**`.
- `openspec/specs/codex-subagent/spec.md`, `openspec/specs/codex-model-provider/spec.md`,
  `openspec/specs/workflows/spec.md` via delta specs.
- Review records/profiles: new `target.provider` is `spawn`; existing approvals remain valid.
