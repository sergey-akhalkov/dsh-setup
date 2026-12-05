# Install the setup

The setup is one DeepSeek Harness bundle plus the shipped bundles it expects. The primary installation
path is one command: [`install.ps1`](../install.ps1) enables the required bundles through the same
mechanism as the Plugins page, installs the setup bundle at the latest release, provisions the local
Hindsight runtime when its prerequisites are available, and restarts DeepSeek Harness. It never edits
your profile's own `cordis.patch.yml`, so machine-local preferences keep winning. A runtime that is
already configured and healthy is skipped without prompting, so rerunning for plugin updates stays
non-interactive.

Run the installer from an ordinary PowerShell window, not from a terminal hosted inside DeepSeek
Harness (an agent turn or the in-app terminal). Installing into the `desktop` profile closes and
restarts the app, which kills the process tree behind that terminal and aborts the turn; a reset of
the Harness home while the app runs is worse still, because the running session's file can be removed
from under it (`This turn failed ENOENT`). The installer refuses a `desktop` target when the calling
shell lives inside the app. To verify this checkout on the current machine without touching the live
profile, use [`pnpm dogfood`](#dogfood-on-the-current-machine) instead. Never reset the Harness home
to "fix" an install: it destroys every session;
[docs/session-safety.md](session-safety.md) owns the delete, backup, and recovery protocol.

## Prerequisites

- Windows with DeepSeek Harness Desktop installed. Start it once and quit: the first launch creates
  the `desktop` profile the installer writes to.
- PowerShell 5.1 or newer (PowerShell 7 recommended).
- Network access to GitHub and the plugin registry.
- A DSH version inside the supported `enginesDsh` window in [`dsh.json`](../dsh.json); the
  installer refuses anything outside it before changing anything. The **Dependencies** page reports
  the installed version against that window.
- `uv` on `PATH` for the local Hindsight runtime. When it is missing, the installer warns and skips
  only that phase; the setup does not install system tools.
- A DeepSeek API key for Hindsight: `DEEPSEEK_API_KEY`, `%USERPROFILE%\.hindsight\deepseek.key`, an
  existing Hindsight profile, or a secure prompt during the Hindsight phase.

The one authoritative list of dependency pins and documented prerequisites is
[`packages/plugin-dependencies/dependencies.yml`](../packages/plugin-dependencies/dependencies.yml).
The **Dependencies** page in Settings reports each row against upstream; this page keeps the
per-tool prerequisite instructions below and does not restate the pins.

## One command

Run this from an ordinary PowerShell window:

```powershell
irm https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 | iex
```

The command downloads and executes the installer in one pipeline: it prints its plan, closes
DeepSeek Harness while it writes the profile, provisions the local Hindsight runtime when possible,
and leaves the window open with the run's exit status.
The pipeline needs no execution-policy change, because a downloaded expression is not a script file.
From `cmd.exe`, wrap it the same way as other installers:

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 | iex"
```

The script resolves the setup version from the published market index and falls back to the newest
`v*` release tag when that index cannot be read.

The pipeline form runs with the default options. For `-DryRun`, `-Profile`, `-SetupVersion`, or
`-SetupSpec`, download the script and run the file:

```powershell
$installer = Join-Path $env:TEMP 'dsh-studio-install.ps1'
Invoke-WebRequest https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 -OutFile $installer
& $installer -DryRun
```

The script:

1. Reads the running CLI and DSH version and refuses one outside the supported `enginesDsh` range.
2. Closes DeepSeek Harness (profile writes need the app fully quit) and saves copies of the profile
   manifest, patch, and composed root under `$DSH_HOME/.dsh-studio-backups/` before anything changes.
3. Enables the shipped bundles the setup expects by appending their names to `dsh.profile.bundles` —
   exactly the operation behind the **Plugins** toggles. A shipped bundle the installed DSH version no
   longer provides is dropped by the CLI's compose step; the installer warns and continues without it.
   The profile patch is not touched. It also installs the pinned third-party bundle described below.
4. Installs the setup bundle from the pinned release commit.
5. Creates the administrator desktop shortcut unless `-NoDesktopShortcut` is set; a missing Desktop
   app is a warning rather than a failed install.
6. Verifies the selection, the installed setup version, that the setup bundle is last in
   `dsh.profile.bundles` (so its defaults outrank the shipped layers), and that `cordis.patch.yml`
   is byte-identical to before.
7. Runs the Hindsight phase after the profile verification: when the runtime is not configured, it
   asks for the DeepSeek key and the export location, installs or updates the pinned
   `hindsight-embed`, starts the daemon, registers the logon task, and verifies a retain/recall
   round-trip. A configured, healthy runtime is skipped with no prompt; a missing `uv` or key warns,
   skips the phase, and still exits successfully. A failure once the phase starts exits non-zero and
   states that the profile was installed.
8. Starts DeepSeek Harness again.

Running the command a second time is safe: it keeps existing selections, installs nothing when the
resolved version is already current, fails the verification when the installed version is not the
resolved one, and skips the Hindsight phase when the runtime is already configured and healthy.

### Installer options

Options apply to the downloaded-file form; the pipeline form runs with the defaults.

| Option                  | Meaning                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------- |
| `-DryRun`               | Print the plan and change nothing.                                                     |
| `-Profile <name>`       | Profile to install into. Default `desktop`.                                            |
| `-DshHome <path>`       | Harness home. Default `$env:DSH_HOME`, else `~/.dsh`.                                  |
| `-DshCli <path>`        | CLI to use. Default `dsh` on PATH, else the Desktop CLI.                               |
| `-SetupVersion <x.y.z>` | Install that exact release instead of the newest index entry or tag.                   |
| `-SetupSpec <spec>`     | Install an explicit package spec, for example a checkout's `packages/setup` directory. |
| `-NoStopApp`            | Abort instead of closing a running DeepSeek Harness; quit the app and rerun.           |
| `-NoRestart`            | Leave DeepSeek Harness closed after installing.                                        |
| `-NoDesktopShortcut`    | Do not create the administrator desktop shortcut.                                      |
| `-IndexUrl <url>`       | Market index used to pin the release. Default: the published Pages index.              |
| `-NoHindsight`          | Install or update the profile only; skip the Hindsight phase.                          |
| `-HindsightOnly`        | Run only the Hindsight phase; no DSH profile is read, written, or restarted.           |
| `-RepairHindsight`      | Run the Hindsight phase even when the runtime is already configured and healthy.       |
| `-DeepSeekApiKey <key>` | Hindsight key for scripted runs; prefer `DEEPSEEK_API_KEY` or the key file.            |
| `-ExportDir <path>`     | Hindsight export directory (a local folder or an existing Git repository).             |
| `-ExportRemote <url>`   | Private export remote; `-` removes it and keeps the export local.                      |
| `-ApiPort <port>`       | Local Hindsight API port. Default `8888`.                                              |
| `-Model <name>`         | DeepSeek model for Hindsight extraction. Default `deepseek-chat`.                      |
| `-NoLogonTask`          | Do not register the Hindsight logon task.                                              |
| `-SkipVerify`           | Skip the Hindsight key, push-access, and retain/recall checks.                         |

When the script is inside a full checkout of this repository it installs that checkout's
`packages/setup`; pass `-SetupVersion` or `-SetupSpec` to install a released bundle instead.

## Administrator desktop shortcut and restart

The installer creates `DeepSeek Harness (Administrator)` on the current user's Desktop unless
`-NoDesktopShortcut` or `-DryRun` is set. The shortcut starts the installed Desktop app through the
Windows UAC prompt; it does not elevate the current app. Close DeepSeek Harness before using it, and
keep the normal shortcut for everyday work.

The `@dsh-studio/plugin-admin-indicator` bundle adds a shield and the visible label **Standard User** or
**Administrator** next to the composer permission control; the label collapses to the shield on narrow
windows. Its “Create admin desktop shortcut” menu action calls the fixed authenticated route and shows a
native success or error toast; it never reads or changes the composer draft and works alongside
attachments. The `/admin-shortcut` command remains available for manual use. The restart action is
behind the row feature flag `restart`, disabled by default; when enabled it asks for confirmation and
requests UAC first, then the elevated helper closes the current app and starts the new elevated
instance. The current session ends; declining UAC leaves the current app running. The actions are
unavailable outside the Desktop app and when DSH already runs as administrator.

"Full access" in the composer is a per-session tool permission, not OS administrator rights. Running
the whole app as administrator gives every session, tool, terminal, MCP server, and subagent the
elevated token, so use administrator mode only when the task needs it. The app restart uses a
detached Windows script: it targets only the owning Desktop process tree, asks the window to close,
force-closes the remaining processes after a short grace, and starts the new instance.

## Bundles the setup enables

Agent Teams is part of DSH 0.2.2-rc.2 and later (standard subagent tools and Session ids), so there
is no bundle to enable.

These are optional bundles shipped with DSH versions inside the supported `enginesDsh` range. The
installer selects them; the setup bundle does not duplicate their rows or add them itself.

- **Tool worktree** — `@deepseek-ai/dsh-experimental-tool-worktree`
- **Ralph** — `@deepseek-ai/dsh-experimental-ralph-bundle`
- **Custom plugin markets** — `@deepseek-ai/dsh-experimental-plugin-market-bundle`
- **Session search** — `@deepseek-ai/dsh-experimental-session-search`
- **Terminal** — `@deepseek-ai/dsh-experimental-terminal-bundle`
- **Change requests & worktrees** — `@deepseek-ai/dsh-experimental-forge-bundle`
- **Conversation-following titles** — `@deepseek-ai/dsh-experimental-session-titles-bundle`

Codex subagents come from the setup bundle's `@dsh-studio/plugin-codex-subagent`: the visible
`codex_subagent` tool and the shipped `codex` workflow reviewer both start a native local child on the
package's internal `codex-cli` route, and the package registers no external subagent provider. The
stock `@deepseek-ai/dsh-subagent-codex` bundle is not selected by the installer.

The list is the single source in [`dsh.json`](../dsh.json) (`installBundles`); the standalone installer
contains its own copy, and repository validation fails if the two disagree.

### Setup-provided plugin bundles

In addition to the shipped DSH bundles above, the setup bundle mounts its own `@dsh-studio/plugin-*`
rows; the root `README.md` plugin table lists them all. The verification gate is inert until an owner
configures it:

- **Verification gate** — `@dsh-studio/plugin-verification-gate` (row `dsh-studio-verification-gate`).
  It refuses to close a code-changing turn until one exact check command succeeds after the last
  edit. The shipped row has no `commands`, so every turn closes as before. To use it, name the check
  in the profile's `cordis.patch.yml` (a patch replaces the whole config, so restate it):

  ```yaml
  - id: dsh-studio-verification-gate
    config:
      commands:
        - pnpm check
  ```

  `maxBlocks` defaults to 8. See [verification-gate.md](verification-gate.md).

### Pinned third-party bundle

The installer also installs one third-party bundle from a commit-pinned git spec:
[**huashu-design**](https://github.com/alchaincyf/huashu-design) (MIT, by 花叔) — an HTML-native
design skill for prototypes, slides, infographics, App Store images, and motion. It is a skill, so
it costs no prompt text per request: the catalog lists it, and its body loads only when invoked.

The bundle is not part of `@dsh-studio/setup`; it is a separate profile dependency that the installer
adds with `dsh plugin add` and selects before the setup bundle, so the setup stays last. Keeping it
separate keeps its 47 MB asset tree out of this repository and out of every setup install, and leaves
the upstream package to own its skill provider and its own dependencies. The spec pins a commit, so
every machine installs the same tree; the profile records the package name, so a repository name that
differs from it (or a scoped package) still selects correctly. [`dsh.json`](../dsh.json)
(`installBundles.git`) is the source; the standalone installer carries the same spec, and
`validate:repo` fails when they disagree or when the spec is not commit-pinned.

A failed fetch (offline, GitHub unavailable) warns and the installation continues without the
bundle; rerunning the installer retries it. To remove it, close DeepSeek Harness and run
`dsh plugin --profile desktop remove huashu-design`, which drops both the dependency and the
selection.

The skill detects its own environment and names the missing capability instead of failing silently.
Screenshots, PPTX export, and MP4 rendering need a Chromium that Playwright can launch — after
`pip install playwright`, `python -m playwright install chromium`; for the bundled Node scripts,
`npx playwright install chromium` — plus `ffmpeg` for video audio. The bundle's Node dependencies
(`playwright`, `pptxgenjs`, `pdf-lib`) arrive with the install.

The catalog entry is English. The upstream skill is Chinese-only: its catalog line and its trigger
words are Chinese, so an English or Russian request would not route to it. The setup mounts
`@dsh-studio/plugin-huashu-design`, which wins the `huashu-design` name with a rank between a user
skill and the bundled root: the skills list shows an English description and English trigger words,
and loading returns the installed upstream manual unchanged plus an English directive to talk in the
user's language and write the deliverable's own copy in English unless asked otherwise. The adapter
ships no upstream bytes — it reads the installed package and lists nothing when that bundle is
absent, and a local user or project skill with the same name still wins. The manual itself stays
Chinese; nothing in it needs your reading.

To move the pin, change the commit in `dsh.json` and in `install.ps1`'s `$GitBundles`, compare the
new upstream SKILL.md frontmatter with the English description in
`packages/plugin-huashu-design/src/host/index.ts`, and re-sync that description, its trigger words,
and the skill name if they changed — the adapter is the catalog entry, so a pin bump that leaves it
behind shows the previous scope — then run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.

## Manual install

Use this path when you cannot run the installer, for example on a CLI-only machine.

1. Open **Plugins** and enable the same bundles listed above. The **Custom plugin markets** toggle adds
   the **Discover** tab.
2. In **Discover**, select **Add index source** and enter:

   ```text
   https://sergey-akhalkov.github.io/dsh-studio/index.json
   ```

3. Select the **dsh-studio** market, open the **dsh-studio** entry, and select **Install**.
4. Confirm the version and its source. The bundle is added to the running profile, its patch applies,
   and the setup rows and owner defaults appear in the composed config.

![DeepSeek Harness Discover tab showing the dsh-setup market index with the setup bundle and plugin entries](images/discover-market.png)

The full setup also ships two guidance bundles. The packaged Ponytail prompt is always on by default
with its skill available on demand, and the first-party working contract is always on by default with
two skills on demand. See [ponytail.md](ponytail.md) and [principles.md](principles.md) for the prompt
cost, the `alwaysOn: false` opt-outs, and removal.

Individual plugins are listed as their own entries. Installing one mounts only that plugin; use either
the full setup or individual plugins for a given plugin, not both. The Ponytail entry behaves the same
way whether it arrives with the setup or on its own.

The market path does not add the pinned third-party bundle: install it with the same command the
installer runs (with DeepSeek Harness closed):

```sh
dsh plugin --profile desktop add "github:alchaincyf/huashu-design#937113133ae446a69ea19d4ceed6cbd2ed3c7735"
```

## Install without the market

The setup is an ordinary git-hosted bundle. Install a specific release commit directly (for example
when the market is unavailable or you want an exact pin):

```sh
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/setup"
```

Quit DeepSeek Harness completely before running that command, then start it again. The commit and
package directory are the same values the market index lists for the release.

## Dogfood on the current machine

From a checkout, `pnpm dogfood` verifies the installer against this machine's own profile **without
changing it**:

1. snapshots the live `desktop` profile's manifest, patch, composed root, and workspace file under
   `.tmp/dogfood-snapshot-*` and hashes the live files it checks;
2. copies `package.json`, `cordis.patch.yml`, `cordis.yml`, `pnpm-workspace.yaml`, and, when present,
   the lockfile and `.npmrc` into a throwaway Harness home as a profile named `owner-copy` (`desktop`
   is never a dogfood target, so the installer cannot take its stop/restart path);
3. runs `install.ps1 -Profile owner-copy -NoStopApp -NoRestart -NoHindsight` against this checkout's
   setup bundle, so dogfood never touches the live Hindsight runtime;
4. composes the copy with the installed CLI and checks that the installer enabled only the documented
   bundles and kept the setup bundle last, the profile patch copy is byte-identical, the installed
   setup version matches the checkout, the setup rows and defaults compose, and every row the owner
   patched keeps its effective config;
5. proves the live profile files are byte-identical afterwards.

When the copied Desktop profile still depends on or selects `@dsh-setup/setup` or a standalone
`@dsh-setup/plugin-*` bundle, the command refuses before composing or installing, names those bundles,
leaves the copied and live profile files unchanged, and points to the copy-only rehearsal in
[Migrate from the dsh-setup identity](#migrate-from-the-dsh-setup-identity). It never removes the
legacy bundle or edits the copied patch.

The running app is never stopped or restarted and the live profile is never written, so the command is
safe from an agent session or the in-app terminal. It exits non-zero on a failed check, keeps the live
snapshot for recovery, and keeps the throwaway home with `DSH_KEEP=1` for inspection. The owner home
and profile default to the running ones; `DSH_HOME`, `DSH_PROFILE`, and `DSH_CLI` override them.

To install on this machine for real, run the one-command installer from an external PowerShell window:
it closes and restarts DeepSeek Harness itself, after the dogfood run has shown the checkout installs
cleanly against the current profile.

## Update

Rerun the same one command. It resolves the newest released setup version, installs it over the
current one, and fails the verification when the installed version is not the resolved one. When the
resolved version is already current, the run changes nothing and reports that version. The Hindsight
phase is skipped when the runtime is configured and healthy; `-RepairHindsight` forces it.

A profile that still depends on or selects `@dsh-setup/setup` or a standalone `@dsh-setup/plugin-*`
bundle is not updated: the installer refuses it as a legacy identity. Use
[Migrate from the dsh-setup identity](#migrate-from-the-dsh-setup-identity) once, then return here.

To pin an exact version or install a checkout, use the downloaded-file form with `-SetupVersion` or
`-SetupSpec`; older listed versions remain installable if you need to pin back.

## Migrate from the dsh-setup identity

Version 1.x shipped `@dsh-setup/setup` and standalone `@dsh-setup/plugin-*` bundles. The 2.0.0 release
moves the repository, package scope, row ids, and prompt sections to `dsh-studio`. A 1.x profile is a
different package identity, not an update target: the installer detects any remaining legacy bundle
before it writes and refuses, in normal and `-DryRun` modes alike. Migration is a one-time manual
procedure; after it, the [Update](#update) path applies again.

The old repository name, installer URL, and market source are retired. GitHub may redirect the old
raw URL (`https://raw.githubusercontent.com/sergey-akhalkov/dsh-setup/main/install.ps1`) to the renamed
repository instead of returning 404, so do not treat a redirect as a working legacy path; use the
commands below and the [new market source](#re-add-the-market-source-and-install). Close DeepSeek
Harness for every profile-writing step and run the installer from an external PowerShell window.

1. **Snapshot the profile.** Copy the `desktop` profile directory, which carries the manifest and the
   patch, somewhere outside the Harness home. This copy is the rollback source; the installer's own
   `.dsh-studio-backups` directory covers only its own run. Adjust the path if `DSH_HOME` is not
   `%USERPROFILE%\.dsh`:

   ```powershell
   $snapshot = Join-Path $env:USERPROFILE 'dsh-setup-profile-backup'
   New-Item -ItemType Directory $snapshot -Force | Out-Null
   Copy-Item "$env:USERPROFILE\.dsh\profiles\desktop" (Join-Path $snapshot 'desktop') -Recurse
   ```

2. **Confirm the refusal.** Download the installer as shown under [One command](#one-command), then run
   it once in each mode with the app closed:

   ```powershell
   $installer = Join-Path $env:TEMP 'dsh-studio-install.ps1'
   Invoke-WebRequest https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 -OutFile $installer
   & $installer -DryRun
   & $installer
   ```

   Both runs stop before the plan or any profile write, name every legacy bundle, and print the
   matching `dsh plugin --profile desktop remove …` commands. A mixed profile that already selects
   `@dsh-studio/setup` is refused the same way: legacy detection takes precedence.

3. **Rehearse on a throwaway copy.** Keep this work in one PowerShell window so the earlier variables
   stay in scope. Copy the same profile into a temporary Harness home as a profile named
   `migration-rehearsal` — not `desktop`, because the CLI cannot dump the Electron-owned Desktop
   profile — point `DSH_HOME` at it, and perform the removals, patch retargeting, and replacement
   install there first. Carry the replacement choice from step 5 into the rehearsal: the installer
   installs the full setup, so a standalone choice installs only the matching `@dsh-studio/plugin-*`
   bundles with `dsh plugin add` instead. `-NoHindsight` and `-NoDesktopShortcut` keep the rehearsal
   away from the machine's Hindsight runtime and Desktop, and `-NoStopApp -NoRestart` keep the live app
   out of it:

   ```powershell
   $rehearsal = Join-Path $env:TEMP 'dsh-studio-migration'
   New-Item -ItemType Directory (Join-Path $rehearsal 'profiles') -Force | Out-Null
   Copy-Item (Join-Path $snapshot 'desktop') (Join-Path $rehearsal 'profiles\migration-rehearsal') -Recurse
   $env:DSH_HOME = $rehearsal
   ```

   The rehearsal copy still carries the legacy bundles, so remove them there with `DSH_HOME` pointing
   at the copy and the rehearsal profile named explicitly, and retarget its patch at
   `profiles/migration-rehearsal/cordis.patch.yml` as described under
   [Retarget profile-patch overrides](#retarget-profile-patch-overrides); the `desktop` names there
   belong to the live procedure:

   ```powershell
   dsh plugin --profile migration-rehearsal remove @dsh-setup/setup
   dsh plugin --profile migration-rehearsal remove @dsh-setup/plugin-<name>
   ```

   Repeat the second command for every legacy plugin the refusal named. The full setup and
   standalone `@dsh-studio/plugin-*` bundles must not be combined, so remove what the chosen
   replacement would duplicate. For the full setup, remove any already-selected standalone
   `@dsh-studio/plugin-*` counterpart. For a standalone choice, remove any selected
   `@dsh-studio/setup` first, because the full setup already mounts the same rows:

   ```powershell
   dsh plugin --profile migration-rehearsal remove @dsh-studio/setup
   dsh plugin --profile migration-rehearsal remove @dsh-studio/plugin-<name>
   ```

   For the full setup, run
   `& $installer -DshHome $rehearsal -Profile migration-rehearsal -NoHindsight -NoDesktopShortcut -NoStopApp -NoRestart`.
   For a standalone choice, add only the matching `@dsh-studio/plugin-*` bundles to that profile
   instead, for example
   `dsh plugin --profile migration-rehearsal add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-<name>"`
   (the market path works the same way); the installer always installs the full setup.

   Use `dsh --profile migration-rehearsal --dump-config` only to confirm the four renamed
   observability `mounted.section` values and each retargeted override's effective value; the dump is
   not a readiness check. To check readiness, boot the rehearsal profile in the web host
   (`dsh --profile migration-rehearsal web` with `DSH_HOME` still pointing at `$rehearsal`), open its
   Observability view, and quit the host when done. Restore `DSH_HOME` to its previous value (or
   `Remove-Item Env:DSH_HOME` if it was unset) when moving to the live profile.
   `pnpm dogfood` is not this rehearsal: against a copied legacy Desktop profile it refuses before
   composing or installing, names the bundles, leaves the copied and live files unchanged, and points
   to this copy-only rehearsal.

4. **Remove every legacy bundle.** With the app closed, run the removal command the refusal printed for
   each `@dsh-setup/setup` or `@dsh-setup/plugin-*` bundle; removal drops both the dependency and the
   selection:

   ```powershell
   dsh plugin --profile desktop remove @dsh-setup/setup
   dsh plugin --profile desktop remove @dsh-setup/plugin-<name>
   ```

   Repeat for every bundle the refusal named — a standalone legacy plugin is refused even when no
   legacy setup is installed. Then remove what the chosen replacement would duplicate. If you plan to
   install the full new setup and `dsh.profile.bundles` already selects a standalone
   `@dsh-studio/plugin-*`, remove that too; the full setup mounts the same rows. If you choose
   standalone plugins instead, remove any selected `@dsh-studio/setup` first, because the full setup
   mounts the same rows:

   ```powershell
   dsh plugin --profile desktop remove @dsh-studio/setup
   dsh plugin --profile desktop remove @dsh-studio/plugin-<name>
   ```

5. **Choose one replacement.** Install either the full `@dsh-studio/setup` or, for each standalone
   legacy plugin you want to keep on its own, the matching `@dsh-studio/plugin-*` bundle. Never install
   both for the same plugin: the full setup already mounts every plugin row, and a second standalone
   selection duplicates it. Before installing standalone plugins, remove a selected full setup as
   step 4 describes; before installing the full setup, remove selected standalone
   `@dsh-studio/plugin-*` bundles. A Discover/market installation and a direct `dsh plugin add` bypass the
   installer and its legacy guard, so remove every legacy bundle before installing anything; otherwise
   nothing stops the profile from carrying both identities.

### Retarget profile-patch overrides

The installer never rewrites the profile patch, and an override keyed to an old row id silently stops
applying. In `profiles/desktop/cordis.patch.yml`, change only the ids below; leave any `dsh-setup-…`
id not listed here in its old spelling.

| Old profile-patch id            | Current id                       |
| ------------------------------- | -------------------------------- |
| `dsh-setup-admin-indicator`     | `dsh-studio-admin-indicator`     |
| `dsh-setup-answer-page`         | `dsh-studio-answer-page`         |
| `dsh-setup-codex-subagent`      | `dsh-studio-codex-subagent`      |
| `dsh-setup-dependencies`        | `dsh-studio-dependencies`        |
| `dsh-setup-exploratory-testing` | `dsh-studio-exploratory-testing` |
| `dsh-setup-goal-continuity`     | `dsh-studio-goal-continuity`     |
| `dsh-setup-hindsight`           | `dsh-studio-hindsight`           |
| `dsh-setup-huashu-design`       | `dsh-studio-huashu-design`       |
| `dsh-setup-issue-triage`        | `dsh-studio-issue-triage`        |
| `dsh-setup-loop-guard`          | `dsh-studio-loop-guard`          |
| `dsh-setup-mcp-lazy`            | `dsh-studio-mcp-lazy`            |
| `dsh-setup-notifications`       | `dsh-studio-notifications`       |
| `dsh-setup-nuphus-guidance`     | `dsh-studio-nuphus-guidance`     |
| `dsh-setup-observability`       | `dsh-studio-observability`       |
| `dsh-setup-openspec`            | `dsh-studio-openspec`            |
| `dsh-setup-ponytail`            | `dsh-studio-ponytail`            |
| `dsh-setup-question-timeout`    | `dsh-studio-question-timeout`    |
| `dsh-setup-refactoring`         | `dsh-studio-refactoring`         |
| `dsh-setup-rtk`                 | `dsh-studio-rtk`                 |
| `dsh-setup-rust`                | `dsh-studio-rust`                |
| `dsh-setup-serena-guidance`     | `dsh-studio-serena-guidance`     |
| `dsh-setup-settings`            | `dsh-studio-settings`            |
| `dsh-setup-telegram`            | `dsh-studio-telegram`            |
| `dsh-setup-verification-gate`   | `dsh-studio-verification-gate`   |
| `dsh-setup-workflows`           | `dsh-studio-workflows`           |
| `dsh-setup-working-principles`  | `dsh-studio-working-principles`  |
| `dsh-setup-worktrees`           | `dsh-studio-worktrees`           |

If the patch copies the shipped observability map, also replace its four `mounted.section` values:
`dsh-setup:ponytail` → `dsh-studio:ponytail`, `dsh-setup:working-principles` →
`dsh-studio:working-principles`, `dsh-setup:rtk` → `dsh-studio:rtk`, and `dsh-setup:serena` →
`dsh-studio:serena`. A copied map that keeps an old section reports that signal as `not mounted` in
the Observability view.

Three retired ids have no current counterpart and keep their old spelling. Leave them where they are;
they load as no-ops:

- `dsh-setup-nuphus-mcp` and `dsh-setup-serena` configure nothing. Control the servers with the
  `dsh-studio-mcp-lazy` `servers` list or a static `@deepseek-ai/dsh-mcp-client` row, as
  [Nuphus MCP](#nuphus-mcp) and [Serena MCP](#serena-mcp) describe. Selecting both the lazy entry and
  a static adapter row for one server makes the lazy call fail with the one-home error, so keep one;
  an old opt-out on these rows no longer disables the server, and the lazy list is where the server is
  removed.
- `dsh-setup-delegation-rules` was removed without a replacement plugin. Move its intent to the
  workflows `reviewers` map and the shipped review definitions in
  [workflows.md](workflows.md#migration-and-rollback); the composed profile ignores the old entry.

A reviewer override is not retargeted either: an entry that still names the removed
`codex-subagent` or `codex-subagent-write` provider must become `provider: spawn` with
`agentOptions: { provider: codex-cli }`. The review otherwise fails at run time naming the target and
the provider. A configuration patch replaces the whole workflows `config` object, so a profile that
keeps any other workflows override must carry that updated `reviewers.codex` entry; deleting only the
entry from a retained override leaves `codex` unconfigured, while removing the whole workflows
override restores the shipped default. Historical review approvals that name `codex-subagent` stay
valid.

### Re-add the market source and install

For the full setup, rerun the [one command](#one-command) after the removals and the patch edits. For a
matching standalone plugin, install its `@dsh-studio/plugin-*` entry from the market, or use the direct
commit-pinned spec in [Install without the market](#install-without-the-market) with that plugin's
package directory instead of the setup one, for example:

```powershell
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-rust"
```

Substitute your selected plugin's directory. The market and direct
paths bypass the installer guard, so the legacy bundles must already be gone before either one.

The market source moved. In **Discover**, remove the retired `dsh-setup` source if it remains, select
**Add index source**, and enter:

```text
https://sergey-akhalkov.github.io/dsh-studio/index.json
```

The renamed **dsh-studio** market lists the current setup and plugin entries. The old
`https://sergey-akhalkov.github.io/dsh-setup/index.json` is retired.

### Verify the migration

With the app closed again (the installer may have restarted it), verify the migrated live profile from
the app: start DeepSeek Harness, check that each retargeted override shows its expected effective value
on the affected plugin's page or setting, and open **Observability** to confirm every copied section
that the owner config leaves enabled reports `mounted`; a section the owner deliberately disabled is
expected not to. In `profiles/desktop/package.json`, confirm no `@dsh-setup/` dependency or selection
remains.

The rehearsal dump from step 3 is not a general readiness check: use it only for the four renamed
configured `mounted.section` values and each retargeted override's effective value, and require exactly
one active `dsh-studio-*` row set. Do not require zero `dsh-setup-*` rows: an owner-inserted row such as
a `dsh-setup-nuphus-static` static adapter keeps its own spelling and is legitimate. Check instead that
every legacy bundle and row the migration replaced is gone or replaced by its current counterpart,
retired ids remain no-ops, and each MCP server has exactly one active adapter. Check runtime readiness
in the running rehearsal profile's Observability view: only enabled sections report `mounted`, so a
section the owner deliberately disabled is expected not to. The installer separately verifies the setup
selection, order, version, and patch preservation.

After the new setup is installed, later releases follow the ordinary [Update](#update) path; the
one-time migration above is not repeated.

### Saved Settings exports

A saved Settings export, `dsh-setup-settings.json`, is a version-1 document keyed by full row id. The
filename is unchanged, but after the migration the Settings page lists only `dsh-studio-*` rows, so an
old key imports nothing and is reported as `missing`. Copy the export and, in the copy, replace every
`settings` key that has a current counterpart with the current id from the table above; keep retired
ids in the old spelling. Import is apply-only and leaves rows the document does not name untouched, so
the retargeted copy is the safe way to restore the values. Keep the original export as it is.

### Rollback

The snapshot from step 1 is the rollback. Quit the app and restore the snapshot's `package.json` and
`cordis.patch.yml` into `profiles/desktop`; the restored manifest carries the original
`dsh.profile.bundles` selection. Then reinstall only the legacy packages that selection contained,
from the pinned legacy commit, with the app still closed. For a former full-setup installation:

```powershell
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#ea463392807ae91f1326de53f1c085521e322e24&path:/packages/setup"
```

For a standalone profile, restore each selected `@dsh-setup/plugin-*` package from the commit its
saved manifest records, using the renamed repository URL and that package's original directory; never
add the full setup to a standalone rollback, because both would mount the same row:

```powershell
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<saved-commit>&path:/<package-directory>"
```

Read `<saved-commit>` and `<package-directory>` from the `@dsh-setup/plugin-*` spec in the snapshot's
`package.json`; its `pnpm-lock.yaml` records the same commit when the spec is not commit-pinned. A
plugin retired before `v1.1.0` — for example `@dsh-setup/plugin-delegation-rules` — is absent from
that release tree, so its own recorded commit and original directory are the only correct source.
Substitute one pair per legacy plugin the restored selection contains.

The full-setup command's commit is the `v1.1.0` release, the last `@dsh-setup/setup`; its own
`enginesDsh` range still applies. The current installer refuses a legacy source by design, so the
direct `dsh plugin add` is the rollback path. If a commit is not reachable from the renamed
repository, keep your own clone and check out that package's saved commit, then add its original
package directory through the same `dsh plugin add` command: for the full setup the `v1.1.0` commit is
the fallback, while a standalone plugin uses its own saved commit because a retired plugin such as
`@dsh-setup/plugin-delegation-rules` is absent from the `v1.1.0` tree. The old market index is
not a rollback source; the pinned commit is the recovery.

Rehearse the rollback on the `migration-rehearsal` copy from step 3 before touching the live profile:
restore the snapshot's `package.json` and `cordis.patch.yml` into `profiles/migration-rehearsal`, then
repeat the add commands above with `--profile migration-rehearsal`, for example
`dsh plugin --profile migration-rehearsal add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/setup"`.
The `desktop` commands are the live procedure, run only after the rehearsal composes cleanly.

## Apply local changes from a linked checkout

Check the profile's `dependencies."@dsh-studio/setup"` in `profiles/<name>/package.json` under the
Harness home. When it is `link:<absolute checkout>/packages/setup`, the app reads that checkout
directly; no release or reinstall is involved. After changing an asset or manifest, run `pnpm gen`
(and `pnpm build` for Host/Client code), then **fully quit and relaunch** DeepSeek Harness. A page
reload or a new chat is not enough for an always-on rule: the Host registers it at startup, the
current session keeps the prompt it started with, and new sessions get the new text. A linked
profile also sees uncommitted generated changes on the next restart; settle the checkout before
relaunching if that is not wanted.

When the dependency is a `git+...` or version spec, restarting changes nothing. Commit and push (or
release), then install the new spec with the app fully closed from an external PowerShell; verify the
installer against a copy of the profile with `pnpm dogfood` first. Do not run the live install from a
shell hosted by the running app.

## Serena MCP

The setup configures Serena's symbol-level code tools as a lazy MCP server: `serena` is one of the two
servers in the `dsh-studio-mcp-lazy` row, reached through `mcp_tools` and `mcp_call` (see
[lazy-mcp.md](lazy-mcp.md)). No static adapter row is mounted, so no `mcp__serena__*` tool schema is
sent in each request. The `@dsh-studio/plugin-serena` bundle ships the always-on trigger and the
`serena-discipline` skill that describe the lazy path; see [Serena code guidance](serena.md) for the
rule, its prompt cost and its opt-out.

Prerequisite: `uv`/`uvx` must be on the PATH of the Harness process. The lazy entry runs
`uvx --from "serena-agent==<pin>" serena start-mcp-server ...`, where `<pin>` is the `serena-agent`
value in [`dependencies.yml`](../packages/plugin-dependencies/dependencies.yml) (the setup default
lives in `packages/setup/defaults.yml`); the first call starts the server and downloads that release,
so it can be slow. If a call fails, retry once the download finishes, or pre-warm it with
`uvx --from "serena-agent==<pin>" serena --version`. Without `uv`, the call fails naming the server
and the cause; the Harness and the other lazy servers keep working.

Serena works with a project: the trigger directs the agent to call `get_current_config` first and
`activate_project` on the session's working directory when no project is active. One Serena instance
serves the whole profile, so switching the active project in one session changes it for the others,
and a restarted server starts with no project. Serena's tools run in its own process and edit the
activated project directly; the MCP tool call is the approval gate.

To stop the Serena server, override the lazy row without `serena`; a patch replaces the whole
`servers` list, so restate the entries you keep:

```yaml
- id: dsh-studio-mcp-lazy
  config:
    servers:
      - serverName: nuphus-mcp
        transport: stdio
        command: nuphus-mcp
        args: ["--confirm-write"]
        toolCallTimeoutMs: 120000
```

To keep the server but drop only the always-on trigger, set `alwaysOn: false` on the
`dsh-studio-serena-guidance` row in the same file; the `serena-discipline` skill stays cataloged.

## Nuphus MCP

The setup ships Nuphus behind the lazy MCP proxy: `nuphus-mcp` desktop automation (screen
and window control, mouse and keyboard, accessibility-driven UI actions, local OCR plus BYOK vision,
and a Chrome/Edge session over CDP) is reached through `mcp_tools` and `mcp_call` with
`server: nuphus-mcp`. No `mcp__nuphus-mcp__*` tool schema is sent in each request, and the setup
mounts no static adapter row. The bundle also ships a `nuphus-discipline` skill for the lazy path. It
is optional and can be turned off (see below).

Prerequisite: install the server yourself and keep its command on the PATH of the Harness process:

```sh
npm install -g @nuphus/nuphus-mcp
nuphus-mcp   # prints nothing and exits on stdin EOF — that is the expected smoke test
```

Without the binary the Harness still starts: the lazy row starts nothing until a call targets it,
and that first `mcp_tools`/`mcp_call` fails naming the server and the cause. The setup does not
install, pin, or update the server: it launches whichever `nuphus-mcp` the PATH resolves (tested with
0.2.2), so a server upgrade changes the tool set.

The tools act on the machine that runs the Harness, in its interactive session: a remote `dsh web`
and a Desktop window control the machine hosting the Host process, not the viewer's. Browser tools
need Chrome or Edge. Platform support follows the server: full desktop control on Windows,
accessibility plus mouse and keyboard on macOS (grant Accessibility permission), partial on Linux.
One server instance serves the whole profile, so concurrent sessions share the same browser and input
state. The first lazy call pays the server's startup; later calls reuse that process until the plugin
unloads. The first `desktop_perceive` also downloads the local OCR models, so it can exceed the
two-minute tool-call timeout — retry once the download finishes. `desktop_screenshot` without a
`path` returns an image, which the lazy proxy does not project in this version; pass `path`, save the
PNG, and read it with `read_image`.

Write tools confirm by default: the setup's lazy entry passes `--confirm-write`, so a machine-mutating
tool call needs the call's explicit confirmation argument and is rejected otherwise. To relax that,
override the lazy row in the profile's own `cordis.patch.yml` and restate the complete `servers` list —
a patch replaces the `config` object rather than merging it. Use the current `serena-agent` pin from
[`dependencies.yml`](../packages/plugin-dependencies/dependencies.yml) for the `--from` argument:

```yaml
- id: dsh-studio-mcp-lazy
  config:
    servers:
      - serverName: nuphus-mcp
        transport: stdio
        command: nuphus-mcp
        args: []
        toolCallTimeoutMs: 120000
      - serverName: serena
        transport: stdio
        command: uvx
        args:
          - "--from"
          - "serena-agent==<pin>"
          - serena
          - start-mcp-server
          - "--context=vscode"
          - "--enable-web-dashboard=false"
          - "--enable-gui-log-window=false"
        toolCallTimeoutMs: 120000
```

The BYOK vision key is not inherited from the Harness environment, because the MCP client scrubs
credential-shaped variables before it spawns the server. Add `env` to the `nuphus-mcp` entry in the
complete `servers` list from [lazy-mcp.md](lazy-mcp.md#configuration):

```yaml
- serverName: nuphus-mcp
  # … the rest of the Nuphus entry …
  env:
    NUPHUS_MCP_VISION_API_KEY: !!js process.env.NUPHUS_MCP_VISION_API_KEY
```

To use the static adapter instead of the lazy entry, insert an `@deepseek-ai/dsh-mcp-client` row in
the profile's own patch and remove the Nuphus entry from the lazy list (restate the remaining
servers):

```yaml
- insert:
    - id: dsh-studio-nuphus-static
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: nuphus-mcp
        transport: stdio
        command: nuphus-mcp
        args: ["--confirm-write"]
        toolCallTimeoutMs: 120000
        failOnStartupError: false
```

To keep Nuphus off, remove its entry from the lazy list and restate the servers you keep — the Serena
entry, or an empty list:

```yaml
- id: dsh-studio-mcp-lazy
  config:
    servers: []
```

A profile that adds a static row and leaves the lazy Nuphus entry in place has two homes: the lazy
call fails with a one-home error naming the adapter row or the conflicting tool and starts no second
process. The setup never edits the profile patch, and a stale override on the retired
`dsh-setup-nuphus-mcp` or `dsh-setup-serena` row is a no-op because that row no longer exists.

Do not install the upstream `dsh-nuphus-mcp` plugin together with the setup: both would mount a row
that spawns the same server. The same one-home rule applies inside the profile.

## OpenSpec

The setup ships the six core OpenSpec skills from `@dsh-studio/plugin-openspec`. The catalog lists them
in every session, a skill body loads only when invoked, and the skills work on the workspace's own
`openspec/` root.

Prerequisite: the `openspec` CLI must be on the PATH of the Harness process. Install the pinned
release yourself; the setup does not install runtime prerequisites:

```sh
npm install -g @fission-ai/openspec@1.15.0
```

The command's version and the vendored skill version are one upstream record; both are listed in the
dependency inventory, and validation fails when the command drifts from the vendored assets.

Without the CLI, the skills stay listed and every command fails with a "command not found" error.
First use in a workspace runs `openspec init --tools none` at the workspace root. If the workspace
already has `.dsh/skills/openspec-*` copies from an earlier skill-installing init, delete them so the
packaged definitions win. See [openspec.md](openspec.md) for the full workflow and update contract.

## Hindsight memory

The setup ships `@dsh-studio/plugin-hindsight`, which mounts the official native
`@vectorize-io/hindsight-coding-agents` DSH entry point and defaults it to a local
`hindsight-embed` daemon at `http://127.0.0.1:8888`. The pinned release of each is recorded once in
the dependency inventory
([`packages/plugin-dependencies/dependencies.yml`](../packages/plugin-dependencies/dependencies.yml));
the installer owns the `hindsight-embed` pin (`$ToolVersion` in `install.ps1`). The one-command
installer provisions that local runtime as a second phase, after the profile is installed and
verified. The runtime is machine-level and lives under `%USERPROFILE%\.hindsight`; the setup bundle
only mounts the row.

Prerequisites: Windows PowerShell 5.1+, `uv` on `PATH`, network access, and a DeepSeek API key. The
key comes from `-DeepSeekApiKey`, `DEEPSEEK_API_KEY`, `%USERPROFILE%\.hindsight\deepseek.key`, the
existing Hindsight profile, or a secure prompt. The phase installs or updates the pinned
`hindsight-embed` and its `hindsight-api` runtime, configures the daemon and TLS trust, registers the
logon start, writes the machine-local coding-agent configuration, and verifies a retain/recall
round-trip.

The phase runs only after the profile phase and its verification, so a plugin update never asks for
the key or the export location before the plugins are installed. It is skipped, with no prompt and
no write, when the runtime is already configured and healthy: the default profile and API version
are current, the pinned tool and API are installed, a key resolves without prompting, the coding-agent
configuration and TLS bundle exist, and `/health` reports a healthy connected database. The logon
task and the export configuration are optional for that decision.

When `uv` or a key source is missing, the installer warns, skips the phase, leaves the plugins
installed, exits successfully, and prints the next action. A failure once the phase starts (a
rejected key, an invalid export location, a foreign listener, a failed daemon or retain/recall
check) exits non-zero and states that the profile was installed; DeepSeek Harness is still
restarted. The phase is idempotent and never discards memory data.

The Hindsight-only path remains available for repairs and for `restore-hindsight.ps1`:
`setup-hindsight.ps1` is a thin forwarder to `install.ps1 -HindsightOnly`, and the documented
Hindsight-only URL still works. Use `-NoHindsight` to skip the phase, `-HindsightOnly` to run only
it, and `-RepairHindsight` to force it past the readiness check. See [Hindsight](hindsight.md) for
the options, data locations, opt-out, costs, and the official-installer alternative that must not
be combined with this row.

## What is not included

- Credentials and provider keys: authenticate in the app; nothing secret is in the repository.
- Runtime prerequisites such as `uv` for the Serena lazy server and the local Hindsight runtime,
  `@nuphus/nuphus-mcp` for the Nuphus lazy server, `@fission-ai/openspec` for the OpenSpec skills, or
  Python/Playwright/`ffmpeg` for the huashu-design export scripts: install them yourself; the setup
  does not run system installers. The installer's Hindsight phase starts the local daemon when `uv`
  and a key are available; a missing prerequisite warns and skips that phase.
- Your profile's local overrides: these stay in the profile's own patch file.
- A shipped preset copy: the setup's `dsh-studio-question-timeout` row derives the timed
  `ask_user_question` from the installed preset and its watched settings file tunes the wait; see
  [autonomy.md](autonomy.md).
- Your own agent skills and instructions: they live in `~/.agents` and are consumed independently.
  The setup does ship packaged third-party content: the Ponytail prompt, whose vendored bytes and
  upstream pin are documented in [ponytail.md](ponytail.md), and the OpenSpec core skills, documented
  in [openspec.md](openspec.md); the installer additionally installs the pinned third-party
  `huashu-design` bundle described above. Removal steps for every opt-out are in those sections.
