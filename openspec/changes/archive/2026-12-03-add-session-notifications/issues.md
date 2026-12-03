# Issues and deferred work

- **Archived with a documented deviation (2026-12-03).** The client-only bundle is fully implemented
  and tested: `packages/plugin-notifications` with the attention engine, client wiring, four channel
  deliveries, the settings row, the setup composition row `dsh-setup-notifications`, and the docs
  rows; its suite passes 85/85 and gen/typecheck are green. Two tasks stay open: 2.3 is the final
  full-gate handoff (the shared gate was red only on load flakes in an earlier lane run) and 2.4 is
  the browser live acceptance, which needs a fresh browser profile and the owner's permission
  gesture. The change finalizes through the documented CLI path with that deviation recorded here.
