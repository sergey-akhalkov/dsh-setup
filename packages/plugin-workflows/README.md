# @dsh-studio/plugin-workflows

Read-only Workflows tab for the DSH conversation view: the shadow trigger
catalog, the observed session events, projected runs, the Why-not rows, and
health for the active workspace.

## Entry

The Workflows tab is the entry point. The host exposes no command that opens a
conversation view, so this bundle registers no Start or slash command; adding
one would require a host command surface for conversation views. The tab sits at
order 30, after Chat, Trajectory, and Observability.

The session header carries an interactive review panel: `N reviews` (singular
`1 review`) with the shell's 14px ongoing spinner while a review is starting or
running, otherwise a static review glyph, in the same 28px pattern as the
subagent and background-job counters. Clicking, pressing Enter, or ArrowDown
opens a measured fixed-position panel (no CSS anchor dependency) listing the
session's reviews newest-first; each two-line row names the review and the
change it reviews, shows a running/waiting/verdict chip, and expands to the
verdict summary or the live assignment preview. Settled reviews are retained from
the host tail and the durable `.dsh/workflows/records/**` files (bounded to 200)
until the owner dismisses them or clears the finished list; dismissals are
remembered by run id and status in guarded local storage, merged across
controls. The panel starts no review and no poll of its own, reuses the shared
live-review read, keeps its last state on a failed read, and marks its session as
the active subscription so the next bounded batch reserves that session and
rotates the other subscribers.

## Review display

`reviewDisplay` (`quiet` | `parent`, default `parent`) selects an external
review start's delivery. `quiet` uses caller delivery: no new
`delegation:<rule>` catalog row and no service settlement notice, with the
engine forwarding one notice per published activation (verdict answer; a
non-completed result's partial text, actual stop reason, and diagnostic; a
generic error for a rejection). `parent` keeps the row and the service notice,
and in-process providers always keep parent delivery. Rows recorded before a
display change stay.

Quiet is gated on teardown safety and bound to the running host's
`profileContext` install anchor (the adjacent `@deepseek-ai/dsh` manifest), not
the shell environment. The recorded probe for DSH 0.2.2-rc.5 woke an idle parent
but started a turn during a real descendant drain, so quiet stays disabled and
the owner default remains `parent`; an explicit `quiet`, another version, an
unreadable identity, or a failed probe resolves to parent delivery before the
start, and a later host upgrade needs a new probe.

## Data

Everything is local and read-only: bounded JSONL under `.dsh/workflows/events`,
projected records from `.dsh/work-checkpoints` and `.dsh/workflows/records`, and
OpenSpec review records. Secrets are redacted before a record is stored or
served, and record links are served only from allowed record directories inside
the session workspace.
