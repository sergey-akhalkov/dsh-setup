# @dsh-studio/plugin-notifications

Client-only bundle mounted as row `dsh-studio-notifications`. It reads the client `uiSession`
session status that already drives the sidebar state dot and adds ambient delivery on the Web GUI
and the Desktop app:

- **Finished turn.** A root session that goes from running to not running signals after a 2 s
  debounce; a restart inside the window cancels the pending signal, and the next stop gets its own
  full window. A goal resumed after the 60 s `goal-continuity` watchdog can signal again.
- **Pending interaction.** An approval, question, or plan review that appears signals immediately,
  keyed by the session and the interaction key, and stays until answered or gone. Replacing one
  interaction with another keeps one actionable notice.
- **Channels.** An in-app notice in the frame-wide overlay, a synthesized two-tone sound, an
  operating-system notification, and an `(n)` page-title counter. A focused client that shows the
  conversation of the affected session stays silent; a focused client on another session or another
  panel uses the notice and the sound; an unfocused or hidden window uses the system notification.
  One path per signal, never both; when the permission is unset or denied, the system switch is off,
  or the interface is missing, the in-app notice takes the away path. Finished turns coalesce for 5 s
  into one summary and play at most one sound per rate-limit window.
- **Preferences.** One row in Settings → General (notifications, sound, system notifications) with
  a permission control, stored in the page under `dsh-setup-notifications`; all three default on.
  A missing or blocked preference store keeps delivery and changes working for the current page.

The operating-system notification uses the session title as its title and one fixed event line as
its body; the body never adds message text, tool output, a path, or a credential, and a summary uses
only an integer count. A duplicate signal replaces its tagged notification instead of stacking a
second one. Dismissing a notification clears neither the pending state nor the title trace, while
answering the interaction closes it. Activation
calls `window.focus()` and selects the session when the safe `uiWorkspace.openSession` service is
available; a Desktop window hidden in the tray is restored only by the tray, so activation changes
what the window shows when it returns. A summary activation opens no session.

Clients of one origin are not coordinated: each open tab decides and delivers independently, so two
open tabs may each notify. Keep one client open. A closed page delivers nothing; the Telegram bridge
owns remote delivery.

No Host service, no network, no credential, and no stored session text. Rollback is disabling the
row; the stored preference key stays inert.
