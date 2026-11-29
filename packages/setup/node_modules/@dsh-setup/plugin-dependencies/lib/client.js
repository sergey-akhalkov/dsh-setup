window.__ModuleLoader__.load({
  id: "@dsh-setup/plugin-dependencies",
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

    // packages/plugin-dependencies/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      SECTION_ID: () => SECTION_ID,
      apply: () => apply,
      inject: () => inject,
      runningRuntimeVersion: () => runningRuntimeVersion
    });
    module.exports = __toCommonJS(index_exports);

    // packages/plugin-dependencies/src/host/version.ts
    var VERSION_TEXT = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;
    function canonicalNumber(text) {
      return text === "0" || !text.startsWith("0");
    }
    function parseVersion(text) {
      const match = VERSION_TEXT.exec(text);
      if (match === null) return void 0;
      for (const numeric of [match[1] ?? "", match[2] ?? "", match[3] ?? ""]) {
        if (!canonicalNumber(numeric)) return void 0;
      }
      const major = Number(match[1]);
      const minor = Number(match[2]);
      const patch = Number(match[3]);
      if (![major, minor, patch].every(Number.isSafeInteger)) return void 0;
      const prerelease = match[4] === void 0 ? [] : match[4].split(".");
      for (const identifier of prerelease) {
        if (/^\d+$/u.test(identifier) && !canonicalNumber(identifier)) return void 0;
      }
      return { major, minor, patch, prerelease };
    }
    function validVersionText(text) {
      return parseVersion(text) !== void 0;
    }
    function validTagText(text) {
      return text.length > 0 && text.length <= 100 && /^[A-Za-z0-9._+/-]+$/u.test(text);
    }
    function validHttpsUrl(text) {
      if (/\s/u.test(text)) return false;
      for (const character of text) {
        const code = character.codePointAt(0) ?? 0;
        if (code < 32 || code === 127) return false;
      }
      try {
        const url = new URL(text);
        return url.protocol === "https:" && url.hostname !== "" && url.username === "" && url.password === "";
      } catch {
        return false;
      }
    }

    // packages/plugin-dependencies/src/client/handoff.ts
    function contextOf(ctx) {
      return {
        sessions: ctx.get("sessions"),
        uiSession: ctx.get("uiSession"),
        conversation: ctx.get("conversation")
      };
    }
    function currentSessionId(services) {
      const current = services.uiSession?.adapter?.current?.getSnapshot().key;
      if (typeof current === "string") return current;
      const sessions = services.sessions;
      if (sessions === void 0) return void 0;
      const byId = sessions.list.getSnapshot().byId;
      const main = Object.entries(byId).find(([, session]) => (session.retainedBy?.mainView ?? 0) > 0);
      return main?.[0];
    }
    function resolve(services) {
      const id = currentSessionId(services);
      if (id === void 0) {
        return { reason: "No live session is open. Open a session, then hand the plan to it." };
      }
      const sessions = services.sessions;
      const conversation = services.conversation;
      if (sessions === void 0 || conversation === void 0) {
        return { reason: "The session composer is not available in this host." };
      }
      const actx = sessions.scope(id);
      const binding = sessions.binding?.(id);
      if (actx === void 0 || binding === void 0) {
        return { reason: "The session is no longer live. Reopen it and retry." };
      }
      const input = conversation.input.for(actx);
      const raw = input.state?.getSnapshot().draft;
      return { conversation, binding, draft: typeof raw === "string" ? raw : "" };
    }
    function appendPrompt(existing, plan) {
      return existing !== "" && !existing.endsWith("\n") ? `
    ${plan}` : plan;
    }
    function createHandoff(ctx) {
      const services = contextOf(ctx);
      const tokens = /* @__PURE__ */ new WeakMap();
      const listeners = /* @__PURE__ */ new Set();
      let pending;
      const notify = () => {
        for (const listener of listeners) listener();
      };
      const availability = () => {
        const resolved = resolve(services);
        if ("reason" in resolved) return { available: false, reason: resolved.reason };
        if (pending !== void 0 && tokens.get(pending) !== resolved.binding) {
          return {
            available: false,
            reason: "The current session changed after confirmation opened; reopen it to retry."
          };
        }
        return { available: true, reason: "" };
      };
      return {
        availability,
        begin() {
          const resolved = resolve(services);
          if ("reason" in resolved) return { ok: false, reason: resolved.reason };
          const token = { sessionId: resolved.binding.sessionId };
          tokens.set(token, resolved.binding);
          pending = token;
          notify();
          return { ok: true, existingDraft: resolved.draft, token };
        },
        cancel(token) {
          if (pending !== token) return;
          pending = void 0;
          notify();
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        write(text, token) {
          const binding = tokens.get(token);
          if (binding === void 0) {
            return { ok: false, reason: "This confirmation is no longer bound to a session." };
          }
          const resolved = resolve(services);
          if ("reason" in resolved) return { ok: false, reason: resolved.reason };
          if (resolved.binding !== binding) {
            return {
              ok: false,
              reason: "The current session changed after confirmation opened; reopen it to retry."
            };
          }
          const append = resolved.conversation.input.requestDraftInitialization;
          if (append === void 0) {
            return { ok: false, reason: "This host cannot append to the composer draft." };
          }
          try {
            const outcome = append.call(resolved.conversation.input, binding, {
              prompt: appendPrompt(resolved.draft, text),
              whenDraftExists: "append"
            });
            if (outcome === "blocked") {
              return {
                ok: false,
                reason: "The composer is busy with a submission; retry when it is idle."
              };
            }
            if (outcome !== "applied") {
              return { ok: false, reason: "The composer did not accept the plan." };
            }
          } catch (error) {
            return {
              ok: false,
              reason: error instanceof Error ? error.message : "The draft could not be written."
            };
          }
          tokens.delete(token);
          if (pending === token) {
            pending = void 0;
            notify();
          }
          return { ok: true, appended: resolved.draft !== "" };
        }
      };
    }
    function createHandoffSource(ctx, handoff) {
      const services = contextOf(ctx);
      const listeners = /* @__PURE__ */ new Set();
      let current = handoff.availability();
      const publish = () => {
        const next = handoff.availability();
        if (next.available === current.available && next.reason === current.reason) return;
        current = next;
        for (const listener of listeners) listener();
      };
      const unsubscribers = [];
      const currentSource = services.uiSession?.adapter?.current;
      if (currentSource !== void 0) unsubscribers.push(currentSource.subscribe(publish));
      if (services.sessions !== void 0) unsubscribers.push(services.sessions.list.subscribe(publish));
      if (handoff.subscribe !== void 0) unsubscribers.push(handoff.subscribe(publish));
      return {
        getSnapshot: () => current,
        subscribe(listener) {
          listeners.add(listener);
          publish();
          return () => {
            listeners.delete(listener);
          };
        },
        dispose() {
          for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
          listeners.clear();
        }
      };
    }

    // packages/plugin-dependencies/src/client/page.tsx
    var import_react = require("react");

    // packages/plugin-dependencies/src/client/plan.ts
    var GROUPS = ["bundled", "runtime", "engine"];
    var GROUP_LABEL = {
      bundled: "group.bundled",
      runtime: "group.runtime",
      engine: "group.engine"
    };
    var STATE_LABEL = {
      current: "state.current",
      update: "state.update",
      decision: "state.decision",
      unpinned: "state.unpinned",
      installed: "state.installed",
      "not-installed": "state.notInstalled",
      "needs-attention": "state.needsAttention",
      "could-not-check": "state.couldNotCheck"
    };
    function updateCount(snapshot) {
      if (snapshot === null) return 0;
      return snapshot.rows.filter(isSelectable).length;
    }
    function navLabel(snapshot) {
      if (snapshot === null || snapshot.checkedAt === null) return "Dependencies \xB7 no check has run";
      const count = updateCount(snapshot);
      return `Dependencies \xB7 ${String(count)} ${count === 1 ? "update" : "updates"}`;
    }
    function groupedRows(rows) {
      return GROUPS.map((group) => ({
        group,
        rows: rows.filter((row) => row.group === group)
      })).filter((entry) => entry.rows.length > 0);
    }
    function valuesValid(row) {
      if (row.current === null || row.target === null) return false;
      if (row.shape === "commit") {
        return /^[0-9a-f]{40}$/u.test(row.current) && /^[0-9a-f]{40}$/u.test(row.target);
      }
      return validVersionText(row.current) && validVersionText(row.target);
    }
    function isSelectable(row) {
      return row.shape !== "range" && row.shape !== "presence" && row.state === "update" && valuesValid(row);
    }
    function defaultSelection(rows) {
      return new Set(rows.filter(isSelectable).map((row) => row.id));
    }
    function selectAll(rows) {
      return defaultSelection(rows);
    }
    function toggleSelection(rows, selection, id, checked) {
      const row = rows.find((candidate) => candidate.id === id);
      if (row === void 0 || !isSelectable(row)) return selection;
      const next = new Set(selection);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    }
    function announcedCount(selection) {
      return selection.size;
    }
    function primaryLabel(count) {
      return `Review and hand off ${String(count)} ${count === 1 ? "update" : "updates"}`;
    }
    function refreshCommand(row) {
      if (row.update.command.includes("{target}") && row.target === null) return void 0;
      if (row.update.command.includes("{range}") && row.range === null) return void 0;
      return row.update.command.replaceAll("{target}", row.target ?? "").replaceAll("{range}", row.range ?? "");
    }
    function lineFor(row) {
      const action = row.update.class === "edit" ? "Edit" : "Run";
      const link = row.releaseUrl !== null && validHttpsUrl(row.releaseUrl) ? `
      Release: ${row.releaseUrl}` : "";
      const command = refreshCommand(row) ?? "No concrete command: the check produced no target.";
      return {
        id: row.id,
        group: row.update.class === "machine" ? "machine" : "repository",
        text: `- ${row.name}: ${row.current ?? ""} -> ${row.target ?? ""}
      ${action}: ${command}
      Owner: ${row.owner.document}${link}`
      };
    }
    function updatePlan(rows, selection) {
      const selected = rows.filter((row) => selection.has(row.id) && isSelectable(row)).sort((left, right) => left.id.localeCompare(right.id));
      const lines = selected.map(lineFor);
      const repository = lines.filter((line) => line.group === "repository");
      const machine = lines.filter((line) => line.group === "machine");
      const sections = [
        "Repository work",
        repository.length === 0 ? "- No repository work selected." : repository.map((line) => line.text).join("\n"),
        "Machine work",
        machine.length === 0 ? "- No machine work selected." : machine.map((line) => line.text).join("\n")
      ];
      const text = [
        `Update plan: ${String(selected.length)} selected ${selected.length === 1 ? "update" : "updates"}.`,
        "",
        ...sections,
        "",
        "This handoff installs nothing and writes no pin.",
        "A global install needs an application restart after the update is installed.",
        "Every bundled pin becomes current only after the release carrying it is installed.",
        ""
      ].join("\n");
      return { text, lines, count: selected.length };
    }
    function decisionDraft(row) {
      if (row.state !== "decision" || row.target === null || !validVersionText(row.target))
        return void 0;
      const range = row.range === null ? "the same major series" : row.range;
      return [
        `Assess the newer release ${row.target} of ${row.name}.`,
        `It is outside the declared range (${range}); decide whether to widen the range or stay pinned.`,
        "If it is safe, update the owning document and the dependency inventory, then re-run the check. Do not install or change anything yet."
      ].join(" ");
    }

    // packages/plugin-dependencies/src/client/wire.ts
    var STATES = /* @__PURE__ */ new Set([
      "current",
      "update",
      "decision",
      "unpinned",
      "installed",
      "not-installed",
      "needs-attention",
      "could-not-check"
    ]);
    var GROUPS2 = /* @__PURE__ */ new Set(["bundled", "runtime", "engine"]);
    var SHAPES = /* @__PURE__ */ new Set(["release", "commit", "fork", "range", "presence"]);
    var CLASSES = /* @__PURE__ */ new Set(["script", "edit", "machine"]);
    var COMMIT = /^[0-9a-f]{40}$/u;
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function stringValue(value) {
      return typeof value === "string" ? value : void 0;
    }
    function nullableString(value) {
      if (value === null) return null;
      return stringValue(value);
    }
    function versionOrNull(value, shape, field) {
      if (value === null) return null;
      if (typeof value !== "string" || value.length > 100) return void 0;
      if (shape === "commit") {
        if (COMMIT.test(value)) return value;
        return field === "target" && validTagText(value) ? value : void 0;
      }
      if (shape === "presence") return void 0;
      return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value) ? value : void 0;
    }
    function decodePresence(value) {
      if (value === null || value === void 0) return null;
      if (!isRecord(value)) return void 0;
      const state = value.state;
      if (state !== "installed" && state !== "not-installed" && state !== "could-not-check")
        return void 0;
      const path = value.path === void 0 ? void 0 : stringValue(value.path);
      if (value.path !== void 0 && path === void 0) return void 0;
      return path === void 0 ? { state } : { state, path };
    }
    function decodeRow(value) {
      if (!isRecord(value)) return void 0;
      const id = stringValue(value.id);
      const name = stringValue(value.name);
      const group = stringValue(value.group);
      const shape = stringValue(value.shape);
      const state = stringValue(value.state);
      if (id === void 0 || name === void 0 || group === void 0 || shape === void 0 || state === void 0 || !GROUPS2.has(group) || !SHAPES.has(shape) || !STATES.has(state)) {
        return void 0;
      }
      const rowShape = shape;
      const current = versionOrNull(value.current, rowShape, "current");
      const target = versionOrNull(value.target, rowShape, "target");
      const releaseUrl = nullableString(value.releaseUrl);
      if (current === void 0 || target === void 0 || releaseUrl === void 0) return void 0;
      if (releaseUrl !== null && !validHttpsUrl(releaseUrl)) return void 0;
      const detail = stringValue(value.detail);
      const risk = stringValue(value.risk);
      const range = nullableString(value.range);
      if (detail === void 0 || risk === void 0 || range === void 0) return void 0;
      if (typeof value.releaseAvailable !== "boolean") return void 0;
      if (!isRecord(value.owner) || typeof value.owner.document !== "string") return void 0;
      if (!isRecord(value.update)) return void 0;
      const updateClass = stringValue(value.update.class);
      const command = stringValue(value.update.command);
      if (updateClass === void 0 || !CLASSES.has(updateClass) || command === void 0)
        return void 0;
      if (!Array.isArray(value.update.followUp) || !value.update.followUp.every((entry) => typeof entry === "string")) {
        return void 0;
      }
      const presence = decodePresence(value.presence);
      if (presence === void 0) return void 0;
      return {
        id,
        name,
        group,
        shape: rowShape,
        state,
        current,
        target,
        detail,
        releaseAvailable: value.releaseAvailable,
        releaseUrl,
        ...typeof value.tag === "string" ? { tag: value.tag } : {},
        presence,
        range,
        owner: {
          document: value.owner.document,
          ...typeof value.owner.field === "string" ? { field: value.owner.field } : {}
        },
        update: {
          class: updateClass,
          command,
          followUp: value.update.followUp
        },
        risk
      };
    }
    function decodePrevious(value) {
      if (value === null || value === void 0) return null;
      if (!isRecord(value) || typeof value.checkedAt !== "string" || !Array.isArray(value.rows)) {
        return void 0;
      }
      const rows = [];
      for (const entry of value.rows) {
        const row = decodeRow(entry);
        if (row === void 0) return void 0;
        rows.push(row);
      }
      return { checkedAt: value.checkedAt, rows };
    }
    function decodeSnapshot(value) {
      if (!isRecord(value)) return void 0;
      const checkedAt = nullableString(value.checkedAt);
      const lastAttemptAt = nullableString(value.lastAttemptAt);
      if (checkedAt === void 0 || lastAttemptAt === void 0) return void 0;
      if (typeof value.lastAttemptFailed !== "boolean" || typeof value.degraded !== "boolean")
        return void 0;
      if (!Array.isArray(value.rows)) return void 0;
      const rows = [];
      for (const entry of value.rows) {
        const row = decodeRow(entry);
        if (row === void 0) return void 0;
        rows.push(row);
      }
      const previous = decodePrevious(value.previous);
      if (previous === void 0) return void 0;
      return {
        checkedAt,
        lastAttemptAt,
        lastAttemptFailed: value.lastAttemptFailed,
        degraded: value.degraded,
        rows,
        previous
      };
    }
    function timestampText(iso) {
      const parsed = new Date(iso);
      if (Number.isNaN(parsed.getTime())) return "unknown time";
      return parsed.toLocaleString(void 0, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
    }

    // packages/plugin-dependencies/src/client/page.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    function DependenciesIcon(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "svg",
        {
          width: props.size,
          height: props.size,
          viewBox: "0 0 32 32",
          "aria-hidden": "true",
          focusable: "false",
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "path",
              {
                d: "M9 8v5.5M23 8v5.5M9 18.5V24M23 18.5V24M9 13.5h6.5a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2H23",
                fill: "none",
                stroke: "currentColor",
                strokeWidth: "2",
                strokeLinecap: "round"
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "9", cy: "7.5", r: "2", fill: "currentColor" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "23", cy: "7.5", r: "2", fill: "currentColor" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "9", cy: "24.5", r: "2", fill: "currentColor" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "23", cy: "24.5", r: "2", fill: "currentColor" })
          ]
        }
      );
    }
    function presenceText(presence, t) {
      if (presence.state === "installed") {
        return presence.path === void 0 ? t("presence.installed") : t("presence.installedAt", { path: presence.path });
      }
      if (presence.state === "not-installed") return t("presence.notInstalled");
      return t("presence.unknown");
    }
    function nonSelectableReason(row, t) {
      if (row.shape === "range") return t("reason.range");
      if (row.shape === "presence") return t("reason.presence");
      switch (row.state) {
        case "current":
          return t("reason.current");
        case "decision":
          return t("reason.decision");
        case "could-not-check":
          return t("reason.unknown");
        case "unpinned":
          return t("reason.unpinned");
        case "not-installed":
          return t("reason.notInstalled");
        case "needs-attention":
          return t("reason.needsAttention");
        default:
          return t("reason.notSelectable");
      }
    }
    function RowView(props) {
      const { row, t } = props;
      const selectable = isSelectable(row);
      const command = refreshCommand(row);
      const detailsId = `dsh-deps-expand-${row.id}`;
      const reasonId = `dsh-deps-reason-${row.id}`;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-row", "data-state": row.state, "data-shape": row.shape, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-rowhead", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              type: "checkbox",
              className: "dsh-deps-check",
              checked: props.selected,
              disabled: !selectable,
              "aria-label": t("row.select", { name: row.name }),
              ...selectable ? {} : { "aria-describedby": reasonId },
              onChange: (event) => {
                props.onSelect(event.currentTarget.checked);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "button",
            {
              type: "button",
              className: "dsh-deps-disclosure",
              "aria-expanded": props.expanded,
              "aria-controls": detailsId,
              onClick: props.onExpand,
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-name", children: row.name }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-state", "data-state": row.state, children: t(STATE_LABEL[row.state]) }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-deps-summary", children: [
                  row.current === null ? t("row.unpinned") : row.current,
                  row.target === null ? "" : ` \u2192 ${row.target}`
                ] })
              ]
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-detail", children: row.detail }),
        row.presence !== null ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-deps-presence", children: [
          t("row.presence"),
          ": ",
          presenceText(row.presence, t)
        ] }) : null,
        selectable ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-deps-reason", id: reasonId, children: [
          t("row.notSelectable"),
          ": ",
          nonSelectableReason(row, t)
        ] }),
        props.expanded ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-deps-expanded", id: detailsId, "aria-label": row.name, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.owner") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: row.owner.document }),
              row.owner.field === void 0 ? null : ` \u2014 ${row.owner.field}`
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.refresh") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
              command === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("detail.refreshUnavailable") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: command }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-deps-updateclass", children: [
                " (",
                t(`class.${row.update.class}`),
                ")"
              ] })
            ] }),
            row.update.followUp.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.followUp") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { children: row.update.followUp.map((step) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: step }, step)) }) })
            ] }),
            row.releaseUrl !== null && validHttpsUrl(row.releaseUrl) ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.release") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", { href: row.releaseUrl, target: "_blank", rel: "noreferrer noopener", children: row.releaseUrl }) })
            ] }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.risk") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: row.risk })
          ] }),
          row.state === "decision" && row.shape === "release" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-assess", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                disabled: !props.availability.available,
                onClick: (event) => {
                  props.onAssess(event.currentTarget);
                },
                children: t("row.assess")
              }
            ),
            props.availability.available ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", children: props.availability.reason })
          ] }) : null
        ] }) : null
      ] });
    }
    function Confirmation(props) {
      const occupied = props.existingDraft !== "";
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "div",
        {
          className: "dsh-deps-dialog",
          role: "dialog",
          "aria-modal": "false",
          "aria-labelledby": "dsh-deps-confirm-title",
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: "dsh-deps-confirm-title", children: props.title }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { className: "dsh-deps-plan", children: props.planText }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: occupied ? props.t("confirm.occupied") : props.t("confirm.empty") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: props.t("confirm.effects") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-dialog-actions", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", onClick: props.onCancel, children: props.t("confirm.cancel") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "dsh-deps-primary",
                  disabled: !props.availability.available,
                  onClick: props.onConfirm,
                  children: props.writeLabel
                }
              )
            ] }),
            props.availability.available ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", children: props.availability.reason })
          ]
        }
      );
    }
    function DependenciesView(props) {
      const { t, snapshot } = props;
      const rows = snapshot.data?.rows ?? [];
      const [selectionState, setSelectionState] = (0, import_react.useState)(null);
      const [expanded, setExpanded] = (0, import_react.useState)(() => /* @__PURE__ */ new Set());
      const [confirmation, setConfirmation] = (0, import_react.useState)(null);
      const [handedOff, setHandedOff] = (0, import_react.useState)(null);
      const [notice, setNotice] = (0, import_react.useState)(null);
      const primary = (0, import_react.useRef)(null);
      const checkButton = (0, import_react.useRef)(null);
      const opener = (0, import_react.useRef)(null);
      const chosen = selectionState ?? defaultSelection(rows);
      const selected = new Set(
        [...chosen].filter((id) => rows.some((row) => row.id === id && isSelectable(row)))
      );
      const count = announcedCount(selected);
      const eligible = rows.filter(isSelectable).length;
      const returnFocus = () => {
        const target = opener.current;
        opener.current = null;
        if (target !== null && target.isConnected !== false && !target.disabled) {
          target.focus();
          return;
        }
        if (primary.current !== null && !primary.current.disabled) {
          primary.current.focus();
          return;
        }
        checkButton.current?.focus();
      };
      const changeSelection = (id, checked) => {
        setSelectionState(
          (previous) => toggleSelection(rows, previous ?? defaultSelection(rows), id, checked)
        );
      };
      const openConfirmation = () => {
        if (count === 0) {
          setNotice(t("notice.noSelection"));
          return;
        }
        if (!props.availability.available) {
          setNotice(props.availability.reason);
          return;
        }
        const begun = props.handoff.begin();
        if (!begun.ok) {
          setNotice(begun.reason);
          return;
        }
        const plan = updatePlan(rows, selected);
        opener.current = primary.current;
        setNotice(null);
        setConfirmation({
          kind: "plan",
          planText: plan.text,
          existingDraft: begun.existingDraft,
          token: begun.token,
          count: plan.count
        });
      };
      const confirm = () => {
        if (confirmation === null) return;
        if (!props.availability.available) {
          setNotice(props.availability.reason);
          return;
        }
        const result = props.handoff.write(confirmation.planText, confirmation.token);
        if (!result.ok) {
          setNotice(result.reason);
          return;
        }
        if (confirmation.kind === "plan") setHandedOff(confirmation.count);
        else setNotice(t("notice.assessWritten"));
        setConfirmation(null);
        returnFocus();
      };
      const cancel = () => {
        if (confirmation !== null) props.handoff.cancel(confirmation.token);
        setConfirmation(null);
        returnFocus();
      };
      const assess = (row, assessButton) => {
        const text = decisionDraft(row);
        if (text === void 0) {
          setNotice(t("notice.assessUnavailable"));
          return;
        }
        if (!props.availability.available) {
          setNotice(props.availability.reason);
          return;
        }
        const begun = props.handoff.begin();
        if (!begun.ok) {
          setNotice(begun.reason);
          return;
        }
        opener.current = assessButton;
        setNotice(null);
        setConfirmation({
          kind: "assess",
          planText: text,
          existingDraft: begun.existingDraft,
          token: begun.token,
          count: 0
        });
      };
      const preview = count === 0 ? null : updatePlan(rows, selected);
      const copyPlan = (text) => {
        const clipboard = globalThis.navigator?.clipboard;
        if (clipboard === void 0) {
          setNotice(t("notice.copyUnavailable"));
          return;
        }
        void clipboard.writeText(text).then(() => {
          setNotice(t("notice.copied"));
        }).catch(() => {
          setNotice(t("notice.copyUnavailable"));
        });
      };
      const checkDisabled = snapshot.checking;
      const meta = snapshot.data?.checkedAt === null || snapshot.data === null ? t("meta.noCheck") : t("meta.checkedAt", { time: timestampText(snapshot.data.checkedAt) });
      let body;
      if (snapshot.phase === "loading" && snapshot.data === null) {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-state", role: "status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("state.loading") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("state.loadingNext") })
        ] });
      } else if (snapshot.data === null) {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-state", role: "alert", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("state.error") }),
          snapshot.error === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: snapshot.error }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", onClick: props.onCheck, children: t("action.retry") })
        ] });
      } else if (rows.length === 0) {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-state", role: "status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("state.empty") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("state.emptyNext") })
        ] });
      } else {
        body = groupedRows(rows).map((group) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "section",
          {
            className: "dsh-deps-group",
            "aria-labelledby": `dsh-deps-group-${group.group}`,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: `dsh-deps-group-${group.group}`, children: t(GROUP_LABEL[group.group]) }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-rows", children: group.rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                RowView,
                {
                  row,
                  selected: selected.has(row.id),
                  expanded: expanded.has(row.id),
                  availability: props.availability,
                  t,
                  onSelect: (checked) => {
                    changeSelection(row.id, checked);
                  },
                  onExpand: () => {
                    setExpanded((previous) => {
                      const next = new Set(previous);
                      if (next.has(row.id)) next.delete(row.id);
                      else next.add(row.id);
                      return next;
                    });
                  },
                  onAssess: (assessButton) => {
                    assess(row, assessButton);
                  }
                },
                row.id
              )) })
            ]
          },
          group.group
        ));
      }
      const footerReason = !props.availability.available ? props.availability.reason : snapshot.data === null ? t("reason.noCheck") : count === 0 ? t("reason.noSelection") : "";
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PAGE_CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-deps-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { children: t("title") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-meta", role: "status", children: meta })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", ref: checkButton, onClick: props.onCheck, disabled: checkDisabled, children: snapshot.checking ? t("action.checking") : t("action.check") })
        ] }),
        snapshot.data?.lastAttemptFailed === true ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-banner", role: "status", children: t("state.attemptFailed") }) : null,
        snapshot.data?.previous === null || snapshot.data?.previous === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-meta", role: "status", children: t("meta.previous", { time: timestampText(snapshot.data.previous.checkedAt) }) }),
        snapshot.data?.degraded === true ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-banner", role: "status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("state.degraded") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", onClick: props.onCheck, disabled: checkDisabled, children: t("action.retry") })
        ] }) : null,
        snapshot.error !== null && snapshot.data !== null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-banner", role: "alert", children: snapshot.error }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-scroll", children: body }),
        preview === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-deps-preview", "aria-label": t("plan.preview"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-preview-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("plan.preview") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                onClick: () => {
                  copyPlan(preview.text);
                },
                children: t("plan.copy")
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { className: "dsh-deps-plan", children: preview.text })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("footer", { className: "dsh-deps-footer", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-footer-meta", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("footer.selected", { count }) }),
            footerReason === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", className: "dsh-deps-footer-reason", children: footerReason }),
            handedOff === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", className: "dsh-deps-handoff", children: t("handoff.done", { count: handedOff }) }),
            notice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", className: "dsh-deps-notice", children: notice })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-footer-actions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                disabled: eligible === 0,
                onClick: () => {
                  setSelectionState(selectAll(rows));
                },
                children: t("action.selectAll")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "dsh-deps-primary",
                ref: primary,
                disabled: count === 0 || !props.availability.available || snapshot.data === null,
                onClick: openConfirmation,
                children: primaryLabel(count)
              }
            )
          ] })
        ] }),
        confirmation === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          Confirmation,
          {
            t,
            title: confirmation.kind === "plan" ? t("confirm.title") : t("confirm.assessTitle"),
            writeLabel: confirmation.kind === "plan" ? t("confirm.write") : t("confirm.assessWrite"),
            planText: confirmation.planText,
            existingDraft: confirmation.existingDraft,
            availability: props.availability,
            onConfirm: confirm,
            onCancel: cancel
          }
        )
      ] });
    }
    function DependenciesPage(props) {
      const snapshot = props.useSnapshot((state) => state);
      const availability = props.useHandoffAvailability((value) => value);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        DependenciesView,
        {
          t: props.t,
          snapshot,
          availability,
          handoff: props.handoff,
          onCheck: props.check
        }
      );
    }
    var PAGE_CSS = `
    .dsh-deps { display: flex; flex-direction: column; min-height: 100%; position: relative; color: var(--dsh-text-primary, #e5e7eb); }
    .dsh-deps-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 4px 0 12px; }
    .dsh-deps-head h2 { margin: 0; font-size: 16px; }
    .dsh-deps-meta { margin: 4px 0 0; color: var(--dsh-text-secondary, #94a3b8); font-size: 12px; }
    .dsh-deps button { font: inherit; color: inherit; background: transparent; border: 1px solid var(--dsh-border, #334155); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
    .dsh-deps button:disabled { opacity: 0.55; cursor: not-allowed; }
    .dsh-deps button:focus-visible, .dsh-deps input:focus-visible, .dsh-deps a:focus-visible { outline: 2px solid var(--dsh-focus, #7dd3fc); outline-offset: 2px; }
    .dsh-deps-scroll { flex: 1 1 auto; overflow: auto; padding-right: 4px; }
    .dsh-deps-group { margin: 0 0 18px; }
    .dsh-deps-group h3 { margin: 0 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--dsh-text-secondary, #94a3b8); }
    .dsh-deps-rows { display: flex; flex-direction: column; gap: 8px; }
    .dsh-deps-row { border: 1px solid var(--dsh-border, #334155); border-radius: 8px; padding: 8px 10px; background: var(--dsh-surface, #0b1220); }
    .dsh-deps-rowhead { display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: start; }
    .dsh-deps-check { margin-top: 6px; width: 16px; height: 16px; }
    .dsh-deps-disclosure { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; text-align: left; border: 0; padding: 2px; }
    .dsh-deps-name { font-weight: 600; }
    .dsh-deps-state { font-size: 12px; padding: 0 6px; border: 1px solid var(--dsh-border, #334155); border-radius: 999px; }
    .dsh-deps-state[data-state="update"] { border-style: dashed; }
    .dsh-deps-summary { color: var(--dsh-text-secondary, #94a3b8); font-size: 12px; }
    .dsh-deps-detail { margin: 6px 0 0; color: var(--dsh-text-secondary, #cbd5e1); font-size: 12px; }
    .dsh-deps-presence, .dsh-deps-reason { margin: 4px 0 0; font-size: 12px; color: var(--dsh-text-secondary, #94a3b8); }
    .dsh-deps-expanded { margin-top: 8px; border-top: 1px solid var(--dsh-border, #334155); padding-top: 8px; }
    .dsh-deps-expanded dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 0; font-size: 12px; }
    .dsh-deps-expanded dt { color: var(--dsh-text-secondary, #94a3b8); }
    .dsh-deps-expanded dd { margin: 0; }
    .dsh-deps-expanded code { overflow-wrap: anywhere; }
    .dsh-deps-expanded ul { margin: 0; padding-left: 18px; }
    .dsh-deps-assess { margin-top: 8px; }
    .dsh-deps-footer { position: sticky; bottom: 0; display: flex; justify-content: space-between; gap: 12px; align-items: flex-end; padding: 10px 0 4px; background: var(--dsh-bg, #0f172a); border-top: 1px solid var(--dsh-border, #334155); }
    .dsh-deps-footer-meta p { margin: 0; font-size: 12px; }
    .dsh-deps-footer-reason, .dsh-deps-notice { color: var(--dsh-text-secondary, #94a3b8); }
    .dsh-deps-handoff { color: var(--dsh-success, #86efac); }
    .dsh-deps-footer-actions { display: flex; gap: 8px; }
    .dsh-deps-primary { border-color: var(--dsh-accent, #38bdf8); }
    .dsh-deps-banner { margin: 0 0 10px; padding: 8px 10px; border: 1px dashed var(--dsh-warning, #fbbf24); border-radius: 6px; font-size: 12px; }
    .dsh-deps-banner p { margin: 0 0 6px; }
    .dsh-deps-dialog { position: fixed; inset: auto 10% 8% 10%; z-index: 20; max-height: 70vh; overflow: auto; background: var(--dsh-surface, #0b1220); border: 1px solid var(--dsh-border, #475569); border-radius: 10px; padding: 14px 16px; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5); }
    .dsh-deps-dialog h3 { margin: 0 0 8px; font-size: 14px; }
    .dsh-deps-plan { white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; background: var(--dsh-bg, #0f172a); padding: 10px; border-radius: 6px; overflow: auto; }
    .dsh-deps-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
    .dsh-deps-preview { margin: 8px 0; border: 1px solid var(--dsh-border, #334155); border-radius: 8px; padding: 8px 10px; }
    .dsh-deps-preview-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .dsh-deps-preview-head h3 { margin: 0; font-size: 13px; }
    .dsh-deps-state { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; padding: 12px 0; }
    .dsh-deps-state p { margin: 0; }
    `;

    // packages/plugin-dependencies/src/client/store.ts
    function createDependenciesStore(request) {
      let state = { phase: "loading", data: null, error: null, checking: false };
      const listeners = /* @__PURE__ */ new Set();
      let inflight;
      let loaded = false;
      const update = (next) => {
        if (next.phase === state.phase && next.data === state.data && next.error === state.error && next.checking === state.checking) {
          return;
        }
        state = next;
        for (const listener of listeners) listener();
      };
      const run = (refresh) => {
        if (inflight !== void 0 && !refresh) return inflight;
        const before = state;
        if (before.data === null && before.phase !== "ready") {
          update({ ...before, phase: "loading", checking: true });
        } else {
          update({ ...before, checking: true, error: null });
        }
        const attempt = request(refresh).then((value) => {
          const decoded = decodeSnapshot(value);
          if (decoded === void 0) {
            update({
              phase: state.data === null ? "error" : "ready",
              data: state.data,
              error: "The check returned an unreadable result.",
              checking: false
            });
            return;
          }
          update({ phase: "ready", data: decoded, error: null, checking: false });
        }).catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          update({
            phase: state.data === null ? "error" : "ready",
            data: state.data,
            error: message,
            checking: false
          });
        }).finally(() => {
          inflight = void 0;
        });
        inflight = attempt;
        return attempt;
      };
      return {
        getSnapshot: () => state,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        load() {
          if (loaded) return Promise.resolve();
          loaded = true;
          return run(false);
        },
        refresh() {
          loaded = true;
          return run(true);
        }
      };
    }

    // packages/plugin-dependencies/src/client/index.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    var inject = ["slots", "locale"];
    var SECTION_ID = "dsh-setup-dependencies";
    var LIST_PATH = "api/plugins/dsh-setup-dependencies/list";
    var NS = "dsh-setup-dependencies";
    var EN = {
      title: "Dependencies",
      "meta.noCheck": "No check has run in this application run.",
      "meta.checkedAt": "Last check: {time}",
      "meta.previous": "Previous successful check: {time}",
      "action.check": "Check now",
      "action.checking": "Checking\u2026",
      "action.retry": "Retry check",
      "action.selectAll": "Select all eligible",
      "group.bundled": "Bundled assets and pins",
      "group.runtime": "Runtime prerequisites",
      "group.engine": "Engine and toolchain",
      "state.current": "Current",
      "state.update": "Update available",
      "state.decision": "Needs a decision",
      "state.unpinned": "Not pinned",
      "state.installed": "Installed",
      "state.notInstalled": "Not installed",
      "state.needsAttention": "Needs attention",
      "state.couldNotCheck": "Could not check",
      "state.loading": "Checking the declared source for each row.",
      "state.loadingNext": "The first check runs automatically; no action is needed.",
      "state.error": "The dependency check could not run.",
      "state.empty": "No dependencies are recorded in this bundle.",
      "state.emptyNext": "The inventory is validated at release time; if this is unexpected, reinstall the bundle.",
      "state.degraded": "Every source could not be reached. The affected rows are unknown; retry the check.",
      "state.attemptFailed": "The latest attempt did not complete; affected rows report could not check.",
      "row.select": "Select {name} for the update plan",
      "row.unpinned": "Not pinned",
      "row.presence": "Machine",
      "row.notSelectable": "Not selectable",
      "row.assess": "Ask the agent to assess this release",
      "presence.installed": "installed",
      "presence.installedAt": "installed at {path}",
      "presence.notInstalled": "not installed",
      "presence.unknown": "could not check",
      "reason.range": "a runtime window is reported, not updated",
      "reason.presence": "a command is reported, not selected",
      "reason.current": "it has no target",
      "reason.decision": "a decision is required before it can be selected",
      "reason.unknown": "the row could not be checked",
      "reason.unpinned": "no version is pinned",
      "reason.notInstalled": "the command is not installed",
      "reason.needsAttention": "the running runtime is outside the supported window",
      "reason.notSelectable": "its shape or state does not enter the plan",
      "reason.noCheck": "Run the check first.",
      "reason.noSelection": "Select at least one update.",
      "detail.owner": "Owner",
      "detail.refresh": "Refresh",
      "detail.refreshUnavailable": "No concrete command: the check produced no target.",
      "detail.followUp": "Then",
      "detail.release": "Release",
      "detail.risk": "Risk",
      "class.script": "script",
      "class.edit": "edit",
      "class.machine": "machine",
      "plan.preview": "Current handoff plan",
      "plan.copy": "Copy plan",
      "confirm.title": "Confirm the update plan",
      "confirm.assessTitle": "Confirm the assessment request",
      "confirm.assessWrite": "Add assessment request to composer",
      "confirm.occupied": "The composer already holds text; the handoff will be added after it.",
      "confirm.empty": "The plan will be placed in the empty composer.",
      "confirm.effects": "Nothing is installed by this handoff. A global install needs an application restart after the update is installed.",
      "confirm.cancel": "Cancel",
      "confirm.write": "Add plan to composer",
      "footer.selected": "{count} selected",
      "handoff.done": "The plan was added to the current session as one draft ({count} updates). Nothing was installed.",
      "notice.noSelection": "Select at least one update before handing off a plan.",
      "notice.assessUnavailable": "This release cannot be assessed: its version is not display-safe.",
      "notice.assessWritten": "The assessment request was added to the composer.",
      "notice.copied": "The update plan was copied to the clipboard.",
      "notice.copyUnavailable": "The clipboard is not available in this host; select the plan text instead."
    };
    function runningRuntimeVersion(ctx) {
      const modules = ctx.get("modules");
      const version = modules?.manifest?.release?.version;
      return typeof version === "string" && validVersionText(version) ? version : void 0;
    }
    function defaultRequest(ctx) {
      return async (refresh) => {
        const query = new URLSearchParams();
        if (refresh) query.set("refresh", "1");
        const runtime = runningRuntimeVersion(ctx);
        if (runtime !== void 0) query.set("dsh", runtime);
        const search = query.toString();
        const suffix = search === "" ? "" : `?${search}`;
        const response = await fetch(`${LIST_PATH}${suffix}`, {
          headers: { accept: "application/json" }
        });
        if (!response.ok) {
          throw new Error(`The dependency check failed (HTTP ${String(response.status)}).`);
        }
        return await response.json();
      };
    }
    function apply(ctx, options = {}) {
      const slots = ctx.get("slots");
      const locale = ctx.get("locale");
      if (slots === void 0 || locale === void 0) return;
      ctx.effect(() => locale.register(NS, "en", EN));
      const store = createDependenciesStore(options.request ?? defaultRequest(ctx));
      const handoff = createHandoff(ctx);
      const handoffSource = createHandoffSource(ctx, handoff);
      ctx.effect(() => () => {
        handoffSource.dispose();
      });
      void store.load();
      ctx.effect(
        () => slots.inject(
          "settings.section.icon",
          () => slots.register(
            { name: "settings.section.icon", id: SECTION_ID, order: 17, locale: NS },
            (props) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(DependenciesIcon, { size: props.size })
          )
        )
      );
      ctx.effect(
        () => slots.inject("settings.section", () => {
          let dispose;
          let label = navLabel(store.getSnapshot().data);
          const mount = () => {
            dispose = slots.register(
              {
                name: "settings.section",
                id: SECTION_ID,
                order: 17,
                label: () => navLabel(store.getSnapshot().data),
                locale: NS,
                inject: () => ({
                  hooks: { snapshot: store, handoffAvailability: handoffSource },
                  handoff,
                  check: () => {
                    void store.refresh();
                  }
                })
              },
              DependenciesPage
            );
          };
          mount();
          const unsubscribe = store.subscribe(() => {
            const next = navLabel(store.getSnapshot().data);
            if (next === label) return;
            label = next;
            dispose?.();
            mount();
          });
          return () => {
            unsubscribe();
            dispose?.();
          };
        })
      );
    }
    return module.exports;
  },
});
