# Codex subagent (bundled CLI)

`@dsh-studio/plugin-codex-subagent` adds Codex as a DeepSeek Harness subagent
target backed by a **pinned bundled Codex CLI**: the npm dependency
`@openai/codex` `0.170.0` and its platform binary. The repository commits no
binary; the profile's package install fetches it. `codexPath` and `PATH` remain
overrides. The provider is an MIT-attributed fork of the official
`@deepseek-ai/dsh-subagent-codex` provider with its app-server protocol adapter
retained. The same row registers a hidden internal `codex-cli` LLM route so the
visible `codex_subagent` tool can run Codex behind a native local DSH child.

Use it when you want the [workflows](workflows.md#review-executor) review definitions to call
Codex for whole-spec, per-task, section, and integration reviews, or when you want an ad-hoc Codex
second opinion through the `codex_subagent` tool.

## Prerequisite: log in once

The bundle runs `codex app-server --stdio` with **your** Codex configuration and
authentication. The fork does not sign in or copy credentials, and it makes no
direct writes to `~/.codex`; `config.toml` stays byte-identical. Codex itself
may refresh its own auth tokens during a run.

1. Install the bundle (or the setup). The `@openai/codex` dependency and its
   platform package are installed by the profile's package manager.
2. Log in once with the resolved CLI:

   ```text
   <resolved codex executable> login
   ```

   `codex_subagent_status` prints the exact command. The login writes the usual
   `~/.codex/auth.json`, which the provider reuses as-is.

The fork verifies the resolved CLI with `codex --version` before every run. The
provider sends no `mcp_servers.*` app-server override: an MCP server configured
in `~/.codex` runs with its own approvals outside the Codex sandbox, and the
worktree-confinement guarantee covers only Codex-sandboxed operations.

## External review path

Workflow reviews still start one external `codex-subagent` activation per review; the visible tool
below no longer uses that provider. The provider parses a stable `- Review key:` line from the prompt
(`review:<change>:section:<key>` for a lane, `review:<change>:task:<id>` for a per-task unit, or
`review:<change>:whole:<phase>` for a whole-scope review) as the thread key; an optional
`agentOptions.reviewKey` overrides it only for hosts/tests and must match the prompt line when both
exist. The provider starts a persistent Codex thread on the first review of that key and persists
`{threadId, cwd, sandbox}` in `.dsh/delegation/codex-review-threads.json`; later reviews of the same
key call `thread/resume` with the run's cwd, sandbox, model/effort, and the same fixed sandbox policy
instead of rebuilding the context from scratch. A different key never resumes another key's thread; a
missing or mismatched entry starts a fresh persistent thread. The review result reports
`threadReuse: created | resumed` and the thread id. The thread state is local scratch under
`.dsh/delegation`; the user's Codex config is never read or written for it. Same-key runs are
serialized by the review engine, and a persistent Codex thread's rollout lives in Codex's own session
store.

The workflow runner forwards those two result fields as trusted attempt metadata, and the local review
record writes `threadId`/`threadReuse` only from them. When the activation exposes neither, the engine
may compare the checkout's durable entry and records `inferred` or omits both fields; it never claims
`resumed` without provider evidence. The unit's entry is merged into
`.dsh/workflows/review-threads.json` when the attempt settles, before the disposable snapshot is
discarded, and the checkout lease carries the unit's durable settlement sequence so an older leftover
cannot replace a newer thread. The committed portable approval keeps its fixed whitelist and carries
neither field, so it stays byte-identical.

## Discovery

Resolution order for every run and for the status tool:

1. `codexPath` from the `dsh-studio-codex-subagent` row config (absolute path,
   relative path, or command name).
2. The bundled `@openai/codex` platform binary
   (`vendor/<target-triple>/bin/codex`).
3. `codex` on `PATH` (Windows probes `PATHEXT`: `.exe`, `.cmd`, `.bat`, ...).

The status tool reports which source won. `PATH` is tried only when `codexPath`
is omitted and no bundled platform binary is discovered. A discovered but invalid
executable is terminal: the run fails with the path and command failure instead
of silently trying another source. If nothing resolves, the error names the
`codexPath` key, the bundled dependency, and `codex_subagent_status`.

After a dependency install or version bump, the bundled version and the
status-reported version change together; the acceptance is re-run against the
new pinned version.

## Login, status, and fixes

`codex_subagent_status` reports:

- whether a CLI was found, with its resolved path, `codex --version`, and source
  (`config`, `bundled`, or `PATH`);
- the installed bundled `@openai/codex` version;
- the exact login command and the Codex home (`~/.codex`, used as-is);
- a paste-ready row override for pinning a CLI.

The fork only reads the machine and the CLI; it makes no direct writes to the
profile or `~/.codex`, and `config.toml` stays byte-identical. Codex itself may
refresh its own auth tokens during a run. To pin a detected CLI:

```yaml
- id: dsh-studio-codex-subagent
  config:
    codexPath: <absolute path to a codex executable>
```

A patch row replaces the whole `config` object, so a `codexPath`-only override is
enough. A 401 from the app-server is reported as a non-completed run whose
diagnostic carries the same login command as the next action.

## Visible subagent tool

Rule-driven reviews still use the external `codex-subagent` provider and follow the workflows row's
`reviewDisplay`: under `parent` (the shipped default) they are cataloged (`delegation:<rule>`) and
the subagent service delivers their verdict; under the effective `quiet` display they use caller
delivery, add no list entry, and the workflows engine forwards one settlement notice per published
activation. The recorded DSH 0.2.2-rc.5 probe failed its drain case, so shipped setups stay on
parent delivery until a later host passes a new probe; rows recorded before a display change, and
historical review rows in older sessions, stay in the list and are never rewritten.

`codex_subagent` itself starts a **native local child** on the spawn provider and pins the plugin's
hidden internal `codex-cli` model route for it. The child is an ordinary local DSH Agent/Session,
so its subagent-list row is native: it is openable, shows running/completed/failed status and
active-turn duration, shows token usage when the Codex app-server reports usable counts, delivers
the native settlement notice, accepts Stop, and can be resumed cold. The tool returns the child name
immediately; the final answer arrives later as the settlement notice that starts a new turn. Use
`send_message` to steer the child while it runs or continue its conversation after it finishes;
Stop from its row aborts the active Codex turn and disposes the app-server.

The tool accepts `prompt` (required, the complete task), `description` (required, the row label),
`name` (optional child name), and `cwd` (optional initial working directory). Invoked without a
calling Agent, it fails with a clear error and starts no child. The transcript is
text: Codex's assistant messages, completed commands with their output and exit code, file changes
with their diffs, and reasoning when Codex reports it, ending with the selected final answer. The
adapter emits no tool-call chunks, so DSH never executes a Codex command as a DSH tool and no native
tool cards appear. DSH assembles the child's system prompt and tool schemas, but the adapter does
not forward them: Codex receives only the task text and keeps its own thread context.

The child always starts with a complete route. A row `model` is used; without one the tool passes
the documented sentinel `codex-default`, which the adapter maps to the user's Codex configuration by
omitting the model from `thread/start`/`thread/resume`. The row `reasoningEffort` is passed only when
configured, and the provider change clears the parent's DSH reasoning effort, so the child never
inherits it. The adapter accepts `low`, `medium`, `high`, `xhigh`, `max`, and `ultra`; a row effort
outside that set fails route resolution before Codex runs, while an invalid model id surfaces as a
failed child turn from Codex. The child's effective working directory (the `cwd` parameter resolved
through the child Session) is passed to `thread/start`/`thread/resume`; a missing or unusable
directory fails before a process starts. Codex does not appear in the root Session model picker or
`/model`: the adapter registers an empty public catalog and only the visible child uses the exact
internal route.

