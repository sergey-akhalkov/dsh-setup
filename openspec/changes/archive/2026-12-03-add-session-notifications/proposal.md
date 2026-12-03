# Proposal

## Why

DSH reports session state only inside the window: the session row carries a state dot, and the
browser tab title carries only the session name. No shipped client package uses the Notification API
or WebAudio, and the Desktop shell's only OS notification is the update-ready reminder. A turn that
finishes while the owner is in another application, and an approval or question that now blocks the
agent, are silent on both surfaces the owner uses: the browser Web GUI and the Desktop app, where the
window is usually hidden to the tray.

## What Changes

- New client-only bundle `@dsh-setup/plugin-notifications` mounted as row `dsh-setup-notifications`,
  with an empty Host half and no configuration fields. It reads the client `uiSession` session status
  that already drives the sidebar state dot and adds ambient delivery on both surfaces.
- Two derived triggers: a turn that goes from running to not running, after a short debounce that a
  `goal-continuity` continuation cancels, and a pending interaction — approval, question, or plan
  review — that appears.
- Four channels, each with one job: an in-app toast in the frame-wide overlay when the window is
  focused but the session is not visible (and as the fallback when the OS channel cannot deliver), a
  synthesized two-tone sound, an OS notification when the window is unfocused or hidden, and an `(n)`
  title counter while anything waits. Exactly one visible path per signal. The OS notification names
  the session as its title and carries fixed event text as its body, and a click fronts the window
  and opens the session when the safe session-opening service exists.
- One preference row in Settings → General (notifications, sound, system notifications) with a
  one-click permission control, stored in the page; defaults are on, so a new machine works without a
  visit to Settings.
- Noise policy: root sessions only, no notification for a session the owner is looking at, no
  notification for a continuing goal turn, sticky delivery for a waiting interaction, and coalescing
  of bursts. Clients of one origin are not coordinated: each delivers independently, so two open tabs
  may each notify, and the documentation states the limit.
- Degradation by capability probe, not by surface: a browser without notification permission keeps
  the toast, sound, and title channels and offers the permission control; a surface without the
  Notification API or WebAudio drops only that channel.

Explicitly out of scope: phone or remote delivery (the separate Telegram bridge change), Electron
main-process behavior such as window flashing, the taskbar badge, and the tray menu, and
distinguishing a successful turn from a failed one.

## Capabilities

### New Capabilities

- `session-notifications`: the owner-facing attention contract for a running GUI — when DSH notifies,
  which signals it uses on the Web and Desktop surfaces, the suppression and coalescing rules, the
  session-opening action, the preferences, and the degradation when a channel is unavailable.

### Modified Capabilities

None: no existing capability's requirements change. The new row is covered by the generic
setup-composition requirements.

## Impact

- New package `packages/plugin-notifications/**` (manifest, fragment, locale, icon, README, client
  module, tests), its generated `cordis.patch.yml`, and a new entry in the root `tsconfig.json`
  project references.
- `packages/setup/defaults.yml` (the row is enabled with no fields), the regenerated setup patch and
  vendored tree, `docs/plugins.md`, and the root `README.md` row.
- No DeepSeek Harness change, no new runtime or development dependency, no Host service, no network,
  no credential, and no change to the session format or to any other plugin.
