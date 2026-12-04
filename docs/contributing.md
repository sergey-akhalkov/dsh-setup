# Contributing to dsh-studio

This page carries the repository detail that [AGENTS.md](../AGENTS.md) summarizes. The fast path is
capped at 16,000 bytes by `scripts/lib/workspace.ts` and enforced by `pnpm validate:repo`;
`AGENTS.md` currently measures 15,987 bytes. Put new repository-wide detail here (or in an
existing page) rather than in `AGENTS.md`.

## Repository map: handwritten vs generated

| Path                                                        | Role                                                                                      | Hand-edit?                                              |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `packages/plugin-*/src/**`, `test/**`                       | Plugin Host/Client sources and unit tests                                                 | yes                                                     |
| `packages/plugin-*/package.json`                            | Plugin manifest (`dsh.bundle`, `dsh.client`, `engines.dsh`, exports, peers)               | yes                                                     |
| `packages/plugin-*/cordis.fragment.yml`                     | Row ids the plugin mounts (input to generation)                                           | yes                                                     |
| `packages/plugin-*/locale/en.json`, `icon.svg`              | Market title/description and card icon                                                    | yes                                                     |
| `packages/plugin-*/tsconfig.json`                           | Composite Host project (`src/host` -> `lib`)                                              | yes                                                     |
| `packages/plugin-*/cordis.patch.yml`                        | Generated bundle patch                                                                    | **no** (`pnpm gen`)                                     |
| `packages/plugin-*/lib/index.js`, `lib/index.d.ts`          | Generated Host runtime (tsc)                                                              | **no** (`pnpm build`)                                   |
| `packages/plugin-*/lib/client.js`                           | Generated Client bundle (esbuild + loader wrapper)                                        | **no** (`pnpm build`)                                   |
| `packages/plugin-codex-subagent/lib/**`                     | Vendored forked provider runtime (upstream MIT + local patch)                             | only via the fork README patch/rebase; not `pnpm build` |
| `packages/plugin-ponytail/assets/**`, `ponytail.lock.json`  | Vendored upstream prompt, license, and provenance lock                                    | **no** (`pnpm ponytail:update`)                         |
| `packages/plugin-openspec/assets/**`, `openspec.lock.json`  | Generated OpenSpec core skills, license, and provenance lock                              | **no** (`pnpm openspec:update`)                         |
| `packages/setup/defaults.yml`, `locale/en.json`, `icon.svg` | Owner defaults and setup card metadata                                                    | yes                                                     |
| `packages/setup/package.json`                               | Generated setup manifest (plugin deps, hoisted plugin runtime deps, `bundleDependencies`) | **no** (`pnpm gen`; version only via `release:prepare`) |
| `packages/setup/cordis.patch.yml`                           | Generated aggregated setup patch                                                          | **no** (`pnpm gen`)                                     |
| `packages/setup/node_modules/@dsh-studio/**`                | Generated vendored plugin copies; tracked despite `.gitignore`                            | **no** (`pnpm gen`)                                     |
| `scripts/**`                                                | Build, generation, market, validation, release helpers                                    | yes                                                     |
| `install.ps1`                                               | Standalone installer (duplicates `dsh.json` metadata on purpose)                          | yes, carefully                                          |
| `dsh.json`                                                  | Supported DSH versions, engines range, installer bundle lists, repository URL             | yes                                                     |
| `docs/**`, `README.md`                                      | User documentation                                                                        | yes                                                     |
| `openspec/**`                                               | Requirements: proposal, design, delta specs, tasks                                        | yes (see [openspec.md](openspec.md))                    |
| `market/**`                                                 | Generated Pages artifact (`index.json` + `icons/`); gitignored                            | **no** (CI release only)                                |
| `.tmp/`, `.dsh/`, `*.tsbuildinfo`, `coverage/`              | Local scratch/state                                                                       | not committed                                           |

Consequences of "generated files are committed": after changing sources you must run the generator
and/or build and commit the result; CI rejects a commit whose generated files differ from a fresh
rebuild (`git diff --exit-code` after `pnpm build`, plus `pnpm gen:check`).

## Commands reference

| Command                                       | Effect                                                                                                                                | Run after                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `pnpm gen`                                    | Rewrites per-plugin `cordis.patch.yml`, `packages/setup/{package.json,cordis.patch.yml}`, vendored tree; removes stale vendored files | fragment, plugin manifest/`files`, `defaults.yml`, or `dsh.json` engines change |
| `pnpm gen:check`                              | Byte-compares generated files and reports missing/changed/unexpected; exits 1 on drift                                                | before committing                                                               |
| `pnpm ponytail:update --version X.Y.Z`        | Refreshes the vendored Ponytail prompt and lock from a pinned upstream release                                                        | updating the vendored prompt                                                    |
| `pnpm openspec:update --version X.Y.Z`        | Regenerates the vendored OpenSpec core skills and lock from a pinned upstream release                                                 | updating the vendored skills                                                    |
| `pnpm build`                                  | `tsc -b` Host output + esbuild Client bundles                                                                                         | any `src/**` change                                                             |
| `pnpm build:watch`                            | Rebuild Host (tsc watch) and Client bundles on change                                                                                 | plugin development loop                                                         |
| `pnpm dev`                                    | Run the development host: a `dev` profile plus the build watcher and the Web host it owns (`--plugin <name>` links one package)       | plugin development loop                                                         |
| `pnpm typecheck`                              | `tsc -p tsconfig.check.json` (packages src+test, scripts, DOM/react libs)                                                             | any TS change                                                                   |
| `pnpm lint` / `pnpm lint:fix` / `pnpm format` | Biome check / autofix / format                                                                                                        | before commit                                                                   |
| `pnpm test`                                   | Vitest (all `packages/*/test/**` and `scripts/test/**`)                                                                               | a shared-code handoff, inside `pnpm check`                                      |
| `pnpm exec vitest run <file>`                 | One test file                                                                                                                         | focused work                                                                    |
| `pnpm exec vitest run <file> -t "<name>"`     | One test by name in one file                                                                                                          | focused work                                                                    |
| `pnpm check`                                  | The full local gate: `typecheck` -> `lint` -> `build` -> `test`                                                                       | a shared-code handoff or the release gate                                       |
| `pnpm test:runtime <file>`                    | Per-file Vitest runtime, slowest first, against the configured budget (the package script lands with this change)                     | a change touching a dominant suite                                              |
| `pnpm validate:repo`                          | Static manifests, fragments, defaults, installer metadata copy, machine-path/secret scan, `AGENTS.md` budget                          | before commit                                                                   |
| `pnpm validate:composition`                   | Installs `packages/setup` into a throwaway `ci` profile with the published DSH CLI and checks the composed `--dump-config`            | setup/plugin composition change                                                 |
| `pnpm validate:installer`                     | Runs `install.ps1` against a throwaway profile (Windows only; skipped elsewhere)                                                      | installer or composition change                                                 |
| `pnpm dogfood`                                | Runs `install.ps1` against a throwaway copy of the live `desktop` profile and proves the live profile is unchanged (Windows only)     | installer/composition change; before installing live on the owner machine       |
| `pnpm generate:market`                        | Builds the gitignored `market/` artifact from HEAD (or `--commit`/`--timestamp`); needs a git commit                                  | verifying release output                                                        |
| `pnpm release:prepare --version X.Y.Z`        | Sets one version in root, every plugin, setup, then runs `pnpm gen`                                                                   | starting a release                                                              |
| `pnpm reviews:check --change <name>`          | Audits one change's checked tasks against the committed `reviews/` PASS records                                                       | before archiving a change                                                       |
| `pnpm reviews:check --all`                    | Audits every archived change against the marker cutoff, the v0.12.0 exception, and the pre-cutoff baseline                            | before release; CI                                                              |
| `pnpm reviews:check --push`                   | Audits the archived changes the push adds (reads the pre-push refs from stdin)                                                        | automatically from the pre-push hook                                            |

