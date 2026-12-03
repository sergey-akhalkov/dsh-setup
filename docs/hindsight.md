# Hindsight memory

Hindsight gives every session local, per-repository long-term memory: it seeds a repo's git
history, recalls past decisions when you start work, retains completed sessions, and maintains
knowledge pages. The setup uses the official native Hindsight DSH plugin; the memory server is a
local `hindsight-embed` daemon. No Hindsight Cloud account or Docker is used.

## What the setup ships

- `@dsh-studio/plugin-hindsight` mounts the official `@vectorize-io/hindsight-coding-agents@0.8.2`
  DSH entry point, so the upstream plugin owns recall, injection, retention, the `hindsight_*`
  tools, and the companion skill.
- The row `dsh-studio-hindsight` defaults to `serverMode: self-hosted` at
  `http://127.0.0.1:8888`. A machine-local `%USERPROFILE%\.hindsight\coding-agent.json` still wins.
- The same plugin exports every bank as JSON into a private Git repository (on by default), and the
  setup ships `restore-hindsight.ps1` for the way back; see
  [Durable memory export](#durable-memory-export) and
  [Restore from the export](#restore-from-the-export).
- The one-command installer provisions the local daemon as a second phase after the profile is
  installed and verified. The root `setup-hindsight.ps1` is a thin forwarder to
  `install.ps1 -HindsightOnly` for the Hindsight-only path and `restore-hindsight.ps1`.

## One-click local setup {#one-click}

The documented one-command installer runs the Hindsight phase after it installs and verifies the
profile:

```powershell
irm https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 | iex
```

The Hindsight-only entry point still works for repairs and is what `restore-hindsight.ps1` calls;
`setup-hindsight.ps1` is a thin forwarder to `install.ps1 -HindsightOnly`:

```powershell
irm https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/setup-hindsight.ps1 | iex
```

Prerequisites on the PC:

- Windows with PowerShell 5.1 or newer.
- [`uv`](https://docs.astral.sh/uv/) on `PATH`. If it is missing:
  `winget install --id astral-sh.uv -e`. The installer warns and skips the Hindsight phase when
  `uv` is missing; it never installs system tools.
- Network access to PyPI and `api.deepseek.com`.
- A DeepSeek API key.

Put the key in one of these places, or let the installer prompt for it with a secure prompt:

```powershell
$env:DEEPSEEK_API_KEY = '<your key>'
```

or save it once in an untracked machine-local file:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.hindsight" | Out-Null
notepad "$env:USERPROFILE\.hindsight\deepseek.key"
```

Then run the documented one-command installer, or the Hindsight-only forwarder for a repair. To run
a checked-out copy locally, execute `.\install.ps1 -HindsightOnly` (or `.\setup-hindsight.ps1`);
`irm` accepts a URL, not a relative file path.

The Hindsight phase, after the profile phase:

1. verifies the DeepSeek key against `https://api.deepseek.com/models` and refuses a rejected key
   before changing anything;
2. asks for the durable export directory (an empty folder, a new path, or an existing Git
   repository) and an optional private Git remote, verifies push access with a `git push --dry-run`,
   and writes the ACL-restricted `%USERPROFILE%\.dsh\hindsight-export.json`; an empty remote keeps
   the export local, a non-empty plain directory is refused instead of being committed by accident,
   and a failed push check refuses the setup;
3. installs the pinned `hindsight-embed==1.1.0` tool with its `hindsight-api==1.1.0` runtime when
   they are missing or at another version, capping `httpx2<2.17` until the API passes a timeout
   type openai 3.61 accepts (2.17 rejects the `httpx.Timeout` the API builds);
4. discovers an existing default-profile database, or uses `pg0://hindsight-embed-default` on a
   fresh machine;
5. writes the default profile to `%USERPROFILE%\.hindsight\embed` with the DeepSeek provider,
   `deepseek-chat` model, loopback endpoint, and idle exit disabled;
6. exports the Windows root/CA certificates to `%USERPROFILE%\.hindsight\windows-certs.pem` and
   passes that bundle to the daemon, so a corporate TLS chain works without disabling
   certificate verification;
7. starts the daemon, registers the `Hindsight embed daemon` logon task, and writes
   `%USERPROFILE%\.hindsight\coding-agent.json` only when it is absent;
8. verifies a real retain/recall round-trip through the local REST API.

The phase asks for the key and the export location only after the profile is installed and verified.
It is skipped with no prompt and no write when the runtime is already configured and healthy; a
missing `uv` or key warns, skips the phase, and leaves the profile installed. A failure once the
phase starts exits non-zero and names the profile as installed. `install.ps1 -NoHindsight` skips the
phase, `-HindsightOnly` runs only it, and `-RepairHindsight` forces it.

The default profile carries these settings (the key is the only secret):

| Key                                   | Value                                                 |
| ------------------------------------- | ----------------------------------------------------- |
| `HINDSIGHT_API_LLM_PROVIDER`          | `deepseek`                                            |
| `HINDSIGHT_API_LLM_MODEL`             | `deepseek-chat` (or `-Model`)                         |
| `HINDSIGHT_API_LLM_API_KEY`           | the machine-local key (never printed)                 |
| `HINDSIGHT_API_HOST`                  | `127.0.0.1`                                           |
| `HINDSIGHT_API_PORT`                  | `8888` (or `-ApiPort`)                                |
| `HINDSIGHT_EMBED_API_VERSION`         | `1.1.0` (daemon API fallback)                         |
| `HINDSIGHT_EMBED_DAEMON_IDLE_TIMEOUT` | `0` (no idle exit)                                    |
| `HINDSIGHT_EMBED_API_DATABASE_URL`    | existing database, or `pg0://hindsight-embed-default` |

Every daemon invocation selects the explicit profile with
`$env:HINDSIGHT_EMBED_PROFILE = 'default'`; an environment-selected named profile otherwise
redirects the command. The upstream README's five-minute idle-exit sentence is stale for 1.1.0:
the daemon default is no idle exit, and the script sets `HINDSIGHT_EMBED_DAEMON_IDLE_TIMEOUT=0`
explicitly.

The phase is idempotent: a real run keeps existing data, the profile, and the logon task, and
restarts the daemon only when the profile changed. A downloaded copy can be inspected and run with
options:

```powershell
$installer = Join-Path $env:TEMP 'install.ps1'
Invoke-WebRequest https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 -OutFile $installer
& $installer -HindsightOnly -DryRun
```

| Option                | Effect                                                                              |
| --------------------- | ----------------------------------------------------------------------------------- |
| `-DryRun`             | Report the plan (including the export location) and change nothing.                 |
| `-ApiPort <port>`     | Local API port; default `8888`.                                                     |
| `-NoLogonTask`        | Do not create or update the logon task.                                             |
| `-ExportDir <path>`   | Local export directory; an empty folder, a new path, or an existing Git repository. |
| `-ExportRemote <url>` | Private export remote; `-` removes it and keeps exports local.                      |
| `-SkipVerify`         | Skip the API-key, push-access, and retain/recall verification.                      |
| `-DeepSeekApiKey <k>` | Scripted key input; prefer the environment or the key file.                         |
| `-NoHindsight`        | Install the profile only; skip the Hindsight phase.                                 |
| `-HindsightOnly`      | Run only the Hindsight phase; no DSH profile is read or restarted.                  |
| `-RepairHindsight`    | Run the phase even when the runtime is already configured and healthy.              |
| `-SelfTest`           | Run the Hindsight component self-test and exit.                                     |

The key is verified with the DeepSeek API, never printed, not placed in the repository, and written
only to the ACL-restricted machine-local profile. The daemon receives it as a process environment
variable, so `%USERPROFILE%\.hindsight\embed` is machine-local state, not a portable file. The export
remote is written only to the ACL-restricted `%USERPROFILE%\.dsh\hindsight-export.json`; it never
enters a tracked file.

## Data and operation

| What             | Where                                                  |
| ---------------- | ------------------------------------------------------ |
| Daemon profile   | `%USERPROFILE%\.hindsight\embed`                       |
| Daemon logs      | `%USERPROFILE%\.hindsight\daemon.log`                  |
| Daemon lock      | `%USERPROFILE%\.hindsight\daemon.lock`                 |
| Embedded data    | `%USERPROFILE%\.pg0\instances\hindsight-embed-default` |
| DSH connection   | `%USERPROFILE%\.hindsight\coding-agent.json`           |
| TLS trust bundle | `%USERPROFILE%\.hindsight\windows-certs.pem`           |

Useful checks (select the default profile first):

```powershell
$env:HINDSIGHT_EMBED_PROFILE = 'default'
Invoke-RestMethod http://127.0.0.1:8888/health
hindsight-embed daemon status
hindsight-embed daemon logs -n 50
```

The daemon binds `127.0.0.1:8888` only. Before reusing an occupied port the script requires the
Hindsight health payload (`status: healthy`, `database: connected`) and the expected daemon identity,
read from the listener's process command line. A healthy daemon is reused; a Hindsight daemon that is
unhealthy (for example after a broken embedded database) is stopped and started again, so it does not
block a rerun. A listener that cannot be identified as Hindsight is never terminated: the script names
the owning process and refuses. Stop that process or choose another port with `-ApiPort`, then update
the row or `coding-agent.json` to match.

### Persistence across a restart

The bootstrap's round-trip is immediate. To prove the database survives a daemon restart, use the
local REST API (the Windows `hindsight` CLI is unavailable; `hindsight-embed memory`/`bank` forward
to a CLI that is not installed). The daemon exposes its endpoints in `/openapi.json`; the relevant
ones are `/v1/default/banks/<bank>/memories` and `/v1/default/banks/<bank>/memories/recall`.

```powershell
$env:HINDSIGHT_EMBED_PROFILE = 'default'
$base = 'http://127.0.0.1:8888'
$bank = 'dsh-hindsight-persistence-check'
$marker = 'persistence-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$body = @{ items = @(@{ content = "The $marker marker proves persistence."; document_id = 'persistence-check' }) } | ConvertTo-Json -Depth 6
Invoke-RestMethod -Method Post -Uri "$base/v1/default/banks/$bank/memories" -ContentType 'application/json' -Body $body | Out-Null
$query = @{ query = "What is the $marker marker?"; max_tokens = 2000 } | ConvertTo-Json
$before = (Invoke-RestMethod -Method Post -Uri "$base/v1/default/banks/$bank/memories/recall" -ContentType 'application/json' -Body $query).results.text -join "`n"
if ($before -notmatch [regex]::Escape($marker)) { throw 'recall before restart failed' }
hindsight-embed daemon stop
if ($LASTEXITCODE -ne 0) { throw 'daemon stop failed' }
$stopDeadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $stopDeadline -and (Get-NetTCPConnection -LocalPort 8888 -State Listen -ErrorAction SilentlyContinue)) { Start-Sleep -Seconds 1 }
if (Get-NetTCPConnection -LocalPort 8888 -State Listen -ErrorAction SilentlyContinue) { throw 'daemon did not stop' }
$env:SSL_CERT_FILE = Join-Path $env:USERPROFILE '.hindsight\windows-certs.pem'
$env:REQUESTS_CA_BUNDLE = $env:SSL_CERT_FILE
hindsight-embed daemon start
if ($LASTEXITCODE -ne 0) { throw 'daemon start failed' }
$healthy = $false
$deadline = (Get-Date).AddMinutes(3)
while (-not $healthy -and (Get-Date) -lt $deadline) {
  try { if ((Invoke-RestMethod "$base/health" -TimeoutSec 5).status -eq 'healthy') { $healthy = $true } } catch {}
  if (-not $healthy) { Start-Sleep -Seconds 3 }
}
if (-not $healthy) { throw 'daemon did not become healthy' }
$after = (Invoke-RestMethod -Method Post -Uri "$base/v1/default/banks/$bank/memories/recall" -ContentType 'application/json' -Body $query).results.text -join "`n"
if ($after -notmatch [regex]::Escape($marker)) { throw 'recall after restart failed' }
```

A failure here means the database path changed or data was lost; check
`HINDSIGHT_EMBED_API_DATABASE_URL` and the daemon logs before continuing.

## Use from DeepSeek Harness

Install the setup bundle as usual and restart Harness. The plugin row is active by default; new
sessions in a git repository seed, recall, and retain automatically. The upstream plugin also
installs its `hindsight-coding-agent` companion skill in the shared skills root.

The first session in a repository can be slow while the daemon downloads its API/models and
seeds the repository. Memory calls fail open if the daemon is down: the Harness keeps working and
the plugin logs the failure; the default-on autostart below tries to bring it back, and
`& "$env:USERPROFILE\.hindsight\start-hindsight.ps1"` or `install.ps1 -HindsightOnly` remain the
manual paths.

## Durable memory export

Every bank is exported as JSON into a private Git repository, on by default. The 2026-10-29
incident that emptied the Harness home and the local database is what this protects against: the
repository lives outside both, and its Git history keeps every committed snapshot.

The exporter is part of `@dsh-studio/plugin-hindsight` and deliberately small:

- it runs every `export.intervalMinutes` minutes (default 5), after a session goes idle, and once
  best-effort when the Host disposes the plugin;
- it asks the local Hindsight API for the native bank transfer archive, unpacks it, and stores the
  entries verbatim under one folder per bank;
- it never blocks or fails a session: a missing server, a failed export, or a failed push is logged
  as `hindsight export: ...` and the next cycle retries;
- it registers no tool, command, or prompt section.

### Where it writes

The default target is `%USERPROFILE%\hindsight-export`. A target inside the Harness home or the
`pg0` database directory is refused, because the wipe that motivated the export took both.

The target directory and the remote are machine-local and never live in this repository. Write
`%USERPROFILE%\.dsh\hindsight-export.json`:

```json
{
  "dir": "<absolute target directory>",
  "remote": "<private remote URL>"
}
```

`dir` and `remote` are the machine-specific keys; the export switches below may also be set there
and win over the row. A tracked fragment or setup default that carries `export.dir` or
`export.remote` is rejected by `pnpm validate:repo`. `remote` is read only from this file, plus the
target repository's own origin when this file has no remote and that repository was written by the
exporter (see Git behavior); `dir` may also come from a machine-local profile patch, and this file's
`dir` wins when both are set.

The layout is one folder per bank plus an index:

```text
<target>/
  .git/
  index.json
  banks/<sanitized-bank>-<hash>/
    export.json
    manifest.json
    documents/000000.json
    documents/000001.json
    observations.json
    mental_models.json
    mental_model_history.json  # only with includeHistory
    knowledge_pages.json
    data/<table>.json
    data/async_operations.json # only with includeHistory
    history/<table>.json       # only with includeHistory
    attachments.json           # only with includeAttachments
    blobs/<ordinal>            # only with includeAttachments
```

- `index.json` lists every bank folder, its export time and operation, and the normalized content
  hash of the last snapshot.
- `export.json` is the exporter's metadata: the original bank id, export time and operation id,
  counts, archive schema version, the requested scope, and a SHA-256 for every stored entry. The
  folder name is a reversible sanitization plus an id hash because bank ids contain `:`; restore
  reads the original id from `export.json`, never from the folder name.
- Archive entries are stored byte for byte (`manifest.json` is the transfer manifest), so an import
  consumes exactly what Hindsight produced.
- Embeddings are never exported. Hindsight recomputes them on import, so a restore costs CPU time
  but no model tokens.
- History and attachments are off by default. `includeHistory` covers the audit log and LLM request
  log (`history/**`), each mental model's refresh history (`mental_model_history.json`), and the
  server's operation log (`data/async_operations.json`): the entries that grow with every cycle, so
  the default snapshot carries the memory itself rather than the logs about it. Attachments travel
  with the data section on the wire, so the exporter strips `attachments.json` and `blobs/**` unless
  `includeAttachments` is on.

### Git behavior

- A dedicated repository: the exporter runs `git init` (and adds the remote) when the target is
  empty, or clones the configured remote when the directory is missing.
- Commits use the fixed identity `Hindsight Export <hindsight-export@localhost>`; your own Git
  identity is never borrowed.
- A snapshot is committed only when its normalized content changes (key order and array order are
  normalized, `exported_at` is ignored), so an unchanged bank produces no commit and no push.
- After every cycle the exporter packs loose objects once they exceed 500 (`git count-objects`, then
  `git repack -d`), changed snapshot or not, so the repository cannot accumulate the unpacked
  revisions a commit-only policy leaves between manual cleanups.
- With a remote configured and `autoPush` on, the commit is pushed without force. A failed push
  keeps the local commit and is retried on a later cycle, including cycles where the content did
  not change. A diverged remote is reconciled with fetch and rebase; a conflict stops the push and
  is reported. A push whose objects would carry a blob over 100 MB is skipped and reported instead:
  GitHub rejects such a blob, the local commit stays, and a later cycle pushes once the oversized
  object is no longer in the unpushed range — retrying it would rebuild a multi-gigabyte pack every
  cycle. A push whose range cannot be inspected is skipped for the same reason.
- Git runs headless: `GIT_TERMINAL_PROMPT=0`, Git Credential Manager in non-interactive mode, and a
  failing askpass helper, so no credential dialog can block a cycle. Authentication comes from the
  existing Git credential helper or SSH agent.
- One writer at a time: a lock file inside the repository serializes cycles across Host processes,
  and an abandoned lock is taken over after fifteen minutes.
- A machine-local `remote` that disappears (a wiped or reset Harness home) does not turn a
  publishing export into a silent local one: when the target repository was written by the exporter,
  its own `origin` is adopted as the remote and the cycle reports it. A repository whose last commit
  is not the exporter's is never adopted, so pointing `dir` at a source checkout cannot push it.
- A stale `.git/index.lock` left by a killed Git is removed once it is older than ten minutes, so an
  interrupted commit cannot stop every later cycle; the cycle reports the removal. A younger lock is
  left alone because a live Git may still hold it.
- With `autoPush` on and no remote at all, every cycle reports `snapshots stay local`, so the log
  always says that the backup does not leave this machine.

### Repository size

The snapshot is bounded by the memory itself: documents, facts, observations, mental models,
knowledge pages, directives, webhooks, and bank configuration. The exporter does not truncate
memory, only the logs about it, and every cycle packs what it wrote.

A repository written by an earlier version that still carried the per-model refresh history can be
reclaimed once. Stop every exporter that targets the repository first — close Harness and let any
in-flight or shutdown export finish — because `git gc --prune=now` deletes objects an export in
progress has written but not yet committed. Then run, with no export running:

```powershell
git -C "<export dir>" gc --prune=now
git -C "<export dir>" count-objects -vH
```

Start Harness again afterwards; the next cycle exports the current memory and packs as usual.

If an oversized snapshot did reach the remote, only a rewritten history removes those blobs: they
stay in every clone and on the hosting side. The export is a backup of the current memory, not an
audit archive, so replacing the remote branch with the current snapshot is a legitimate way back.

### Server-side archive

The transfer archive the exporter downloads is not the durable copy. The server stores it under
`file_storage` as `banks/<bank>/exports/<operation>/transfer.zip`, and the completed `export_bank`
operation row is its only handle. The exporter deletes that operation as soon as the bytes are in
hand, before unpacking, committing, or pushing, so a malformed archive or a failed commit and push
cannot leave it behind.

- Cleanup needs the pinned server. Hindsight 1.1.0's
  `DELETE /v1/default/banks/<bank>/operations/<id>/delete` removes the operation row and then the
  archive's manifest and chunk rows. A server that answers 404 or 405 for the operation routes is
  reported once as `hindsight export: archive cleanup unavailable: ...`, and export continues.
- A failed delete is logged as `hindsight export: archive cleanup for bank "<id>" failed: ...`,
  never fails a cycle, and is retried by the next one.
- Each cycle also sweeps completed `export_bank` operations that finished more than an hour ago, at
  most one page of 100 per bank, so the backlog left by earlier versions or by a crash between
  download and delete drains without a burst of requests. The grace period leaves an export that
  another Host process, or a manual export from the control plane, is still downloading untouched.
- Operation retention does not replace this. Retention prunes operation rows, and 1.1.0 also deletes
  the archives of rows it still holds, but no retention setting can find an archive whose operation
  row is already gone.

To check the server payload, run this against the daemon's database. The instance file supplies the
connection values, so no machine-specific path or credential is stored here:

```powershell
$pg0 = Get-Content "$env:USERPROFILE\.pg0\instances\hindsight-embed-default\instance.json" | ConvertFrom-Json
$env:PGPASSWORD = $pg0.password
$psql = Get-ChildItem (Join-Path $pg0.installation_dir '*\bin\psql.exe') |
  Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
& $psql -w -h 127.0.0.1 -p $pg0.port -U $pg0.username -d $pg0.database -c @"
SELECT count(*) AS archive_rows,
       pg_size_pretty(coalesce(sum(octet_length(data)), 0)) AS archive_bytes
FROM file_storage
WHERE storage_key LIKE 'banks/%/exports/%';
SELECT pg_size_pretty(pg_total_relation_size('file_storage')) AS relation_size;
"@
```

`archive_rows` should stop growing and return to the exports still in flight. `relation_size` does
not drop when rows are deleted: autovacuum reuses the space, and the operating system gets it back
only after a rewrite.

The server deletes the operation row before it reclaims the archive, and swallows a storage failure,
so an acknowledged delete can leave a blob no row names. Neither the exporter nor retention can find
that one again. Look for the server's `Failed to delete export archive <storage_key>` warning in
`%USERPROFILE%\.hindsight\daemon.log`, and use the count above to see what it left. To drop every
stored export archive and return the disk space, run these while no export is in flight (the
exporter rebuilds the archive from memory on its next cycle):

```powershell
& $psql -w -h 127.0.0.1 -p $pg0.port -U $pg0.username -d $pg0.database -c "DELETE FROM file_storage WHERE storage_key LIKE 'banks/%/exports/%';"
& $psql -w -h 127.0.0.1 -p $pg0.port -U $pg0.username -d $pg0.database -c "VACUUM (FULL) file_storage;"
```

`VACUUM (FULL)` rewrites the table, so it needs free disk space about the size of `file_storage`.

### Configuration

| Key                  | Default | Meaning                                                                                              |
| -------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `enabled`            | `true`  | Export at all; `false` stops every write and Git command.                                            |
| `dir`                | -       | Target directory; machine-local file and profile patch only.                                         |
| `intervalMinutes`    | `5`     | Minutes between automatic cycles.                                                                    |
| `autoCommit`         | `true`  | Commit a changed snapshot.                                                                           |
| `autoPush`           | `true`  | Push after a commit when a remote is configured.                                                     |
| `includeHistory`     | `false` | Also carry the audit log, the LLM request log, the per-model refresh history, and the operation log. |
| `includeAttachments` | `false` | Also carry attachment rows and bytes.                                                                |
| `importOnEmpty`      | `false` | Log a restore hint when the server lists no banks; never imports.                                    |

The row configuration is a complete object, so a profile override restates every key it keeps:

```yaml
- id: dsh-studio-hindsight
  config:
    serverMode: self-hosted
    apiUrl: http://127.0.0.1:8888
    autostart: true
    export:
      enabled: true
      intervalMinutes: 15
      autoCommit: true
      autoPush: false
      includeHistory: false
      includeAttachments: false
      importOnEmpty: false
```

To turn the export off without touching the row, add `"enabled": false` to
`%USERPROFILE%\.dsh\hindsight-export.json`. Nothing is written, no Git command runs, and memory
keeps working.

### Privacy boundary

Memory contains conversation text, code, and whatever else a session retained, and it can contain
secrets. The export is a copy of that data:

- keep the remote **private**; there is no automatic push without a configured remote;
- history and attachments stay off unless you enable them;
- the remote URL and Git credentials never enter this repository; they live in the machine-local
  file and your Git credential store;
- the target directory holds plain JSON: anyone who can read it, or the remote, can read the
  memory. Full-disk or repository access control is the protection.

### Credentials

The exporter never asks for a credential and never stores one. Before enabling auto-push, make sure
the Git credential helper or SSH agent already authorizes the private remote for your user, for
example by pushing a commit by hand once:

```powershell
git -C "$env:USERPROFILE\hindsight-export" push origin HEAD
```

If that works without a prompt, the exporter will push too. A push that fails for authentication or
network reasons is retried later; the local commits are kept.

The installer's Hindsight phase performs the same check when it configures a remote: it runs a
`git push --dry-run` from a throwaway repository and refuses the setup if the remote rejects it. The
dry run writes nothing to the remote, but it does exercise the credential helper or SSH agent, so a
credential cached during setup lets the headless exporter push without a prompt. `-SkipVerify`
bypasses this check together with the key and retain/recall checks.

## Restore from the export

`restore-hindsight.ps1` rebuilds each bank's transfer archive from the stored JSON, verifies the
manifest and every checksum, imports it through the local API, and compares the imported counts
with the manifest. It never touches the live Harness home; it only reads the export tree and talks
to the daemon you point it at.

Restore is deliberately manual. A deliberately deleted bank must not silently return, so nothing
imports automatically.

### Procedure

```powershell
# 1. Inspect. Rebuilds and validates every archive, changes no bank, sends no request.
pwsh -NoProfile -File restore-hindsight.ps1 -From "$env:USERPROFILE\hindsight-export" -DryRun

# 2. Restore every bank into a fresh database from the local copy.
pwsh -NoProfile -File restore-hindsight.ps1 -From "$env:USERPROFILE\hindsight-export"

# 3. Or restore from the private remote when the local copy is gone.
pwsh -NoProfile -File restore-hindsight.ps1 -Repo "<private remote URL>"

# 4. One bank, under a different id.
pwsh -NoProfile -File restore-hindsight.ps1 -From "$env:USERPROFILE\hindsight-export" `
  -Bank "coding-agent::repo" -TargetBank "coding-agent::repo-restored"

# 5. Recover the documents of one bank into an existing bank.
pwsh -NoProfile -File restore-hindsight.ps1 -From "$env:USERPROFILE\hindsight-export" `
  -Bank "coding-agent::repo" -Mode merge
```

`restore` (the default) needs an absent target bank: the script refuses to write over an existing
one and names the merge option instead. The import is recorded against a temporary
`hindsight-restore-*` operation bank, which is deleted afterwards. `merge` imports documents into an
existing bank and skips conflicting document ids; it carries no bank configuration, mental models,
or knowledge pages.

| Option            | Meaning                                                                     |
| ----------------- | --------------------------------------------------------------------------- |
| `-From`           | Exported tree directory.                                                    |
| `-Repo`           | Private remote cloned to a temporary directory when the local copy is gone. |
| `-Bank`           | One or more bank ids; default is every bank in the tree.                    |
| `-Mode`           | `restore` (absent bank) or `merge` (existing bank, documents only).         |
| `-TargetBank`     | Restore target id; defaults to the archive's source bank. One bank only.    |
| `-DryRun`         | Verify, rebuild, and report only; no request, no bank change.               |
| `-IncludeHistory` | Also restore history when the archive carries it.                           |
| `-SkipVerify`     | Skip the post-import count comparison.                                      |
| `-ApiUrl`         | Endpoint; defaults to `HINDSIGHT_API_URL` or `http://127.0.0.1:8888`.       |
| `-ArchiveOut`     | With `-DryRun`, write each rebuilt `.zip` there for inspection or hand-off. |

Exit codes: `0` success, `1` usage or validation error, `2` target bank already exists (use
merge), `3` imported counts differ from the manifest, `4` daemon down and no `hindsight-admin`,
`5` import failure or timeout.

### When the daemon cannot start

The script checks `/health` first. When the daemon is down it runs the documented Hindsight-only
entry point (`setup-hindsight.ps1 -SkipVerify`, a forwarder to `install.ps1 -HindsightOnly`) only if
`hindsight-embed` is already installed (it never installs silently).
If that fails or the tool is missing, it falls back to the offline importer:

```powershell
hindsight-admin import-bank --archive "<kept archive>" --target-bank "<bank id>"
```

Without `hindsight-admin` the script prints that command together with the path of a kept archive
and exits `4`. Point it at the `pg0` instance's configured database like the other `hindsight-admin`
commands.

### Limitations

- `restore` restores whole banks only; `merge` recovers documents only.
- Facts are re-embedded on import: CPU time, no LLM tokens, no new facts.
- History and attachments are restored only if they were exported and requested.
- The daemon must be reachable, or `hindsight-admin` must be installed for the offline path.
- A failed push delays the remote copy; the local repository still has the snapshot.
- A very large bank still makes a large snapshot; the exporter bounds the logs, not the memory
  itself.

## Autostart

The Hindsight row defaults to `autostart: true`. When Harness loads the plugin and the effective
connection is self-hosted at the managed default-profile endpoint `http://127.0.0.1:8888`, the
wrapper checks `/health`. If the daemon is unhealthy, it runs the installer's `start-hindsight.ps1`
detached when that file exists (the script selects the default profile and the machine-local TLS
bundle), and otherwise spawns the installed `hindsight-embed daemon start` detached with those
settings. It does not wait, block startup, install the tool, or fail the session. The logon task from
the Hindsight phase is the primary reboot path; autostart is the self-healing fallback when the
daemon crashed, was stopped, or missed its start.

Turn it off in the profile patch (a row configuration replaces the whole object, so restate all
three keys):

```yaml
- id: dsh-studio-hindsight
  config:
    serverMode: self-hosted
    apiUrl: http://127.0.0.1:8888
    autostart: false
```

A top-level `"autostart": false` in `%USERPROFILE%\.hindsight\coding-agent.json` also disables it.
The check applies the `harnesses.dsh` override, then the explicit environment and row values; an
explicit `HINDSIGHT_DISABLED=true|1|yes|on` also stops it. Autostart never applies to Cloud, a
remote `apiUrl`, `serverMode: daemon`, a different loopback port, a disabled Hindsight config, or a
machine without the `hindsight-embed` tool. A `paths.<prefix>` or `banks.<bankId>` entry with a
connection or disabled override (including under `harnesses.dsh`) makes the Host-wide connection
unknowable, so autostart is skipped; use the logon task or a custom row in that case. A custom
`-ApiPort` from the Hindsight phase also skips plugin autostart; its logon task remains the start
path.

The `hindsight_diagnose` tool reports the resolved endpoint, config path, and whether a token is
configured. `hindsight_sync_status` reports whether the repository's memory is still being
seeded.

## Configuration precedence

1. A machine-local `%USERPROFILE%\.hindsight\coding-agent.json` (the file wins over the row).
2. Explicit `HINDSIGHT_*` environment variables.
3. The setup row defaults (`self-hosted`, `127.0.0.1:8888`).

For the export, `%USERPROFILE%\.dsh\hindsight-export.json` outranks the row's `export` block, which
outranks the defaults.

The row configuration is a complete object; a profile override must restate every key it keeps, for
example both `serverMode` and `apiUrl` (and the `export` block when the row sets one):

```yaml
- id: dsh-studio-hindsight
  config:
    serverMode: self-hosted
    apiUrl: http://127.0.0.1:9999
```

Do not put a token or key in the profile patch or repository files.

## Opt-out and rollback

Disable the row in the profile's own `cordis.patch.yml`:

```yaml
- id: dsh-studio-hindsight
  disabled: true
```

Fully restart Harness. The tools, injection, and retention stop; the upstream companion skill file
may remain under the shared agents skills root, so delete
`%USERPROFILE%\.agents\skills\hindsight-coding-agent` manually if you want it gone. Re-enabling
requires a full Harness restart because the upstream plugin caches workspace state and tool
registration per process. The local daemon and its data are independent of the DSH row; stop it
with `$env:HINDSIGHT_EMBED_PROFILE='default'; hindsight-embed daemon stop` if it is no longer
wanted.

The row can also be disabled through the machine-local config with `"disabled": true`, or left
mounted but inert while another server is used.

The export has its own switch: `"enabled": false` in `%USERPROFILE%\.dsh\hindsight-export.json`
(or the row's `export.enabled`) stops all writes and Git commands without affecting memory. Moving
or deleting the target directory only removes the export copy; the database is untouched. There is
no database migration to roll back.

## Cost and privacy

The daemon is local and loopback-bound; memory data stays on this PC. Fact extraction and
knowledge-page synthesis call the DeepSeek API configured in the profile, so automatic retention
and page refreshes consume DeepSeek tokens. A repo's first seed may also run the codebase survey;
set `codebaseSurvey` or the other upstream cost knobs in `coding-agent.json` if you want a quieter
profile. No Hindsight Cloud endpoint is used by the shipped default.

The export copies whatever memory holds — conversation text included — into a Git repository. It
consumes disk and Git history rather than tokens, and it is only as private as that repository and
directory. Keep the remote private and see [Privacy boundary](#privacy-boundary).

## Updating

The local runtime is pinned in `install.ps1` by `$ToolVersion = '1.1.0'` and
`$ApiVersion = '1.1.0'`; the profile records `HINDSIGHT_EMBED_API_VERSION` and the database URL.
To update the runtime, change both constants together, rerun the one-command installer (or
`install.ps1 -HindsightOnly`), and repeat the retain/restart/recall persistence check. Rerunning
keeps the pin and does not switch an existing database.

The exporter writes metadata schema version `1` (`export.json` and `index.json`), and
`restore-hindsight.ps1` refuses any other version instead of guessing. A future archive layout change
therefore needs a restore-side migration before old snapshots are dropped.

The DSH plugin package is pinned at `@vectorize-io/hindsight-coding-agents@0.8.2`. The canonical
pin validation treats `packages/plugin-hindsight/package.json` as the source of truth, requires the
root and generated setup declarations to match, and rejects ranges, `latest`, mutable tags, and
invalid SemVer. To update it, change the exact version in the plugin manifest and root
`package.json`, run `pnpm install`, `pnpm gen`, and `pnpm build`, then run `pnpm validate` and the
live retain/recall plus restart acceptance before publishing a new set release and tag. Do not
hand-edit the generated setup manifest or vendored tree. The documented installer URL targets
`main`, so a pinned-runtime change goes live only after the change is pushed.

## Do not combine wiring routes

The official `npx @vectorize-io/hindsight-coding-agents install dsh` route writes a home-level
`$DSH_HOME/cordis.patch.yml` row and stages its own runtime. The setup bundle ships its own row.
Use one route, not both, or Hindsight mounts twice. This setup uses the bundle row plus the local
`hindsight-embed` daemon.

## Upstream

- [Hindsight](https://github.com/vectorize-io/hindsight) (MIT for the coding-agent integration;
  the server is Apache-2.0).
- [Coding Agents integration](https://hindsight.vectorize.io/sdks/integrations/coding-agents).
- [Daemon CLI (`hindsight-embed`)](https://hindsight.vectorize.io/sdks/embed).
