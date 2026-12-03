# Issues and deferred work

- **Archived with a documented deviation (2026-12-03).** The Telegram assistant stream is implemented
  and tested on the merged tree: 482/482 package tests, typecheck, build, and gen:check green, and
  the section-13 review returned PASS after the P0 set (heading escaping, suspension epoch before
  part one, repair-time suspension, retry-time suspension) was fixed with regressions. Three tasks
  stay open in the archived change: 4.3 and 11.13 are the final full-gate handoffs, and 13.8 waits for
  fresh task/spec reviews; the review audit also lacks most per-task records (only 3.1-3.4 and
  13.1-13.7 have them). The change finalizes through the documented CLI path after the base
  `add-telegram-bridge` change archived, which is what makes its MODIFIED requirements syncable.
