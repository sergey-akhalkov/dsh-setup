# Target mockups

These are the visual acceptance target for the Worktrees redesign folded into this change. Sample
workspace names, branch names, and paths are generic; they are not real user data.

| Image | Screen | Contract |
| --- | --- | --- |
| `worktrees-c-cleanup.png` | Cleanup first, current workspace | Header has `All workspaces` and `History`; no peer `Report` segment and no horizontal workspace tabs. Hero shows linked size and the safe/review/in-use bar. Rows show size, creation, merged/changed facts, `View changes` on risky rows, and a bulk bar. The primary checkout is a protected strip. |
| `worktrees-c-workspaces.png` | Workspaces overview | Vertical list, current workspace first; each row shows linked size, linked count, safe/review/in-use counts and a mini bar, with `Open` and `Clean up…`. A filter appears for many workspaces; `Review all…` is the global action. |
| `worktrees-d-diff.png` | Review changes and force delete | `View changes` review with unmerged-commit and working-tree views, file stats, a bounded unified diff, and truncation. Force delete requires a named-loss acknowledgement and is unavailable for in-use rows; the branch remains. |
| `worktrees-review-sheet.png` | Cleanup preview | Safe rows are selected, review rows are explicit, in-use rows are locked. `Select all removable` adds review rows and turns the final action into a force delete. The preview names the per-row loss and reports partial outcomes. |

The HTML files and `worktrees-mock.css` are the editable source of the images; open any HTML from this
folder to inspect it. The specs and `design.md` remain authoritative when text in a mockup and a
requirement disagree.