### Visible thread reuse

The adapter persists the child's Codex thread in `.dsh/delegation/codex-visible-threads.json` under
the child's effective working directory, keyed by the child Session id. The record holds the thread
id and the cwd/model/effort match values; it never contains prompt text, credentials, or tokens. A
follow-up resumes the thread when the Session id, cwd, model, and effort match. A missing, corrupt,
or mismatched record starts a fresh persistent thread and records it; a live resume or protocol
failure fails the turn instead of silently starting over, and the adapter never resumes another
child's thread. The store is local scratch: deleting it loses follow-up continuity, not the child
Session or its transcript; Codex's own rollout stays in Codex's session store. One DSH model request
maps to at most one Codex turn; the adapter disables automatic retries and never falls back to the
external provider.

### Permissions, usage, and sensitivity

Codex runs the visible child in the fixed **read-only** sandbox under its non-interactive approvals.
DSH approvals do not cover Codex commands, and DSH's sandbox does not extend inside Codex, so the
read-only Codex sandbox is the permission boundary. Write work stays on the external
`codex-subagent-write` provider in an isolated `create_worktree` checkout, never on the visible
child. Token usage appears only when the pinned app-server reports usable counts; the adapter never
estimates or invents totals, and native status and duration remain available when usage is absent.
The durable child transcript can contain command output, file content, or diffs Codex read, so it is
as sensitive as any native tool transcript; the adapter adds no credential and writes none to the
thread store or logs. Child `stderr` is drained and never forwarded, and failure diagnostics use
structured stage/category facts plus the login remedy, never raw CLI output.