Useful environment variables: `DSH_CLI` (CLI command to use instead of `pnpm dlx @deepseek-ai/dsh@<runtime>`),
`DSH_KEEP=1` (keep throwaway Harness homes), `DSH_VERSION` (`validate:installer` DSH version),
`DSH_HOME`/`DSH_PROFILE` (owner profile `pnpm dogfood` copies), `PWSH` (PowerShell executable for
`validate:installer` and `dogfood`), `MARKET_INDEX_URL` (`fetch-previous-index.ts`).

### Verification cadence and measured baseline

An intermediate commit and a plugin-only handoff run the narrow checks for the touched package or
module: `pnpm exec biome check <touched-files>` (add `--write` to fix only those files) and
`pnpm exec vitest run packages/plugin-<name>/test` (or `<file>`). `pnpm typecheck` is project-wide, so
it belongs to the full gate rather than the narrow check; `pnpm lint:fix` rewrites every file and is
not a narrow check. One full `pnpm check` is the shared-code and release gate (inside `pnpm validate`
and repeated by CI) and runs earlier only when a change touches shared code (`scripts/**`, root
configs, `packages/setup/**`) or a task explicitly requires it. A code or shipped-asset change after a
passing gate needs a fresh gate; a verdict-only round changes neither and runs nothing.

`.github/workflows/validate.yml` runs only on a push to `main`, a pull request, or manual dispatch, so
a lane branch without a pull request gets no run and its local checks are its authority: the narrow
checks for a plugin-only handoff and one full `pnpm check` for a shared-code handoff; the release gate
is the local full run, and a command the profile requires in the foreground wins over this cadence.

`pnpm test:runtime <file>` is the per-file Vitest runtime reporter: it prints seconds per file, slowest
first, and succeeds only when Vitest exited 0, every requested file was measured, and every file is
under the configured budget (the package script lands with this change). It is the narrow check for a
change touching `packages/plugin-worktrees/test/git.test.ts`,
`packages/plugin-workflows/test/host-wiring.test.ts`, or
`packages/plugin-goal-continuity/test/lane-gate.test.ts`.

Measured on one Windows session, not a promise on other hardware: one review run ~2 min; one fix
handoff p50 ~19 min (p90 1 h 23 min); the session that motivated the change saw `git.test.ts` at
979 s with `host-wiring.test.ts` and `lane-gate.test.ts` at 5-10 min each.

The reporter's paired pre-optimization baseline, measured twice with the same full-process clock:
`host-wiring.test.ts` 240.0/246.0 s, `git.test.ts` 75.5/74.1 s, `lane-gate.test.ts` 27.7/27.0 s. The
246-second maximum plus 25 % gives 308 s, rounded up to the 360-second default: 46 % headroom over
the slowest paired run, still below the 600-second tool timeout. The optimized revision measures
`host-wiring.test.ts` 227.8/224.3 s, `git.test.ts` 71.4/57.7 s, `lane-gate.test.ts` 14.6/16.8 s,
also inside the documented ±25 % tolerance. An earlier session recorded 310 s, 257 s, and 41 s;
those figures are historical observations, not the budget basis.

## Create a new plugin package (the main task)

Name it `packages/plugin-<name>`, package name `@dsh-studio/plugin-<name>`; start from the closest
existing package shape (`packages/plugin-rust` for a Host-only bundle) and rename it. A bundle that
only connects an external MCP server can skip the TypeScript project entirely: keep `package.json`,
`cordis.fragment.yml`, `locale/en.json`, and `icon.svg`, and skip `main`/`types`/`dsh.client`, `src/`,
`lib/`, `tsconfig.json`, and the Client test. That shape may add a Host module later for an on-demand
skill; see [plugins.md](plugins.md). Since the `lazy-only-mcp-servers` change, `packages/plugin-serena`
and `packages/plugin-nuphus-mcp` are the guidance-only variety: one enabled guidance row, no adapter
row, and the server configured by the setup's `dsh-studio-mcp-lazy` row; a bundle that owns its server
may still declare the adapter row alone or beside its own guidance row.

Checklist:

