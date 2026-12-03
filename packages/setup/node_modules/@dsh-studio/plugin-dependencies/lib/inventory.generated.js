export const INVENTORY = {
    "version": 1,
    "prerequisiteCoverage": [
        {
            "id": "openspec-cli",
            "document": "docs/install.md",
            "command": "npm install -g @fission-ai/openspec@1.15.0"
        },
        {
            "id": "uv",
            "document": "docs/install.md",
            "command": "`uv` on `PATH`"
        },
        {
            "id": "nuphus-mcp",
            "document": "docs/install.md",
            "command": "npm install -g @nuphus/nuphus-mcp"
        },
        {
            "id": "rtk",
            "document": "docs/rtk.md",
            "command": "rtk --version"
        },
        {
            "id": "python",
            "document": "docs/install.md",
            "command": "python -m playwright install chromium"
        },
        {
            "id": "playwright",
            "document": "docs/install.md",
            "command": "pip install playwright"
        },
        {
            "id": "ffmpeg",
            "document": "docs/install.md",
            "command": "ffmpeg"
        }
    ],
    "exclusions": {
        "build": [
            {
                "package": "@biomejs/biome",
                "reason": "Lint and format tooling; it never ships in a bundle."
            },
            {
                "package": "@deepseek-ai/cordis",
                "reason": "Type-checking peer only; the installed Harness provides Cordis."
            },
            {
                "package": "@deepseek-ai/dsh-error",
                "reason": "Build-time type source for a vendored copy; no shipped package imports it."
            },
            {
                "package": "@deepseek-ai/dsh-plugin-market-index",
                "reason": "Build-time validation of the release market artifact."
            },
            {
                "package": "@types/node",
                "reason": "Type declarations only."
            },
            {
                "package": "@types/react",
                "reason": "Type declarations only."
            },
            {
                "package": "@types/semver",
                "reason": "Type declarations only."
            },
            {
                "package": "esbuild",
                "reason": "Client-bundle build tool; the emitted bundle ships without it."
            },
            {
                "package": "semver",
                "reason": "Test oracle for the local range evaluator; no runtime import."
            },
            {
                "package": "tinyglobby",
                "reason": "Build-time glob helper for the scripts; no shipped package imports it."
            },
            {
                "package": "typescript",
                "reason": "Compiler only."
            },
            {
                "package": "vite",
                "reason": "Development host and client build tooling only."
            },
            {
                "package": "vitest",
                "reason": "Test runner only."
            }
        ],
        "host": [
            {
                "name": "Windows PowerShell 5.1+",
                "reason": "Shell requirement with neither a version the setup reads nor a command it runs; the installer checks it before changing anything."
            }
        ]
    },
    "rows": [
        {
            "id": "openspec-assets",
            "name": "OpenSpec assets",
            "group": "bundled",
            "shape": "release",
            "pinned": "1.15.0",
            "source": {
                "kind": "github",
                "repository": "Fission-AI/OpenSpec"
            },
            "owner": {
                "document": "packages/plugin-openspec/openspec.lock.json",
                "field": "upstream.version"
            },
            "update": {
                "class": "script",
                "command": "pnpm openspec:update --version {target}",
                "followUp": [
                    "Set the `openspec-assets` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Set the `openspec-cli` entry, its `prerequisiteCoverage` command (`npm install -g @fission-ai/openspec@{target}`), and the documented install command in `docs/install.md` to `{target}`.",
                    "Run `pnpm gen` and `pnpm build`.",
                    "Run `pnpm validate:repo`.",
                    "Commit the regenerated assets and lock, then release the version."
                ]
            },
            "risk": "The generated skill set changes; review the skill bodies and the documented CLI version together."
        },
        {
            "id": "openspec-cli",
            "name": "OpenSpec CLI",
            "group": "runtime",
            "shape": "release",
            "pinned": "1.15.0",
            "source": {
                "kind": "npm",
                "package": "@fission-ai/openspec"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "documented install command"
            },
            "update": {
                "class": "machine",
                "command": "npm install -g @fission-ai/openspec@{target}",
                "followUp": [
                    "Set the `openspec-cli` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Set the `openspec-assets` entry in the same inventory to `{target}` and run `pnpm openspec:update --version {target}` so the vendored assets and lock match.",
                    "Update the documented command in `docs/install.md` and the `prerequisiteCoverage` command to `npm install -g @fission-ai/openspec@{target}`.",
                    "Run `pnpm gen`, `pnpm build`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The CLI and the vendored skills must stay one version; a mismatch changes the skill behavior.",
            "presence": {
                "command": "openspec",
                "locations": [
                    "path"
                ]
            }
        },
        {
            "id": "ponytail-assets",
            "name": "Ponytail prompt",
            "group": "bundled",
            "shape": "release",
            "pinned": "5.3.2",
            "source": {
                "kind": "github",
                "repository": "DietrichGebert/ponytail"
            },
            "owner": {
                "document": "packages/plugin-ponytail/ponytail.lock.json",
                "field": "upstream.version"
            },
            "update": {
                "class": "script",
                "command": "pnpm ponytail:update --version {target}",
                "followUp": [
                    "Set the `ponytail-assets` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm gen` and `pnpm build`.",
                    "Run `pnpm validate:repo`.",
                    "Commit the regenerated prompt and lock, then release the version."
                ]
            },
            "risk": "The always-on ruleset changes for every session; review the vendored prompt diff."
        },
        {
            "id": "answer-page-assets",
            "name": "Answer page renderer",
            "group": "bundled",
            "shape": "release",
            "pinned": "0.5.10",
            "source": {
                "kind": "github",
                "repository": "QingYunA/answer-me-with-html"
            },
            "owner": {
                "document": "packages/plugin-answer-page/answer-page.lock.json",
                "field": "upstream.version"
            },
            "update": {
                "class": "script",
                "command": "pnpm answer-page:update --version {target}",
                "followUp": [
                    "Set the `answer-page-assets` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm gen` and `pnpm build`.",
                    "Run `pnpm validate:repo`.",
                    "Commit the regenerated renderer and lock, then release the version."
                ]
            },
            "risk": "The self-contained HTML renderer changes for every visual answer; review its emitted markup."
        },
        {
            "id": "huashu-design",
            "name": "huashu-design bundle",
            "group": "bundled",
            "shape": "commit",
            "pinned": "937113133ae446a69ea19d4ceed6cbd2ed3c7735",
            "source": {
                "kind": "github",
                "repository": "alchaincyf/huashu-design"
            },
            "owner": {
                "document": "dsh.json",
                "field": "installBundles.git[0]"
            },
            "update": {
                "class": "edit",
                "command": "Edit `dsh.json` and `install.ps1` (GitBundles): pin the bundle to {target}",
                "followUp": [
                    "Set the `huashu-design` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Compare the new upstream SKILL.md with the adapter description in `packages/plugin-huashu-design/src/host/index.ts` and re-sync it.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The upstream skill is Chinese-only; the adapter description and trigger words must move with the pin."
        },
        {
            "id": "hindsight-package",
            "name": "Hindsight coding agents",
            "group": "bundled",
            "shape": "release",
            "pinned": "0.8.2",
            "source": {
                "kind": "npm",
                "package": "@vectorize-io/hindsight-coding-agents"
            },
            "owner": {
                "document": "packages/plugin-hindsight/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `@vectorize-io/hindsight-coding-agents` pin to {target} in `packages/plugin-hindsight/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `hindsight-package` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.",
                    "Release the version that carries the new pin."
                ]
            },
            "risk": "The memory row mounts the package's DSH entry point; a new major can change its configuration schema."
        },
        {
            "id": "hindsight-embed",
            "name": "hindsight-embed tool",
            "group": "runtime",
            "shape": "release",
            "pinned": "1.1.0",
            "source": {
                "kind": "pypi",
                "package": "hindsight-embed"
            },
            "owner": {
                "document": "install.ps1",
                "field": "$ToolVersion and $ApiVersion"
            },
            "update": {
                "class": "edit",
                "command": "Edit `install.ps1` `$ToolVersion` and `$ApiVersion` to {target}, then run `install.ps1 -HindsightOnly`",
                "followUp": [
                    "Set the `hindsight-embed` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before rerunning the installer.",
                    "Change both `$ToolVersion` and `$ApiVersion` in `install.ps1`; the profile's `HINDSIGHT_EMBED_API_VERSION` must match.",
                    "Run the installer from an ordinary PowerShell window, not a Harness-hosted shell.",
                    "Confirm the pinned tool is installed, the daemon is healthy, and the profile API version matches the pin."
                ]
            },
            "risk": "The installer owns both version constants and the local daemon runtime; a mismatch leaves the daemon unable to connect, and a failed update leaves the previous tool installed.",
            "presence": {
                "command": "hindsight-embed",
                "locations": [
                    "home-bin",
                    "uv-tool-bin",
                    "uv-tool-venv",
                    "path"
                ]
            }
        },
        {
            "id": "fflate",
            "name": "fflate",
            "group": "bundled",
            "shape": "release",
            "pinned": "0.8.3",
            "source": {
                "kind": "npm",
                "package": "fflate"
            },
            "owner": {
                "document": "packages/plugin-hindsight/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `fflate` pin to {target} in `packages/plugin-hindsight/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `fflate` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The Hindsight export decompresses with it; a regression breaks memory import."
        },
        {
            "id": "mcp-client",
            "name": "MCP client SDK",
            "group": "bundled",
            "shape": "release",
            "pinned": "2.2.0",
            "source": {
                "kind": "npm",
                "package": "@modelcontextprotocol/client"
            },
            "owner": {
                "document": "packages/plugin-mcp-lazy/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `@modelcontextprotocol/client` pin to {target} in `packages/plugin-mcp-lazy/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `mcp-client` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.",
                    "Verify the lazy proxy still discovers and calls one server."
                ]
            },
            "risk": "The lazy MCP transport rides this SDK; a protocol change can break every MCP tool path."
        },
        {
            "id": "yaml",
            "name": "yaml",
            "group": "bundled",
            "shape": "release",
            "pinned": "2.9.1",
            "source": {
                "kind": "npm",
                "package": "yaml"
            },
            "owner": {
                "document": "packages/plugin-workflows/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `yaml` pin to {target} in `packages/plugin-workflows/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `yaml` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.",
                    "Run the workflows suite."
                ]
            },
            "risk": "Workflow definitions and patches are parsed with it; a parser change can reject existing files."
        },
        {
            "id": "schemastery",
            "name": "Schemastery",
            "group": "bundled",
            "shape": "release",
            "pinned": "3.18.5",
            "range": "~3.18.5",
            "source": {
                "kind": "npm",
                "package": "@deepseek-ai/schemastery"
            },
            "owner": {
                "document": "packages/plugin-codex-subagent/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `@deepseek-ai/schemastery` range to `~{target}` in `packages/plugin-codex-subagent/package.json`, then run `pnpm install`",
                "followUp": [
                    "Set the `schemastery` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` with range `~{target}` before regenerating.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The window follows the vendor's minor series; a widening needs a review of the fork's schema use."
        },
        {
            "id": "openai-codex",
            "name": "Codex CLI",
            "group": "bundled",
            "shape": "release",
            "pinned": "0.170.0",
            "source": {
                "kind": "npm",
                "package": "@openai/codex"
            },
            "owner": {
                "document": "packages/plugin-codex-subagent/package.json",
                "field": "dependencies"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `@openai/codex` pin to {target} in `packages/plugin-codex-subagent/package.json` and `NOTICE`, then run `pnpm install`",
                "followUp": [
                    "Set the `openai-codex` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Set the bundled `@openai/codex` version of the `codex-fork` row and its NOTICE to `{target}`.",
                    "Run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.",
                    "Verify the bundled platform binary runs the fork provider."
                ]
            },
            "risk": "The fork runs the bundled binary; a CLI protocol change can break the subagent provider."
        },
        {
            "id": "codex-fork",
            "name": "subagent-codex fork",
            "group": "bundled",
            "shape": "fork",
            "pinned": "0.2.1-rc.3",
            "source": {
                "kind": "npm",
                "package": "@deepseek-ai/dsh-subagent-codex"
            },
            "owner": {
                "document": "packages/plugin-codex-subagent/NOTICE",
                "field": "fork version"
            },
            "update": {
                "class": "edit",
                "command": "Rebase `packages/plugin-codex-subagent` onto `@deepseek-ai/dsh-subagent-codex` {target} with the fork README procedure",
                "followUp": [
                    "Set the `codex-fork` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Update `NOTICE` and the bundled `@openai/codex` pin together.",
                    "Run the fork tests, then `pnpm build`, `pnpm gen`, and `pnpm validate:repo`."
                ]
            },
            "risk": "The fork carries local binary-resolution patches; a rebase can lose them silently.",
            "fork": {
                "upstream": "@deepseek-ai/dsh-subagent-codex",
                "notice": "packages/plugin-codex-subagent/NOTICE",
                "bundled": [
                    {
                        "package": "@openai/codex",
                        "version": "0.170.0"
                    }
                ]
            }
        },
        {
            "id": "serena-agent",
            "name": "serena-agent",
            "group": "runtime",
            "shape": "release",
            "pinned": "1.7.0",
            "source": {
                "kind": "pypi",
                "package": "serena-agent"
            },
            "owner": {
                "document": "packages/setup/defaults.yml",
                "field": "dsh-studio-mcp-lazy serena-agent pin"
            },
            "update": {
                "class": "edit",
                "command": "Edit the `serena-agent==` pin to {target} in `packages/setup/defaults.yml`",
                "followUp": [
                    "Set the `serena-agent` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Run `pnpm gen` and `pnpm validate:repo`.",
                    "Release the version that carries the new pin, then restart the app."
                ]
            },
            "risk": "A major update changes the lazy Serena entry point; the MCP tools may stop loading."
        },
        {
            "id": "dsh-engine",
            "name": "DeepSeek Harness",
            "group": "engine",
            "shape": "range",
            "pinned": null,
            "range": ">=0.2.2-rc.2 <0.3.0",
            "includePrerelease": true,
            "runtime": "dsh",
            "source": {
                "kind": "github",
                "repository": "deepseek-ai/deepseek-harness"
            },
            "owner": {
                "document": "dsh.json",
                "field": "enginesDsh"
            },
            "update": {
                "class": "machine",
                "command": "Update DeepSeek Harness to a runtime inside {range}",
                "followUp": [
                    "Restart the application after the update.",
                    "Run `pnpm validate:repo`."
                ]
            },
            "risk": "The app owns the runtime; an update outside the window is unsupported and is reported as needs attention, never as current.",
            "covers": {
                "@deepseek-ai/dsh-brand": "0.2.2-rc.2",
                "@deepseek-ai/dsh-sdk-protocol": "0.2.2-rc.2"
            }
        },
        {
            "id": "node",
            "name": "Node.js",
            "group": "engine",
            "shape": "range",
            "pinned": null,
            "range": ">=24.18.0 <25",
            "runtime": "node",
            "source": {
                "kind": "nodejs"
            },
            "owner": {
                "document": "package.json",
                "field": "engines.node"
            },
            "update": {
                "class": "machine",
                "command": "Install a Node runtime inside {range}",
                "followUp": [
                    "Restart the application on the new runtime."
                ]
            },
            "risk": "A runtime outside the window is unsupported; the row turns current again without a release once the runtime moves back inside it."
        },
        {
            "id": "pnpm",
            "name": "pnpm",
            "group": "engine",
            "shape": "release",
            "pinned": "11.28.5",
            "range": ">=11.28.5 <12",
            "source": {
                "kind": "npm",
                "package": "pnpm"
            },
            "owner": {
                "document": "package.json",
                "field": "packageManager"
            },
            "update": {
                "class": "machine",
                "command": "npm install --global pnpm@{target}",
                "followUp": [
                    "Set the `pnpm` entry in `packages/plugin-dependencies/dependencies.yml` to `{target}` before regenerating.",
                    "Edit `package.json` `packageManager` to the same version.",
                    "Run `pnpm install` to regenerate the lockfile."
                ]
            },
            "risk": "The package manager pin moves with every workspace; an older pnpm cannot read the new lockfile."
        },
        {
            "id": "uv",
            "name": "uv",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "astral-sh/uv"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "Prerequisites"
            },
            "update": {
                "class": "machine",
                "command": "Install uv from https://docs.astral.sh/uv/",
                "followUp": [
                    "Rerun `install.ps1` to provision the Hindsight runtime."
                ]
            },
            "risk": "The installer skips the Hindsight phase when uv is missing, with a warning and no profile change.",
            "presence": {
                "command": "uv",
                "locations": [
                    "path",
                    "home-bin"
                ]
            }
        },
        {
            "id": "nuphus-mcp",
            "name": "Nuphus MCP",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "npm",
                "package": "@nuphus/nuphus-mcp"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "MCP servers"
            },
            "update": {
                "class": "machine",
                "command": "npm install -g @nuphus/nuphus-mcp",
                "followUp": [
                    "Restart the app so the lazy proxy spawns the new binary."
                ]
            },
            "risk": "The setup launches whichever `nuphus-mcp` the PATH resolves; it pins neither the version nor the install.",
            "presence": {
                "command": "nuphus-mcp",
                "locations": [
                    "path"
                ]
            }
        },
        {
            "id": "rtk",
            "name": "rtk",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "rtk-ai/rtk"
            },
            "owner": {
                "document": "docs/rtk.md",
                "field": "Install rtk first"
            },
            "update": {
                "class": "machine",
                "command": "Install rtk from the project installation guide (winget or Homebrew)",
                "followUp": [
                    "Run `rtk --version` and `rtk gain`."
                ]
            },
            "risk": "The guidance plugin keeps working without rtk; the model falls back to native commands.",
            "presence": {
                "command": "rtk",
                "locations": [
                    "path"
                ]
            }
        },
        {
            "id": "python",
            "name": "Python",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "python/cpython"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "huashu-design"
            },
            "update": {
                "class": "machine",
                "command": "Install Python 3 from https://www.python.org/downloads/",
                "followUp": [
                    "Run `python -m playwright install chromium`."
                ]
            },
            "risk": "The huashu-design export scripts need it; a missing interpreter fails the export instead of the app.",
            "presence": {
                "command": "python",
                "locations": [
                    "path"
                ]
            }
        },
        {
            "id": "playwright",
            "name": "Playwright",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "microsoft/playwright"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "huashu-design"
            },
            "update": {
                "class": "machine",
                "command": "pip install playwright, then python -m playwright install chromium",
                "followUp": [
                    "Verify a screenshot and a PPTX export."
                ]
            },
            "risk": "Screenshots and MP4 rendering need a Chromium Playwright can launch; the skill reports the missing capability.",
            "presence": {
                "command": "playwright",
                "locations": [
                    "path"
                ]
            }
        },
        {
            "id": "ffmpeg",
            "name": "ffmpeg",
            "group": "runtime",
            "shape": "presence",
            "pinned": null,
            "source": {
                "kind": "github",
                "repository": "FFmpeg/FFmpeg"
            },
            "owner": {
                "document": "docs/install.md",
                "field": "huashu-design"
            },
            "update": {
                "class": "machine",
                "command": "Install ffmpeg and put it on PATH",
                "followUp": [
                    "Verify a video export with audio."
                ]
            },
            "risk": "Video export renders without audio when ffmpeg is missing; the skill reports the limit.",
            "presence": {
                "command": "ffmpeg",
                "locations": [
                    "path"
                ]
            }
        }
    ]
};
