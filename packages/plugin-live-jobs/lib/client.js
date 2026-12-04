window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-live-jobs",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    "use strict";
    var __defProp = Object.defineProperty;
    var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
    var __getOwnPropNames = Object.getOwnPropertyNames;
    var __hasOwnProp = Object.prototype.hasOwnProperty;
    var __export = (target, all) => {
      for (var name in all)
        __defProp(target, name, { get: all[name], enumerable: true });
    };
    var __copyProps = (to, from, except, desc) => {
      if (from && typeof from === "object" || typeof from === "function") {
        for (let key of __getOwnPropNames(from))
          if (!__hasOwnProp.call(to, key) && key !== except)
            __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
      }
      return to;
    };
    var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

    // packages/plugin-live-jobs/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      EN: () => EN,
      NS: () => NS,
      REGISTRATION_ID: () => REGISTRATION_ID,
      SLOT: () => SLOT,
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);

    // packages/plugin-live-jobs/src/client/mark.tsx
    var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var import_react = require("react");

    // packages/plugin-live-jobs/src/client/jobs.ts
    function liveOwnJobCount(rows, sessionId) {
      if (rows === void 0 || sessionId === void 0) return 0;
      let count = 0;
      for (const job of rows) {
        if (job.owner === sessionId && (job.status === "running" || job.status === "stopping")) {
          count += 1;
        }
      }
      return count;
    }

    // packages/plugin-live-jobs/src/client/mark.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var MARK_CSS = `
    .dsh-studio-live-jobs-mark { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex: none; }
    `;
    function LiveJobsMark({ sessionId, jobs, t }) {
      const subscribe = (0, import_react.useCallback)((listener) => jobs.state.subscribe(listener), [jobs]);
      const getSnapshot = (0, import_react.useCallback)(
        () => sessionId === void 0 ? void 0 : jobs.state.getSnapshot().rows[sessionId],
        [jobs, sessionId]
      );
      (0, import_react.useEffect)(() => {
        if (sessionId === void 0) return void 0;
        return jobs.watchRows(sessionId);
      }, [jobs, sessionId]);
      const roster = (0, import_react.useSyncExternalStore)(subscribe, getSnapshot);
      const count = liveOwnJobCount(roster, sessionId);
      if (count === 0) return null;
      const label = t(count === 1 ? "mark.one" : "mark.other", { count });
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "span",
        {
          className: "dsh-studio-live-jobs-mark",
          "data-live-jobs-mark": "",
          role: "status",
          "aria-label": label,
          title: label,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: MARK_CSS }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.StateDot, { state: "ongoing", size: 14 })
          ]
        }
      );
    }

    // packages/plugin-live-jobs/src/client/index.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    var inject = ["jobs", "slots", "locale"];
    var NS = "dsh-studio-live-jobs";
    var REGISTRATION_ID = "dsh-studio-live-jobs";
    var SLOT = "sidebar.session.row.leading";
    var EN = {
      "mark.one": "1 background job running",
      "mark.other": "{count} background jobs running"
    };
    function apply(ctx) {
      const jobs = ctx.get("jobs");
      const slots = ctx.get("slots");
      const locale = ctx.get("locale");
      if (jobs === void 0 || slots === void 0 || locale === void 0) return;
      const t = locale.bind(NS);
      ctx.effect(() => locale.register(NS, "en", EN));
      ctx.effect(
        () => slots.inject(
          SLOT,
          () => slots.register(
            { name: SLOT, id: REGISTRATION_ID, order: 50, locale: NS },
            (props) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(LiveJobsMark, { sessionId: props.sessionId, jobs, t })
          )
        )
      );
    }
    return module.exports;
  },
});