1. **Manifest** `packages/plugin-<name>/package.json`
   - `name`, `version` (equal to the repo version), `description`, `icon: "./icon.svg"`,
     `type: "module"`, `main: "lib/index.js"`, `types: "lib/index.d.ts"`.
   - `exports`: `"."` -> `{ "types": "./lib/index.d.ts", "default": "./lib/index.js" }`;
     `"./client": "./lib/client.js"` **only if a Client half exists** (validator requires it then);
     `"./cordis.patch.yml"`, `"./cordis.fragment.yml"`, `"./locale/*.json"`, `"./icon"`,
     `"./package.json"`.
   - `files`: must list `icon.svg`, `locale/*.json`, `lib/index.js`, `lib/index.d.ts`,
     `lib/client.js`, `cordis.patch.yml`, `cordis.fragment.yml`. This list is exactly what the setup
     bundle vendors; a declared file that does not exist fails generation. Additional exact asset
     paths (for example a vendored upstream prompt) are allowed and vendored the same way.
   - `engines.dsh` must be **byte-identical** to `dsh.json` -> `enginesDsh`
     (`>=0.2.2-rc.2 <0.3.0` today). `validate:repo` rejects any mismatch.
   - `peerDependencies` pin shared DSH packages (`@deepseek-ai/cordis: "~4.1.0"`); repeat the same
     versions in `devDependencies` for type checking. Add the DSH client packages you import as
     devDependencies pinned to `0.2.2-rc.2`. After adding or changing dependencies, run
     `pnpm install` and commit the updated `pnpm-lock.yaml`.
   - `dsh.bundle.patch: "./cordis.patch.yml"`.
   - `dsh.client` only for a Client half: `{ "platform": "web", "immediately": true, "inject": ["<client package that declares the slot>"], "external": ["<non-baseline imports>"] }`.
     `dsh.client.inject` orders packages; the Client module's own `inject` lists services (e.g.
     `['slots']`).
   - No `prepare`, `preinstall`, `install`, or `postinstall` scripts. Git installs cannot run them,
     and validation rejects them.
2. **Fragment** `cordis.fragment.yml`:

   ```yaml
   rows:
     - id: dsh-studio-<slug>
   ```

   Only `rows` at top level, only `id`/optional `name`/optional `config`/optional `disabled`
   per row. A row marked `disabled: true` is mounted but inactive; a profile patch enables it with
   `disabled: false`. `id` must match
   `^dsh-studio-[a-z0-9]+(?:-[a-z0-9]+)*$` and be globally unique. Omit `name` — the module specifier
   is derived from the owning package. A row may instead name the approved Harness adapter
   `@deepseek-ai/dsh-mcp-client`, on a configuration-only adapter or beside a code-bearing package's
   own row; generation rejects any other foreign name. The setup's Nuphus and Serena bundles mount
   only their guidance row; the adapter capability stays available for a bundle that owns its server.
3. **Host half** `src/host/index.ts`: export `name` (equal to the package name) and
   `apply(ctx: Context)`; no module-scope side effects. An inert `apply` is correct when all behavior
   is Client-side.
4. **Client half** (optional) `src/client/index.tsx`: export `inject` (services) and `apply(ctx)`;
   register into an existing slot, e.g.

   ```ts
   export const inject = ['slots']
   export function apply(ctx: Context): void {
     ctx.slots.inject('conversation.composer.dock', () =>
       ctx.slots.register({ name: 'conversation.composer.dock', id: 'dsh-studio-<slug>', order: 50 }, Component),
     )
   }
   ```

   Imports outside the browser module table must be declared in `dsh.client.external`. React,
   `react-dom`, `react-dom/client`, `react/jsx-runtime`, `react/jsx-dev-runtime` are baseline
   externals and are never bundled. Verify slot names/props against the running Harness (Client
   `Slots` provider via the inspector) and route visible text through the Client locale service.
5. **Metadata**: `locale/en.json` (`meta.title`, `meta.description` — the market card source; no
   other metadata is read) and `icon.svg` (`.svg` only for market publication).
6. **TypeScript project**: `tsconfig.json` extends `../../tsconfig.base.json` with
   `composite: true`, `declaration: true`, `rootDir: "src/host"`, `outDir: "lib"`,
   `include: ["src/host/**/*.ts"]`. Add `{ "path": "./packages/plugin-<name>" }` to root
   `tsconfig.json` `references`, or `pnpm build` emits nothing for the package. Client `.tsx` is
   type-checked only by `tsconfig.check.json` (`pnpm typecheck`), not by the package project.
7. **Tests** under `test/` (Vitest). At minimum cover the Client bundle: load `lib/client.js` with a
   fake `window.__ModuleLoader__` and a fake module table, assert `id === package name`, `inject`, and
   the registration(s) from `apply`.
8. **Regenerate and verify**:

   ```sh
   pnpm gen          # writes the plugin patch, setup patch/manifest, vendored copy
   pnpm build        # writes lib/index.js, lib/index.d.ts, lib/client.js
   pnpm check
   pnpm validate:repo
   ```

   Then commit sources **and** generated output (`cordis.patch.yml`, `lib/**`,
   `packages/setup/{package.json,cordis.patch.yml}`, `packages/setup/node_modules/**`). The vendored
   copies are tracked; `pnpm gen:check` flags stale or unexpected ones, so a removed plugin cannot
   leave dead files behind.
9. **Root README**: add or update this plugin's row in the plugin table in the root `README.md`
   (name, short role, and current behavior/actions/config) whenever the plugin is new or its behavior
   changes. Run `pnpm lint` afterward; a plugin change is not done until the README row is accurate.

The Client build emits `window.__ModuleLoader__.load({ id: <package name>, factory: (require) => ... })`
automatically; never hand-write or edit `lib/client.js`. Entry candidates in order:
`src/client/index.tsx`, `index.ts`, `index.jsx`, `index.js`.

Definition of done for a plugin change: `pnpm build` leaves `git diff` clean after committing,
`pnpm gen:check` passes, the scoped checks pass (`pnpm exec biome check` on the touched files and
`pnpm exec vitest run packages/plugin-<name>/test`), and `pnpm validate:repo` passes. A shared-code
handoff or the release runs the full `pnpm check`; a configured foreground command outranks either
cadence. Also: new behavior is covered by a test, `locale/en.json` describes the plugin for the market
card, and the root `README.md` plugin row reflects the plugin's current name, role, and behavior.

## Plugin development loop (link a workspace package)

```sh
pnpm dev                            # the whole setup, linked from packages/setup
pnpm dev --plugin plugin-openspec   # one workspace plugin, linked from its package
```

The command owns the `dev` profile, the build watcher, and the Web host; it prints the resolved Harness
CLI line and the page URL, reconciles a reused profile, and writes only its own `hmr` entry and
recomposition trigger. On Windows it also runs the installer's Hindsight-only phase before the host
starts, so local memory gets the same setup prompts as `install.ps1`; a healthy runtime is skipped and
a non-interactive run prints the command. Observed on DSH 0.2.2-rc.5 (live verification, documented in
[plugins.md](plugins.md)): a Client edit swaps the page through `/plugins/events` without a reload (0.23 s
plugin mode, 2.31 s setup mode), and a Host edit applies in place through a profile recomposition
(3.67 s, 5.90 s in setup mode) with the session alive. The restart path is only the fallback when the
trigger cannot be written.

