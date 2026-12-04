# Design

## Context

- The Session list derives its activity dot from agent status: the Host emits `api-session/status` with `agent.status === 'running'`, and `dsh-client-ui-workspace` renders the ongoing spinner only while `node.running` is true.
- Background jobs live in the separate Client `ctx.jobs` service. `watchRows(sessionId)` mirrors the jobs one Session can see, and each row carries `owner`, `status`, and its labels. Live statuses are `running` and `stopping`.
- The shell already seats active-schedule and review marks in `sidebar.session.row.leading`; the seat renders only while the row's primary status is idle.
- A job may outlive its turn: the agent goes idle, and the job's completion notice wakes a later turn. `running` also selects message placement (`steer` versus queue), so it must not mean "job alive". See `proposal.md` for the motivation.

## Goals / Non-Goals

Goals: mark owned live jobs on the Session list; reuse the existing seat, spinner, and jobs roster; keep the shell untouched; fail open without the jobs service.

Non-goals: no change to agent status or session running semantics; no global job roster or Host API; no marker on search results; no marker for unowned jobs.

## Decisions

1. **A new Client plugin, not a shell change.** The shell ships inside the installed app, so this repository cannot patch it. The `sidebar.session.row.leading` seat is a public extension point, and the setup bundle can ship a plugin.
2. **Seat the mark in `sidebar.session.row.leading`.** The active-schedule clock and the review mark use the same seat. The seat's idle-only rule keeps a pending interaction, running activity, or unviewed completion authoritative without extra ordering logic.
3. **Watch only the rendered Session.** The component calls `ctx.jobs.watchRows(sessionId)` in an effect scoped to the row, and counts rows where `owner === sessionId` and status is `running` or `stopping`. This needs no new Host endpoint, and the reference-counted roster stream is released on unmount.
4. **A local structural type for the jobs service.** The Client half consumes only `state` and `watchRows`; pinning the full `@deepseek-ai/dsh-api-job-controller` types would couple the plugin to a version the plugin does not otherwise use. The guard treats the service as absent when the context does not expose it.
5. **Fail open.** When the jobs service, slot registry, or locale service is absent, the plugin logs nothing and registers nothing.

## Alternatives Considered

- **Extend `SessionSummary.running` or `api-session/status` with live jobs.** This changes the `running` meaning used for message placement and needs an upstream DSH release; rejected.
- **Change only the header control's wording.** The Session list impression stays; rejected.
- **One global "N background jobs" indicator in the sidebar.** It does not name the owning Session row; rejected.

## Risks / Trade-offs

- [One roster stream per rendered row] → Roster frames publish lifecycle changes only, never output; streams are reference-counted and released on unmount. If the shell later exposes a per-Session job count, replace the per-row watch.
- [The leading seat is hidden on non-idle rows] → This matches the schedule and review marks; the row's own status already signals activity there.
- [An unrelated job's output frame could re-render every mounted mark] → The row selector returns only that row's roster, so the whole-snapshot identity change from an unrelated output frame does not reach the mark; a regression test publishes a settled roster through the captured subscription.
- [Unowned jobs get no marker] → The header control still lists them, and there is no owning Session row to mark.
- [The plugin ships only after a setup release and reinstall] → A linked dev profile loads the Client half without a release.

## Migration Plan

No data or API migration. Add the package, regenerate the setup, build, and test. Rollback: remove the package and regenerate; the mark disappears.

## Open Questions

None.
