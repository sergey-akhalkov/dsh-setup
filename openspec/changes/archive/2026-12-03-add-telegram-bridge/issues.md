# Issues and deferred work

- **Archived with a documented deviation (2026-12-03).** The bridge reached 27/38 tasks: everything
  that can be verified without a live Telegram bot is implemented and tested. The open tasks need a
  real bot token and chat — the live topic-slug spike (2.1), the state module's identity round-trip
  (1.3), the long-poll/journal stream (2.3, 2.6, 2.7), the question listener (4.2, 4.6), prompt
  journaling (5.2), and the packaged-host and two-machine acceptances (7.1, 7.2, 7.4). They stay open
  in the archived change; the signed-off setup runs them against a real bot. The change finalizes
  through the documented CLI path so the assistant-stream change can build its MODIFIED requirements
  on this change's base spec.
