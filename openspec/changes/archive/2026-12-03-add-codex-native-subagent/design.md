# Design

## Context

The visible `codex_subagent` path is an external activation today. The subagent service publishes a
catalog entry with `mode: 'external'`; the client renders it as a non-navigable leaf with no
execution status, no token or duration metrics, and no transcript. The external shape is deliberate
and correct for silent workflow reviews, but it cannot satisfy an inspectable visible delegation.

A plugin cannot make an external provider own a local DSH Session, accept follow-ups, or expose a
transcript. The only plugin-level way to get a native catalog row, status, metrics, and an openable
conversation is to make the visible child a local child and put Codex behind its model route. See
`proposal.md` — Why and `specs/codex-model-provider/spec.md` for the behavior contract.

## Goals / Non-Goals

**Goals:**

- A visible Codex delegation that is a native local DSH child with native catalog, status, duration,
  token usage when reported, completion notice, Stop, and cold resume.
- A readable transcript of Codex's assistant messages, commands, and file changes in the native
  conversation.
- No OpenAI API key, no credential copy, no direct OpenAI API endpoint; the existing Codex CLI login
  is the only authentication path.
- The root Session model picker stays unchanged; Codex remains internal to the visible child.
- The external review/write providers and their tests keep their current behavior.

**Non-Goals:**

- Native tool-call cards for Codex command/file items; this change uses text.
- DSH approval or sandbox coverage of Codex commands.
- Codex using DSH tools, skills, runtime context, or presets.
- A custom client panel, a synthetic DSH Session, or a proxy child.
- Exposing Codex as a root Session model.
- Changing the external provider's one-shot semantics or the workflow review path.
- Exact native parity for Codex's internal plan, approvals, or tool UI.

## Decisions

### D1. Native local child, not an external activation

The visible tool starts a `spawn` child with `delivery: 'parent'`. The child is an ordinary local
DSH Agent/Session, so the catalog row, status, duration, completion notice, Stop, and cold resume are
native. The tool returns the child name and does not own the child lifecycle.

Alternatives rejected: external provider plus a custom panel (no native row/status/metrics); a
synthetic one-shot Session (no live running status, fabricates a local child the service does not
own); a native proxy child (runs a second model, doubles cost, hides Codex behind a tool result).
The native child is the smallest shape that actually meets the catalog/status/metrics requirement.

### D2. Codex behind an LLM adapter, not an API conversion

Register an `LlmAdapter` for the internal `codex-cli` provider. The plugin's `inject` MUST include
`llm` (the LLM service that owns `registerAdapter`), plus `sessions` and `workingDirectory` from
D4/D12; without `llm` Cordis rejects the service access and the whole row, including the unchanged
external providers, would not mount. `stream()` runs the pinned `codex app-server --stdio` and maps
its notifications to DSH `StreamChunk`s. The adapter uses the same
`codexPath`/bundled/PATH discovery, `--version` validation, Windows `ComSpec` handling, and
`~/.codex` login as the external provider. It makes no direct OpenAI API call and reads no API key.

Alternatives rejected: an OpenAI API key route (not Codex-the-agent; new credentials/cost); a
subscription-token/private-endpoint bridge (unsupported, fragile, likely against provider terms);
a DSH core external-continuable seam (the setup does not own the host and cannot patch it).

### D3. Empty public catalog, exact child route

`listModels('codex-cli')` returns `[]`. The child pins the exact provider/model route through
`agentOptions`; DSH routing accepts unlisted model ids and catalog membership is advisory. The root
model picker and `/model` therefore stay unchanged.

The hidden exact route is a hard gate. If the supported DSH release cannot start a child from an
unlisted exact route, the change stops and returns to the proposal/spec for a decision. It MUST NOT
advertise a public model entry as a fallback: a public entry would be GUI-selectable, contradict the
hidden-route requirement, and hit this change's own P0 severity. The live host acceptance settles the
gate before the adapter work is considered complete.

### D4. One process per request, persistent thread

The adapter is not a long-lived app-server owner. Each model request spawns the app-server, starts or
resumes the thread, runs the turn, and disposes the process. The thread id is persisted in
`.dsh/delegation/codex-visible-threads.json` keyed by the child Session id, so a follow-up or cold
resume can continue the conversation. A missing or mismatched thread starts a fresh persistent
thread; it never resumes another child's thread. This avoids orphan processes and gives the native
child a durable transcript independent of the Codex process.