## Providers and target options

One row registers two external provider instances with fixed names and permissions, plus the
hidden internal adapter described above:

| Provider               | Sandbox           | Used for                                                                                                              |
| ---------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| `codex-subagent`       | `read-only`       | The external workflow review executor; selectable through the first-party `subagent` tool for isolated read-only work |
| `codex-subagent-write` | `workspace-write` | No shipped workflow review definition uses it; selectable through the first-party `subagent` tool for isolated work   |

Both use Codex's non-interactive approval policy (`never`); the sandbox fixes the
permission boundary, so a read-only rule cannot silently escalate itself. The
visible `codex_subagent` child does not use either external provider: it pins the
internal `codex-cli` route in the same package and row, so one install, one login,
and one config cover both paths. The official `codex` provider may stay installed
in the same profile.

The external providers declare `agentOptions` support and accept a reviewer's `model` and
`reasoningEffort`; the row values also route the visible child:

```yaml
reviewers:
  codex:
    provider: codex-subagent
    model: gpt-6.2-astra
    reasoningEffort: xhigh
```

- `model` maps to Codex `thread/start` `model`. The row `model` is the default for both external
  instances and the visible child; a visible child without a row model uses `codex-default`.
- `reasoningEffort` maps to `thread/start` `config.model_reasoning_effort`. The row value also
  routes the visible child, and the child never inherits the parent's DSH effort.
- A reviewer value wins over the row defaults; a reviewer without values keeps the row default or
  the user's Codex `config.toml` route. The visible child uses only the row values.
- Any other `agentOptions` entry is rejected before a process starts with a
  `subagent-codex:` diagnostic naming the unsupported option.

The setup's workflows `reviewers.codex` entry uses `gpt-6.2-astra` at `xhigh` by default. Override it
in the workflows config (not the provider row) to change a review's model or effort; a reviewer that
sets neither falls back to the provider row's `model`/`reasoningEffort` or the user's Codex route.

For a review, invalid model or effort strings are passed to Codex and surface as a normal
non-completed run, which the workflows review executor records as an ERROR for that reviewer. For
the visible child, an out-of-set row effort fails route resolution before the process starts and an
invalid model id fails the child turn.

The write provider stays registered and selectable through the first-party `subagent` tool; no
shipped workflow review definition uses it. Give it an isolated `create_worktree` checkout and
review the returned diff and tests before applying them; the workflows engine merges nothing.

## Configuration

The row accepts:

| Field             | Default | Meaning                                                                         |
| ----------------- | ------- | ------------------------------------------------------------------------------- |
| `codexPath`       | unset   | CLI override; unset uses the bundled binary, then PATH                          |
| `model`           | unset   | default native Codex model for the external providers and the visible child     |
| `reasoningEffort` | unset   | default Codex reasoning effort for the external providers and the visible child |
| `env`             | `{}`    | explicit child environment entries layered over the scrub                       |
| `disposeGraceMs`  | `3000`  | grace between app-server termination tiers                                      |

Example:

```yaml
- id: dsh-studio-codex-subagent
  config:
    model: gpt-6.2-astra
    reasoningEffort: xhigh
```

Subscription, auth, sandbox defaults, MCP servers, and skills come from the
bundled CLI and the user's Codex home. The visible child uses `codex-default`
when `model` is unset. The same row registers the external providers, the
internal adapter, the status tool, and the visible tool; a profile patch replaces
the whole `config` object.

## App-server compatibility

The retained adapter was written against Codex app-server 0.153.4 and was
verified against the bundled `@openai/codex` 0.170.0, including a completed
authenticated turn on the owner's `~/.codex` login:

- `initialize`/`initialized` and `thread/start` (ephemeral thread, approval
  policy, sandbox, target model, target effort) succeeded;
- `turn/start` accepted the prompt over stdin;
- the `agentMessage` `final_answer` notification and `turn/completed` completed
  the run, returning the model's answer;
- the fixed `app-server --stdio` argument list contained no MCP override.

The hidden `codex-cli` adapter uses the same discovery, `--version` validation, fixed
`app-server --stdio` arguments, and `~/.codex` login, with one app-server per model request. It maps
the turn notifications to one text transcript plus optional usage and a terminal finish, and fails
the turn rather than retrying or falling back to the external provider.

The earlier not-signed-in behavior remains covered: a 401 becomes a
non-completed run with the login next action. If a future bundled Codex version
changes the protocol, patch the fork's adapter and re-run its tests and the live
acceptance. Do not fall back to another Codex version silently.