**Applying a change to the live profile.** Check the profile's `dependencies."@dsh-studio/setup"` in
the Harness home (`profiles/<name>/package.json`). A `link:` spec means the app reads this checkout:
run `pnpm gen` for assets/manifests (or `pnpm build` for Host/Client code), then fully quit and
relaunch. A page reload or new chat is not enough: the Host registers the rules at startup, the
current session keeps its prompt, and new sessions get the change. A linked profile also exposes
uncommitted generated changes on restart. A `git+...`/version spec needs a commit/release and an
install from an external PowerShell with the app closed; restart alone does nothing. See
[install.md](install.md#apply-local-changes-from-a-linked-checkout).

**Never reload or restart the running Desktop app from an agent session**, including a page reload
(`Ctrl+R`) in its window: the app owns the Host and the current session, and a page reload killed the
Host and the turn (2026-10-27). The owner relaunches the app; a Client-only change in a linked
checkout is loaded by that relaunch. Verify afterwards from the new session.

Manual install of a released bundle (app fully quit):

```sh
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/setup"
```

Use either the full setup bundle or an individual plugin for the same plugin, never both (duplicate
row mounts).

Do not install the setup into the live `desktop` profile from a shell hosted by the running Harness
(an agent tool shell or the in-app terminal): the installer must close and restart the app for a
desktop-profile write, which kills the shell's process tree and aborts the turn. A Harness-home reset
while the app runs is worse: it can remove the running session's own file, which surfaces as
`This turn failed ENOENT`. Use `pnpm dogfood` to verify this checkout against a copy of that profile;
a real install is a command the owner runs from an external PowerShell window. `install.ps1` refuses
the hosted-shell desktop case itself, so a stray attempt fails before changing anything.

## Change owner defaults

Edit `packages/setup/defaults.yml`: an entry carries `id` plus `config` and/or `disabled`, and its id
may target a shipped row or a row the setup inserts (a `dsh-studio-*` id must name an inserted row;
ids must be unique). A configuration patch **replaces the whole `config` object**, never merges, so
restate the complete configuration; a setup-row `disabled` is folded into that row's insert entry
because the Loader ignores a same-layer disable override. Then `pnpm gen`, commit the regenerated
`packages/setup/cordis.patch.yml`, and run `pnpm validate:repo` (and `pnpm validate:composition` when
possible). The profile's own `cordis.patch.yml` always outranks these defaults; machine-local values
(credentials, proxy, personal model list) belong there, never in this repo.

## Dependency inventory

`packages/plugin-dependencies/dependencies.yml` is the one machine-readable inventory of the setup's
third-party pins and documented prerequisites. `pnpm gen` embeds its parsed value into
`packages/plugin-dependencies/src/host/inventory.generated.ts`; both files are committed.
`pnpm validate:repo` derives the required upstream set from the owning documents and fails when a
derived upstream has no row or a row disagrees with its owner. The inventory itself is not a source
of truth: the lockfile, manifest, installer, NOTICE, or document named as each row's owner is.

A row has one of five shapes, and only that shape's comparison is asked for:

- `release`: newest published release inside the declared range (or the pinned major series when no
  range is declared); the shipped copy's concrete version is the baseline for a range-only manifest
  pin such as `@deepseek-ai/schemastery`.
- `commit`: the newest release tag's commit, compared by GitHub ancestry. A strict descendant is an
  update; a divergence is a decision; a pin that is the descendant is current.
- `fork`: the newest published upstream package version versus the fork version in its NOTICE.
- `range`: the running runtime against the declared window; this row is never selected for a plan.
- `presence`: the declared installation locations for a command with no pin.

Refresh each shape with its row's action, then set the row's `pinned` value in
`packages/plugin-dependencies/dependencies.yml` to the same target before regenerating:

- `release`: a `script` when the repository has an update script (`pnpm openspec:update --version
  <target>`, `pnpm ponytail:update --version <target>`, `pnpm answer-page:update --version
  <target>`), an `edit` when the pin lives in a manifest, NOTICE, defaults file, or installer, and
  `machine` only for a global install. `<target>` is the release the check reported. A vendored
  OpenSpec release also moves the `openspec-cli` row, its `prerequisiteCoverage` command, and the
  documented install command in `docs/install.md`; moving only the CLI row must move the vendored
  assets and lock too. A Codex CLI release names the `codex-fork` row's bundled `@openai/codex`
  version and NOTICE. The installer-owned Hindsight row moves `$ToolVersion` and `$ApiVersion` in
  `install.ps1` together.
- `commit`: edit both owners of the pin, `dsh.json` -> `installBundles.git` and the `$GitBundles`
  entry in `install.ps1`, to the target commit.
- `fork`: follow the fork README's rebase procedure, then update its NOTICE and the bundled
  dependency version together.
- `range`: there is no pin to move. Put the running runtime inside the declared window and recheck;
  the row turns current with the bundle unchanged.
- `presence`: install the command at one of the row's declared locations and recheck.

Follow-ups that make the change effective belong on the same row. Do not add a row for a build-only
devDependency or for a host shell requirement; name both classes in the inventory's `exclusions`
with the reason, and keep Windows PowerShell 5.1+ named as the host requirement. A package keeps its
production row whenever any shipped package depends on it, even if the root also lists it in
`devDependencies`. A row's registry matches its install identity: npm for production dependencies and
`@` pins, PyPI for `==` pins and the installer's `uv tool install`. A prerequisite command is matched
as complete tokens, so it must appear as the documented command rather than inside a longer token.

Ranges are normalized, not interpreted by a full semver library. The accepted forms are a two-bound
comparator range (`>=a <b`), `~x.y.z`, and `^x.y.z`. A bound inside the comparator range may omit
parts: `>=24.18 <25` normalizes to `>=24.18.0 <25.0.0`. A standalone partial bound (`<25` or
`>=24.18`) is not a range and is refused. `~x.y.z` normalizes to `>=x.y.z <x.y+1.0`, and a caret
range's ceiling comes from the leftmost nonzero component (`^3.18.5` -> `>=3.18.5 <4.0.0`,
`^0.2.2` -> `>=0.2.2 <0.3.0`, `^0.0.3` -> `>=0.0.3 <0.0.4`). Any other syntax fails validation
rather than being evaluated; the local evaluator keeps node-semver's prerelease gate, and only the
engine row declares the include mode. A partial or tilde/caret upper bound also excludes prereleases
of its own filled version, like node-semver. A row that needs an OR-range or an exclusion is the
trigger to adopt `semver` and record it as a row here.