The child working directory comes from the child Session's effective directory, not the host process
and not the immutable Session header. A child started with a non-default `cwd` records a
`working-directory/change` event; the header keeps the parent's original directory. The plugin adds
`llm`, `sessions`, and `workingDirectory` to `inject`; the adapter resolves `options.sessionId` through
`ctx.sessions.get(...)`, and reads `ctx.workingDirectory.get(childSession)`. It passes that effective
absolute directory to `thread/start`/`thread/resume` and the thread-store match. An absent or
unusable child cwd fails the turn before spawn. The tool's `cwd` parameter therefore reaches Codex,
and the stored thread's cwd can be compared.

Alternatives rejected: keep one app-server per child (long-lived process ownership, orphan risk,
capacity coupling); ephemeral threads only (loses follow-up context even though the native child
accepts follow-ups).

### D5. Text projection, no tool-call chunks

The adapter emits one assistant text block built from Codex assistant messages, command executions,
file changes, and reasoning when available. It emits no `tool-call-delta`, so DSH never executes
Codex actions as DSH tools. The final answer uses the existing wire selection rule.

A native display tool (`codex_action` cards) is deliberately deferred: it needs a multi-request
bridge orchestration, a child preset, and new UI tests. The first change accepts readable text, which
is enough to see what Codex did and keeps the permission boundary honest.

### D6. Usage conditional, status native

The adapter yields `usage` only when the app-server reports usable counts; it never estimates or
invents tokens. Status and duration come from the native child and are always available. If the
pinned app-server exposes no usage, the change documents that token totals are absent rather than
claiming metrics it does not have.

### D7. No automatic retry for a model request

The adapter declares a zero-retry policy. One DSH model request maps to at most one Codex turn. A
failed turn becomes the child's failed turn with a safe diagnostic; it must not start a second Codex
agent run or silently fall back to the external provider.

### D8. Read-only visible child, Codex-owned permissions

The visible child uses the fixed read-only Codex sandbox and the same non-interactive approval
behavior as the external provider. DSH approvals do not cover Codex commands; the docs state the
boundary. Write work stays on the external `codex-subagent-write` provider in an isolated worktree.
The native row must not imply DSH sandbox coverage it does not have.

### D9. Same bundle and row, one visible path

The adapter and the changed visible tool live in `packages/plugin-codex-subagent`, so the setup keeps
one bundle and one `dsh-setup-codex-subagent` row. The package is the existing fork exception; the
new local code is recorded in the fork README/NOTICE and the rebase procedure. A separate
`plugin-codex-model` bundle was rejected for this change: it adds a row, setup generation, docs, and
market work while the external provider and the visible tool already share one package.

### D10. Child composition stays the parent's; DSH prompt/tools are not forwarded

The visible child inherits the spawn provider's composition (no new preset in this change). The
adapter sends only the task text to Codex; the child's DSH system prompt and tool schemas are
assembled but ignored. A dedicated minimal child preset or a display tool can be added later if the
unused tools confuse the transcript or the operator. This change documents the behavior instead of
introducing a preset surface now.

### D11. Complete child route and effort from the first request

The visible tool always passes a complete route: `provider: 'codex-cli'` and a model id. The model is
the row's configured `model`; when the row leaves it unset, the tool passes the documented sentinel
`codex-default`, which the adapter maps to the user's Codex configuration (it omits the model from
`thread/start`/`thread/resume`). The adapter's `resolveModel` accepts that sentinel and the exact
Codex model ids; it advertises the exact reasoning-effort set it accepts.

The tool passes the row's `reasoningEffort` only when configured. The child route changes from the
parent's DSH provider/model, so `resolveChildAgentOptions` clears the inherited parent effort when the
tool does not request one; the child does not inherit the parent's DeepSeek `max` effort. A configured
row effort outside the adapter's advertised set fails the model resolution before Codex runs. The
tests cover the shipped default row (no row model/effort) and a configured row.

### D12. Child cwd is resolved from the Session, not the host

The adapter resolves `options.sessionId` through the `sessions` service, reads the child's effective
directory through `ctx.workingDirectory.get(childSession)`, and uses it for `thread/start`,
`thread/resume`, and the thread-store match. An absent or unusable cwd fails the turn before spawn.
The plugin adds `llm`, `sessions`, and `workingDirectory` to `inject` and `@deepseek-ai/dsh-session`
plus `@deepseek-ai/dsh-working-directory` to its peer/dev dependencies. The tool's `cwd` parameter reaches
the child Session's effective directory and therefore Codex; a non-default cwd is covered by a test
that asserts the Codex `thread/start` cwd.

## Risks / Trade-offs

- **No usage from the app-server** → the child row loses token totals. Mitigation: the live spike
  records the fields; status and duration remain; docs state the gap.
