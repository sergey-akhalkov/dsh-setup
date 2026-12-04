# Proposal

## Why

A Session can keep running a background job after its agent turn ends. The Session list derives its activity dot only from agent status, so the owning row looks idle while the job continues. The only evidence is the `N background jobs` control inside that Session's header, which is invisible from the list, so a user can conclude that no Session is working anywhere.

## What Changes

- Add `@dsh-studio/plugin-live-jobs`, a small Client plugin that seats a non-interactive ongoing indicator in a Session row's leading cell while the Session owns at least one running or stopping background job.
- The indicator reuses the shell's ongoing spinner and the existing `sidebar.session.row.leading` seat, so it follows the same placement rules as the active-schedule clock and the review mark.
- Count only jobs owned by that Session. Settled jobs, another Session's jobs, and unowned jobs render no mark.
- Stay inert when the Client jobs service is absent, and release the per-row roster watch when the row unmounts.
- Regenerate the setup bundle and document the plugin in the root README.

## Capabilities

### New Capabilities
- `session-live-jobs`: The Session list marks a Session that owns live background jobs.

### Modified Capabilities
- None.

## Impact

- New package `packages/plugin-live-jobs`: inert Host half, Client half in `sidebar.session.row.leading`.
- Root `tsconfig.json` project reference and the root README plugin table.
- Generated setup artifacts: the plugin patch, the setup patch, the setup manifest, and the vendored copy.
- Runtime use of the existing Client `jobs` service (`@deepseek-ai/dsh-api-job-controller`); no DSH core change.