Prerequisite coverage is inventory-owned: every documented prerequisite the setup relies on has a
coverage entry naming a row, the document that teaches its command, and the exact command text. Add a
coverage entry and a row when documenting a new prerequisite, and remove both together. Validation
proves the row exists and the document still contains the command; it cannot detect a brand-new
prerequisite written only into a document, so review the coverage list when the documents change.

After a pin change, add or adjust the row, update the owning document, run `pnpm gen`, then `pnpm
build`, then `pnpm gen` again (generation vendors the built `lib/`, so the vendored copy must be
rebuilt first), then `pnpm gen:check` and `pnpm validate:repo`. Commit the generated files and
release the version that carries the pin. A bundled row becomes current only after that release is
installed; a range row is evaluated from the running runtime and needs no release.

## Review approval and the archive gate

A checked task is approved only by a committed `openspec/changes/<change>/reviews/<taskId>.json`
task-review PASS whose rule, change, and task id match. The engine computes this coverage from the
change, independent of which session ticked what: `ERROR`, `FINDINGS`, a missing or malformed record,
and an unparseable checked line are unapproved; unchecked tasks are reported only. A session whose
tick makes the task list fully checked must obtain a PASS for every checked task. The `workflows`
status summary reports `task-review PASS x/y, ERROR z, missing n; archive-ready: yes|no` and names
each missing task with its exact review call.

This repository opts in with `openspec/review-approval.json` (`archiveGate: true`, `taskRule:
task-review`, the `v0.12.0` cutoff, and the grandfathered changes). With the marker, the workflows
pre-execute archive gate refuses `openspec archive` and `mv`/`Move-Item`/`git mv` from
`openspec/changes/<change>` into `changes/archive/` before the command runs, lists every missing
task and the exact `workflows` review calls, and leaves the change active. It fails closed on an
unreadable `tasks.md`/record or an invalid marker rule and applies to subagents too. Without the
marker, or with `archiveGate: false`, nothing changes. The marker pins the reviewer identity: new
records name `target.provider: "spawn"` (the shipped Codex reviewer's provider, running the internal
`codex-cli` route), and the accepted list keeps the historical `codex-subagent` name so PASS records
committed before the single-path change stay valid; no history is rewritten.

Before archiving run `pnpm reviews:check --change <name>`; before a release run
`pnpm reviews:check --all` (it reports the v0.12.0 exception and the pre-cutoff baseline). A local
`.dsh` record alone cannot become an approval: no command copies it, so start the native task review,
which writes the committed record directly.

The checked-in `.githooks/pre-push` hook runs `pnpm reviews:check --push` and refuses a push whose
archived changes lack an approval; install it once per clone with `pnpm hooks:install` (it sets
`core.hooksPath .githooks`, a local git config action). The hook fails closed when it cannot
determine the pushed range or find `pnpm`, naming `pnpm reviews:check --all` as the manual fallback.
Both CI workflows run `pnpm reviews:check --all` on `windows-latest` with full git history and tags,
so a `--no-verify` push is still caught before merge. See
[review-approval.md](review-approval.md) for the rule, the evidence, and the known limits.

## Memory export and restore operations

The durable export lives in `packages/plugin-hindsight` (`src/host/export-*.ts`) and runs behind
the row; it has no model-facing surface. Its defaults are the `export` block in the plugin's
`cordis.fragment.yml` and the matching `dsh-studio-hindsight` entry in `packages/setup/defaults.yml`:
edit both, run `pnpm gen`, commit the regenerated patches/manifests, then `pnpm validate:repo`.
Validation rejects `export.dir` and `export.remote` in tracked YAML (`validateExportConfig`), because
the target directory and the private remote are machine-local inputs
(`~/.dsh/hindsight-export.json`). `export.remote` is read only from that file; `export.dir` may also
come from a machine-local profile patch, and the file's `dir` wins when both are set.

The installer's Hindsight phase asks for the same directory and remote, verifies the DeepSeek key
and push access before changing anything, and writes the ACL-restricted file. Use
`-ExportDir`/`-ExportRemote` for scripted runs (`-ExportRemote -` keeps the export local); the
installer's `-SelfTest` covers the URL, config-merge, directory, and push fixtures without a daemon
or a real remote. The root `setup-hindsight.ps1` is a thin forwarder to
`install.ps1 -HindsightOnly`; it accepts the same Hindsight options.

Verify without a live daemon or a real private repository:

```sh
pwsh -NoProfile -File install.ps1 -SelfTest
pnpm exec vitest run packages/plugin-hindsight/test/export-end-to-end.test.ts
pnpm exec vitest run packages/plugin-hindsight/test/export-scheduler.test.ts
pnpm exec vitest run scripts/test/restore-hindsight.test.ts
```

The first command exercises the setup prompts' pure validation and the throwaway-repository push
probe; the next two drive the real snapshot writer, Git repository, and push path against a fake Hindsight
HTTP server (commit/push counted through a real `pre-push` hook); the last runs
`restore-hindsight.ps1` as a real PowerShell process against fixture trees, a fake API, a bare
remote, and a stubbed `hindsight-admin`. A change to the archive layout or the export metadata is
incomplete until those pass and `docs/hindsight.md` describes the new layout.

The owner acceptance (retain a marker, export, wipe a throwaway database, restore, recall) needs the
real runtime and a throwaway database; it is recorded in the change and cannot run on a machine
without `hindsight-embed` and a DeepSeek key. Never point the acceptance at the live profile or the
live `pg0` instance.

## Change DSH support

Update all of these together:

1. `dsh.json`: `runtime`, `enginesDsh`, `installBundles` if the shipped set changed.
2. `install.ps1`: `$DshEngineRange`, `$ShippedBundles`, and `$RegistryBundles`.
   `pnpm validate:repo` fails while they differ from `dsh.json`.
3. `engines.dsh` in **every** plugin manifest (and the generated setup manifest via `pnpm gen`).
4. Client devDependencies pinned to the new DSH client packages; refresh `pnpm-lock.yaml`.
5. Run `pnpm gen`, `pnpm check`, and the full validation; release a new set version.
   Never patch or reuse an already-published tag.

