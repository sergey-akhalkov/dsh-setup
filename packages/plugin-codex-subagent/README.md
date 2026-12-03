# @dsh-studio/plugin-codex-subagent

A DeepSeek Harness Host bundle that adds a Codex subagent target running a
**bundled, pinned Codex CLI**: `@openai/codex` `0.170.0`. It is an
MIT-attributed fork of the official `@deepseek-ai/dsh-subagent-codex`
0.2.1-rc.3 provider; the differences are bundled/installed binary resolution,
target options, provider/status wiring, a hidden internal `codex-cli` LLM
adapter, and a native visible `codex_subagent` child, not the Codex app-server
protocol. The repository commits no Codex binary.

## Prerequisite: log in to the bundled Codex once

The first install fetches `@openai/codex` and its platform-specific optional
dependency (the `codex`/`codex.exe` binary) through the profile's package
manager. Then run the bundled CLI once to sign in:

```sh
<resolved codex executable> login
```

`codex_subagent_status` prints the exact command for the resolved CLI. The
login writes the usual `~/.codex/auth.json`; the fork does not sign in or copy
credentials, and it makes no direct writes to `~/.codex` — `config.toml` stays
byte-identical, though Codex may refresh its own auth tokens during a run. A
not-logged-in run is reported as an authentication failure with that login
command as the next action.

## Discovery

For every run (and for the status tool) the fork resolves the CLI in this order:

1. `codexPath` from the plugin row config — an absolute path, a relative path, or
   a command name.
2. The pinned bundled `@openai/codex` platform binary from the installed
   dependency (`vendor/<target-triple>/bin/codex`).
3. `codex` on `PATH` (Windows `PATHEXT` candidates, `.exe`/`.cmd`/`.bat`).

The resolved executable is validated with `codex --version` before any app-server
starts. `PATH` is tried only when `codexPath` is omitted and no bundled platform
binary is discovered; a discovered but invalid executable is terminal and is not
replaced by another source. Discovery and validation failures report the source,
path, and next actions. Windows `.cmd`/`.bat` shims are started through `ComSpec`
with every argument as its own argv entry; `.exe` files, including the bundled
one, start directly. The delegation prompt is never interpolated into a command
line: it reaches the app-server over stdin.

## Providers

One row registers two external provider instances under fixed names:

| Provider               | Sandbox           | Use                                                                             |
| ---------------------- | ----------------- | ------------------------------------------------------------------------------- |
| `codex-subagent`       | `read-only`       | The external workflow review executor; selectable through `subagent`            |
| `codex-subagent-write` | `workspace-write` | No shipped delegation contract; selectable through `subagent` for isolated work |

Both use Codex's non-interactive `approvalPolicy: never`; the sandbox fixes the
permission boundary, so a read-only rule cannot silently escalate. The write
provider stays available to the first-party `subagent` tool and to worktree
flows, but no shipped delegation contract uses it: give it an isolated
`create_worktree` checkout and review the returned diff and tests before
applying them. The official `codex` provider (from
`@deepseek-ai/dsh-subagent-codex`) may be registered in the same profile; the
fork's names are distinct.

Workflow reviews still start an external `codex-subagent` activation. With the
workflows row's default `reviewDisplay: parent` they are cataloged
(`delegation:<rule>`) and the subagent service delivers their verdict; under the
effective `quiet` display they use caller delivery, add no row, and the
workflows engine forwards one settlement notice per published activation. The
recorded DSH 0.2.2-rc.5 drain probe failed, so shipped setups stay on parent
delivery until a later host passes a new probe; rows recorded before a display
change stay.

## Target model and reasoning effort

The external providers advertise `capabilities.agentOptions: true` and accept the DSH subagent start
request's `{ model, reasoningEffort }`; the row defaults also route the visible `codex_subagent`
child:

- `model` → Codex `thread/start` `model`. The row `model` defaults both the external providers and
  the visible child; a visible child without a row model uses the documented `codex-default`
  sentinel.
- `reasoningEffort` → Codex `thread/start` `config.model_reasoning_effort`. The row value also
  routes the visible child, and the route change clears the parent's DSH effort so the child never
  inherits it.

A target value overrides the row default; a target without values keeps the row default or the
user's Codex `config.toml` route. The visible child uses the row values only. Any other
`agentOptions` entry is rejected before a process starts with a `subagent-codex:` diagnostic naming
the unsupported option. The adapter advertises `low`, `medium`, `high`, `xhigh`, `max`, and
`ultra`; an out-of-set row effort fails route resolution before Codex runs. Invalid model/effort
strings for a review are passed through and surfaced as a normal non-completed run diagnostic, which
the rules engine records as an ERROR; an invalid model id fails the visible child's turn.

