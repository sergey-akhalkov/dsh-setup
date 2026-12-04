# Proposal

## Why

`@dsh-studio/plugin-answer-page` is mounted and its `answer-me-with-html` skill is listed in every
session, but in real coding work it is never used. Its whole trigger is one catalog line that competes
with always-on rules ("smallest change", "no extra features"), and the render flow lives in a skill
body that only loads after the model has already chosen not to use it. The 2026-11-13
`widen-answer-page-policy` change recorded the same complaint and widened only that line; it did not
change the outcome. This change gives the trigger the same always-on mechanism that makes the RTK and
Serena rules fire, and removes two repository contradictions that point away from the page.

## What Changes

- `@dsh-studio/plugin-answer-page` registers one short always-on system-prompt section
  (`dsh-studio:answer-page`, order 140) that tells the agent, before composing a reply, to load the
  skill and render one page for a flow, architecture, comparison of three or more options, hierarchy,
  ranked findings, or state machine, even when the user did not ask. The section keeps text for small
  talk, a one-line fact, a code-change reply that is only a diff, a delegated report, and a plain-text
  request, and states that "stop answer pages" suspends it for the session.
- The plugin gains an `alwaysOn?: boolean` switch (default on): `alwaysOn: false` registers the skill
  and no section. Disabling or uninstalling the row still removes both.
- The plugin adds `@deepseek-ai/dsh-system-prompt` as a dev-only dependency for the prompt-section
  type, as the RTK and Serena plugins already do; runtime and peer dependencies are unchanged.
- The catalog description drops "No always-on mode" and replaces "pure code answers" with "a
  code-change reply that is only a diff"; the loaded adapter policy uses the same exclusion. The
  upstream `[answer-me-with-html always-on]` reminder stays disabled.
- The `answer-page` setup row mounts the section beside the skill; the generated setup patch and
  vendored package tree are regenerated.
- The `answer-pages` spec gains the always-on trigger section requirement, and the `session-guidance`
  bounded-prompt-cost requirement documents the new 150-estimated-token budget; a plugin budget test
  measures the registered section.
- `AGENTS.md` excepts the ephemeral `.tmp/answers/` page from its "owner-open files never in `.tmp`"
  rule and is trimmed to stay within 16,000 bytes; the docs, README, and market locale describe the
  new shape.
- No renderer, vendored asset, upstream pin, tool, Client half, intake/review/archive gate, or storage
  changes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `answer-pages`: the plugin must register the always-on trigger section and the `alwaysOn` opt-out;
  the page trigger stays proactive, and the simple-answer exclusion is narrowed to a diff-only
  code-change reply.
- `session-guidance`: the bounded per-section prompt cost adds the answer-page trigger at 150
  estimated tokens; the existing always-on contribution and suspension rules apply to it.

## Impact

- `packages/plugin-answer-page/src/host/index.ts`, its provider test, and a new budget test;
  `packages/plugin-answer-page/package.json` and `pnpm-lock.yaml` for the dev-only prompt type;
  `packages/plugin-answer-page/lib/**` through `pnpm build`.
- `packages/setup/defaults.yml`, the generated `packages/setup/cordis.patch.yml`, and the vendored
  `packages/setup/node_modules/@dsh-studio/plugin-answer-page/**` through `pnpm gen`.
- `docs/plugins.md`, `docs/answer-pages.md`, `README.md`, `packages/plugin-answer-page/locale/en.json`.
- `openspec/specs/answer-pages/spec.md` and `openspec/specs/session-guidance/spec.md` through the
  delta specs.
- `AGENTS.md`; acceptance runs in a dev/throwaway profile, never the live desktop profile.