The CI matrix follows `dsh.json` -> `enginesDsh` at run time: `scripts/ci-versions.ts` resolves the
range floor, the runtime, and the newest published DSH version satisfying the range. A DSH update
inside the range needs no workflow edit. A release that drops a shipped optional bundle while some
version in the range still provides it needs no `dsh.json`/`install.ps1` list edit either: the
installer keeps the union and warns when the installed DSH no longer provides one, while
`pnpm validate:installer` queries the registry for each shipped bundle at `DSH_VERSION` (a 404 means
"not shipped"; any other lookup failure stops the check). A bundle that no version inside the range
provides is removed from both lists and from the documented bundle list. Adding a new shipped bundle
still updates both lists. The **installer gate is the `enginesDsh` range**, not an exact-version
list.

## Release

One version identifies the whole set; the tag must be exactly `v<version>`.

```sh
pnpm release:prepare --version X.Y.Z
pnpm build
pnpm validate
git diff --exit-code
pnpm gen:check
# commit version bump + regenerated setup manifest/vendored copies
git tag vX.Y.Z
git push origin main vX.Y.Z
```

Re-check `install.ps1` before tagging. It resolves the setup version from the market index or the
newest `v*` tag at run time, so a normal release needs no version edit there; do not add a setup
version constant. Include it in the release commit only when `dsh.json` changes (the
`$DshEngineRange`, `$ShippedBundles`, `$RegistryBundles` values), when the installer behavior or
options change, or when a new shipped/registry bundle enters the selection. `pnpm validate` already
runs `validate:installer`; after the workflow is green, verify the live index (direct 200, every plugin
at the new version, pinned to the tag commit) and install that version from the live index into a
throwaway profile, fresh and over the previous release. For `v2.0.0` the previous release is a legacy
profile that the installer refuses by design: verify a fresh install plus the documented legacy
refusal and migration there, and resume the over-the-previous-release check for later same-scope
releases.

The release workflow validates the full matrix on `windows-latest`, then (only if validation passes)
checks the tag, builds, fetches the previously published index with
`node scripts/fetch-previous-index.ts .tmp/previous-index.json`, runs
`node scripts/generate-market.ts --previous .tmp/previous-index.json`, uploads `market/`, and deploys
Pages **last**. Older versions are preserved by merging the previous published document; a missing
document means first release, while an unreadable/invalid one fails publication. The market URL is
`https://sergey-akhalkov.github.io/dsh-studio/index.json`; it must answer a direct HTTP 200 without
redirects.

Do not hand-edit anything under `market/`: it is a gitignored artifact generated in CI. A local
`market/index.json` may be stale (older generator output); regenerate rather than trust it.

## Tests

Vitest includes `packages/*/test/**/*.test.ts` and `scripts/test/**/*.test.ts`; environment `node`;
CI additionally writes JUnit to `.tmp/junit.xml`.

```sh
pnpm test                                            # all
pnpm exec vitest run scripts/test/market.test.ts      # one file
pnpm exec vitest run scripts/test/market.test.ts -t "keeps previously listed versions"  # one test in one file
pnpm test:watch                                      # watch
```

`scripts/test/` covers generation, fragment/manifest validation, market mapping/merging, the
repository scans, and the workspace instruction-file budget. Tests that load built `lib/**` output
need `pnpm build` first (or `pnpm check`, which builds before testing). Tests that need machine-path
fixtures compose them at runtime so `validate:repo` does not flag the test file.

## CI gate (what blocks a merge)