## Status tool

`codex_subagent_status` reports the resolved path, version, source (`config`,
`bundled`, or `PATH`), bundled `@openai/codex` version, `~/.codex`, the exact
login command, and a paste-ready profile row snippet. The
fork makes no direct writes to the profile or `~/.codex` (`config.toml` stays
byte-identical; Codex may refresh its own auth tokens during a run). To pin a
detected CLI, add the snippet to the profile's `cordis.patch.yml`; a patch
replaces the whole row config, so a `codexPath`-only override is enough for this
row:

```yaml
- id: dsh-studio-codex-subagent
  config:
    codexPath: <absolute path to a codex executable>
```

To turn the providers and tools off, disable the row or remove the bundle.

## Visible subagent tool

`codex_subagent` starts a **native local child** on the spawn provider whose model route is the
plugin's hidden internal `codex-cli` adapter. The run is a native DSH Agent/Session: its
subagent-list row is openable, shows running/completed/failed status and active-turn duration,
shows token usage when the Codex app-server reports it, delivers the native settlement notice,
accepts Stop, and supports cold resume. The tool returns the child name immediately; the final
answer arrives later as the settlement notice that starts a new turn. Use `send_message` to steer
the child while it runs or continue its conversation after it finishes; Stop from its row aborts the
active Codex turn and disposes the app-server.

Parameters: `prompt` (required, the complete self-contained task), `description` (required, the
short task label shown in the row), `name` (optional child name), and `cwd` (optional initial
working directory). Invoked without a calling Agent, the tool fails with a clear error and starts no
child. The transcript is readable text — Codex's assistant messages, completed commands with output
and exit code, file changes with diffs, and reasoning when Codex reports it — and ends with the
selected final answer. The adapter emits no tool-call chunks, so DSH does not execute Codex actions
as DSH tools and the conversation shows no native tool cards. DSH assembles the child's system
prompt and tool schemas but the adapter does not forward them; Codex sees only the task text and its
own thread.

