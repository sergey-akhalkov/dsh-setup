window.__ModuleLoader__.load({
  id: "@dsh-setup/plugin-worktrees",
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

    // packages/plugin-worktrees/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      PANEL_CSS: () => PANEL_CSS,
      PanelHeader: () => PanelHeader,
      ReportView: () => ReportView,
      RootBody: () => RootBody,
      WorktreeRowView: () => WorktreeRowView,
      WorktreesTab: () => WorktreesTab,
      WorktreesView: () => WorktreesView,
      apply: () => apply,
      inject: () => inject,
      registerPanel: () => registerPanel
    });
    module.exports = __toCommonJS(index_exports);
    var import_dsh_client_ui_primitives2 = require("@deepseek-ai/dsh-client-ui-primitives");
    var import_react = require("react");

    // packages/plugin-worktrees/src/client/panel.ts
    var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var LIST_PATH = "api/plugins/dsh-setup-worktrees/list";
    var DETAIL_PATH = "api/plugins/dsh-setup-worktrees/detail";
    var REPORTS_PATH = "api/plugins/dsh-setup-worktrees/reports";
    var SWEEP_PATH = "api/plugins/dsh-setup-worktrees/sweep";
    var REMOVE_PATH = "api/plugins/dsh-setup-worktrees/remove";
    var WORKTREES_ID = "@dsh-setup/plugin-worktrees/panel";
    var WORKTREES_KIND = "worktrees";
    var ROOT_ADDRESS = "sidebar://worktrees";
    function statusTone(status) {
      switch (status) {
        case "merged":
          return "success";
        case "unmerged":
        case "modified":
        case "stalled":
          return "warning";
        case "in use":
          return "info";
        case "unknown-base":
          return "danger";
        case "locked":
        case "dsh-owned":
        case "snapshot":
        case "detached":
        case "primary":
        case "manual":
          return "quiet";
        default:
          return "neutral";
      }
    }
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function text(value) {
      return typeof value === "string" ? value : void 0;
    }
    function nullableText(value) {
      if (value === null) return null;
      return text(value);
    }
    function flag(value) {
      return typeof value === "boolean" ? value : void 0;
    }
    function count(value) {
      return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
    }
    function decodeRow(value) {
      if (!isRecord(value)) return void 0;
      const path = text(value.path);
      const head = text(value.head);
      const status = text(value.status);
      const reason = text(value.reason);
      const branch = nullableText(value.branch);
      const created = nullableText(value.created);
      const lastActivity = nullableText(value.lastActivity);
      const permanent = flag(value.permanent);
      const safe = flag(value.safe);
      const eligible = flag(value.eligible);
      const detached = flag(value.detached);
      const primary = flag(value.primary) ?? status === "primary";
      const changedFiles = count(value.changedFiles);
      const unmergedCommits = count(value.unmergedCommits);
      if (path === void 0 || head === void 0 || status === void 0 || reason === void 0 || branch === void 0 || created === void 0 || lastActivity === void 0 || permanent === void 0 || safe === void 0 || eligible === void 0 || detached === void 0 || changedFiles === void 0 || unmergedCommits === void 0) {
        return void 0;
      }
      return {
        path,
        branch,
        head,
        primary,
        status,
        reason,
        permanent,
        safe,
        eligible,
        detached,
        created,
        lastActivity,
        changedFiles,
        unmergedCommits
      };
    }
    function decodeRepo(value) {
      if (!isRecord(value)) return void 0;
      const primary = text(value.primary);
      const base = nullableText(value.base);
      const scope = text(value.scope);
      const sweepAt = text(value.sweepAt);
      const staleDays = count(value.staleDays);
      const minIdleMinutes = count(value.minIdleMinutes);
      if (primary === void 0 || base === void 0 || scope === void 0 || sweepAt === void 0 || staleDays === void 0 || minIdleMinutes === void 0) {
        return void 0;
      }
      return { primary, base, scope, sweepAt, staleDays, minIdleMinutes };
    }
    function decodeFile(value) {
      if (!isRecord(value)) return void 0;
      const path = text(value.path);
      const code = text(value.code);
      const untracked = flag(value.untracked);
      if (path === void 0 || code === void 0 || untracked === void 0) return void 0;
      return { path, code, untracked };
    }
    function decodeFiles(value) {
      if (!Array.isArray(value)) return void 0;
      const files = [];
      for (const entry of value) {
        const file = decodeFile(entry);
        if (file === void 0) return void 0;
        files.push(file);
      }
      return files;
    }
    function decodeStrings(value) {
      if (!Array.isArray(value)) return void 0;
      const strings = [];
      for (const entry of value) {
        if (typeof entry !== "string") return void 0;
        strings.push(entry);
      }
      return strings;
    }
    function decodeConfirmation(value) {
      if (!isRecord(value)) return void 0;
      const fingerprint = text(value.fingerprint);
      const reason = text(value.reason);
      const commits = decodeStrings(value.commits);
      const commitsComplete = flag(value.commitsComplete);
      const files = decodeFiles(value.files);
      const filesComplete = flag(value.filesComplete) ?? true;
      if (fingerprint === void 0 || reason === void 0 || commits === void 0 || commitsComplete === void 0 || files === void 0) {
        return void 0;
      }
      return { fingerprint, reason, commits, commitsComplete, files, filesComplete };
    }
    function decodeDetail(value) {
      if (!isRecord(value)) return void 0;
      const worktree = decodeRow(value.worktree);
      const commits = decodeStrings(value.commits);
      const commitsComplete = flag(value.commitsComplete);
      const files = decodeFiles(value.files);
      const filesComplete = flag(value.filesComplete) ?? true;
      if (worktree === void 0 || commits === void 0 || commitsComplete === void 0 || files === void 0) {
        return void 0;
      }
      const confirmation = value.confirmation === void 0 ? void 0 : decodeConfirmation(value.confirmation);
      if (value.confirmation !== void 0 && confirmation === void 0) return void 0;
      const refusal = value.refusal === void 0 ? void 0 : text(value.refusal);
      if (value.refusal !== void 0 && refusal === void 0) return void 0;
      return {
        worktree,
        commits,
        commitsComplete,
        files,
        filesComplete,
        ...confirmation === void 0 ? {} : { confirmation },
        ...refusal === void 0 ? {} : { refusal }
      };
    }
    function decodeReportRow(value) {
      if (!isRecord(value)) return void 0;
      const path = text(value.path);
      const status = text(value.status);
      const reason = text(value.reason);
      const branch = value.branch === void 0 ? void 0 : text(value.branch);
      const error = value.error === void 0 ? void 0 : text(value.error);
      if (path === void 0 || status === void 0 || reason === void 0) return void 0;
      if (value.branch !== void 0 && branch === void 0) return void 0;
      if (value.error !== void 0 && error === void 0) return void 0;
      return {
        path,
        status,
        reason,
        ...branch === void 0 ? {} : { branch },
        ...error === void 0 ? {} : { error }
      };
    }
    function decodeReportRows(value) {
      if (!Array.isArray(value)) return void 0;
      const rows = [];
      for (const entry of value) {
        const row = decodeReportRow(entry);
        if (row === void 0) return void 0;
        rows.push(row);
      }
      return rows;
    }
    function decodeReport(value) {
      if (!isRecord(value)) return void 0;
      const at = text(value.at);
      const trigger = text(value.trigger);
      const removed = decodeReportRows(value.removed);
      const kept = decodeReportRows(value.kept);
      const failed = decodeReportRows(value.failed);
      const base = value.base === void 0 ? void 0 : value.base === null ? null : text(value.base);
      const error = value.error === void 0 ? void 0 : text(value.error);
      if (at === void 0 || trigger === void 0) return void 0;
      if (removed === void 0 || kept === void 0 || failed === void 0) return void 0;
      if (value.base !== void 0 && base === void 0) return void 0;
      if (value.error !== void 0 && error === void 0) return void 0;
      return {
        at,
        trigger,
        removed,
        kept,
        failed,
        ...base === void 0 ? {} : { base },
        ...error === void 0 ? {} : { error }
      };
    }
    function decodeList(body) {
      if (!isRecord(body)) return void 0;
      const repo = decodeRepo(body.repo);
      if (repo === void 0 || !Array.isArray(body.worktrees)) return void 0;
      const worktrees = [];
      for (const entry of body.worktrees) {
        const row = decodeRow(entry);
        if (row === void 0) return void 0;
        worktrees.push(row);
      }
      return { repo, worktrees };
    }
    function decodeDetailBody(body) {
      return decodeDetail(body);
    }
    function decodeReports(body) {
      if (!isRecord(body) || !Array.isArray(body.reports)) return void 0;
      const reports = [];
      for (const entry of body.reports) {
        const report = decodeReport(entry);
        if (report === void 0) return void 0;
        reports.push(report);
      }
      if (body.failure === void 0) return { reports };
      if (!isRecord(body.failure)) return void 0;
      const at = text(body.failure.at);
      const message = text(body.failure.message);
      if (at === void 0 || message === void 0) return void 0;
      return { reports, failure: { at, message } };
    }
    function decodeSweep(body) {
      if (!isRecord(body)) return void 0;
      const report = decodeReport(body.report);
      if (report === void 0) return void 0;
      const reportError = body.reportError === void 0 ? void 0 : text(body.reportError);
      if (body.reportError !== void 0 && reportError === void 0) return void 0;
      return { report, ...reportError === void 0 ? {} : { reportError } };
    }
    var Refused = class extends Error {
      confirmation;
      constructor(message, confirmation) {
        super(message);
        this.name = "Refused";
        this.confirmation = confirmation;
      }
    };
    var DetailLoader = class {
      constructor(sessionId, fetchDetail = requestDetail) {
        this.sessionId = sessionId;
        this.fetchDetail = fetchDetail;
      }
      sessionId;
      fetchDetail;
      sequence = 0;
      /** Load one row; undefined means a newer selection superseded this request. */
      async load(path) {
        this.sequence += 1;
        const token = this.sequence;
        try {
          const payload = await this.fetchDetail(this.sessionId, path);
          return this.sequence === token ? payload : void 0;
        } catch (error) {
          if (this.sequence !== token) return void 0;
          throw error;
        }
      }
      /** Invalidate every in-flight request. */
      cancel() {
        this.sequence += 1;
      }
    };
    async function readJson(response) {
      const body = await response.json().catch(() => void 0);
      return isRecord(body) ? body : void 0;
    }
    async function failureOf(response, fallback) {
      const body = await readJson(response);
      const error = body === void 0 ? void 0 : text(body.error);
      return new Error(error ?? `${fallback} (${String(response.status)}).`);
    }
    function sessionQuery(sessionId) {
      return `session=${encodeURIComponent(sessionId)}`;
    }
    async function requestList(sessionId) {
      const response = await fetch(`${LIST_PATH}?${sessionQuery(sessionId)}`, {
        headers: { accept: "application/json" },
        credentials: "same-origin"
      });
      if (!response.ok) throw await failureOf(response, "The worktree list request failed");
      const payload = decodeList(await response.json());
      if (payload === void 0) throw new Error("The worktree list response was not understood.");
      return payload;
    }
    async function requestDetail(sessionId, path) {
      const response = await fetch(
        `${DETAIL_PATH}?${sessionQuery(sessionId)}&path=${encodeURIComponent(path)}`,
        { headers: { accept: "application/json" }, credentials: "same-origin" }
      );
      if (!response.ok) throw await failureOf(response, "The worktree detail request failed");
      const payload = decodeDetailBody(await response.json());
      if (payload === void 0) throw new Error("The worktree detail response was not understood.");
      return payload;
    }
    async function requestReports(sessionId) {
      const response = await fetch(`${REPORTS_PATH}?${sessionQuery(sessionId)}`, {
        headers: { accept: "application/json" },
        credentials: "same-origin"
      });
      if (!response.ok) throw await failureOf(response, "The sweep report request failed");
      const payload = decodeReports(await response.json());
      if (payload === void 0) throw new Error("The sweep report response was not understood.");
      return payload;
    }
    async function requestSweep(sessionId) {
      const response = await fetch(SWEEP_PATH, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ session: sessionId })
      });
      if (!response.ok) throw await failureOf(response, "The sweep request failed");
      const payload = decodeSweep(await response.json());
      if (payload === void 0) throw new Error("The sweep response was not understood.");
      return payload;
    }
    async function requestRemove(sessionId, path, confirmation) {
      const body = { session: sessionId, path };
      if (confirmation !== void 0) {
        body.confirm = true;
        body.fingerprint = confirmation.fingerprint;
      }
      const response = await fetch(REMOVE_PATH, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const payload2 = await readJson(response);
        const message = payload2 === void 0 ? void 0 : text(payload2.error);
        const confirmation2 = payload2 === void 0 ? void 0 : decodeConfirmation(payload2.confirmation);
        throw new Refused(
          message ?? `The delete request failed (${String(response.status)}).`,
          confirmation2
        );
      }
      const payload = await response.json().catch(() => void 0);
      if (payload === void 0 || payload.ok !== true) {
        throw new Error("The delete response was not understood.");
      }
      return payload;
    }
    async function deleteWorktree(sessionId, path, confirmation) {
      try {
        await requestRemove(sessionId, path, confirmation);
        return { status: "removed" };
      } catch (error) {
        if (error instanceof Refused) {
          return {
            status: "refused",
            reason: error.message,
            ...error.confirmation === void 0 ? {} : { confirmation: error.confirmation }
          };
        }
        throw error;
      }
    }

    // packages/plugin-worktrees/src/client/index.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var NS = "dsh-setup-worktrees-panel";
    var EN = {
      title: "Worktrees",
      "guide.title": "Worktrees",
      "guide.description": "Review and reclaim finished Git worktrees",
      "segment.label": "Worktrees view",
      "segment.worktrees": "Worktrees",
      "segment.report": "Report",
      "actions.sweep": "Sweep now",
      "actions.refresh": "Refresh",
      "actions.delete": "Delete",
      "actions.confirmDelete": "Delete anyway",
      "actions.cancel": "Cancel",
      "state.loading": "Loading\u2026",
      "state.refreshing": "Updating\u2026",
      "state.retry": "Retry",
      "repo.base": "base",
      "repo.scope": "scope",
      "repo.sweepAt": "sweep",
      "repo.primary": "repository",
      "empty.title": "No linked worktrees",
      "empty.body": "Create one with git worktree add to see it here.",
      "report.emptyTitle": "No sweeps yet",
      "report.emptyBody": "A sweep runs at the configured time and on Sweep now.",
      "report.removed": "Removed",
      "report.kept": "Kept",
      "report.failed": "Failed",
      "report.failure": "The last report could not be written",
      "report.trigger": "trigger",
      "row.created": "created",
      "row.lastActivity": "active",
      "row.branch": "branch",
      "row.detached": "detached",
      "row.reason": "reason",
      "detail.commits": "Commits outside the base branch",
      "detail.files": "Uncommitted and untracked files",
      "detail.noCommits": "No commits outside the base branch.",
      "detail.commitsIncomplete": "The commits outside the base branch could not be listed.",
      "detail.noFiles": "No uncommitted or untracked files.",
      "detail.filesIncomplete": "The uncommitted files could not be listed.",
      "detail.truncated": "The list is truncated.",
      "detail.refusal": "Cannot be deleted",
      "confirm.title": "This worktree is not safely removable",
      "confirm.body": "Review the commits and files below; they are not preserved by the branch.",
      "notice.sweepRunning": "Sweeping\u2026",
      "notice.sweepDone": "Sweep finished. The report shows every decision.",
      "notice.sweepFailed": "The sweep failed",
      "notice.alreadyRunning": "A sweep is already running.",
      "notice.deleted": "Worktree removed; its branch remains.",
      "status.primary": "primary",
      "status.snapshot": "snapshot",
      "status.locked": "locked",
      "status.dsh-owned": "dsh-owned",
      "status.detached": "detached",
      "status.unknown-base": "unknown base",
      "status.in use": "in use",
      "status.stalled": "stalled",
      "status.unmerged": "unmerged",
      "status.modified": "modified",
      "status.manual": "manual",
      "status.merged": "merged",
      "status.failed": "failed"
    };
    var fallbackTranslate = (key) => EN[key] ?? key;
    var alwaysOpenSession = (select) => select({ openState: "open" });
    var inject = ["sidebarRightTabs", "slots", "locale"];
    function apply(ctx) {
      const probe = (candidate) => candidate.get("sidebarRightTabs") !== void 0 && candidate.get("slots") !== void 0 && candidate.get("locale") !== void 0;
      if (probe(ctx)) {
        registerPanel(ctx);
        return;
      }
      if (typeof ctx.inject !== "function") return;
      ctx.inject(inject, (panelCtx) => registerPanel(panelCtx));
    }
    function registerPanel(ctx) {
      const tabs = ctx.get("sidebarRightTabs");
      const slots = ctx.get("slots");
      const locale = ctx.get("locale");
      if (tabs === void 0 || slots === void 0 || locale === void 0) return;
      ctx.effect(() => locale.register(NS, "en", EN));
      const t = locale.bind(NS);
      ctx.effect(
        () => tabs.register({
          id: WORKTREES_ID,
          kind: WORKTREES_KIND,
          patterns: [ROOT_ADDRESS],
          priority: "extension",
          canOpen: (address) => address === ROOT_ADDRESS,
          title: () => t("title"),
          guide: [
            {
              id: "open",
              commandId: "worktrees.panel",
              order: 10,
              icon: import_dsh_client_ui_primitives2.IconBranchOutlineRegular,
              title: () => t("guide.title"),
              description: () => t("guide.description")
            }
          ]
        })
      );
      ctx.effect(
        () => slots.inject(
          "sidebar.right.pane.tab",
          () => slots.register({ name: "sidebar.right.pane.tab", key: WORKTREES_ID, locale: NS }, (props) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(WorktreesTab, { ...props }))
        )
      );
    }
    var LOADING = { phase: "loading" };
    function useRead(read) {
      const [state, setState] = (0, import_react.useState)(LOADING);
      const [refreshing, setRefreshing] = (0, import_react.useState)(false);
      const sequence = (0, import_react.useRef)(0);
      const reload = () => {
        const current = sequence.current + 1;
        sequence.current = current;
        if (state.phase === "ready") setRefreshing(true);
        else setState(LOADING);
        read().then(
          (value) => {
            if (sequence.current !== current) return;
            setState({ phase: "ready", value });
            setRefreshing(false);
          },
          (error) => {
            if (sequence.current !== current) return;
            setState({
              phase: "error",
              message: error instanceof Error ? error.message : String(error)
            });
            setRefreshing(false);
          }
        );
      };
      const update = (mutate) => {
        setState(
          (previous) => previous.phase === "ready" ? { phase: "ready", value: mutate(previous.value) } : previous
        );
      };
      return { state, refreshing, reload, update };
    }
    function useTabRefresh(tab, reload) {
      const latest = (0, import_react.useRef)(reload);
      latest.current = reload;
      (0, import_react.useEffect)(() => tab.actions.bindCommands({ refresh: () => latest.current() }), [tab.actions]);
    }
    function WorktreesTab(props) {
      const { tab } = props.useTabInfo();
      const t = props.t ?? fallbackTranslate;
      const sessionOpen = (props.useSession ?? alwaysOpenSession)(
        (snapshot) => snapshot.openState === "open"
      );
      if (!sessionOpen) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PANEL_CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-panel", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-scroll", children: loadingLine(t) }) })
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PANEL_CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(RootBody, { tab, sessionId: props.sessionId, t })
      ] });
    }
    function RootBody(props) {
      const { tab, sessionId, t } = props;
      const [segment, setSegment] = (0, import_react.useState)("worktrees");
      const [expanded, setExpanded] = (0, import_react.useState)(void 0);
      const [detail, setDetail] = (0, import_react.useState)(void 0);
      const [detailError, setDetailError] = (0, import_react.useState)(void 0);
      const [confirmation, setConfirmation] = (0, import_react.useState)(void 0);
      const [confirming, setConfirming] = (0, import_react.useState)(void 0);
      const [notice, setNotice] = (0, import_react.useState)(void 0);
      const [busy, setBusy] = (0, import_react.useState)(false);
      const [manualReport, setManualReport] = (0, import_react.useState)(void 0);
      const list = useRead(() => requestList(sessionId));
      const reports = useRead(() => requestReports(sessionId));
      const detailLoader = (0, import_react.useRef)(void 0);
      if (detailLoader.current === void 0) detailLoader.current = new DetailLoader(sessionId);
      const expandedRef = (0, import_react.useRef)(expanded);
      expandedRef.current = expanded;
      const loadDetail = (path) => {
        detailLoader.current?.load(path).then(
          (payload) => {
            if (payload === void 0) return;
            setDetail(payload);
            setDetailError(void 0);
          },
          (error) => {
            setDetailError(error instanceof Error ? error.message : String(error));
          }
        );
      };
      const load = () => {
        list.reload();
        reports.reload();
        const current = expandedRef.current;
        if (current !== void 0) loadDetail(current);
      };
      (0, import_react.useEffect)(() => {
        list.reload();
        reports.reload();
      }, []);
      useTabRefresh(tab, load);
      const toggle = (path) => {
        if (expanded === path) {
          detailLoader.current?.cancel();
          setExpanded(void 0);
          setDetail(void 0);
          setConfirmation(void 0);
          setConfirming(void 0);
          return;
        }
        setExpanded(path);
        setDetail(void 0);
        setDetailError(void 0);
        setConfirmation(void 0);
        setConfirming(void 0);
        loadDetail(path);
      };
      const startDelete = (row) => {
        if (row.safe) {
          setBusy(true);
          setNotice(void 0);
          deleteWorktree(sessionId, row.path).then(
            (outcome) => {
              setBusy(false);
              finishDelete(outcome, row.path);
            },
            (error) => {
              setBusy(false);
              setNotice(error instanceof Error ? error.message : String(error));
            }
          );
          return;
        }
        setExpanded(row.path);
        setNotice(void 0);
        setDetailError(void 0);
        setDetail(void 0);
        setConfirmation(void 0);
        setConfirming(row.path);
        const loader = detailLoader.current;
        loader?.cancel();
        loader?.load(row.path).then(
          (payload) => {
            if (payload === void 0) return;
            setDetail(payload);
            setConfirmation(payload.confirmation);
            if (payload.worktree.safe) {
              list.update((value) => ({
                ...value,
                worktrees: value.worktrees.map(
                  (entry) => entry.path === payload.worktree.path ? payload.worktree : entry
                )
              }));
            }
            if (payload.refusal !== void 0) setNotice(payload.refusal);
          },
          (error) => {
            setConfirming(void 0);
            setDetailError(error instanceof Error ? error.message : String(error));
          }
        );
      };
      const finishDelete = (outcome, path) => {
        if (outcome.status === "removed") {
          setNotice(t("notice.deleted"));
          setExpanded(void 0);
          setDetail(void 0);
          setConfirmation(void 0);
          setConfirming(void 0);
          load();
          return;
        }
        setNotice(outcome.reason);
        if (outcome.confirmation !== void 0) {
          setExpanded(path);
          expandedRef.current = path;
          setConfirmation(outcome.confirmation);
          setConfirming(path);
        } else {
          setConfirmation(void 0);
          setConfirming(void 0);
        }
        load();
      };
      const confirmDelete = () => {
        if (busy || confirming === void 0 || confirmation === void 0) return;
        setBusy(true);
        deleteWorktree(sessionId, confirming, confirmation).then(
          (outcome) => {
            setBusy(false);
            finishDelete(outcome, confirming);
          },
          (error) => {
            setBusy(false);
            setNotice(error instanceof Error ? error.message : String(error));
          }
        );
      };
      const sweep = () => {
        setBusy(true);
        setNotice(t("notice.sweepRunning"));
        requestSweep(sessionId).then(
          (swept) => {
            setBusy(false);
            setNotice(swept.reportError === void 0 ? t("notice.sweepDone") : swept.reportError);
            setManualReport(swept.report);
            setSegment("report");
            load();
          },
          (error) => {
            setBusy(false);
            setNotice(error instanceof Error ? error.message : String(error));
          }
        );
      };
      const repo = list.state.phase === "ready" ? list.state.value.repo : void 0;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(PanelHeader, { repo, t, busy, onSweep: sweep, onRefresh: load }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          SegmentedControl,
          {
            segment,
            t,
            onSegment: setSegment,
            counts: {
              worktrees: list.state.phase === "ready" ? list.state.value.worktrees.filter((row) => !row.primary).length : void 0,
              report: reports.state.phase === "ready" ? reports.state.value.reports.length : void 0
            }
          }
        ),
        notice === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-notice", role: "status", children: notice }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-scroll", children: segment === "worktrees" ? listContent(
          list.state,
          list.refreshing,
          t,
          () => list.reload(),
          (value) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            WorktreesView,
            {
              list: value,
              t,
              expanded,
              detail,
              detailError,
              confirmation,
              confirming,
              busy,
              onToggle: toggle,
              onDelete: startDelete,
              onConfirmDelete: confirmDelete,
              onCancelDelete: () => {
                setConfirming(void 0);
                setConfirmation(void 0);
              }
            }
          )
        ) : reportContent(
          reports.state,
          reports.refreshing,
          t,
          () => reports.reload(),
          (value) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            ReportView,
            {
              value,
              t,
              ...manualReport === void 0 ? {} : { extra: manualReport }
            }
          )
        ) })
      ] });
    }
    function PanelHeader(props) {
      const { repo, t } = props;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-worktrees-header", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-title", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives2.IconBranchOutlineRegular, { size: 14 }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("title") })
        ] }),
        repo === void 0 ? null : repoLine(repo, t),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives2.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              disabled: props.busy,
              onClick: props.onSweep,
              children: t("actions.sweep")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives2.Button,
            {
              type: "button",
              variant: "ghost",
              size: "sm",
              disabled: props.busy,
              onClick: props.onRefresh,
              children: t("actions.refresh")
            }
          )
        ] })
      ] });
    }
    function repoLine(repo, t) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { title: repo.primary, children: basename(repo.primary) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
          t("repo.base"),
          " ",
          repo.base ?? "\u2014"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
          t("repo.sweepAt"),
          " ",
          repo.sweepAt
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
          t("repo.scope"),
          " ",
          repo.scope
        ] })
      ] });
    }
    function basename(path) {
      const parts = path.split(/[\\/]/u).filter((part) => part !== "");
      return parts[parts.length - 1] ?? path;
    }
    function SegmentedControl(props) {
      const { t } = props;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-segments", role: "tablist", "aria-label": t("segment.label"), children: ["worktrees", "report"].map((segment) => {
        const label = t(`segment.${segment}`);
        const total = props.counts[segment];
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": props.segment === segment,
            className: `dsh-worktrees-segment${props.segment === segment ? " dsh-worktrees-segment-active" : ""}`,
            onClick: () => props.onSegment(segment),
            children: total === void 0 ? label : `${label} ${String(total)}`
          },
          segment
        );
      }) });
    }
    function listContent(state, refreshing, t, retry, ready) {
      if (state.phase === "loading") return loadingLine(t);
      if (state.phase === "error") return errorState(state.message, t, retry);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        refreshing ? refreshingLine(t) : null,
        ready(state.value)
      ] });
    }
    function reportContent(state, refreshing, t, retry, ready) {
      return listContent(state, refreshing, t, retry, ready);
    }
    function loadingLine(t) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-state", role: "status", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives2.TextShimmer, { active: true, children: t("state.loading") }) });
    }
    function refreshingLine(t) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-refreshing", role: "status", children: t("state.refreshing") });
    }
    function errorState(message, t, retry) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-error", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "alert", children: message }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives2.Button, { type: "button", variant: "outline", size: "sm", onClick: retry, children: t("state.retry") })
      ] });
    }
    function WorktreesView(props) {
      const { t } = props;
      const linked = props.list.worktrees.filter((row) => !row.primary);
      if (linked.length === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-empty", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-empty-title", children: t("empty.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("empty.body") })
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-list", children: props.list.worktrees.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        WorktreeRowView,
        {
          row,
          t,
          ...props.now === void 0 ? {} : { now: props.now },
          open: props.expanded === row.path,
          ...props.expanded === row.path && props.detail !== void 0 ? { detail: props.detail } : {},
          ...props.detailError === void 0 ? {} : { detailError: props.detailError },
          confirmation: props.confirming === row.path ? props.confirmation : void 0,
          busy: props.busy === true,
          onToggle: () => props.onToggle(row.path),
          onDelete: () => props.onDelete(row),
          onConfirmDelete: props.onConfirmDelete,
          onCancelDelete: props.onCancelDelete
        },
        row.path
      )) });
    }
    function WorktreeRowView(props) {
      const { row, t } = props;
      const now = props.now ?? /* @__PURE__ */ new Date();
      const created = relativeLabelOf(row.created, now);
      const activity = relativeLabelOf(row.lastActivity, now);
      const label = row.branch ?? t("row.detached");
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "section",
        {
          className: `dsh-worktrees-row${props.open ? " dsh-worktrees-row-open" : ""}`,
          "aria-label": row.detached ? `${label} ${row.path}` : label,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-row-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                "button",
                {
                  type: "button",
                  className: "dsh-worktrees-row-toggle",
                  "aria-expanded": props.open,
                  onClick: props.onToggle,
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                      import_dsh_client_ui_primitives2.StateDot,
                      {
                        state: row.status === "merged" ? "done" : row.status === "unknown-base" ? "error" : row.permanent ? "idle" : "warning",
                        size: 10
                      }
                    ),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives2.Tag, { tone: statusTone(row.status), children: t(`status.${row.status}`) }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-branch", children: label }),
                    row.detached ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: row.path }) : null,
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
                      created === null ? null : `${t("row.created")} ${created}`,
                      activity === null ? null : ` \xB7 ${t("row.lastActivity")} ${activity}`
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-reason", children: row.reason })
                  ]
                }
              ),
              row.permanent ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                import_dsh_client_ui_primitives2.Button,
                {
                  type: "button",
                  variant: "ghost",
                  size: "sm",
                  disabled: props.busy,
                  onClick: props.onDelete,
                  children: t("actions.delete")
                }
              )
            ] }),
            props.open ? detailView(props) : null
          ]
        }
      );
    }
    function relativeLabelOf(iso, now) {
      if (iso === null) return null;
      const at = new Date(iso).getTime();
      if (Number.isNaN(at)) return null;
      const minutes = Math.max(0, Math.round((now.getTime() - at) / 6e4));
      if (minutes < 1) return "just now";
      if (minutes < 60) return `${String(minutes)}m ago`;
      const hours = Math.round(minutes / 60);
      if (hours < 24) return `${String(hours)}h ago`;
      return `${String(Math.round(hours / 24))}d ago`;
    }
    function detailView(props) {
      const { t } = props;
      if (props.detailError !== void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-error-text", children: props.detailError });
      }
      const detail = props.detail;
      if (detail === void 0) return loadingLine(t);
      const commits = props.confirmation?.commits ?? detail.commits;
      const commitsComplete = props.confirmation?.commitsComplete ?? detail.commitsComplete;
      const files = props.confirmation?.files ?? detail.files;
      const filesComplete = props.confirmation?.filesComplete ?? detail.filesComplete;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-detail", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-group-label", children: t("detail.commits") }),
        commits.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: commitsComplete ? t("detail.noCommits") : t("detail.commitsIncomplete") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-file-list", children: commits.map((commit) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { className: "dsh-worktrees-commit", children: commit }, commit)) }),
        commitsComplete || commits.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("detail.truncated") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-group-label", children: t("detail.files") }),
        files.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: filesComplete ? t("detail.noFiles") : t("detail.filesIncomplete") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-file-list", children: files.map((file) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "dsh-worktrees-file", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: file.code }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: file.path })
        ] }, file.path)) }),
        filesComplete || files.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("detail.filesIncomplete") }),
        detail.refusal === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-error-text", children: [
          t("detail.refusal"),
          ": ",
          detail.refusal
        ] }),
        props.confirmation === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-confirm", role: "alertdialog", "aria-label": t("confirm.title"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-confirm-title", children: t("confirm.title") }),
          props.row.detached ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-meta", children: [
            t("row.detached"),
            " ",
            props.row.path
          ] }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("confirm.body") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: props.confirmation.reason }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-actions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives2.Button,
              {
                type: "button",
                variant: "primary",
                size: "sm",
                disabled: props.busy,
                onClick: props.onConfirmDelete,
                children: t("actions.confirmDelete")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives2.Button, { type: "button", variant: "ghost", size: "sm", onClick: props.onCancelDelete, children: t("actions.cancel") })
          ] })
        ] })
      ] });
    }
    function ReportView(props) {
      const { t, value } = props;
      const extra = props.extra;
      const reports = extra === void 0 || value.reports.some((report) => report.at === extra.at) ? value.reports : [...value.reports, extra].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
      const failure = value.failure;
      if (reports.length === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-empty", children: [
          failure === void 0 ? null : failureLine(failure, t),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-empty-title", children: t("report.emptyTitle") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("report.emptyBody") })
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-report", children: [
        failure === void 0 ? null : failureLine(failure, t),
        reports.map((report) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          ReportCard,
          {
            report,
            t,
            ...props.now === void 0 ? {} : { now: props.now }
          },
          report.at
        ))
      ] });
    }
    function failureLine(failure, t) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-error-text", role: "alert", children: [
        t("report.failure"),
        ": ",
        failure.message
      ] });
    }
    function ReportCard(props) {
      const { t, report } = props;
      const at = relativeLabelOf(report.at, props.now ?? /* @__PURE__ */ new Date()) ?? report.at;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-worktrees-report-card", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-worktrees-row-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-group-label", children: at }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
            t("report.trigger"),
            " ",
            report.trigger,
            report.base === void 0 || report.base === null ? "" : ` \xB7 ${t("repo.base")} ${report.base}`
          ] })
        ] }),
        report.error === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-error-text", children: report.error }),
        reportSection(t("report.removed"), report.removed, t, "done"),
        reportSection(t("report.kept"), report.kept, t, "idle"),
        reportSection(t("report.failed"), report.failed, t, "error")
      ] });
    }
    function reportSection(label, rows, t, dot) {
      if (rows.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-report-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-group-label", children: [
          label,
          " ",
          rows.length
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-file-list", children: rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "dsh-worktrees-report-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives2.StateDot, { state: dot, size: 10 }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives2.Tag, { tone: statusTone(row.status), children: t(`status.${row.status}`) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-branch", children: row.branch ?? row.path }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-reason", children: row.error ?? row.reason })
        ] }, `${row.path}-${row.status}`)) })
      ] });
    }
    var PANEL_CSS = `
    .dsh-worktrees-panel {
      display: flex;
      flex-direction: column;
      min-height: 0;
      height: 100%;
      font-size: 12px;
    }
    .dsh-worktrees-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 8px 12px 0;
    }
    .dsh-worktrees-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 600;
    }
    .dsh-worktrees-meta {
      color: var(--dsw-alias-text-tertiary, #6b7280);
      font-size: 11px;
    }
    .dsh-worktrees-actions {
      display: inline-flex;
      gap: 6px;
      margin-left: auto;
    }
    .dsh-worktrees-segments {
      display: flex;
      gap: 4px;
      padding: 8px 12px 0;
    }
    .dsh-worktrees-segment {
      border: 0;
      background: transparent;
      color: var(--dsw-alias-text-secondary, #4b5563);
      cursor: pointer;
      font: inherit;
      padding: 4px 8px;
      border-radius: 6px;
    }
    .dsh-worktrees-segment-active {
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.12));
      color: var(--dsw-alias-text-primary, #111827);
    }
    .dsh-worktrees-scroll {
      min-height: 0;
      overflow: auto;
      padding: 8px 12px 16px;
    }
    .dsh-worktrees-notice {
      margin: 8px 12px 0;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.12));
    }
    .dsh-worktrees-state,
    .dsh-worktrees-refreshing,
    .dsh-worktrees-error,
    .dsh-worktrees-empty {
      padding: 8px 0;
    }
    .dsh-worktrees-error-text {
      color: var(--dsw-alias-text-danger, #b91c1c);
      margin: 6px 0;
    }
    .dsh-worktrees-empty-title {
      margin: 0 0 4px;
      font-weight: 600;
    }
    .dsh-worktrees-list,
    .dsh-worktrees-report {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .dsh-worktrees-row,
    .dsh-worktrees-report-card {
      border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24));
      border-radius: 8px;
      padding: 6px 8px;
    }
    .dsh-worktrees-row-open {
      border-color: var(--dsw-alias-border-strong, rgba(127, 127, 127, 0.48));
    }
    .dsh-worktrees-row-head {
      display: flex;
      align-items: flex-start;
      gap: 6px;
    }
    .dsh-worktrees-row-toggle {
      display: flex;
      flex: 1;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      border: 0;
      background: transparent;
      color: inherit;
      cursor: pointer;
      font: inherit;
      padding: 0;
      text-align: left;
    }
    .dsh-worktrees-branch {
      font-weight: 600;
    }
    .dsh-worktrees-reason {
      color: var(--dsw-alias-text-secondary, #4b5563);
      flex-basis: 100%;
    }
    .dsh-worktrees-detail {
      padding: 6px 0 0 16px;
    }
    .dsh-worktrees-group-label {
      display: block;
      font-weight: 600;
      margin: 6px 0 2px;
    }
    .dsh-worktrees-file-list {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .dsh-worktrees-commit,
    .dsh-worktrees-file {
      font-family: var(--dsw-alias-font-mono, monospace);
      font-size: 11px;
      overflow-wrap: anywhere;
      padding: 1px 0;
    }
    .dsh-worktrees-file code {
      margin-right: 6px;
    }
    .dsh-worktrees-confirm {
      border: 1px solid var(--dsw-alias-border-warning, #b45309);
      border-radius: 8px;
      margin-top: 8px;
      padding: 8px;
    }
    .dsh-worktrees-confirm-title {
      font-weight: 600;
      margin: 0 0 4px;
    }
    .dsh-worktrees-report-section {
      margin-top: 4px;
    }
    .dsh-worktrees-report-row {
      display: flex;
      align-items: baseline;
      gap: 6px;
      padding: 2px 0;
    }
    `;
    return module.exports;
  },
});