`.github/workflows/validate.yml` (pull requests, pushes to `main`, manual) runs on `windows-latest`
with Node 24, pnpm 11.28.5, and one matrix entry per version the `versions` job resolves from
`dsh.json` -> `enginesDsh` at run time (range floor, runtime, newest published matching version;
installs the published DSH CLI once outside the repo and exports `DSH_CLI`). The pnpm version is
pinned (not just ranged) because pnpm 11.9.0 can leave an install process alive after printing
`Done in ...` ([pnpm#13617](https://github.com/pnpm/pnpm/issues/13617)), which hung the installer
exercise on CI; 11.28.5 is also the version DSH `0.2.1-rc.3` bundles. Steps, in order:

```sh
pnpm install --frozen-lockfile
pnpm build
git diff --exit-code
pnpm gen:check
pnpm typecheck
pnpm lint
pnpm test
pnpm validate:repo
pnpm validate:composition
pnpm validate:installer
```

Any failing step fails the job (the merge gate when branch protection requires this check).
`release.yml` reruns the same gate on `v*` tags before publishing; its `publish` job does not repeat
the checks, so the gate must stay green. Locally, reproduce the sequence above (the last two need
network; the installer exercise needs Windows with PowerShell 7 as `pwsh`, or set `PWSH`).

Those triggers are complete: a lane branch without a pull request gets no CI run, so its local
handoff gate is the authority. The local cadence is one narrow check per intermediate commit and a
plugin-only handoff; a shared-code handoff or the release gate runs one full `pnpm check` on the
revision it covers: see [Verification cadence](#verification-cadence-and-measured-baseline).

## Hard rules and gotchas

- **Protect the Harness home.** An agent command must never delete, move, or wholesale reset
  `~/.dsh`, `~/.pg0`, `~/.hindsight`, or the desktop profile, and must not run recursive deletes,
  `git clean -fdx`, or `robocopy /MIR` outside the workspace. A clean-state test sets a throwaway
  `DSH_HOME` (the `pnpm dogfood` path). Any destructive operation against live data requires
  explicit owner confirmation plus a completed backup first; rename instead of deleting. On
  2026-10-29 and again on 2026-11-25 a careless recursive delete destroyed every session (the second
  with no recoverable snapshot); `docs/hindsight.md` owns the export and restore procedure and
  [docs/session-safety.md](session-safety.md) owns the delete, backup, and recovery protocol.
- **Live acceptance runs locally, not through the owner.** An agent runs review/acceptance scenarios
  itself in a throwaway profile: copy the owner profile with the `pnpm dogfood` path, install the
  built bundles into that `DSH_HOME`, create a fake OpenSpec change in a temp workspace, and drive
  the scenarios (native task review with record plus committed approval, whole-spec review, a
  refused close with a missing record, a lane steer) through the composed runtime or the throwaway
  web host. Verify the records, approvals, and the Workflows route's data; use the Nuphus MCP browser
  (load the `nuphus-discipline` skill first) for the visual Workflows-view check, never the live
  desktop profile. Never install into or reload
  the live desktop profile for this, and always delete the temp home after the run.
- **Never hand-edit generated files** (`packages/*/cordis.patch.yml`, `packages/*/lib/**`,
  `packages/setup/package.json`, `packages/setup/cordis.patch.yml`,
  `packages/setup/node_modules/**`). Run `pnpm gen` and/or `pnpm build`, then commit the result.
  `pnpm check` alone does not run `gen:check`; use `pnpm validate` or run `gen:check` explicitly.
  The one vendored exception is `packages/plugin-codex-subagent/lib/**`: it is the upstream MIT
  provider plus the documented local patch. Change it only through the fork README patch/rebase
  procedure, not with `pnpm gen`/`pnpm build`.
- **Vendored Ponytail assets are generated** (`packages/plugin-ponytail/assets/**`,
  `ponytail.lock.json`). Refresh them with `pnpm ponytail:update` and never by hand; the offline
  provenance test pins their sizes and SHA-256, and Biome ignores them so hashes stay stable.
- **Vendored OpenSpec assets are generated** (`packages/plugin-openspec/assets/**`,
  `openspec.lock.json`). Refresh them with `pnpm openspec:update --version X.Y.Z` and never by hand;
  the offline provenance test pins their sizes and SHA-256.
- **`packages/setup` is deliberately outside the pnpm workspace** (`pnpm-workspace.yaml` lists only
  `packages/plugin-*`). Do not add it and do not run installs inside it: pnpm would prune the tracked
  vendored `node_modules` tree. `.gitignore` deliberately re-includes
  `packages/setup/node_modules/**`.
- **No install-time scripts** in any published manifest. Prebuilt `lib/` exists so git installs and
  the market need no build approval.
- **`engines.dsh` must equal `dsh.json` -> `enginesDsh` exactly** (not merely cover it); that rule is
  enforced by `validate:repo` for every plugin.
- **Row ids are global** and match `^dsh-studio-...$`; a `defaults.yml` id may name a setup row only if
  that row exists, and ids must be unique. Plugin fragments cannot mount another package's code,
  except the approved `@deepseek-ai/dsh-mcp-client` adapter row, which a code-bearing package may
  declare beside its own. The setup ships no static adapter row: its Nuphus and Serena bundles mount
  one guidance row each and both servers come from `dsh-studio-mcp-lazy`.
- **A configuration patch replaces the entire `config` object.** Every configuration default must
  restate the full config for its row; a disable default carries no config, and a setup-row disable
  is folded into the row's insert entry.
- **The setup bundle stays pure**: it does not select shipped bundles or duplicate shipped rows.
  `install.ps1` performs the selection (setup bundle last, so its defaults outrank shipped layers) and
  never edits the profile's `cordis.patch.yml` (verified by SHA-256).
- **Never add absolute machine paths, credentials, sessions, or private keys to tracked files.**
  `validate:repo` scans `.ts/.tsx/.js/.mjs/.cjs/.json/.yml/.yaml/.md/.svg/.toml/.ps1` — including this
  page and `AGENTS.md` — and rejects Windows drive paths, UNC paths, POSIX home paths, credential
  filenames, and private-key markers. It skips `.git`, `node_modules`, `.tmp`, `.dsh`, `market`,
  `coverage`, and `openspec/` (deliberately, so specs are not scanned), but scans the vendored
  `packages/setup/node_modules`.
- **LF everywhere.** `.gitattributes` forces `eol=lf` because `gen:check` compares bytes; a CRLF
  checkout makes a clean tree fail. `.editorconfig`: UTF-8, LF, 2 spaces.
- **Markdown is checked and formatted by Biome** (the config does not exclude `*.md`), so docs and
  `AGENTS.md` fail `pnpm lint` when unformatted. Run `pnpm exec biome check --write <touched-files>` after editing them; tables get
  padded.
- **NodeNext + strict TypeScript.** `verbatimModuleSyntax`, `noUnusedLocals/Parameters`,
  `noUncheckedIndexedAccess`. Scripts import with `.ts` extensions; emitted packages do not get
  `allowImportingTsExtensions`.
- **Keep `dsh.json` and `install.ps1` in sync** (the `$DshEngineRange` literal and both bundle
  lists). `install.ps1` is standalone by design and duplicates this metadata; `validate:repo`
  compares them.
- **`install.ps1` also runs through `Invoke-Expression`.** The documented one-line command is
  `irm <install.ps1-url> | iex`; an `exit` statement there terminates the user's PowerShell process,
  so the script ends normally on success and throws on failure. `validate:repo` rejects a bare
  `exit` in it.
- **`pnpm validate` is not the full release check.** It does not catch stale committed build output;
  run `pnpm build && git diff --exit-code` and `pnpm gen:check` before committing.
- **`market/` is generated and gitignored**; never commit it and never point `--output` at a checked-in
  directory (the generator wipes its output). The market artifact must be exactly `index.json` +
  `icons/` with `.svg` files only.
- **Desktop profile is Electron-owned**: the CLI cannot boot or dump it. CI and the installer exercise
  use throwaway `ci` profiles from the `web` template; the installer's Desktop steps require the app
  to be closed (it restarts it in `finally`). **Never run a desktop-profile install from a shell the
  running app hosts** — it would kill the session and can leave the machine looking reset; use
  `pnpm dogfood` (copy of the profile) instead. `install.ps1` refuses that combination.
- **Do not combine** the setup bundle with an individual plugin bundle for the same plugin.
- On Windows the DSH CLI is usually a `.cmd` shim; the validation scripts spawn through a shell and
  expect `DSH_CLI` to be a command line (quote paths with spaces). Package-manager prompts fail fast
  because child stdin is not interactive.

## Capture out-of-scope bugs and ideas

A defect or improvement idea in this setup that surfaces while the task is something else is filed as
a GitHub issue in this repository at that moment, not carried in the session. `AGENTS.md` carries the
trigger; this section carries the procedure. `gh` resolves the repository from the checkout, so no
`-R` is needed and a later rename needs no edit here.

File an issue when you hit a defect in a plugin, row, workflow definition, installer, spec, or doc
page; when you invent a workaround to finish the task; when you see an improvement that would have
prevented that workaround; or when the owner says "later" or "remember this". Do not file what is
being fixed now, an issue that already exists, a change that already exists under
`openspec/changes/`, or a defect in DeepSeek Harness itself, which belongs upstream and is named in
the reply instead.

1. Search first: `gh issue list --state open --search "<3-5 words from the symptom>"`. An existing
   issue means a reply line with its number, not a duplicate.
2. Write the body to `.tmp/issue-body.md` (create `.tmp/` when it is missing), then create the issue:

   ```sh
   gh issue create --label bug --title "<one-line symptom>" --body-file .tmp/issue-body.md
   ```

   Use `enhancement` for a missing capability; no other label is needed.
3. Continue the task and name the issue URL once in the reply.

The body holds only what a stranger needs, because the repository is public:

```md
## What happened

<the symptom and where: plugin, row, command, or doc page>

## Expected

<what should have happened instead>

## Evidence

<the failing command and its error, or file:line relative to the repository root>

## Environment

- DSH <version>, profile <name>, setup <version>
- Windows <build> or <OS>

## Found while

<one line: the task that was running>
```

Never include an absolute drive path, a home directory, a credential, a session transcript, a session
id, or a screenshot of private content; a path relative to the repository root is enough. Filing the
issue is the standing grant recorded in `AGENTS.md`; publishing secrets is not. When `gh` is missing
or unauthenticated, say so once and continue the task.

## Troubleshooting

| Symptom                                                        | Cause / fix                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gen:check` reports `missing`/`changed`/`unexpected`           | Run `pnpm gen` and commit the regenerated files; `unexpected` means a stale vendored file or a plugin removed without regenerating                                                                                                                                                                                                                                                                                                 |
| `git diff --exit-code` after `pnpm build` shows changes        | Committed `lib/**`/`lib/client.js` is stale; build and commit it                                                                                                                                                                                                                                                                                                                                                                   |
| A new plugin emits nothing                                     | Add it to root `tsconfig.json` `references`; confirm it has `dsh.bundle` and a `cordis.fragment.yml`                                                                                                                                                                                                                                                                                                                               |
| A rule/plugin change is not visible after restart              | Check the profile's `dependencies."@dsh-studio/setup"`. `link:` reads this checkout: run `pnpm gen`/`pnpm build`, then fully quit and relaunch; a page reload/new chat does not rebuild the Host prompt, and the current session keeps its old prompt. A `git+...`/version spec needs a reinstall or release. See [install.md](install.md#apply-local-changes-from-a-linked-checkout).                                             |
| `validate:repo`: machine path or secret                        | Remove the absolute path/credential from the tracked file; tests build such fixtures at runtime                                                                                                                                                                                                                                                                                                                                    |
| `validate:repo`: `AGENTS.md` over the 16,000-byte budget       | Move detail into this page or another `docs/` page and link it from `AGENTS.md`; the message names the measured size                                                                                                                                                                                                                                                                                                               |
| `validate:composition` fails on network/DSH CLI                | It defaults to `pnpm dlx @deepseek-ai/dsh@<dsh.json.runtime>`; set `DSH_CLI` to an installed CLI                                                                                                                                                                                                                                                                                                                                   |
| `validate:installer` skipped                                   | It runs only on Windows; use CI or a Windows machine                                                                                                                                                                                                                                                                                                                                                                               |
| Clean tree suddenly fails `gen:check`                          | Line endings: ensure LF (`.gitattributes`/`core.autocrlf`), regenerate if needed                                                                                                                                                                                                                                                                                                                                                   |
| Installer reports unsupported DSH                              | The gate is the `enginesDsh` range; widen it in `dsh.json` + `install.ps1` together and release                                                                                                                                                                                                                                                                                                                                    |
| Dogfood fails with `This turn failed ENOENT` on a session file | ENOENT means the session directory was removed while the app still pointed at it (the Harness has no deletion API; a clean-home/reset step or external removal did it). Never run a live `desktop` install from a shell hosted by the app either: the installer's stop/restart kills the runner under the turn. Use `pnpm dogfood`; install live only from an external PowerShell; `install.ps1` now refuses the hosted-shell case |
| `pnpm dogfood` reports a changed owner row                     | The setup layer would override a profile-patch value; inspect the failing row in the composed dump and keep the owner value in `cordis.patch.yml`                                                                                                                                                                                                                                                                                  |
| Market artifact looks wrong                                    | Regenerate with `pnpm generate:market`; never edit `market/` or trust a pre-existing local copy                                                                                                                                                                                                                                                                                                                                    |

## Where to look

| Need                                                   | File                                                                                                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Add/change a plugin, Client slots, HMR behavior        | [plugins.md](plugins.md), `packages/plugin-rust/**` (package shape)                                                                       |
| How the setup patch/manifest/vendor tree are generated | [setup-composition.md](setup-composition.md), `scripts/lib/generate.ts`, `scripts/lib/fragments.ts`                                       |
| Installer behavior, options, manual install            | [install.md](install.md), `install.ps1`                                                                                                   |
| Owner-profile dogfood without touching the live state  | [install.md](install.md#dogfood-on-the-current-machine), `scripts/dogfood.ts`, `scripts/lib/dogfood.ts`                                   |
| Release, Pages, version accumulation, DSH bump         | [releasing.md](releasing.md), `.github/workflows/release.yml`                                                                             |
| Requirements and invariants                            | `openspec/specs/*/spec.md`, `openspec/changes/archive/2026-10-26-add-portable-dsh-setup/{proposal,design}.md`                             |
| Supported versions and installer bundle lists          | `dsh.json`, `install.ps1`                                                                                                                 |
| Build wrapper and client loader contract               | `scripts/build.ts`                                                                                                                        |
| Market schema/pinning/merge                            | `scripts/lib/market.ts`, `scripts/generate-market.ts`                                                                                     |
| Workflow reviews and installed-Codex fork              | [workflows.md](workflows.md), [codex-subagent.md](codex-subagent.md), `packages/plugin-workflows/**`, `packages/plugin-codex-subagent/**` |
| Validation assertions                                  | `scripts/validate-repo.ts`, `scripts/validate-composition.ts`, `scripts/validate-installer.ts`                                            |
| DSH API types                                          | `node_modules/@deepseek-ai/cordis`, `node_modules/@deepseek-ai/dsh-client-ui-*` (pinned in `packages/plugin-*/package.json`)              |