The tool always passes a complete route: the row `model`, or the documented sentinel
`codex-default` when the row leaves it unset, plus the row `reasoningEffort` only when configured
(the parent's DSH effort is cleared). The child's effective working directory (the `cwd` parameter
through the child Session) reaches `thread/start` and `thread/resume`; a missing or unusable
directory fails before a process starts. The adapter advertises an empty public model catalog, so
Codex never appears in the root Session model picker or `/model`; only the visible child pins the
exact internal route.

The adapter persists the Codex thread in `.dsh/delegation/codex-visible-threads.json` under the
child's effective working directory, keyed by child Session id, with the thread id and the
cwd/model/effort match values (no prompt text, credentials, or tokens). A follow-up resumes the
thread when those values match; a missing, corrupt, or mismatched record starts a fresh persistent
thread. A live resume or protocol failure fails the turn. The store is scratch: deleting it loses
follow-up continuity, not the child Session or its transcript. One DSH model request maps to at most
one Codex turn; automatic retries are disabled and the adapter never falls back to the external
provider.

The visible child runs Codex in the fixed read-only sandbox; it is not the external
`codex-subagent` provider. Write work stays on the external `codex-subagent-write` provider in an
isolated `create_worktree` checkout. The durable transcript can contain command output, file
content, or diffs Codex read, so it is as sensitive as any native tool transcript; the adapter adds
no credentials and writes none to the thread store or logs.

## Configuration

Row config fields:

| Field             | Default | Meaning                                                                         |
| ----------------- | ------- | ------------------------------------------------------------------------------- |
| `codexPath`       | unset   | CLI override; unset uses the bundled binary, then PATH                          |
| `model`           | unset   | default native Codex model for the external providers and the visible child     |
| `reasoningEffort` | unset   | default Codex reasoning effort for the external providers and the visible child |
| `env`             | `{}`    | explicit child environment entries layered over the scrub                       |
| `disposeGraceMs`  | `3000`  | grace between app-server termination tiers                                      |

Example with explicit defaults:

```yaml
- id: dsh-studio-codex-subagent
  config:
    model: gpt-6.2-astra
    reasoningEffort: xhigh
```

The model and effort belong to this row or the delegation target; subscription,
auth, sandbox defaults, MCP servers, and skills come from the bundled CLI and the
user's Codex home. The visible child uses `codex-default` when the row leaves
`model` unset. The same row registers the external providers, the internal
adapter, the status tool, and the visible tool; a profile patch replaces the whole
`config` object. The provider passes no `mcp_servers.*` override: an MCP server
configured in `~/.codex` runs with its own approvals outside the Codex sandbox,
and the worktree-confinement guarantee covers only Codex-sandboxed operations.

## Cost and safety

An external delegation starts one Codex app-server and runs one turn on a fresh ephemeral thread, or
on the persisted thread when a review key is reused. The visible child starts one app-server per
model request and runs one turn on its persisted thread, so each follow-up costs another Codex
request. Both paths cost a Codex request and tokens, and reviews are slow by nature. Per-task reviews
multiply the runs; the rules engine's task progress note is the cheap alternative. The user's Codex
sandbox and config govern the target's permissions; the fork adds no approval UI and grants nothing
interactively. The visible child is read-only; write work uses the external
`codex-subagent-write` provider in an isolated worktree. Child `stderr` is drained and never
forwarded, so credential-bearing CLI diagnostics stay out of the Harness process logs; failures
report structured stage/category facts and the login remedy only. Spawn argv is fixed; prompt text
only travels over stdin. The visible child's
thread store holds no prompt text or credentials, and its durable Session transcript is as sensitive
as any native tool transcript.

## App-server compatibility

The retained adapter was written against Codex app-server 0.153.4 and was
verified against the bundled `@openai/codex` 0.170.0, including a completed
authenticated turn on the owner's `~/.codex` login: `initialize`/`initialized`,
`thread/start` with an ephemeral thread, sandbox, approval policy, target model
and effort, `turn/start` with text input, the `agentMessage` `final_answer`
notification, and `turn/completed` all worked; the app-server accepted the
`app-server --stdio` argument list with no MCP override. The hidden `codex-cli`
adapter uses the same discovery, `--version` validation, argument list, and
`~/.codex` login, one app-server per model request; it maps the turn
notifications to text, optional usage, and a terminal finish, and fails the turn
instead of retrying or falling back. A signed-out run is
reported as a non-completed run with HTTP 401
and the login next action. If a future bundled Codex version changes the
protocol, patch `lib/index.js`/`lib/types/wire.d.ts` and re-run this package's
tests plus the live acceptance.

## Upstream, license, and rebase

- Upstream provider: `@deepseek-ai/dsh-subagent-codex` version `0.2.1-rc.3`, MIT,
  Copyright (c) 2026 DeepSeek, from the DeepSeek Harness repository
  (`packages/subagent/subagent-codex`).
- Bundled CLI: `@openai/codex` `0.170.0`, Apache-2.0, Copyright OpenAI, installed
  from npm with its platform optional dependency. No binary is committed.
- `LICENSE` is the upstream MIT text; `NOTICE` records the fork, the bundled
  dependency, and every local change.
- Local changes are limited to: bundled/`codexPath`/PATH discovery and
  `codex --version` validation (`lib/index.js` resolve region), `CODEX_HOME`
  unset, target `model`/`reasoningEffort` mapping, login diagnostics, Windows
  `ComSpec` spawning, fixed read-only/workspace-write sandboxes, two provider
  registrations, the `codex_subagent_status` tool, the hidden `codex-cli` LLM
  adapter (empty public catalog, exact route, text projection, conditional usage,
  zero-retry policy, cold-resume turn-id bookkeeping, latest-actionable user or
  relayed agent message task selection) with its child-keyed thread store, the native visible
  `codex_subagent` tool, `Config` fields (`codexPath`, `model`,
  `reasoningEffort`, no `providerName`/`permissionMode`), the `llm`, `sessions`,
  and `workingDirectory` injects plus the `@deepseek-ai/dsh-session` and
  `@deepseek-ai/dsh-working-directory` peer/dev dependencies, and
  declaration/import updates under `lib/types/`. The app-server protocol
  adapter, subprocess lifecycle, and teardown code are upstream; the model
  adapter's DSH stream mapping and thread store are local additions.

Rebase procedure on a DSH support bump:

1. Copy `lib/index.js` and `lib/types/{index,run,wire}.d.ts` from the matching
   `@deepseek-ai/dsh-subagent-codex` release.
2. Re-apply the local changes listed above, including the `codex-cli` adapter and
   its thread store, and keep the package's `sessions`/`workingDirectory`
   peer/dev dependencies.
3. Keep `NOTICE`'s upstream version current.
4. Run `pnpm exec vitest run packages/plugin-codex-subagent/test`, then the live
   app-server handshake/turn acceptance, before release.

Codex version bumps change the `@openai/codex` dependency, lockfile, NOTICE,
status-reported version, and the live acceptance together; the app-server
protocol is verified against the pinned version, not assumed. The visible
adapter shares the CLI discovery and wire helpers, so the same bump re-verifies
both paths.

The copied code lives only in this package; the generic delegation-rules engine
does not import Codex.