- **Automatic retries duplicate a Codex turn** → set a zero-retry policy and test a failed turn.
- **Exact route without a catalog entry fails** → hard gate: the change stops and returns to the
  proposal/spec; it MUST NOT add a public model entry as a fallback.
- **Protocol drift** → the bundled Codex version is pinned; a bump rebases the adapter and re-runs the
  live acceptance; the adapter fails loudly instead of falling back.
- **Sensitive transcript** → the durable child Session may hold command output or file diffs. The
  adapter writes no credentials and reuses the no-secret-log rule; docs name the sensitivity.
- **Ignored DSH prompt/tools** → the operator may expect DSH tools inside Codex. Mitigation: docs and
  the tool description; a dedicated preset/display tool is a later change.
- **Two Codex paths diverge** → the external review path and the visible child path share discovery
  and wire helpers; one test table covers both; docs name which path is used where.
- **Permission illusion** → the native row may look as if DSH approvals cover Codex. Mitigation: the
  child is read-only, the docs state the Codex-owned boundary, and the tool description names Codex
  as the executor.
- **Cold resume loses the Codex thread** → the child Session survives and the adapter starts a fresh
  persistent thread; the transcript remains; the docs state the thread is scratch.
- **Inherited parent effort** → the complete child route uses the row effort or no effort, and the
  route change clears the parent's DSH effort; a test covers the shipped default row.
- **Wrong cwd** → the adapter reads the child's effective directory from `workingDirectory`; an
  absent/unusable cwd fails before spawn; a real spawn child with a non-default cwd asserts the Codex
  `thread/start` cwd.

## Risk posture

- **Deployment model**: a single-user local DSH host. The adapter runs the bundled or configured
  Codex CLI as the same OS user, spawns one app-server per model request, and keeps no network
  listener. Codex makes its normal outbound traffic to its own backend; DSH adds no endpoint, proxy,
  API key, or credential store. The thread store and child Session are local files.
- **Threat model**: Codex's own sandbox and non-interactive approval behavior bound commands; DSH
  approvals do not. The adapter copies no credentials and writes none to logs or the thread store.
  The child transcript can contain command output, file content, or secrets that Codex read; it is as
  sensitive as any native tool transcript. The adapter ignores DSH tools, so Codex cannot act through
  DSH's tool permissions.
- **Data loss and security exposure**: no user data is migrated or destroyed. A failed or aborted turn
  keeps its partial transcript; the thread store is scratch and may be discarded, which loses only
  follow-up continuity, not the child Session. A credential or token appearing in a tracked file,
  log, or thread store is a security exposure and a P0; a transcript containing sensitive content is
  possible and is documented, not silently prevented.
- **P1 defect budget**: no P0 is tolerated. After the third review round, at most two in-envelope P1
  findings may be deferred to `issues.md` with an owner decision; a new in-envelope P0 blocks. A P1
  that hides a credential leak, an orphan process, a lost child Session, or a broken external review
  path is reclassified as P0.

## Migration Plan

1. Land the adapter, the changed tool, tests, docs, and the spec deltas together. The setup bundle and
   row id are unchanged; a profile update picks up the new package files.
2. Run the narrow package tests and the live acceptance on the bundled Codex; record whether usage is
   present and whether the exact hidden route resolves.
3. Regenerate the setup's vendored copy (`pnpm gen`) and run `pnpm gen:check`, `pnpm validate:repo`,
   and the repo's full gate for the handoff.
4. Rollback: revert the package/tool change and the docs. The external provider, status tool, and
   review path remain; existing visible child Sessions remain readable native records; the thread
   store is scratch and can be removed. No durable user data is migrated or destroyed.

## Review envelope and severity

Supported envelope:

- the supported DSH range and the bundled Codex 0.170.0;
- read-only visible children;
- text transcripts with commands and file changes, not native tool cards;
- no DSH approval integration, no root-picker exposure, no DSH tools inside Codex;
- native status, duration, completion notice, Stop, and cold resume.

Severity:

- **P0**: a credential or token leak, a silent external fallback, a child that cannot start or settle,
  a retry loop that runs Codex twice for one request, or a root picker entry.
- **P1**: a wrong or missing child status, a transcript that omits the final answer, an orphan
  app-server process, a cold resume that loses the child Session, or a broken external review path.
- **P2**: a malformed command/diff rendering, missing token totals when usage is absent, a confusing
  but safe diagnostic, or a documentation gap.

Out-of-envelope findings (native tool cards, DSH approval routing, root model selection, Codex using
DSH tools) are deferred to a later change and do not block this one.
