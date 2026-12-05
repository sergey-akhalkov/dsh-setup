# Codex subagent (bundled CLI)

`@dsh-studio/plugin-codex-subagent` gives the setup **one Codex path**: a native local DSH child on
the package's internal `codex-cli` model route, backed by a **pinned bundled Codex CLI** — the npm
dependency `@openai/codex` `0.170.0` and its platform binary. The repository commits no binary; the
profile's package install fetches it. `codexPath` and `PATH` remain overrides. The package is an
MIT-attributed fork of the official `@deepseek-ai/dsh-subagent-codex` provider with its app-server
protocol adapter, subprocess lifecycle, and cancellation code retained. It registers **no external
subagent provider and no write route**.

Two entry points start the same kind of child:

- the visible [`codex_subagent`](#visible-subagent-tool) tool, for an ad-hoc Codex second opinion;
- the shipped `codex` workflow reviewer, which starts native reviewer children for
  [workflow reviews](#shipped-workflow-reviews).

Use it when you want the [workflows](workflows.md#review-executor) review definitions to call Codex
for whole-spec, per-task, section, and integration reviews, or for an ad-hoc second opinion through
the visible tool.

## Prerequisite: log in once

The bundle runs `codex app-server --stdio` with **your** Codex configuration and
authentication. The package does not sign in or copy credentials, and it makes no
direct writes to `~/.codex`; `config.toml` stays byte-identical. Codex itself
may refresh its own auth tokens during a run.

1. Install the bundle (or the setup). The `@openai/codex` dependency and its
   platform package are installed by the profile's package manager.
2. Log in once with the resolved CLI:

   ```text
   <resolved codex executable> login
   ```

   `codex_subagent_status` prints the exact command. The login writes the usual
   `~/.codex/auth.json`, which the adapter reuses as-is.

The package verifies the resolved CLI with `codex --version` before every run. It sends no
`mcp_servers.*` app-server override: an MCP server configured in `~/.codex` runs with its own
approvals outside the Codex sandbox, and the worktree-confinement guarantee covers only
Codex-sandboxed operations.

## Shipped workflow reviews

The shipped setup routes `reviewers.codex` through the built-in `spawn` provider with the internal
route, so every shipped review step — `spec-review`, `task-review`, `integration-review`, and the
change-intake `spec-review` — runs a native local child of this package:

```yaml
reviewers:
  codex:
    provider: spawn
    agentOptions: { provider: codex-cli }
    model: gpt-6.2-astra
    reasoningEffort: xhigh
    fallback: flash
```

`spawn` is in-process, so the review child is cataloged and receives parent delivery; the native
settlement notice the parent sees is the verdict text the engine parses. The review runner merges the
reviewer's model and effort into the child's route and the adapter maps them to the Codex
`thread/start`. The `flash` fallback is a separate reviewer id (also `spawn`), so a fallback PASS
names its own reviewer identity.

The review panel and the Subagents list are two views of one unit: the panel is the engine's
due/live/verdict state, and the child row is the execution surface — it opens the transcript, shows
running/completed status, active-turn duration, and token usage when Codex reports it, accepts Stop,
and can be continued. A live review stopped from its child row settles by the engine's normal
cancellation rules.

### One durable reviewer child per review unit

A review unit is one stable key: `review:<change>:whole:<phase>` for a whole-scope review,
`review:<change>:task:<id>` for a per-task unit, or `review:<change>:section:<key>` for a lane unit.

- The unit's first round starts its reviewer child with parent delivery. The child is cataloged as
  `delegation:<rule>`, and the native settlement notice carries the answer only.
- A later round of the same unit continues that same child through the native continuation path: the
  row gains a turn, and its Codex thread resumes, so prior findings and context carry over instead of
  a fresh empty child.
- Different units keep their own children and may run in parallel; only rounds of one unit serialize
  on its child.
- The engine keeps the role entry in workspace scratch `.dsh/workflows/review-roles.json`: child
  id/name/cwd, owning root session, reviewer fingerprint (the effective provider, model, effort, and
  `agentOptions`), and the validated child-to-thread entry. It holds no prompt text and no
  credential.
- The snapshot checkout is disposable. The engine preserves the unit's
  `.dsh/delegation/codex-visible-threads.json` entry from the disposable checkout before cleanup and
  restores it into the next round's checkout, so the adapter resumes the same Codex thread after the
  snapshot is discarded.
- A changed reviewer fingerprint, another owning root session, or a missing or unusable entry starts
  a fresh child for that unit (recovering the matching catalog child or allocating an unused name);
  a live continuation failure fails the round instead of silently starting over.

Cold resume works the same way after a host restart: the role entry names the durable child, so a
resumed run continues that child and its thread when it is still usable.

### Profile overrides

A profile that still configures a reviewer with `provider: codex-subagent` or
`provider: codex-subagent-write` must change that entry to `provider: spawn` with
`agentOptions: { provider: codex-cli }`. Otherwise the review fails at run time with the target id,
the provider name, and the remedy — no external Codex provider is registered to catch it. A profile
that never overrode `reviewers.codex` needs no change.

A configuration patch replaces the whole `dsh-studio-workflows` config object. If a profile keeps any
other workflows override (queue, timeouts, display, ...), its patch must include the updated
`reviewers.codex` entry: deleting only that entry from a retained override leaves `codex`
unconfigured. Removing the entire workflows override restores the shipped default.

The package registers no subagent provider at all, so a profile that separately installs the stock
`@deepseek-ai/dsh-subagent-codex` provider is unaffected; nothing in this setup uses it.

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

The package only reads the machine and the CLI; it makes no direct writes to the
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

`codex_subagent` starts a **native local child** on the spawn provider and pins the plugin's hidden
internal `codex-cli` model route for it. The child is an ordinary local DSH Agent/Session, so its
subagent-list row is native: it is openable, shows running/completed/failed status and active-turn
duration, shows token usage when the Codex app-server reports usable counts, delivers the native
settlement notice, accepts Stop, and can be resumed cold. The tool returns the child name immediately;
the final answer arrives later as the settlement notice that starts a new turn. Use `send_message` to
steer the child while it runs or continue its conversation after it finishes; Stop from its row aborts
the active Codex turn and disposes the app-server.

The tool accepts `prompt` (required, the complete task), `description` (required, the row label),
`name` (optional child name), and `cwd` (optional initial working directory). Invoked without a
calling Agent, it fails with a clear error and starts no child.

The child transcript shows Codex's assistant messages, completed commands with their output and exit
code, file changes with their diffs, and reasoning when Codex reports it. The adapter projects that
readable transcript as a **reasoning block** and the selected final answer as the **text block**, so
the child row renders the transcript while the model result and the native settlement notice carry
the answer only. The adapter emits no tool-call chunks, so DSH never executes a Codex command as a
DSH tool and no native tool cards appear. DSH assembles the child's system prompt and tool schemas,
but the adapter does not forward them: Codex receives only the task text and keeps its own thread
context. A turn with no selected final answer fails instead of returning an empty answer.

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
maps to at most one Codex turn; the adapter disables automatic retries and has no fallback route.

### Permissions, usage, and sensitivity

Codex runs the child in the fixed **read-only** sandbox under its non-interactive approvals. DSH
approvals do not cover Codex commands, and DSH's sandbox does not extend inside Codex, so the
read-only Codex sandbox is the permission boundary for Codex-sandboxed operations. The integration
registers no write route or write provider, so no Codex-sandboxed operation edits files; the former
`codex-subagent-write` capability stays removed. A user-configured MCP server named in `~/.codex`
runs outside that sandbox with its own permissions and approvals, so a write-capable MCP server is
outside this read-only guarantee. Token usage appears only when the pinned app-server reports usable
counts; the adapter never estimates or invents totals, and native status and duration remain
available when usage is absent.
The durable child transcript can contain command output, file content, or diffs Codex read, so it is
as sensitive as any native tool transcript; the adapter adds no credential and writes none to the
thread store or logs. Child `stderr` is drained and never forwarded, and failure diagnostics use
structured stage/category facts plus the login remedy, never raw CLI output.

## Configuration

The row accepts:

| Field             | Default | Meaning                                                   |
| ----------------- | ------- | --------------------------------------------------------- |
| `codexPath`       | unset   | CLI override; unset uses the bundled binary, then PATH    |
| `model`           | unset   | default native Codex model for the visible child          |
| `reasoningEffort` | unset   | default Codex reasoning effort for the visible child      |
| `env`             | `{}`    | explicit child environment entries layered over the scrub |
| `disposeGraceMs`  | `3000`  | grace between app-server termination tiers                |

Example:

```yaml
- id: dsh-studio-codex-subagent
  config:
    model: gpt-6.2-astra
    reasoningEffort: xhigh
```

Subscription, auth, sandbox defaults, MCP servers, and skills come from the
bundled CLI and the user's Codex home. The visible child uses `codex-default`
when `model` is unset. The row registers the internal adapter, the status tool, and the visible
tool; a profile patch replaces the whole `config` object.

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

The internal `codex-cli` adapter uses the same discovery, `--version` validation, fixed
`app-server --stdio` arguments, and `~/.codex` login, with one app-server per model request. It maps
the turn notifications to one reasoning transcript (assistant text, commands, file changes, and
reasoning), the selected final answer as the text block, optional usage, and a terminal finish; it
fails the turn rather than retrying or falling back.

The earlier not-signed-in behavior remains covered: a 401 becomes a
non-completed run with the login next action. If a future bundled Codex version
changes the protocol, patch the fork's adapter and re-run its tests and the live
acceptance. Do not fall back to another Codex version silently.

The live acceptance has two paths, neither part of `pnpm test` or CI:

- The manual adapter harness
  [`packages/plugin-codex-subagent/test/live-acceptance.manual.ts`](../packages/plugin-codex-subagent/test/live-acceptance.manual.ts),
  run with `pnpm exec vitest run --config scripts/manual/vitest.config.ts packages/plugin-codex-subagent/test/live-acceptance.manual.ts`.
  It drives the internal `codex-cli` adapter and the status tool against the real bundled binary with
  the owner's login, plus a signed-out case on an isolated `CODEX_HOME`. It records the adapter-level
  turn and authentication; abort and usage checks live in the package unit tests. The unfiltered
  manual config also selects the workflow review harness, which starts paid review turns, so name the
  adapter file explicitly.
- The host acceptance [`scripts/manual/accept-codex-route.mjs`](../scripts/manual/accept-codex-route.mjs),
  run with `node scripts/manual/accept-codex-route.mjs`. It creates a throwaway `DSH_HOME`, installs
  the built `@dsh-studio/plugin-codex-subagent` package into a profile from the shipped `headless`
  template, installs the scripted parent adapter
  [`scripts/manual/fixtures/codex-route-provider`](../scripts/manual/fixtures/codex-route-provider),
  and runs `dsh --profile probe --json` from a temp workspace; the scripted call gives the visible
  child its own working directory, distinct from the parent's. The decisive assertions are the
  child Session's `assistant/message` source (`provider: "codex-cli"`, `model: "codex-default"`)
  with a completed `turn/end`, the retained answer in the parent's native `subagent-settled` notice,
  and the Codex thread rollout recording the child working directory `thread/start` received. The
  report also records the native catalog row, the descriptor route, the child request header, the
  `subagent/start`/`subagent/end` lifecycle (`local: true`, `stopReason: "completed"`, duration),
  token usage, and the Codex thread-store record. It needs the owner's Codex login and the installed
  DSH CLI (`DSH_CLI` overrides the discovery).

## Cost

Every visible child start runs one app-server and one Codex turn on its persisted thread; each
follow-up is another Codex request. A shipped review unit's first round starts its reviewer child and
runs one turn, and each later round continues that child and thread, so context carries but the round
still costs a Codex request. Reviews are slow by nature, and per-task reviews multiply the runs. The
shipped workflow reviewer selects `gpt-6.2-astra` at `xhigh`, so every default Codex review pays the
strong-model rate; override `codex` for routine reviews. The workflows `note` action runs no model
and is the cheap way to close a turn while a task is still in progress.

## License and maintenance

The package vendors MIT-licensed `@deepseek-ai/dsh-subagent-codex` 0.2.1-rc.3
code (Copyright (c) 2026 DeepSeek). The complete MIT text is the package
`LICENSE`; `NOTICE` records the upstream version, the local changes (the
`codex-cli` adapter, the visible thread store, the native visible child, and the
removal of the external provider instances), and the bundled `@openai/codex`
0.170.0 dependency (Apache-2.0, Copyright OpenAI). The package
[README](../packages/plugin-codex-subagent/README.md) records the rebase
procedure and re-applies the removal.

A DSH support-version change rebases the fork; a Codex version bump updates the
dependency, lockfile, status, NOTICE, docs, and the live acceptance together.
Only the fork package's vendored code changes, not the generic review engine. The
adapter shares CLI discovery and wire helpers with the retained upstream
app-server code, so a rebase re-applies the local adapter and the provider removal
together.

## Troubleshooting

| Symptom                                   | Next action                                                                                                                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Codex CLI not found` / `codexPath` error | Reinstall dependencies for the bundled binary, set `codexPath`, or put `codex` on `PATH`; re-run `codex_subagent_status`.                                               |
| `--version` failed or printed no version  | Run that command in the Harness environment; fix or pin `codexPath`.                                                                                                    |
| Turn fails with HTTP 401                  | Run the reported `<resolved codex> login`, then retry. The package writes no credentials.                                                                               |
| Review fails: provider is not registered  | The reviewer override names the removed `codex-subagent`/`codex-subagent-write`; set `provider: spawn` with `agentOptions.provider: codex-cli`, or remove the override. |
| Visible child fails before a turn         | Check that the child Session working directory exists and that the row effort is `low`/`medium`/`high`/`xhigh`/`max`/`ultra`; run `codex_subagent_status`.              |
| Visible child shows no token usage        | Codex reported no usable counts for that turn; native status and duration remain and no estimate is shown.                                                              |
| Follow-up starts a fresh Codex thread     | The stored thread record is missing or its cwd/model/effort changed; the child Session and transcript remain.                                                           |
| Review round starts a fresh child         | The role entry is missing or unusable, the reviewer fingerprint changed, or another root session owns the unit; the new child replaces the entry.                       |
