# Accepted limitations (deferred)

Owner decision 2026-12-01: the classes below are outside the supported envelope declared in
`design.md` ("Supported envelope and review threshold"). They are accepted as known limitations for
this change and deferred; a review round must not re-open them. A new in-envelope P0 still blocks.

| Class | Examples | Status |
| --- | --- | --- |
| Repeated task text | Two checked tasks with identical text share one id | Deferred |
| Clock collisions | Re-checking a task at the same timestamp value | Deferred |
| Concurrent cold reads | Two panel GETs racing the first cache load | Deferred |
| Filesystem shapes | Junction/symlink inside `openspec/changes`, linked cache parent | Deferred |
| Oversized inputs | Plans above the 4 MiB read bound, 200+ task sections | Deferred |
| Thread-sequence races | Interleaved settlement tokens during provider retries | Deferred |
| Reviewer binding edges | A PASS from a provider outside the current binding | Deferred |
| Two-session integration attribution | Recovery without a due cache cannot tell which involved session completed the plan | Deferred |
| Offline reopen reconciliation | A plan reopened while the host is stopped is reconciled at the next close, not the first feed | Deferred |
| Legacy selectors | Previously copied bare section selectors after upgrade | Deferred |

In-envelope safety fixes done in this change stay: the cache stays inside the workspace and is
published atomically, malformed rows are rejected, and the happy path is covered by the acceptance
scenario.