The live acceptance has two paths, neither part of `pnpm test` or CI:

- The manual adapter harness
  [`packages/plugin-codex-subagent/test/live-acceptance.manual.ts`](../packages/plugin-codex-subagent/test/live-acceptance.manual.ts),
  run with `pnpm exec vitest run --config scripts/manual/vitest.config.ts`. It drives the shipped
  external provider and status tool against the real bundled binary with the owner's login, plus a
  signed-out case on an isolated `CODEX_HOME`. It records the adapter-level turn, thread reuse, and
  authentication; abort and usage checks live in the package unit tests.
- The host acceptance [`scripts/manual/accept-codex-route.mjs`](../scripts/manual/accept-codex-route.mjs),
  run with `node scripts/manual/accept-codex-route.mjs`. It creates a throwaway `DSH_HOME`, installs
  the built `@dsh-studio/plugin-codex-subagent` package into a profile from the shipped `headless`
  template, installs the scripted parent adapter
  [`scripts/manual/fixtures/codex-route-provider`](../scripts/manual/fixtures/codex-route-provider),
  and runs `dsh --profile probe --json` from a temp workspace; the scripted call gives the child its
  own working directory, distinct from the parent's. The decisive assertions are the child Session's
  `assistant/message` source (`provider: "codex-cli"`, `model: "codex-default"`) with a completed
  `turn/end`, the retained answer in the parent's native `subagent-settled` notice, and the Codex
  thread rollout recording the child working directory `thread/start` received. The report also
  records the native catalog row, the descriptor route, the child request header, the
  `subagent/start`/`subagent/end` lifecycle (`local: true`, `stopReason: "completed"`, duration),
  token usage, and the Codex thread-store record. It needs the owner's Codex login and the installed
  DSH CLI (`DSH_CLI` overrides the discovery).

## Cost

Every external delegation starts one app-server and runs one turn on a fresh ephemeral
thread, or on the persisted review thread when a review key is reused. The visible child starts one
app-server per model request and runs one turn on its persisted thread, so each follow-up costs
another Codex request. Both paths cost a Codex request and tokens, and reviews
are slow by nature. Per-task reviews multiply the runs. The shipped workflow
reviewer selects `gpt-6.2-astra` at `xhigh`, so every default Codex review pays the
strong-model rate; override `codex` for routine reviews. The workflows `note`
action runs no model and is the cheap way to close a turn while a task is still in
progress.

## License and maintenance

The package vendors MIT-licensed `@deepseek-ai/dsh-subagent-codex` 0.2.1-rc.3
code (Copyright (c) 2026 DeepSeek). The complete MIT text is the package
`LICENSE`; `NOTICE` records the upstream version, the local changes (the
`codex-cli` adapter, the visible thread store, and the native visible child),
and the bundled `@openai/codex` 0.170.0 dependency (Apache-2.0, Copyright
OpenAI). The package [README](../packages/plugin-codex-subagent/README.md)
records the rebase procedure.

A DSH support-version change rebases the fork; a Codex version bump updates the
dependency, lockfile, status, NOTICE, docs, and the live acceptance together.
Only the fork package's vendored code changes, not the generic review engine. The
adapter shares CLI discovery and wire helpers with the external provider, so a
rebase re-applies both local paths together.

## Troubleshooting

| Symptom                                   | Next action                                                                                                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Codex CLI not found` / `codexPath` error | Reinstall dependencies for the bundled binary, set `codexPath`, or put `codex` on `PATH`; re-run `codex_subagent_status`.                                  |
| `--version` failed or printed no version  | Run that command in the Harness environment; fix or pin `codexPath`.                                                                                       |
| Turn fails with HTTP 401                  | Run the reported `<resolved codex> login`, then retry. The provider writes no credentials.                                                                 |
| Turn fails with unsupported target option | Use only `model` and `reasoningEffort`; other `agentOptions` entries are rejected before a run.                                                            |
| Visible child fails before a turn         | Check that the child Session working directory exists and that the row effort is `low`/`medium`/`high`/`xhigh`/`max`/`ultra`; run `codex_subagent_status`. |
| Visible child shows no token usage        | Codex reported no usable counts for that turn; native status and duration remain and no estimate is shown.                                                 |
| Follow-up starts a fresh Codex thread     | The stored thread record is missing or its cwd/model/effort changed; the child Session and transcript remain.                                              |
| Write work needed                         | Start a write-capable `subagent` on the external `codex-subagent-write` provider in a `create_worktree` checkout; the visible child is read-only.          |
