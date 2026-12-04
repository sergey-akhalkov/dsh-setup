# Design

## Context

See [proposal.md](proposal.md) — Why. The plugin currently contributes one catalog description line;
the render flow lives in the skill body that loads only after the skill is chosen. In this profile
the mechanisms that fire are always-on system-prompt sections (Ponytail 100, working principles 110,
RTK 120, Serena 130), not catalog lines. The `session-guidance` spec already constrains every
always-on contribution: an `alwaysOn` opt-out that removes only the section, a suspension sentence, no
phantom command, and a documented estimated-token budget. `AGENTS.md` is 15,987 of 16,000 bytes and
its owner-file rule currently forbids the `.tmp/answers/` path the answer-pages spec requires.

## Goals / Non-Goals

**Goals:**

- Make the trigger a prompt instruction at reply-composition time, sized and tested like the other
  always-on sections.
- Keep the policy narrow: a page for a diagram-shaped reply, text for routine code work.
- Satisfy the existing always-on contribution rules (switch, suspension, budget) without expanding
  the plugin beyond one section and one skill.
- Remove the repository's `.tmp` contradiction so the documented render path is usable.

**Non-Goals:**

- No renderer, vendored asset, upstream pin, tool, Client half, or storage change.
- No page for every answer and no automatic video.
- No change to the intake, review, or archive gates.
- No second prompt section or a new always-on contract elsewhere.

## Decisions

### An always-on section, not another catalog line

The catalog line was already widened in 2026-11-13 and did not fire. A section is an instruction
present when the reply is composed; a catalog line is an option read before the model knows the render
flow. The plugin therefore gains `inject: ['skills', 'systemPrompt']` and registers one section in
`apply`. Alternatives — catalog-only (already failed), an `AGENTS.md` rule only (repository-local, no
effect on other workspaces, file at its cap), a new tool (contradicts the skill-only shape and still
requires a reply-time choice), a host hook (none exists) — are rejected.

This deliberately reverses the 2026-11-13 non-goal "no system-prompt section". The owner selected
this route after the recorded evidence that the catalog-only lever did not change organic behavior.

### The section is a decision gate, not the render recipe

Name `dsh-studio:answer-page`, order 140 (after Serena), `interpolate: false`. Exact text:

```
Answer pages: before composing the reply, check its shape. When the reply will explain a flow,
architecture, request path, comparison of three or more options, hierarchy, ranked findings, or a
state machine, load the answer-me-with-html skill and render one page even when the user did not ask
for one; then call `present` and keep the reply to a few lines with the page link. Keep the answer
in text for small talk, a one-line fact, a code-change reply that is only a diff, a delegated report,
or a request for plain text. Say "stop answer pages" to suspend this for the rest of the session.
```

It names no `-o`, `AM_HOME`, or `AM_NO_UPDATE_CHECK=1`; the skill body plus adapter note stay
authoritative, so the section does not drift when the render flow changes. It states suspension in
plain wording, as the `session-guidance` suspension requirement demands.

The section type is imported from `@deepseek-ai/dsh-system-prompt`, which the RTK and Serena plugins
already use. The answer-page package adds it as a dev-only dependency (`0.2.2-rc.2`, the same version
as those two plugins) so `ctx.systemPrompt` is typed; runtime and peer dependencies stay unchanged, and
the shipped `lib/**` remains the same prebuilt form.

### `alwaysOn` is a required switch

`apply(ctx, { alwaysOn?: boolean } = {})` registers the skill provider always and the section unless
`alwaysOn === false`. This satisfies the `session-guidance` "Always-on ruleset contribution" scenario:
the switch removes only the section, and the skill remains cataloged and loadable. No key is added to
`packages/setup/defaults.yml`; the default is on, and a profile patch can turn it off. Disabling or
uninstalling the row still removes both.

### Budget: 150 estimated tokens, measured

The section is paid on every step. The drafted text is about 430 bytes (~110 estimated tokens). Set
the documented budget at 150 estimated tokens (600 bytes; one token is a quarter of the UTF-8 byte
count), below RTK's 300 and Serena's 200. Add `packages/plugin-answer-page/test/budget.test.ts` that
renders the registered section and fails above the budget. Modify the `session-guidance` "Bounded
prompt cost" requirement to list the answer-page budget; the docs state the number.

### Align the exclusion wording

The catalog description drops "No always-on mode" and switches "pure code answers" to "a code-change
reply that is only a diff"; the loaded adapter policy uses the same phrase. This stops the default
"this is a coding task, so skip" classification while keeping small talk, one-line facts, delegated
reports, and plain-text requests out. The loaded text keeps "Do not enable the upstream
`[answer-me-with-html always-on]` reminder"; the section is a deployment trigger with exclusions, not
the upstream always-on mode.

### The `.tmp/answers/` exception in AGENTS.md

The page is an ephemeral, re-renderable preview rather than a durable deliverable; `.tmp/answers/` is
its documented home. Add the exception to the owner-file bullet in `AGENTS.md` and tighten that
bullet's wording so the file stays at or below `INSTRUCTION_FILE_BUDGET_BYTES` (16,000). The
instruction-budget test and `pnpm validate:repo` prove the size. Moving pages to `.dsh/design/` is
rejected: the spec and docs already promise `.tmp/answers/`, and the page is scratch.

### Setup row and generated artifacts

`packages/setup/defaults.yml` row `answer-page` gains `mounted.section: "dsh-studio:answer-page"`
beside `mounted.skill`, and its trigger text mentions the assembled rule. `pnpm build` rebuilds
`packages/plugin-answer-page/lib/**`; `pnpm gen` regenerates the setup patch and the vendored package
tree. The row stays a single `kind: guidance` row; the setup bundle stays pure.

## Risks / Trade-offs

- **Over-rendering** -> the section keeps explicit exclusions, the user can say "stop answer pages",
  and `alwaysOn: false` or a disabled row removes it. Acceptance checks one complex and one simple
  answer.
- **Per-step token cost** -> capped at 150 estimated tokens by a test and the spec, and the section
  carries no render recipe.
- **Reversing a recorded decision** -> the design names the 2026-11-13 rationale and the new evidence;
  the owner approved this route.
- **AGENTS.md budget** -> the exception is measured by the existing budget check; the same bullet is
  trimmed.
- **Conflict with "smallest change"** -> the section states that the page is the reply format for a
  diagram-shaped answer, not an extra artifact; routine code replies stay text.
- **Test pins** -> the description, adapter, `inject`, and section assertions change in the same
  commits as the source, so no intermediate red state.

## Migration Plan

No data, storage, or install-time change. Apply the text and plugin changes, run `pnpm build` and
`pnpm gen`, then commit the generated output. Roll back quickly with `alwaysOn: false` in the profile
patch, or revert the plugin/docs commit and rerun the build/gen. Disabling the row removes the section
and the skill.

## Open Questions

None. The exact section text, catalog description, budget, and spec scenarios are fixed in the delta
specs and the interface draft; if the spec review requires a different budget, the spec, docs, and test
change together.
