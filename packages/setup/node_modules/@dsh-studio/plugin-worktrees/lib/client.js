window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-worktrees",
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
      CleanupDialog: () => CleanupDialog,
      CurrentView: () => CurrentView,
      HistoryView: () => HistoryView,
      PANEL_CSS: () => PANEL_CSS,
      PanelHeader: () => PanelHeader,
      ReviewDialog: () => ReviewDialog,
      RootBody: () => RootBody,
      WorkspacesView: () => WorkspacesView,
      WorktreeRowView: () => WorktreeRowView,
      WorktreesTab: () => WorktreesTab,
      ageLabel: () => ageLabel,
      apply: () => apply,
      categorize: () => categorize,
      cleanupBucket: () => cleanupBucket,
      cleanupItems: () => cleanupItems,
      cleanupKey: () => cleanupKey,
      cleanupSelectionSignature: () => cleanupSelectionSignature,
      filterWorkspaces: () => filterWorkspaces,
      formatBytes: () => formatBytes,
      inject: () => inject,
      linkedRows: () => linkedRows,
      manualReportFor: () => manualReportFor,
      measuredTotal: () => measuredTotal,
      newestMeasuredAt: () => newestMeasuredAt,
      partialReason: () => partialReason,
      registerPanel: () => registerPanel,
      removableKeys: () => removableKeys,
      renderDiffLines: () => renderDiffLines,
      rowHasChanges: () => rowHasChanges,
      rowLocked: () => rowLocked,
      runCleanupBatch: () => runCleanupBatch,
      safeKeys: () => safeKeys,
      sizeLabel: () => sizeLabel,
      sourceName: () => sourceName,
      targetKey: () => targetKey
    });
    module.exports = __toCommonJS(index_exports);
    var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var import_react = require("react");

    // packages/plugin-worktrees/src/client/panel.ts
    var LIST_PATH = "api/plugins/dsh-studio-worktrees/list";
    var REPORTS_PATH = "api/plugins/dsh-studio-worktrees/reports";
    var SWEEP_PATH = "api/plugins/dsh-studio-worktrees/sweep";
    var REMOVE_PATH = "api/plugins/dsh-studio-worktrees/remove";
    var OVERVIEW_PATH = "api/plugins/dsh-studio-worktrees/overview";
    var SIZES_PATH = "api/plugins/dsh-studio-worktrees/sizes";
    var DIFF_PATH = "api/plugins/dsh-studio-worktrees/diff";
    var WORKTREES_ID = "@dsh-studio/plugin-worktrees/panel";
    var WORKTREES_KIND = "worktrees";
    var ROOT_ADDRESS = "sidebar://worktrees";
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
    function decodeSize(value) {
      if (value === null) return void 0;
      if (!isRecord(value)) return void 0;
      const bytes = value.bytes === null ? null : count(value.bytes);
      const measuredAt = text(value.measuredAt);
      const partial = flag(value.partial);
      const reason = value.reason === void 0 ? void 0 : text(value.reason);
      if (value.bytes !== null && bytes === void 0 || measuredAt === void 0 || partial === void 0) {
        return void 0;
      }
      if (value.reason !== void 0 && reason === void 0) return void 0;
      return {
        bytes: bytes ?? null,
        measuredAt,
        partial,
        ...reason === void 0 ? {} : { reason }
      };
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
      const changedFiles = countOf(value.changedFiles);
      const unmergedCommits = countOf(value.unmergedCommits);
      const confirmable = flag(value.confirmable) ?? false;
      const merged = value.merged === void 0 || value.merged === null ? null : flag(value.merged);
      const size = value.size === void 0 ? null : value.size === null ? null : decodeSize(value.size);
      if (path === void 0 || head === void 0 || status === void 0 || reason === void 0 || branch === void 0 || created === void 0 || lastActivity === void 0 || permanent === void 0 || safe === void 0 || eligible === void 0 || detached === void 0 || changedFiles === void 0 || unmergedCommits === void 0 || value.merged !== void 0 && value.merged !== null && merged === void 0 || value.size !== void 0 && value.size !== null && size === void 0) {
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
        merged: merged ?? null,
        changedFiles,
        unmergedCommits,
        confirmable,
        size: size ?? null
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
      const liveAgents = countOf(value.liveAgents) ?? 0;
      if (primary === void 0 || base === void 0 || scope === void 0 || sweepAt === void 0 || staleDays === void 0 || minIdleMinutes === void 0) {
        return void 0;
      }
      return { primary, base, scope, sweepAt, staleDays, minIdleMinutes, liveAgents };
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
    async function readJson(response) {
      const body = await response.json().catch(() => void 0);
      return isRecord(body) ? body : void 0;
    }
    async function failureOf(response, fallback) {
      const body = await readJson(response);
      const error = body === void 0 ? void 0 : text(body.error);
      return new Error(error ?? `${fallback} (${String(response.status)}).`);
    }
    function decodeCategory(value) {
      if (!isRecord(value)) return void 0;
      const count2 = countOf(value.count);
      const size = value.size === null ? null : decodeSize(value.size);
      if (count2 === void 0 || value.size !== null && size === void 0) return void 0;
      return { count: count2, size: size ?? null };
    }
    function decodeWorkspaceRow(value) {
      if (!isRecord(value)) return void 0;
      const id = text(value.id);
      const name = text(value.name);
      const primary = text(value.primary);
      const base = nullableText(value.base);
      const current = flag(value.current);
      const linked = countOf(value.linked);
      const liveAgents = countOf(value.liveAgents) ?? 0;
      const safe = decodeCategory(value.safe);
      const review = decodeCategory(value.review);
      const inUse = decodeCategory(value.inUse);
      const total = value.total === null ? null : decodeSize(value.total);
      if (id === void 0 || name === void 0 || primary === void 0 || base === void 0 || current === void 0 || linked === void 0 || safe === void 0 || review === void 0 || inUse === void 0 || value.total !== null && total === void 0) {
        return void 0;
      }
      return {
        id,
        name,
        primary,
        base,
        current,
        linked,
        liveAgents,
        safe,
        review,
        inUse,
        total: total ?? null
      };
    }
    function decodeOverview(body) {
      if (!isRecord(body) || !Array.isArray(body.workspaces)) return void 0;
      const current = body.current === null ? null : text(body.current);
      if (body.current !== null && current === void 0) return void 0;
      const workspaces = [];
      for (const entry of body.workspaces) {
        const row = decodeWorkspaceRow(entry);
        if (row === void 0) return void 0;
        workspaces.push(row);
      }
      return { current: current ?? null, workspaces };
    }
    function decodeSizes(body) {
      if (!isRecord(body) || !Array.isArray(body.sizes)) return void 0;
      const sizes = [];
      for (const entry of body.sizes) {
        if (!isRecord(entry)) return void 0;
        const path = text(entry.path);
        const size = entry.size === null ? null : decodeSize(entry.size);
        if (path === void 0 || entry.size !== null && size === void 0) return void 0;
        sizes.push({ path, size: size ?? null });
      }
      return { sizes };
    }
    function decodeDiffFile(value) {
      if (!isRecord(value)) return void 0;
      const path = text(value.path);
      const code = text(value.code);
      const untracked = flag(value.untracked);
      const binary = flag(value.binary);
      const diff = text(value.diff);
      const truncated = flag(value.truncated);
      const additions = value.additions === null ? null : countOf(value.additions);
      const deletions = value.deletions === null ? null : countOf(value.deletions);
      const notReviewable = value.notReviewable === void 0 ? void 0 : text(value.notReviewable);
      if (path === void 0 || code === void 0 || untracked === void 0 || binary === void 0 || diff === void 0 || truncated === void 0 || value.additions !== null && additions === void 0 || value.deletions !== null && deletions === void 0 || value.notReviewable !== void 0 && notReviewable === void 0) {
        return void 0;
      }
      return {
        path,
        code,
        untracked,
        additions: additions ?? null,
        deletions: deletions ?? null,
        binary,
        diff,
        truncated,
        ...notReviewable === void 0 ? {} : { notReviewable }
      };
    }
    function decodeDiffFiles(value) {
      if (!Array.isArray(value)) return void 0;
      const files = [];
      for (const entry of value) {
        const file = decodeDiffFile(entry);
        if (file === void 0) return void 0;
        files.push(file);
      }
      return files;
    }
    function decodeDiffCommit(value) {
      if (!isRecord(value)) return void 0;
      const hash = text(value.hash);
      const subject = text(value.subject);
      const at = value.at === null ? null : text(value.at);
      if (hash === void 0 || subject === void 0 || value.at !== null && at === void 0) {
        return void 0;
      }
      return { hash, subject, at: at ?? null };
    }
    function decodeDiff(body) {
      if (!isRecord(body)) return void 0;
      const worktree = decodeRow(body.worktree);
      const base = nullableText(body.base);
      const detached = flag(body.detached);
      const commitsComplete = flag(body.commitsComplete);
      const commitFiles = decodeDiffFiles(body.commitFiles);
      const workingFiles = decodeDiffFiles(body.workingFiles);
      const truncated = flag(body.truncated);
      if (worktree === void 0 || base === void 0 || detached === void 0 || commitsComplete === void 0 || commitFiles === void 0 || workingFiles === void 0 || truncated === void 0 || !Array.isArray(body.commits)) {
        return void 0;
      }
      const commits = [];
      for (const entry of body.commits) {
        const commit = decodeDiffCommit(entry);
        if (commit === void 0) return void 0;
        commits.push(commit);
      }
      const confirmation = body.confirmation === void 0 ? void 0 : decodeConfirmation(body.confirmation);
      if (body.confirmation !== void 0 && confirmation === void 0) return void 0;
      const refusal = body.refusal === void 0 ? void 0 : text(body.refusal);
      if (body.refusal !== void 0 && refusal === void 0) return void 0;
      const truncatedReason = body.truncatedReason === void 0 ? void 0 : text(body.truncatedReason);
      if (body.truncatedReason !== void 0 && truncatedReason === void 0) return void 0;
      return {
        worktree,
        base,
        detached,
        commits,
        commitsComplete,
        commitFiles,
        workingFiles,
        truncated,
        ...truncatedReason === void 0 ? {} : { truncatedReason },
        ...confirmation === void 0 ? {} : { confirmation },
        ...refusal === void 0 ? {} : { refusal }
      };
    }
    function targetQuery(target) {
      const params = new URLSearchParams();
      if (target.session !== void 0) params.set("session", target.session);
      if (target.workspace !== void 0) params.set("workspace", target.workspace);
      return params.toString();
    }
    function targetBody(target) {
      return {
        ...target.session === void 0 ? {} : { session: target.session },
        ...target.workspace === void 0 ? {} : { workspace: target.workspace }
      };
    }
    async function requestList(target) {
      const response = await fetch(`${LIST_PATH}?${targetQuery(target)}`, {
        headers: { accept: "application/json" },
        credentials: "same-origin"
      });
      if (!response.ok) throw await failureOf(response, "The worktree list request failed");
      const payload = decodeList(await response.json());
      if (payload === void 0) throw new Error("The worktree list response was not understood.");
      return payload;
    }
    async function requestDiff(target, path) {
      const response = await fetch(
        `${DIFF_PATH}?${targetQuery(target)}&path=${encodeURIComponent(path)}`,
        { headers: { accept: "application/json" }, credentials: "same-origin" }
      );
      if (!response.ok) throw await failureOf(response, "The change review request failed");
      const payload = decodeDiff(await response.json());
      if (payload === void 0) throw new Error("The change review response was not understood.");
      return payload;
    }
    async function requestReports(target) {
      const response = await fetch(`${REPORTS_PATH}?${targetQuery(target)}`, {
        headers: { accept: "application/json" },
        credentials: "same-origin"
      });
      if (!response.ok) throw await failureOf(response, "The sweep report request failed");
      const payload = decodeReports(await response.json());
      if (payload === void 0) throw new Error("The sweep report response was not understood.");
      return payload;
    }
    async function requestOverview(target) {
      const response = await fetch(`${OVERVIEW_PATH}?${targetQuery(target)}`, {
        headers: { accept: "application/json" },
        credentials: "same-origin"
      });
      if (!response.ok) throw await failureOf(response, "The workspace overview request failed");
      const payload = decodeOverview(await response.json());
      if (payload === void 0) throw new Error("The workspace overview response was not understood.");
      return payload;
    }
    async function requestSizes(target, rescan) {
      const response = await fetch(SIZES_PATH, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ...targetBody(target), rescan })
      });
      if (!response.ok) throw await failureOf(response, "The size scan request failed");
      const payload = decodeSizes(await response.json());
      if (payload === void 0) throw new Error("The size scan response was not understood.");
      return payload;
    }
    async function requestSweep(target) {
      const response = await fetch(SWEEP_PATH, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(targetBody(target))
      });
      if (!response.ok) throw await failureOf(response, "The sweep request failed");
      const payload = decodeSweep(await response.json());
      if (payload === void 0) throw new Error("The sweep response was not understood.");
      return payload;
    }
    async function requestRemove(target, path, confirmation) {
      const body = { ...targetBody(target), path };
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
        const detail = payload2?.detail === void 0 ? void 0 : decodeDetailBody(payload2.detail);
        const confirmation2 = payload2 === void 0 ? void 0 : payload2.confirmation === void 0 ? detail?.confirmation : decodeConfirmation(payload2.confirmation);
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
    async function deleteWorktree(target, path, confirmation) {
      try {
        await requestRemove(target, path, confirmation);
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
    function countOf(value) {
      return count(value);
    }

    // packages/plugin-worktrees/src/client/index.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var NS = "dsh-studio-worktrees-panel";
    var EN = {
      title: "Worktrees",
      "guide.title": "Worktrees",
      "guide.description": "Review and reclaim finished Git worktrees",
      "nav.workspaces": "All workspaces",
      "nav.history": "History",
      "actions.refresh": "Refresh",
      "actions.back": "Back to the current workspace",
      "actions.sweep": "Sweep now",
      "actions.clearSelection": "Clear selection",
      "actions.viewChanges": "View changes",
      "actions.rescan": "Rescan sizes",
      "actions.open": "Open",
      "actions.cleanup": "Clean up\u2026",
      "actions.reviewAll": "Review all\u2026",
      "actions.cancel": "Cancel",
      "actions.close": "Close",
      "actions.remove": "Remove",
      "actions.forceDelete": "Force delete",
      "state.loading": "Loading\u2026",
      "state.refreshing": "Updating\u2026",
      "state.retry": "Retry",
      "hero.linkedSpace": "linked space",
      "hero.linked": "linked worktrees",
      "hero.safe": "safe",
      "hero.review": "review",
      "hero.inUse": "in use",
      "hero.primaryExcluded": "Primary checkout excluded",
      "hero.notMeasured": "Sizes not measured yet",
      "label.worktrees": "Worktrees",
      "label.primary": "Primary checkout",
      "label.primaryReason": "never removed",
      "label.created": "created",
      "label.active": "active",
      "label.size": "size",
      "label.partial": "partial scan",
      "row.commitsNotMerged": "commits not merged",
      "row.commitNotMerged": "commit not merged",
      "row.changedFiles": "changed files",
      "row.changedFile": "changed file",
      "row.mergedInto": "merged into",
      "row.clean": "clean",
      "row.inUse": "in use",
      "row.detached": "detached",
      "row.stalled": "stalled",
      "row.primary": "primary checkout",
      "row.primaryReason": "never removed",
      "row.activityUnknown": "activity unknown",
      "row.unverifiable": "cannot be verified for force delete",
      "row.reason": "reason",
      "empty.title": "No linked worktrees",
      "empty.body": "Create one with git worktree add to see it here.",
      "bulk.selected": "selected",
      "bulk.warning": "Includes unmerged commits and changed files \xB7 branches stay",
      "bulk.locked": "In-use rows are locked until the agent turn ends",
      "sizes.at": "sizes",
      "sizes.never": "sizes not measured",
      "workspaces.title": "Workspaces",
      "workspaces.back": "Back to the current workspace",
      "workspaces.summary": "All workspaces",
      "workspaces.count": "workspaces",
      "workspaces.linked": "linked worktrees",
      "workspaces.filter": "Find workspace",
      "workspaces.current": "current",
      "workspaces.emptyTitle": "No workspaces yet",
      "workspaces.emptyBody": "A workspace appears here once a live session identifies it.",
      "workspaces.reviewAll": "Review all\u2026",
      "workspaces.open": "Open",
      "workspaces.cleanup": "Clean up\u2026",
      "workspaces.sort": "Current first \xB7 sorted by size",
      "workspaces.ready": "ready",
      "history.title": "History",
      "history.emptyTitle": "No sweeps yet",
      "history.emptyBody": "A sweep runs at the configured time and on Sweep now.",
      "history.failure": "The last report could not be written",
      "history.trigger": "trigger",
      "history.removed": "Removed",
      "history.kept": "Kept",
      "history.failed": "Failed",
      "review.title": "Review changes",
      "review.commits": "Unmerged commits",
      "review.working": "Working tree",
      "review.noCommits": "No commits outside the base branch.",
      "review.commitsIncomplete": "The commits outside the base branch could not be listed.",
      "review.noFiles": "No uncommitted or untracked files.",
      "review.binary": "Binary file; no text diff.",
      "review.truncated": "The review is truncated.",
      "review.notReviewable": "Not reviewable",
      "review.otherView": "The other view holds changes; switch tabs to review them.",
      "review.forceTitle": "Force delete this worktree?",
      "review.lossCommits": "commit(s) not merged stay on the branch",
      "review.lossFiles": "changed file(s) are not in any commit and will be deleted forever",
      "review.branchStays": "The branch stays.",
      "review.detachedWarning": "No branch preserves these commits; they are lost.",
      "review.ignored": "Ignored files are not listed by Git status and will also be deleted.",
      "review.acknowledge": "I understand the uncommitted file will be lost",
      "review.acknowledgeDetached": "I understand the detached commits will be lost",
      "review.force": "Force delete worktree",
      "review.unavailable": "Force delete is unavailable",
      "review.fullLoss": "Complete loss inventory from the Host",
      "review.commit": "commit",
      "review.commitPlural": "commits",
      "review.file": "file",
      "review.files": "files",
      "review.commitNoBranch": "has no branch and is lost forever.",
      "review.commitsNoBranch": "have no branch and are lost forever.",
      "review.fileLost": "is also lost forever.",
      "review.filesLost": "are also lost forever.",
      "review.lossCommit": "not merged; the branch keeps it.",
      "review.lossCommitPlural": "not merged; the branch keeps them.",
      "review.lossFile": "is not in any commit and will be deleted forever.",
      "review.lossFilePlural": "are not in any commit and will be deleted forever.",
      "review.detachedLoss": "This detached checkout has no branch; its commits and changed files are lost forever.",
      "review.branch": "branch",
      "review.created": "created",
      "review.stats": "stats",
      "review.noSelection": "Select a file to see its diff.",
      "cleanup.title": "Clean up",
      "cleanup.reviewAllTitle": "Clean up all workspaces",
      "cleanup.sub": "The primary checkout and every branch stay. Files in removed worktrees are deleted.",
      "cleanup.safe": "Safe to remove",
      "cleanup.review": "Needs review",
      "cleanup.inUse": "In use \u2014 cannot remove",
      "cleanup.noteReview": "The branch keeps its commits, but changed files are not in any commit and are removed. Use \u201CView changes\u201D on the row to inspect the diff before selecting.",
      "cleanup.selected": "selected",
      "cleanup.selectAll": "Select all removable",
      "cleanup.remove": "Remove worktree",
      "cleanup.removeMany": "Remove worktrees",
      "cleanup.force": "Force delete",
      "cleanup.forceMany": "Force delete worktrees",
      "cleanup.loss": "Selected review rows include changed files that are not in any commit.",
      "cleanup.lossInventory": "Loss covered by the selected reviews",
      "cleanup.reviewLoading": "Loading the loss set\u2026",
      "cleanup.reviewRequired": "A review confirmation is required before force deletion; retry the review.",
      "cleanup.acknowledge": "I understand the selected review rows lose their uncommitted files",
      "cleanup.ignored": "Ignored files are not listed and are deleted with the checkout.",
      "cleanup.primaryExcluded": "primary excluded",
      "cleanup.linked": "linked",
      "cleanup.empty": "No removable worktrees in this selection.",
      "cleanup.removed": "removed",
      "cleanup.kept": "kept",
      "cleanup.failed": "failed",
      "cleanup.skipped": "skipped",
      "cleanup.outcomes": "Outcomes",
      "notice.deleted": "Worktree removed; its branch remains.",
      "notice.sweepRunning": "Sweeping\u2026",
      "notice.sweepDone": "Sweep finished. The report shows every decision.",
      "notice.alreadyRunning": "A sweep is already running.",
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
      "status.merged": "merged"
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
              icon: import_dsh_client_ui_primitives.IconBranchOutlineRegular,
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
      const mounted = (0, import_react.useRef)(true);
      (0, import_react.useEffect)(() => {
        mounted.current = true;
        return () => {
          mounted.current = false;
        };
      }, []);
      const reload = () => {
        const current = sequence.current + 1;
        sequence.current = current;
        if (state.phase === "ready") setRefreshing(true);
        else setState(LOADING);
        read().then(
          (value) => {
            if (!mounted.current || sequence.current !== current) return;
            setState({ phase: "ready", value });
            setRefreshing(false);
          },
          (error) => {
            if (!mounted.current || sequence.current !== current) return;
            setState({
              phase: "error",
              message: error instanceof Error ? error.message : String(error)
            });
            setRefreshing(false);
          }
        );
      };
      const update = (mutate) => {
        if (!mounted.current) return;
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
    function messageOf(error) {
      return error instanceof Error ? error.message : String(error);
    }
    function formatBytes(bytes) {
      const units = ["B", "KB", "MB", "GB", "TB"];
      let value = bytes;
      let unit = 0;
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
      }
      const digits = unit === 0 || value >= 100 ? 0 : 1;
      return `${value.toFixed(digits)} ${units[unit] ?? "B"}`;
    }
    function sizeLabel(size) {
      return size === null || size === void 0 || size.bytes === null ? null : formatBytes(size.bytes);
    }
    function ageLabel(iso, now) {
      if (iso === null) return null;
      const at = new Date(iso).getTime();
      if (Number.isNaN(at)) return null;
      const minutes = Math.max(0, Math.round((now.getTime() - at) / 6e4));
      if (minutes < 1) return "just now";
      if (minutes < 60) return `${String(minutes)}m ago`;
      const hours = Math.round(minutes / 60);
      if (hours < 24) return `${String(hours)}h ago`;
      const days = Math.round(hours / 24);
      if (days < 30) return `${String(days)}d ago`;
      return `${String(Math.round(days / 30))}mo ago`;
    }
    function newestMeasuredAt(rows) {
      let newest = null;
      for (const row of rows) {
        if (row.size === null) continue;
        if (newest === null || Date.parse(row.size.measuredAt) > Date.parse(newest)) {
          newest = row.size.measuredAt;
        }
      }
      return newest;
    }
    function partialReason(rows) {
      const reasons = [];
      for (const row of rows) {
        if (row.size?.partial === true) reasons.push(row.size.reason ?? "a scan stopped early");
      }
      return reasons.length === 0 ? null : reasons.join("; ");
    }
    function cleanupBucket(row, liveAgents) {
      if (liveAgents > 0 || row.permanent || row.status === "unknown-base" || !row.safe && !row.confirmable) {
        return "inUse";
      }
      if (row.safe) return "safe";
      return "review";
    }
    function rowLocked(row, liveAgents) {
      return cleanupBucket(row, liveAgents) === "inUse";
    }
    function rowHasChanges(row) {
      return row.changedFiles > 0 || row.unmergedCommits > 0;
    }
    function linkedRows(worktrees) {
      return worktrees.filter((row) => !row.primary);
    }
    function measuredTotal(rows) {
      let bytes = 0;
      let measured = false;
      let partial = false;
      const reasons = [];
      for (const row of rows) {
        if (row.size === null || row.size.bytes === null) {
          if (rows.length > 0) partial = true;
          if (row.size?.reason !== void 0) reasons.push(row.size.reason);
          continue;
        }
        measured = true;
        bytes += row.size.bytes;
        if (row.size.partial) {
          partial = true;
          if (row.size.reason !== void 0) reasons.push(row.size.reason);
        }
      }
      return {
        bytes,
        measured,
        partial,
        ...reasons.length === 0 ? {} : { reason: reasons.join("; ") }
      };
    }
    function categorize(rows, liveAgents) {
      const buckets = {
        safe: { rows: [], bytes: 0, partial: false },
        review: { rows: [], bytes: 0, partial: false },
        inUse: { rows: [], bytes: 0, partial: false }
      };
      for (const row of rows) {
        const bucket = buckets[cleanupBucket(row, liveAgents)];
        bucket.rows.push(row);
        if (row.size === null || row.size.bytes === null) {
          bucket.partial = true;
          if (row.size?.reason !== void 0) bucket.reason = row.size.reason;
          continue;
        }
        bucket.bytes += row.size.bytes;
        if (row.size.partial) {
          bucket.partial = true;
          if (row.size.reason !== void 0) bucket.reason = row.size.reason;
        }
      }
      return buckets;
    }
    function plural(count2, one, many) {
      return `${String(count2)} ${count2 === 1 ? one : many}`;
    }
    function scopeLabel(scope, t) {
      return scope === "managed" ? "lane only" : scope === "all" ? "all worktrees" : t("status.manual");
    }
    function sourceName(list) {
      return list.repo.primary.split(/[\\/]/u).pop() ?? list.repo.primary;
    }
    function manualReportFor(entry, target) {
      return entry !== void 0 && entry.scope === targetKey(target) ? entry.report : void 0;
    }
    function targetKey(target) {
      return target.workspace !== void 0 ? `w:${target.workspace}` : `s:${target.session ?? ""}`;
    }
    function cleanupKey(target, path) {
      return `${targetKey(target)}|${path}`;
    }
    function cleanupItems(sources) {
      const items = [];
      for (const source of sources) {
        const workspaceName = sourceName(source.list);
        for (const row of source.list.worktrees) {
          if (row.primary) continue;
          items.push({
            key: cleanupKey(source.target, row.path),
            target: source.target,
            list: source.list,
            row,
            workspaceName
          });
        }
      }
      return items;
    }
    function removableKeys(sources) {
      return cleanupItems(sources).filter((item) => !rowLocked(item.row, item.list.repo.liveAgents)).map((item) => item.key);
    }
    function safeKeys(sources) {
      return cleanupItems(sources).filter((item) => cleanupBucket(item.row, item.list.repo.liveAgents) === "safe").map((item) => item.key);
    }
    function cleanupSelectionSignature(items, selected, reviews) {
      return items.filter((item) => selected.includes(item.key)).map((item) => {
        const state = reviews[item.key];
        const fingerprint = item.row.safe ? "safe" : state?.confirmation?.fingerprint ?? state?.refusal ?? "pending";
        return `${item.key}:${fingerprint}`;
      }).sort().join("|");
    }
    async function runCleanupBatch(items, reviews, remove) {
      const outcomes = [];
      const stale = [];
      for (const item of items) {
        const base = {
          key: item.key,
          label: reviews[item.key]?.branch ?? item.row.branch ?? item.row.path,
          workspaceName: item.workspaceName
        };
        if (rowLocked(item.row, item.list.repo.liveAgents)) {
          outcomes.push({ ...base, status: "skipped", reason: item.row.reason });
          continue;
        }
        try {
          if (item.row.safe) {
            await remove(item.target, item.row.path);
            outcomes.push({ ...base, status: "removed" });
            continue;
          }
          const confirmation = reviews[item.key]?.confirmation;
          if (confirmation === void 0) {
            outcomes.push({
              ...base,
              status: "failed",
              reason: reviews[item.key]?.refusal ?? "the review did not produce a confirmation"
            });
            continue;
          }
          await remove(item.target, item.row.path, confirmation);
          outcomes.push({ ...base, status: "removed" });
        } catch (error) {
          if (error instanceof Refused) stale.push(item.key);
          outcomes.push({ ...base, status: "failed", reason: messageOf(error) });
        }
      }
      return { outcomes, stale };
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
      const [choice, setChoice] = (0, import_react.useState)({ session: sessionId });
      const [view, setView] = (0, import_react.useState)("current");
      const [selection, setSelection] = (0, import_react.useState)(void 0);
      const [explicitSelection, setExplicitSelection] = (0, import_react.useState)([]);
      const [filter, setFilter] = (0, import_react.useState)("");
      const [review, setReview] = (0, import_react.useState)(void 0);
      const [reviewRetry, setReviewRetry] = (0, import_react.useState)(void 0);
      const [reviewTab, setReviewTab] = (0, import_react.useState)("commits");
      const [reviewFile, setReviewFile] = (0, import_react.useState)(void 0);
      const [acknowledged, setAcknowledged] = (0, import_react.useState)(false);
      const [cleanup, setCleanup] = (0, import_react.useState)(void 0);
      const [cleanupSelected, setCleanupSelected] = (0, import_react.useState)([]);
      const [cleanupReviews, setCleanupReviews] = (0, import_react.useState)({});
      const [cleanupAck, setCleanupAck] = (0, import_react.useState)(void 0);
      const cleanupGeneration = (0, import_react.useRef)(0);
      const [cleanupFailures, setCleanupFailures] = (0, import_react.useState)([]);
      const [outcomes, setOutcomes] = (0, import_react.useState)(void 0);
      const [notice, setNotice] = (0, import_react.useState)(void 0);
      const [busy, setBusy] = (0, import_react.useState)(false);
      const [sizesBusy, setSizesBusy] = (0, import_react.useState)(false);
      const [manualReport, setManualReport] = (0, import_react.useState)(void 0);
      const list = useRead(() => requestList(choice));
      const reports = useRead(() => requestReports(choice));
      const overview = useRead(() => requestOverview(choice));
      const sized = (0, import_react.useRef)(/* @__PURE__ */ new Set());
      const choiceKey = `${choice.workspace ?? ""}|${choice.session ?? ""}`;
      const choiceRef = (0, import_react.useRef)(choice);
      choiceRef.current = choice;
      const applySizes = (payload) => {
        list.update((value) => ({
          ...value,
          worktrees: value.worktrees.map((row) => {
            const match = payload.sizes.find((entry) => entry.path === row.path);
            return match === void 0 ? row : { ...row, size: match.size };
          })
        }));
      };
      const runSizes = (rescan) => {
        setSizesBusy(true);
        requestSizes(choice, rescan).then(
          (payload) => {
            applySizes(payload);
            setSizesBusy(false);
          },
          (error) => {
            setSizesBusy(false);
            setNotice(messageOf(error));
          }
        );
      };
      const refresh = () => {
        list.reload();
        reports.reload();
        if (view === "workspaces") overview.reload();
        if (view === "current") runSizes(false);
      };
      (0, import_react.useEffect)(() => {
        list.reload();
        reports.reload();
        setSelection(void 0);
        runSizes(false);
      }, [choiceKey]);
      (0, import_react.useEffect)(() => {
        if (view !== "workspaces") return;
        overview.reload();
      }, [view, choiceKey]);
      (0, import_react.useEffect)(() => {
        if (view !== "workspaces" || overview.state.phase !== "ready") return;
        const pending = overview.state.value.workspaces.filter(
          (row) => (row.total === null || row.total.bytes === null) && !sized.current.has(row.id)
        );
        if (pending.length === 0) return;
        for (const row of pending) sized.current.add(row.id);
        void Promise.all(
          pending.map((row) => requestSizes({ workspace: row.id }, false).catch(() => void 0))
        ).then(() => overview.reload());
      }, [view, overview.state]);
      (0, import_react.useEffect)(() => {
        if (list.state.phase !== "ready") return;
        const value = list.state.value;
        const rows = linkedRows(value.worktrees);
        const explicit = new Set(explicitSelection);
        setSelection((previous) => {
          if (previous === void 0) {
            return rows.filter((row) => cleanupBucket(row, value.repo.liveAgents) === "safe").map((row) => row.path);
          }
          return rows.filter((row) => !rowLocked(row, value.repo.liveAgents)).filter(
            (row) => explicit.has(row.path) || cleanupBucket(row, value.repo.liveAgents) === "safe" && previous.includes(row.path)
          ).map((row) => row.path);
        });
      }, [list.state]);
      (0, import_react.useEffect)(() => {
        if (cleanup === void 0) return;
        const needed = cleanupItems(cleanup).filter(
          (item) => cleanupSelected.includes(item.key) && cleanupBucket(item.row, item.list.repo.liveAgents) === "review" && cleanupReviews[item.key] === void 0
        );
        if (needed.length === 0) return;
        const generation = cleanupGeneration.current;
        setCleanupReviews((previous) => ({
          ...previous,
          ...Object.fromEntries(needed.map((item) => [item.key, { loading: true }]))
        }));
        for (const item of needed) {
          requestDiff(item.target, item.row.path).then(
            (data) => {
              if (generation !== cleanupGeneration.current) return;
              setCleanupReviews((previous) => ({
                ...previous,
                [item.key]: data.confirmation === void 0 ? { refusal: data.refusal ?? t("review.unavailable") } : {
                  confirmation: data.confirmation,
                  commits: data.confirmation.commits,
                  files: data.confirmation.files,
                  branch: data.worktree.branch,
                  detached: data.worktree.detached
                }
              }));
              if (data.confirmation === void 0) {
                setCleanupSelected((previous) => previous.filter((key) => key !== item.key));
                setNotice(data.refusal ?? t("review.unavailable"));
              }
            },
            (error) => {
              if (generation !== cleanupGeneration.current) return;
              setCleanupReviews((previous) => ({
                ...previous,
                [item.key]: { refusal: messageOf(error) }
              }));
            }
          );
        }
      }, [cleanup, cleanupSelected, cleanupReviews, t]);
      useTabRefresh(tab, refresh);
      const switchTarget = (target) => {
        setChoice(target);
        setView("current");
        setReview(void 0);
        setReviewRetry(void 0);
        setCleanup(void 0);
        setCleanupSelected([]);
        setCleanupReviews({});
        setCleanupAck(void 0);
        setCleanupFailures([]);
        setOutcomes(void 0);
        setExplicitSelection([]);
      };
      const openReviewPath = (path) => {
        const value = list.state.phase === "ready" ? list.state.value : void 0;
        const row = value?.worktrees.find((entry) => entry.path === path);
        setReviewRetry(void 0);
        setBusy(true);
        setNotice(void 0);
        requestDiff(choice, path).then(
          (data) => {
            setBusy(false);
            setReview({ data });
            setReviewTab(data.commits.length > 0 ? "commits" : "working");
            setReviewFile(void 0);
            setAcknowledged(false);
          },
          (error) => {
            setBusy(false);
            setReviewRetry({ path, label: row?.branch ?? path });
            setNotice(messageOf(error));
          }
        );
      };
      const forceDelete = () => {
        if (review === void 0 || review.data.confirmation === void 0 || !acknowledged) return;
        setBusy(true);
        setNotice(void 0);
        const path = review.data.worktree.path;
        const label = review.data.worktree.branch ?? path;
        deleteWorktree(choice, path, review.data.confirmation).then(
          (outcome) => {
            setBusy(false);
            if (outcome.status === "removed") {
              setReview(void 0);
              setNotice(t("notice.deleted"));
              refresh();
              return;
            }
            setReview(void 0);
            setAcknowledged(false);
            setReviewRetry({ path, label });
            setNotice(outcome.reason);
          },
          (error) => {
            setBusy(false);
            setReview(void 0);
            setAcknowledged(false);
            setReviewRetry({ path, label });
            setNotice(messageOf(error));
          }
        );
      };
      const beginCleanup = (sources, selected2) => {
        cleanupGeneration.current += 1;
        setCleanup(sources);
        setCleanupSelected(selected2);
        setCleanupReviews({});
        setCleanupAck(void 0);
        setCleanupFailures([]);
        setOutcomes(void 0);
      };
      const openCurrentCleanup = () => {
        if (list.state.phase !== "ready") return;
        const value = list.state.value;
        const sources = [{ target: choice, list: value }];
        const selected2 = selection === void 0 ? safeKeys(sources) : selection.filter((path) => {
          const row = value.worktrees.find((entry) => entry.path === path);
          return row !== void 0 && !rowLocked(row, value.repo.liveAgents);
        }).map((path) => cleanupKey(choice, path));
        beginCleanup(sources, selected2);
      };
      const openWorkspaceCleanup = (id) => {
        setBusy(true);
        const target = { workspace: id };
        requestList(target).then(
          (value) => {
            setBusy(false);
            const sources = [{ target, list: value }];
            beginCleanup(sources, safeKeys(sources));
          },
          (error) => {
            setBusy(false);
            setNotice(messageOf(error));
          }
        );
      };
      const reviewAll = () => {
        if (overview.state.phase !== "ready") return;
        setBusy(true);
        const rows = overview.state.value.workspaces;
        const current = overview.state.value.current;
        void Promise.all(
          rows.map(async (row) => {
            if (row.id === current && list.state.phase === "ready") {
              return { source: { target: choice, list: list.state.value } };
            }
            try {
              const value = await requestList({ workspace: row.id });
              return { source: { target: { workspace: row.id }, list: value } };
            } catch (error) {
              return { failure: { name: row.name, error: messageOf(error) } };
            }
          })
        ).then((loaded) => {
          setBusy(false);
          const failures = loaded.map((entry) => entry.failure).filter((entry) => entry !== void 0);
          const sources = loaded.map((entry) => entry.source).filter((entry) => entry !== void 0);
          if (failures.length > 0) {
            setCleanupFailures(failures);
            setNotice(
              `Some workspaces could not be loaded: ${failures.map((failure) => `${failure.name} (${failure.error})`).join(", ")}`
            );
            return;
          }
          if (sources.length === 0) return;
          beginCleanup(sources, safeKeys(sources));
        });
      };
      const removeSelected = () => {
        if (cleanup === void 0) return;
        const items = cleanupItems(cleanup).filter((item) => cleanupSelected.includes(item.key));
        if (items.length === 0) return;
        setBusy(true);
        setNotice(void 0);
        void runCleanupBatch(
          items,
          cleanupReviews,
          (target, path, confirmation) => requestRemove(target, path, confirmation).then(() => void 0)
        ).then((batch) => {
          setBusy(false);
          const protectedOutcomes = cleanupItems(cleanup).filter(
            (item) => !cleanupSelected.includes(item.key) && rowLocked(item.row, item.list.repo.liveAgents)
          ).map((item) => ({
            key: item.key,
            label: item.row.branch ?? item.row.path,
            workspaceName: item.workspaceName,
            status: "skipped",
            ...item.row.reason === void 0 ? {} : { reason: item.row.reason }
          }));
          setOutcomes([...batch.outcomes, ...protectedOutcomes]);
          if (batch.stale.length > 0) {
            setCleanupReviews((previous) => {
              const next = { ...previous };
              for (const key of batch.stale) delete next[key];
              return next;
            });
            setCleanupAck(void 0);
          }
          refresh();
        });
      };
      const sweep = () => {
        const requestedScope = targetKey(choice);
        setBusy(true);
        setNotice(t("notice.sweepRunning"));
        requestSweep(choice).then(
          (swept) => {
            setBusy(false);
            setNotice(swept.reportError === void 0 ? t("notice.sweepDone") : swept.reportError);
            if (targetKey(choiceRef.current) !== requestedScope) return;
            setManualReport({ scope: requestedScope, report: swept.report });
            reports.reload();
            list.reload();
          },
          (error) => {
            setBusy(false);
            setNotice(messageOf(error));
          }
        );
      };
      const repo = list.state.phase === "ready" ? list.state.value.repo : void 0;
      const manualForCurrent = manualReportFor(manualReport, choice);
      const reportsCount = reports.state.phase === "ready" ? reports.state.value.reports.length + (manualForCurrent !== void 0 && !reports.state.value.reports.some((report) => report.at === manualForCurrent.at) ? 1 : 0) : void 0;
      const selected = selection ?? [];
      const cleanupSignature = cleanup === void 0 ? "" : cleanupSelectionSignature(cleanupItems(cleanup), cleanupSelected, cleanupReviews);
      const cleanupAcknowledged = cleanupAck !== void 0 && cleanupSignature !== "" && cleanupAck === cleanupSignature;
      const body = view === "workspaces" ? workspacesContent() : view === "history" ? historyContent() : currentContent();
      function currentContent() {
        return listContent(
          list.state,
          list.refreshing,
          t,
          () => list.reload(),
          (value) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            CurrentView,
            {
              list: value,
              t,
              selection: selected,
              busy,
              sizesBusy,
              onToggle: (path) => {
                const row = value.worktrees.find((entry) => entry.path === path);
                if (row === void 0 || rowLocked(row, value.repo.liveAgents)) return;
                const currentlySelected = (selection ?? []).includes(path);
                setSelection(
                  (previous) => (previous ?? []).includes(path) ? (previous ?? []).filter((entry) => entry !== path) : [...previous ?? [], path]
                );
                setExplicitSelection((previous) => {
                  if (currentlySelected) return previous.filter((entry) => entry !== path);
                  return cleanupBucket(row, value.repo.liveAgents) === "review" ? [...previous, path] : previous;
                });
              },
              onClear: () => {
                setSelection([]);
                setExplicitSelection([]);
              },
              onReview: (row) => openReviewPath(row.path),
              onOpenCleanup: openCurrentCleanup,
              onRescan: () => runSizes(true)
            }
          )
        );
      }
      function workspacesContent() {
        return listContent(
          overview.state,
          overview.refreshing,
          t,
          () => overview.reload(),
          (value) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            WorkspacesView,
            {
              overview: value,
              t,
              filter,
              busy,
              sizesBusy,
              onFilter: setFilter,
              onOpen: (id) => switchTarget({ workspace: id }),
              onCleanUp: openWorkspaceCleanup,
              onReviewAll: reviewAll,
              onRescan: rescanOverview
            }
          )
        );
      }
      function rescanOverview() {
        const value = overview.state.phase === "ready" ? overview.state.value : void 0;
        const targets = value?.workspaces ?? [];
        if (targets.length === 0) return;
        setSizesBusy(true);
        const failed = [];
        void Promise.all(
          targets.map(
            (workspace) => requestSizes({ workspace: workspace.id }, true).catch(() => {
              failed.push(workspace.name);
              return void 0;
            })
          )
        ).then(() => {
          sized.current.clear();
          setSizesBusy(false);
          if (failed.length > 0) {
            setNotice(`The rescan failed for ${failed.join(", ")}; the last values stay visible.`);
          }
          overview.reload();
        });
      }
      function historyContent() {
        return reportContent(
          reports.state,
          reports.refreshing,
          t,
          () => reports.reload(),
          (value) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            HistoryView,
            {
              value,
              t,
              busy,
              ...manualForCurrent === void 0 ? {} : { extra: manualForCurrent },
              onBack: () => setView("current"),
              onSweep: sweep
            }
          )
        );
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          PanelHeader,
          {
            t,
            view,
            ...repo === void 0 ? {} : { repo },
            ...reportsCount === void 0 ? {} : { reportsCount },
            busy,
            onNavigate: (next) => setView(next),
            onRefresh: refresh
          }
        ),
        notice === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-notice", role: "status", children: [
          notice,
          reviewRetry === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-text-action",
              onClick: () => openReviewPath(reviewRetry.path),
              children: t("state.retry")
            }
          ),
          cleanupFailures.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-worktrees-text-action", onClick: reviewAll, children: t("state.retry") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-scroll", children: body }),
        review === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          ReviewDialog,
          {
            data: review.data,
            t,
            tab: reviewTab,
            activeFile: reviewFile ?? (reviewTab === "commits" ? review.data.commitFiles[0]?.path : review.data.workingFiles[0]?.path),
            acknowledged,
            busy,
            onTab: (next) => {
              setReviewTab(next);
              setReviewFile(void 0);
            },
            onFile: setReviewFile,
            onAcknowledge: setAcknowledged,
            onForce: forceDelete,
            onCancel: () => {
              setReview(void 0);
              setAcknowledged(false);
            }
          }
        ),
        cleanup === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          CleanupDialog,
          {
            sources: cleanup,
            t,
            selected: cleanupSelected,
            busy,
            reviews: cleanupReviews,
            acknowledged: cleanupAcknowledged,
            ...outcomes === void 0 ? {} : { outcomes },
            onToggle: (key) => {
              setCleanupAck(void 0);
              setCleanupSelected(
                (previous) => previous.includes(key) ? previous.filter((entry) => entry !== key) : [...previous, key]
              );
            },
            onAcknowledge: (value) => setCleanupAck(value ? cleanupSignature : void 0),
            onSelectAll: () => {
              setCleanupAck(void 0);
              setCleanupSelected(removableKeys(cleanup));
            },
            onRemove: removeSelected,
            onCancel: () => {
              setCleanup(void 0);
              setCleanupReviews({});
              setCleanupAck(void 0);
              setOutcomes(void 0);
            }
          }
        )
      ] });
    }
    function PanelHeader(props) {
      const { t } = props;
      const title = props.view === "workspaces" ? t("workspaces.title") : props.view === "history" ? t("history.title") : t("title");
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-worktrees-header", children: [
        props.view === "current" ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            className: "dsh-worktrees-icon-action",
            "aria-label": t("actions.back"),
            title: t("actions.back"),
            onClick: () => props.onNavigate("current"),
            children: "\u2190"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-title", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.IconBranchOutlineRegular, { size: 14 }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: title })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-head-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-nav",
              "aria-current": props.view === "workspaces" ? "page" : void 0,
              onClick: () => props.onNavigate("workspaces"),
              children: t("nav.workspaces")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-nav",
              "aria-current": props.view === "history" ? "page" : void 0,
              onClick: () => props.onNavigate("history"),
              children: [
                t("nav.history"),
                props.reportsCount === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-count", children: props.reportsCount })
              ]
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-icon-action",
              "aria-label": t("actions.refresh"),
              title: t("actions.refresh"),
              disabled: props.busy,
              onClick: props.onRefresh,
              children: "\u27F3"
            }
          )
        ] })
      ] });
    }
    function CurrentView(props) {
      const { list, t } = props;
      const now = props.now ?? /* @__PURE__ */ new Date();
      const rows = linkedRows(list.worktrees);
      const live = list.repo.liveAgents;
      const buckets = categorize(rows, live);
      const total = measuredTotal(rows);
      const primary = list.worktrees.find((row) => row.primary);
      const workspaceName = list.repo.primary.split(/[\\/]/u).pop() ?? t("title");
      const selectedRows = rows.filter((row) => props.selection.includes(row.path));
      const selectedSize = measuredTotal(selectedRows);
      const selectedReview = selectedRows.some((row) => cleanupBucket(row, live) === "review");
      const measuredAt = newestMeasuredAt(rows);
      const partial = partialReason(rows);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-view", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(WorkspaceSubline, { list, t }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          Hero,
          {
            t,
            name: workspaceName,
            linked: rows.length,
            total,
            measuredAt,
            partial,
            now,
            buckets
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-pick-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-group-label", children: t("label.worktrees") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-push" }),
          selectedRows.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-worktrees-text-action", onClick: props.onClear, children: t("actions.clearSelection") })
        ] }),
        primary === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(PrimaryStrip, { row: primary, t, now }),
        rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-empty", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-empty-title", children: t("empty.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("empty.body") })
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-rows", children: rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          WorktreeRowView,
          {
            row,
            t,
            now,
            liveAgents: live,
            base: list.repo.base,
            checked: props.selection.includes(row.path),
            busy: props.busy === true,
            onToggle: () => props.onToggle(row.path),
            onReview: () => props.onReview(row)
          },
          row.path
        )) }),
        selectedRows.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-worktrees-bulk", "aria-label": t("bulk.selected"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-bulk-info", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("b", { children: [
              selectedRows.length,
              " ",
              t("bulk.selected")
            ] }),
            selectedSize.measured ? ` \xB7 ${formatBytes(selectedSize.bytes)}` : "",
            selectedSize.partial ? ` \xB7 ${t("label.partial")}` : "",
            selectedSize.reason === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
              " \xB7 ",
              selectedSize.reason
            ] })
          ] }),
          selectedReview ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-bulk-warn", children: t("bulk.warning") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-push" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-btn dsh-worktrees-btn-danger",
              disabled: props.busy === true,
              onClick: props.onOpenCleanup,
              children: `${t("actions.remove")} ${String(selectedRows.length)}\u2026`
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-foot", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("bulk.locked") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-text-action",
              title: t("actions.rescan"),
              disabled: props.sizesBusy === true,
              onClick: props.onRescan,
              children: t("actions.rescan")
            }
          )
        ] })
      ] });
    }
    function WorkspaceSubline(props) {
      const { repo } = props.list;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-subline", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-repo", children: repo.primary.split(/[\\/]/u).pop() }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-sep", children: "\xB7" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
          props.t("review.branch"),
          " ",
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: repo.base ?? "\u2014" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-sep", children: "\xB7" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { title: props.t("bulk.locked"), children: [
          "auto-clean ",
          repo.sweepAt,
          " \xB7 ",
          scopeLabel(repo.scope, props.t)
        ] })
      ] });
    }
    function Hero(props) {
      const { t } = props;
      const size = props.total.measured ? formatBytes(props.total.bytes) : null;
      const measured = props.measuredAt === null ? null : ageLabel(props.measuredAt, props.now);
      const counts = (bucket) => {
        const value = props.buckets[bucket];
        const measuredBytes = value.rows.some((row) => row.size !== null && row.size.bytes !== null);
        return {
          count: value.rows.length,
          bytes: measuredBytes ? formatBytes(value.bytes) : null,
          bytesValue: measuredBytes ? value.bytes : 0
        };
      };
      const facts = ["safe", "review", "inUse"].map((bucket) => ({
        bucket,
        ...counts(bucket)
      }));
      const totalCounts = facts.reduce((sum, fact) => sum + fact.count, 0);
      const totalBytes = facts.reduce((sum, fact) => sum + fact.bytesValue, 0);
      const useBytes = totalBytes > 0;
      const width = (count2, bytes) => {
        const share = useBytes ? bytes / totalBytes : totalCounts === 0 ? 0 : count2 / totalCounts;
        return `${String(Math.round(share * 1e3) / 10)}%`;
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-worktrees-hero", "aria-label": t("hero.linkedSpace"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-hero-num", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-hero-size", children: size ?? "\u2014" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("hero.linkedSpace") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-hero-main", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-hero-top", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: props.name }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
              props.linked,
              " ",
              t("hero.linked")
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-hero-facts", children: facts.map((fact) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: `dsh-worktrees-fact is-${fact.bucket}`, children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: `dsh-worktrees-dot is-${fact.bucket}` }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: fact.count }),
            " ",
            t(`hero.${fact.bucket}`),
            fact.bytes === null ? "" : ` \xB7 ${fact.bytes}`
          ] }, fact.bucket)) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-bar", "aria-hidden": "true", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "i",
              {
                className: "is-safe",
                style: { width: width(facts[0]?.count ?? 0, facts[0]?.bytesValue ?? 0) }
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "i",
              {
                className: "is-review",
                style: { width: width(facts[1]?.count ?? 0, facts[1]?.bytesValue ?? 0) }
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "i",
              {
                className: "is-inUse",
                style: { width: width(facts[2]?.count ?? 0, facts[2]?.bytesValue ?? 0) }
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-meta dsh-worktrees-hero-note", children: [
            t("hero.primaryExcluded"),
            " \xB7",
            " ",
            measured === null ? t("sizes.never") : `${t("sizes.at")} ${measured}`,
            props.partial === null ? "" : ` \xB7 ${t("label.partial")}: ${props.partial}`
          ] })
        ] })
      ] });
    }
    function PrimaryStrip(props) {
      const { row, t } = props;
      const size = sizeLabel(row.size);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-primary", title: row.reason, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-lock", "aria-hidden": "true", children: "\u2302" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-primary-main", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-row-top", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: row.branch ?? t("row.primary") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-chip", children: t("row.primaryReason") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
              t("label.active"),
              " ",
              ageLabel(row.lastActivity, props.now) ?? "\u2014"
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta dsh-worktrees-path", children: row.path })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-row-size", children: size ?? "" })
      ] });
    }
    function WorktreeRowView(props) {
      const { row, t } = props;
      const locked = rowLocked(row, props.liveAgents);
      const inUseByTurn = props.liveAgents > 0;
      const age = ageLabel(row.created, props.now);
      const size = sizeLabel(row.size);
      const facts = [];
      if (row.unmergedCommits > 0) {
        facts.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-review", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-review" }),
            plural(row.unmergedCommits, t("row.commitNotMerged"), t("row.commitsNotMerged"))
          ] }, "commits")
        );
      }
      if (row.merged === true) {
        facts.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-safe", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-safe" }),
            `${t("row.mergedInto")} ${props.base ?? t("review.branch")}`
          ] }, "merged")
        );
      }
      if (row.changedFiles > 0) {
        facts.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-review", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-review" }),
            plural(row.changedFiles, t("row.changedFile"), t("row.changedFiles"))
          ] }, "files")
        );
      } else if (row.merged === true && row.unmergedCommits === 0) {
        facts.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-safe", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-safe" }),
            t("row.clean")
          ] }, "clean")
        );
      }
      if (row.status === "stalled") {
        const idle = ageLabel(row.lastActivity, props.now);
        facts.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-review", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-review" }),
            idle === null ? t("row.stalled") : `${t("row.stalled")} \xB7 ${idle} idle`
          ] }, "stalled")
        );
      }
      if (row.detached) {
        facts.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot" }),
            t("row.detached")
          ] }, "detached")
        );
      }
      const activity = ageLabel(row.lastActivity, props.now);
      facts.push(
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot" }),
          activity === null ? t("row.activityUnknown") : `${t("label.active")} ${activity}`
        ] }, "activity")
      );
      if (!row.safe && !row.confirmable && !row.permanent) {
        facts.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-inUse", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-inUse" }),
            t("row.unverifiable")
          ] }, "unverifiable")
        );
      }
      if (locked) {
        facts.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-inUse", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-inUse" }),
            t(`status.${row.status}`)
          ] }, "inuse")
        );
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "div",
        {
          className: `dsh-worktrees-row${locked ? " is-blocked" : ""}${props.checked ? " is-selected" : ""}`,
          title: row.reason,
          children: [
            locked ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "span",
              {
                className: "dsh-worktrees-lock",
                role: "img",
                "aria-label": t("row.inUse"),
                title: t("row.inUse"),
                children: "\u{1F512}"
              }
            ) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "input",
              {
                type: "checkbox",
                checked: props.checked,
                "aria-label": row.branch ?? row.path,
                disabled: props.busy,
                onChange: props.onToggle
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-row-main", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-row-top", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { className: "dsh-worktrees-row-name", children: row.branch ?? row.path }),
                inUseByTurn ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-chip is-inUse", children: t("row.inUse") }) : null,
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                  "span",
                  {
                    className: "dsh-worktrees-meta",
                    title: `${t("label.created")} ${row.created ?? "\u2014"}`,
                    children: [
                      t("label.created"),
                      " ",
                      age ?? "\u2014"
                    ]
                  }
                )
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-facts", children: [
                facts.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: row.reason }) : facts,
                rowHasChanges(row) ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "dsh-worktrees-row-link",
                    disabled: props.busy,
                    onClick: props.onReview,
                    children: t("actions.viewChanges")
                  }
                ) : null
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta dsh-worktrees-path", children: row.path })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-row-size", children: size ?? "\u2014" })
          ]
        }
      );
    }
    function filterWorkspaces(rows, query) {
      const trimmed = query.trim().toLowerCase();
      if (trimmed === "") return [...rows];
      return rows.filter(
        (row) => row.current || row.name.toLowerCase().includes(trimmed) || row.primary.toLowerCase().includes(trimmed)
      );
    }
    function WorkspacesView(props) {
      const { t, overview } = props;
      const now = props.now ?? /* @__PURE__ */ new Date();
      const rows = filterWorkspaces(overview.workspaces, props.filter);
      const linked = overview.workspaces.reduce((sum, row) => sum + row.linked, 0);
      const safe = overview.workspaces.reduce((sum, row) => sum + row.safe.count, 0);
      const review = overview.workspaces.reduce((sum, row) => sum + row.review.count, 0);
      const inUse = overview.workspaces.reduce((sum, row) => sum + row.inUse.count, 0);
      const measured = overview.workspaces.filter(
        (row) => row.total !== null && row.total.bytes !== null
      );
      const totalBytes = measured.reduce((sum, row) => sum + (row.total?.bytes ?? 0), 0);
      const categoryBytes = (key) => overview.workspaces.reduce((sum, row) => sum + (row[key].size?.bytes ?? 0), 0);
      const categoryMeasured = (key) => overview.workspaces.some((row) => row[key].size !== null && row[key].size.bytes !== null);
      const safeBytes = categoryBytes("safe");
      const reviewBytes = categoryBytes("review");
      const inUseBytes = categoryBytes("inUse");
      const partial = measured.some((row) => row.total?.partial === true);
      const newest = measured.reduce((latest, row) => {
        const at = row.total?.measuredAt ?? null;
        return at !== null && (latest === null || Date.parse(at) > Date.parse(latest)) ? at : latest;
      }, null);
      const counts = [safe, review, inUse];
      const bytes = [safeBytes, reviewBytes, inUseBytes];
      const useBytes = categoryMeasured("safe") || categoryMeasured("review") || categoryMeasured("inUse");
      const totalCategoryBytes = safeBytes + reviewBytes + inUseBytes;
      const width = (count2, value) => {
        const share = useBytes ? totalCategoryBytes === 0 ? 0 : value / totalCategoryBytes : safe + review + inUse === 0 ? 0 : count2 / (safe + review + inUse);
        return `${String(Math.round(share * 1e3) / 10)}%`;
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-view", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-subline", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("workspaces.summary") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-sep", children: "\xB7" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
            overview.workspaces.length,
            " ",
            t("workspaces.count")
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-sep", children: "\xB7" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: newest === null ? t("sizes.never") : `${t("sizes.at")} ${ageLabel(newest, now)}` })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-worktrees-hero", "aria-label": t("workspaces.summary"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-hero-num", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-hero-size", children: measured.length === 0 ? "\u2014" : formatBytes(totalBytes) }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("hero.linkedSpace") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-hero-main", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-hero-top", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: t("workspaces.summary") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
                linked,
                " ",
                t("workspaces.linked")
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-hero-facts", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-safe", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-safe" }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: safe }),
                " ",
                t("hero.safe"),
                categoryMeasured("safe") ? ` \xB7 ${formatBytes(safeBytes)}` : ""
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-review", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-review" }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: review }),
                " ",
                t("hero.review"),
                categoryMeasured("review") ? ` \xB7 ${formatBytes(reviewBytes)}` : ""
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-inUse", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-inUse" }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: inUse }),
                " ",
                t("hero.inUse"),
                categoryMeasured("inUse") ? ` \xB7 ${formatBytes(inUseBytes)}` : ""
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-bar", "aria-hidden": "true", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "is-safe", style: { width: width(counts[0] ?? 0, bytes[0] ?? 0) } }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "is-review", style: { width: width(counts[1] ?? 0, bytes[1] ?? 0) } }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "is-inUse", style: { width: width(counts[2] ?? 0, bytes[2] ?? 0) } })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-meta dsh-worktrees-hero-note", children: [
              t("hero.primaryExcluded"),
              " \xB7 ",
              t("workspaces.sort"),
              partial ? ` \xB7 ${t("label.partial")}` : ""
            ] })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-list-bar", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: overview.workspaces.length }),
            " ",
            t("workspaces.count"),
            " \xB7 ",
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: safe }),
            " ",
            t("hero.safe"),
            " \xB7",
            " ",
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: safe === 0 ? formatBytes(0) : categoryMeasured("safe") ? formatBytes(safeBytes) : t("sizes.never") }),
            " ",
            t("workspaces.ready")
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-text-action is-primary",
              disabled: props.busy === true,
              title: t("actions.reviewAll"),
              onClick: props.onReviewAll,
              children: t("actions.reviewAll")
            }
          )
        ] }),
        overview.workspaces.length > 8 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-ws-tools", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              type: "search",
              className: "dsh-worktrees-search",
              placeholder: t("workspaces.filter"),
              "aria-label": t("workspaces.filter"),
              value: props.filter,
              onChange: (event) => props.onFilter(event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("workspaces.sort") })
        ] }) : null,
        rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-empty", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-empty-title", children: t("workspaces.emptyTitle") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("workspaces.emptyBody") })
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-ws-list", children: rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          WorkspaceCard,
          {
            row,
            t,
            now,
            busy: props.busy === true,
            onOpen: () => props.onOpen(row.id),
            onCleanUp: () => props.onCleanUp(row.id)
          },
          row.id
        )) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-foot", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("hero.primaryExcluded") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-text-action",
              disabled: props.sizesBusy === true,
              onClick: props.onRescan,
              children: t("actions.rescan")
            }
          )
        ] })
      ] });
    }
    function WorkspaceCard(props) {
      const { row, t } = props;
      const total = row.safe.count + row.review.count + row.inUse.count;
      const safeBytes = row.safe.size?.bytes ?? 0;
      const reviewBytes = row.review.size?.bytes ?? 0;
      const inUseBytes = row.inUse.size?.bytes ?? 0;
      const useBytes = row.safe.size !== null && row.safe.size.bytes !== null || row.review.size !== null && row.review.size.bytes !== null || row.inUse.size !== null && row.inUse.size.bytes !== null;
      const totalBytes = safeBytes + reviewBytes + inUseBytes;
      const width = (count2, value) => {
        const share = useBytes ? totalBytes === 0 ? 0 : value / totalBytes : total === 0 ? 0 : count2 / total;
        return `${String(Math.round(share * 1e3) / 10)}%`;
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: `dsh-worktrees-ws-card${row.current ? " is-current" : ""}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-ws-main", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-ws-top", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-row-name", children: row.name }),
            row.current ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-chip", children: t("workspaces.current") }) : null,
            row.liveAgents > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-chip is-inUse", children: t("row.inUse") }) : null
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-meta", children: [
            row.linked,
            " linked \xB7 ",
            row.safe.count,
            " ",
            t("hero.safe"),
            " \xB7 ",
            row.review.count,
            " ",
            t("hero.review"),
            " \xB7 ",
            row.inUse.count,
            " ",
            t("hero.inUse")
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-bar is-small", "aria-hidden": "true", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "is-safe", style: { width: width(row.safe.count, safeBytes) } }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "is-review", style: { width: width(row.review.count, reviewBytes) } }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "is-inUse", style: { width: width(row.inUse.count, inUseBytes) } })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-ws-side", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-row-size", children: sizeLabel(row.total) ?? t("sizes.never") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-ws-actions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-worktrees-text-action", onClick: props.onOpen, children: t("workspaces.open") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "dsh-worktrees-text-action is-primary",
                disabled: props.busy,
                onClick: props.onCleanUp,
                children: t("workspaces.cleanup")
              }
            )
          ] })
        ] })
      ] });
    }
    function HistoryView(props) {
      const { t, value } = props;
      const extra = props.extra;
      const reports = extra === void 0 || value.reports.some((report) => report.at === extra.at) ? value.reports : [...value.reports, extra].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-view", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-subline", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("history.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-sep", children: "\xB7" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
            reports.length,
            " recent"
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-list-bar", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("history.emptyBody") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-worktrees-btn",
              disabled: props.busy === true,
              onClick: props.onSweep,
              children: t("actions.sweep")
            }
          )
        ] }),
        value.failure === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FailureLine, { failure: value.failure, t }),
        reports.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-empty", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-empty-title", children: t("history.emptyTitle") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("history.emptyBody") })
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-history", children: reports.map((report) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ReportCard, { report, t, now: props.now ?? /* @__PURE__ */ new Date() }, report.at)) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-foot", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "dsh-worktrees-text-action", onClick: props.onBack, children: [
            "\u2190 ",
            t("title")
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("history.title") })
        ] })
      ] });
    }
    function FailureLine(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-error-text", role: "alert", children: [
        props.t("history.failure"),
        ": ",
        props.failure.message
      ] });
    }
    function ReportCard(props) {
      const { t, report } = props;
      const at = ageLabel(report.at, props.now) ?? report.at;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-worktrees-history-card", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-worktrees-row-top", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: at }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
            t("history.trigger"),
            " ",
            report.trigger,
            report.base === void 0 || report.base === null ? "" : ` \xB7 ${t("review.branch")} ${report.base}`
          ] })
        ] }),
        report.error === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-error-text", children: report.error }),
        reportSection(t("history.removed"), report.removed, "is-safe"),
        reportSection(t("history.kept"), report.kept, "is-review"),
        reportSection(t("history.failed"), report.failed, "is-inUse")
      ] });
    }
    function reportSection(label, rows, tone) {
      if (rows.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-report-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-group-label", children: [
          label,
          " ",
          rows.length
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-report-list", children: rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "dsh-worktrees-report-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: `dsh-worktrees-dot ${tone}` }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-row-name", children: row.branch ?? row.path }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: row.error ?? row.reason })
        ] }, `${row.path}-${row.status}`)) })
      ] });
    }
    function ReviewDialog(props) {
      const { data, t } = props;
      const now = props.now ?? /* @__PURE__ */ new Date();
      const row = data.worktree;
      const files = props.tab === "commits" ? data.commitFiles : data.workingFiles;
      const active = files.find((file) => file.path === props.activeFile) ?? files[0];
      const confirmation = data.confirmation;
      const forceAvailable = confirmation !== void 0 && data.refusal === void 0;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-scrim", "aria-hidden": "true" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "section",
          {
            className: "dsh-worktrees-sheet",
            role: "dialog",
            "aria-modal": "true",
            "aria-label": t("review.title"),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-worktrees-sheet-head", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { className: "dsh-worktrees-sheet-title", children: t("review.title") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-meta", children: [
                    row.branch ?? row.path,
                    " \xB7 ",
                    sizeLabel(row.size) ?? t("sizes.never"),
                    " \xB7",
                    " ",
                    t("label.created"),
                    " ",
                    ageLabel(row.created, now) ?? "\u2014"
                  ] })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "dsh-worktrees-icon-action",
                    "aria-label": t("actions.close"),
                    onClick: props.onCancel,
                    children: "\u2715"
                  }
                )
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-review-summary", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-review", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-review" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: row.unmergedCommits }),
                  " ",
                  t("row.commitsNotMerged")
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-review", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-review" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: row.changedFiles }),
                  " ",
                  t("row.changedFiles")
                ] }),
                row.detached ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-chip is-review", children: t("review.detachedWarning") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("review.branchStays") })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-tabs", role: "tablist", "aria-label": t("review.title"), children: ["commits", "working"].map((tab) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                "button",
                {
                  type: "button",
                  role: "tab",
                  "aria-selected": props.tab === tab,
                  className: `dsh-worktrees-tab${props.tab === tab ? " is-active" : ""}`,
                  onClick: () => props.onTab(tab),
                  children: [
                    t(tab === "commits" ? "review.commits" : "review.working"),
                    " ",
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-count", children: tab === "commits" ? data.commits.length : data.workingFiles.length })
                  ]
                },
                tab
              )) }),
              props.tab === "commits" ? data.commits.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: data.commitsComplete ? t("review.noCommits") : t("review.commitsIncomplete") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-commit-list", children: data.commits.map((commit) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "dsh-worktrees-commit", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: commit.hash.slice(0, 7) }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: commit.subject }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: commit.at === null ? "" : ageLabel(commit.at, now) ?? "" })
              ] }, commit.hash)) }) : null,
              files.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("review.noFiles") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-diff", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-diff-files", children: files.map((file) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                  "button",
                  {
                    type: "button",
                    className: `dsh-worktrees-diff-file${active?.path === file.path ? " is-selected" : ""}`,
                    onClick: () => props.onFile(file.path),
                    children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-status-code", children: file.code }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-path", children: file.path }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-stats", children: file.binary ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("review.binary") }) : file.additions === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "is-add", children: `+${String(file.additions)}` }),
                        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "is-del", children: `\u2212${String(file.deletions ?? 0)}` })
                      ] }) })
                    ]
                  }
                ) }, file.path)) }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(DiffBlock, { file: active, t })
              ] }),
              data.truncated ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-error-text", children: [
                t("review.truncated"),
                " ",
                data.truncatedReason ?? ""
              ] }) : null,
              data.truncated && data.confirmation !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-loss", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-group-label", children: t("review.fullLoss") }),
                data.confirmation.commits.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-report-list", children: data.confirmation.commits.map((commit) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { className: "dsh-worktrees-commit", children: commit }, commit)) }),
                data.confirmation.files.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: data.confirmation.files.map((file) => file.path).join(", ") })
              ] }) : null,
              forceAvailable ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-force", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-group-label", children: t("review.forceTitle") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-loss", children: row.detached ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: plural(row.unmergedCommits, t("review.commit"), t("review.commitPlural")) }),
                  " ",
                  row.unmergedCommits === 1 ? t("review.commitNoBranch") : t("review.commitsNoBranch"),
                  " ",
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: plural(row.changedFiles, t("review.file"), t("review.files")) }),
                  " ",
                  row.changedFiles === 1 ? t("review.fileLost") : t("review.filesLost"),
                  " ",
                  t("review.ignored")
                ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: plural(row.unmergedCommits, t("review.commit"), t("review.commitPlural")) }),
                  " ",
                  row.unmergedCommits === 1 ? t("review.lossCommit") : t("review.lossCommitPlural"),
                  " ",
                  t("review.branchStays"),
                  " ",
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: plural(row.changedFiles, t("review.file"), t("review.files")) }),
                  " ",
                  row.changedFiles === 1 ? t("review.lossFile") : t("review.lossFilePlural"),
                  " ",
                  t("review.ignored")
                ] }) }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "dsh-worktrees-ack", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                    "input",
                    {
                      type: "checkbox",
                      "aria-label": t("review.force"),
                      checked: props.acknowledged,
                      onChange: (event) => props.onAcknowledge(event.target.checked)
                    }
                  ),
                  row.detached ? t("review.acknowledgeDetached") : t("review.acknowledge")
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-sheet-actions", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-worktrees-btn", onClick: props.onCancel, children: t("actions.cancel") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "dsh-worktrees-btn is-danger",
                      disabled: !props.acknowledged || props.busy === true,
                      onClick: props.onForce,
                      children: t("review.force")
                    }
                  )
                ] })
              ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-error-text", children: [
                t("review.unavailable"),
                ": ",
                data.refusal ?? data.worktree.reason
              ] })
            ]
          }
        )
      ] });
    }
    function DiffBlock(props) {
      const { file, t } = props;
      if (file === void 0) return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("review.noSelection") });
      if (file.notReviewable !== void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-worktrees-error-text", children: [
          t("review.notReviewable"),
          ": ",
          file.notReviewable
        ] });
      }
      if (file.binary) return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("review.binary") });
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { className: "dsh-worktrees-diff-block", children: file.diff === "" ? t("review.noSelection") : renderDiffLines(file.diff) });
    }
    function renderDiffLines(text2) {
      return text2.split("\n").map((line, index) => {
        const sign = line.startsWith("+") ? "is-add" : line.startsWith("-") ? "is-del" : line.startsWith("@@") ? "is-hunk" : "";
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "span",
          {
            className: `dsh-worktrees-diff-line ${sign}`,
            children: line
          },
          `${String(index)}:${line.slice(0, 24)}`
        );
      });
    }
    function CleanupDialog(props) {
      const { t } = props;
      const items = cleanupItems(props.sources);
      const selected = items.filter((item) => props.selected.includes(item.key));
      const removable = items.filter((item) => !rowLocked(item.row, item.list.repo.liveAgents));
      const selectedReview = selected.filter(
        (item) => cleanupBucket(item.row, item.list.repo.liveAgents) === "review"
      );
      const selectedTotals = measuredTotal(selected.map((item) => item.row));
      const selectedBytes = selectedTotals.bytes;
      const selectedPartial = selectedTotals.partial;
      const includesReview = selectedReview.length > 0;
      const includesDetached = selectedReview.some(
        (item) => props.reviews[item.key]?.detached ?? item.row.detached
      );
      const reviewStates = selectedReview.map((item) => props.reviews[item.key]);
      const reviewsLoading = reviewStates.some((state) => state === void 0 || state.loading === true);
      const reviewsRefused = reviewStates.some((state) => state?.refusal !== void 0);
      const reviewsReady = !reviewsLoading && !reviewsRefused && reviewStates.every((state) => state?.confirmation !== void 0);
      const forceBlocked = includesReview && (!props.acknowledged || !reviewsReady);
      const groups = ["safe", "review", "inUse"].map((bucket) => ({
        bucket,
        items: items.filter((item) => cleanupBucket(item.row, item.list.repo.liveAgents) === bucket)
      }));
      const multiple = props.sources.length > 1;
      const firstSource = props.sources[0];
      const title = multiple ? t("cleanup.reviewAllTitle") : `${t("cleanup.title")} ${firstSource === void 0 ? "" : sourceName(firstSource.list)}`.trim();
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-scrim", "aria-hidden": "true" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-worktrees-sheet", role: "dialog", "aria-modal": "true", "aria-label": title, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-worktrees-sheet-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { className: "dsh-worktrees-sheet-title", children: title }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("cleanup.sub") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "dsh-worktrees-icon-action",
                "aria-label": t("actions.close"),
                onClick: props.onCancel,
                children: "\u2715"
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-review-summary", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: items.length }),
              " ",
              t("cleanup.linked")
            ] }),
            ["safe", "review", "inUse"].map((bucket) => {
              const group = groups.find((entry) => entry.bucket === bucket);
              return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: `dsh-worktrees-fact is-${bucket}`, children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: `dsh-worktrees-dot is-${bucket}` }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: group?.items.length ?? 0 }),
                " ",
                t(bucket === "inUse" ? "hero.inUse" : `hero.${bucket}`)
              ] }, bucket);
            }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-meta", children: t("cleanup.primaryExcluded") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-sheet-body", children: [
            groups.map(
              (group) => group.items.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-sheet-group", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-group-label", children: [
                  t(`cleanup.${group.bucket}`),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-push" }),
                  group.items.length
                ] }),
                group.items.map((item) => {
                  const locked = rowLocked(item.row, item.list.repo.liveAgents);
                  const reviewed = props.reviews[item.key];
                  const reviewedBranch = reviewed?.branch ?? item.row.branch;
                  const reviewedDetached = reviewed?.detached ?? item.row.detached;
                  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                    "div",
                    {
                      className: `dsh-worktrees-sheet-row${locked ? " is-blocked" : ""}`,
                      title: item.row.reason,
                      children: [
                        locked ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                          "span",
                          {
                            className: "dsh-worktrees-lock",
                            role: "img",
                            "aria-label": t(`status.${item.row.status}`),
                            children: "\u{1F512}"
                          }
                        ) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                          "input",
                          {
                            type: "checkbox",
                            checked: props.selected.includes(item.key),
                            "aria-label": reviewedBranch ?? item.row.path,
                            disabled: props.busy === true,
                            onChange: () => props.onToggle(item.key)
                          }
                        ),
                        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-row-main", children: [
                          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-row-top", children: [
                            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("b", { children: [
                              multiple ? `${item.workspaceName} \xB7 ` : "",
                              reviewedBranch ?? item.row.path
                            ] }),
                            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
                              t("label.created"),
                              " ",
                              ageLabel(item.row.created, /* @__PURE__ */ new Date()) ?? "\u2014"
                            ] }),
                            reviewedDetached ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-chip is-review", children: t("row.detached") }) : null
                          ] }),
                          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-facts", children: [
                            item.row.unmergedCommits > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-review", children: [
                              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-review" }),
                              plural(
                                item.row.unmergedCommits,
                                t("row.commitNotMerged"),
                                t("row.commitsNotMerged")
                              )
                            ] }) : null,
                            item.row.changedFiles > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-review", children: [
                              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-review" }),
                              plural(
                                item.row.changedFiles,
                                t("row.changedFile"),
                                t("row.changedFiles")
                              )
                            ] }) : null,
                            item.row.merged === true && item.row.changedFiles === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-safe", children: [
                              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-safe" }),
                              t("row.clean")
                            ] }) : null,
                            locked ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-fact is-inUse", children: [
                              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-worktrees-dot is-inUse" }),
                              t(`status.${item.row.status}`)
                            ] }) : null
                          ] })
                        ] }),
                        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-row-size", children: sizeLabel(item.row.size) ?? "\u2014" })
                      ]
                    },
                    item.key
                  );
                }),
                group.bucket === "review" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("cleanup.noteReview") }) : null
              ] }, group.bucket)
            ),
            items.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("cleanup.empty") }) : null,
            selectedReview.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-sheet-group", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-group-label", children: t("cleanup.lossInventory") }),
              selectedReview.map((item) => {
                const state = props.reviews[item.key];
                const reviewedBranch = state?.branch ?? item.row.branch;
                const reviewedDetached = state?.detached ?? item.row.detached;
                return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-loss-item", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: `${item.workspaceName} \xB7 ${reviewedDetached ? t("row.detached") : reviewedBranch ?? item.row.path}` }),
                  state === void 0 || state.loading === true ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("cleanup.reviewLoading") }) : state.refusal !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-error-text", children: state.refusal }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                    state.commits === void 0 || state.commits.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-report-list", children: state.commits.map((commit) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { className: "dsh-worktrees-commit", children: commit }, commit)) }),
                    state.files === void 0 || state.files.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: state.files.map((file) => file.path).join(", ") }),
                    reviewedDetached ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-error-text", children: t("review.detachedWarning") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta", children: t("review.branchStays") })
                  ] })
                ] }, item.key);
              })
            ] }),
            props.outcomes === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-outcomes", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-worktrees-group-label", children: t("cleanup.outcomes") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-worktrees-report-list", children: props.outcomes.map((outcome) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "dsh-worktrees-report-row", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                  "i",
                  {
                    className: `dsh-worktrees-dot is-${outcome.status === "removed" ? "safe" : "review"}`
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-row-name", children: [
                  multiple ? `${outcome.workspaceName} \xB7 ` : "",
                  outcome.label
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
                  t(`cleanup.${outcome.status}`),
                  outcome.reason === void 0 ? "" : `: ${outcome.reason}`
                ] })
              ] }, `${outcome.key}-${outcome.status}`)) })
            ] })
          ] }),
          includesReview ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-loss", children: t("cleanup.loss") }),
            reviewsRefused ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-error-text", children: t("cleanup.reviewRequired") }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "dsh-worktrees-ack", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "input",
                {
                  type: "checkbox",
                  "aria-label": t("cleanup.force"),
                  checked: props.acknowledged,
                  disabled: props.busy === true || reviewsLoading || reviewsRefused,
                  onChange: (event) => props.onAcknowledge(event.target.checked)
                }
              ),
              includesDetached ? t("review.acknowledgeDetached") : t("cleanup.acknowledge")
            ] })
          ] }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-meta dsh-worktrees-sheet-hint", children: t("cleanup.ignored") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-sheet-foot", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-bulk-info", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: selected.length }),
              " ",
              t("cleanup.selected"),
              selectedTotals.measured ? ` \xB7 ${formatBytes(selectedBytes)}` : "",
              selectedPartial ? ` \xB7 ${t("label.partial")}` : "",
              selectedTotals.reason === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-worktrees-meta", children: [
                " \xB7 ",
                selectedTotals.reason
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
              "button",
              {
                type: "button",
                className: "dsh-worktrees-text-action",
                disabled: props.busy === true || removable.length === 0 || selected.length === removable.length,
                onClick: props.onSelectAll,
                children: [
                  t("cleanup.selectAll"),
                  " (",
                  removable.length,
                  ")"
                ]
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-worktrees-push" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-worktrees-btn", onClick: props.onCancel, children: t("actions.cancel") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: `dsh-worktrees-btn${includesReview ? " is-danger" : " is-primary"}`,
                disabled: props.busy === true || selected.length === 0 || forceBlocked,
                onClick: props.onRemove,
                children: includesReview ? `${selected.length === 1 ? t("cleanup.force") : t("cleanup.forceMany")} ${String(selected.length)}` : `${selected.length === 1 ? t("cleanup.remove") : t("cleanup.removeMany")} ${String(selected.length)}`
              }
            )
          ] })
        ] })
      ] });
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
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-state", role: "status", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.TextShimmer, { active: true, children: t("state.loading") }) });
    }
    function refreshingLine(t) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-worktrees-refreshing", role: "status", children: t("state.refreshing") });
    }
    function errorState(message, t, retry) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-worktrees-error", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "alert", children: message }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-worktrees-btn", onClick: retry, children: t("state.retry") })
      ] });
    }
    var PANEL_CSS = `
    .dsh-worktrees-panel {
      container-type: inline-size;
      container-name: worktrees;
      position: relative;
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
      gap: 6px;
      padding: 8px 12px 0;
    }
    .dsh-worktrees-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 600;
    }
    .dsh-worktrees-head-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-left: auto;
    }
    .dsh-worktrees-nav {
      border: 0;
      background: transparent;
      color: var(--dsw-alias-text-secondary, #4b5563);
      cursor: pointer;
      font: inherit;
      padding: 2px 4px;
      border-radius: 4px;
    }
    .dsh-worktrees-nav:hover { text-decoration: underline; }
    .dsh-worktrees-nav[aria-current='page'] {
      color: var(--dsw-alias-text-primary, #111827);
      font-weight: 600;
    }
    .dsh-worktrees-count {
      display: inline-block;
      min-width: 14px;
      padding: 0 4px;
      margin-left: 3px;
      border-radius: 8px;
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.16));
      font-size: 10px;
      text-align: center;
    }
    .dsh-worktrees-icon-action {
      border: 0;
      background: transparent;
      color: var(--dsw-alias-text-secondary, #4b5563);
      cursor: pointer;
      font-size: 14px;
      line-height: 1;
      padding: 3px 5px;
      border-radius: 4px;
    }
    .dsh-worktrees-scroll {
      min-height: 0;
      overflow: auto;
      padding: 4px 12px 16px;
    }
    .dsh-worktrees-subline {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      margin: 2px 0 8px;
      color: var(--dsw-alias-text-tertiary, #6b7280);
      font-size: 11px;
    }
    .dsh-worktrees-sep { opacity: 0.5; }
    .dsh-worktrees-repo { font-weight: 600; }
    .dsh-worktrees-meta {
      color: var(--dsw-alias-text-tertiary, #6b7280);
      font-size: 11px;
    }
    .dsh-worktrees-hero {
      display: flex;
      gap: 10px;
      padding: 10px;
      border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24));
      border-radius: 8px;
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.06));
    }
    .dsh-worktrees-hero-num {
      display: flex;
      flex-direction: column;
      justify-content: center;
      min-width: 74px;
    }
    .dsh-worktrees-hero-size { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
    .dsh-worktrees-hero-main { flex: 1; min-width: 0; }
    .dsh-worktrees-hero-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 6px;
    }
    .dsh-worktrees-hero-facts { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0; }
    .dsh-worktrees-fact { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
    .dsh-worktrees-dot {
      display: inline-block;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--dsw-alias-text-tertiary, #9ca3af);
    }
    .dsh-worktrees-dot.is-safe { background: #22a06b; }
    .dsh-worktrees-dot.is-review { background: #d97706; }
    .dsh-worktrees-dot.is-inUse { background: #2563eb; }
    .dsh-worktrees-bar {
      display: flex;
      height: 5px;
      overflow: hidden;
      border-radius: 3px;
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.16));
    }
    .dsh-worktrees-bar.is-small { height: 4px; margin-top: 4px; }
    .dsh-worktrees-bar > i { display: block; height: 100%; }
    .dsh-worktrees-bar > i.is-safe { background: #22a06b; }
    .dsh-worktrees-bar > i.is-review { background: #d97706; }
    .dsh-worktrees-bar > i.is-inUse { background: #2563eb; }
    .dsh-worktrees-hero-note { margin-top: 4px; }
    .dsh-worktrees-pick-head {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 10px 0 4px;
    }
    .dsh-worktrees-group-label { font-weight: 600; }
    .dsh-worktrees-push { flex: 1; }
    .dsh-worktrees-text-action {
      border: 0;
      background: transparent;
      color: var(--dsw-alias-text-secondary, #4b5563);
      cursor: pointer;
      font: inherit;
      padding: 2px 4px;
      border-radius: 4px;
    }
    .dsh-worktrees-text-action:hover { text-decoration: underline; }
    .dsh-worktrees-text-action.is-primary { color: var(--dsw-alias-text-accent, #2563eb); }
    .dsh-worktrees-primary {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      padding: 6px 8px;
      border: 1px dashed var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.32));
      border-radius: 6px;
      margin-bottom: 6px;
    }
    .dsh-worktrees-primary-main { flex: 1; min-width: 0; }
    .dsh-worktrees-lock { opacity: 0.7; width: 14px; text-align: center; }
    .dsh-worktrees-chip {
      display: inline-block;
      padding: 0 5px;
      border-radius: 8px;
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.16));
      font-size: 10px;
    }
    .dsh-worktrees-chip.is-inUse { background: rgba(37, 99, 235, 0.16); color: #1d4ed8; }
    .dsh-worktrees-chip.is-review { background: rgba(217, 119, 6, 0.16); color: #92400e; }
    .dsh-worktrees-row, .dsh-worktrees-ws-card, .dsh-worktrees-history-card, .dsh-worktrees-sheet-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 7px 8px;
      border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24));
      border-radius: 6px;
    }
    .dsh-worktrees-rows, .dsh-worktrees-ws-list, .dsh-worktrees-history {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .dsh-worktrees-row.is-selected {
      border-color: var(--dsw-alias-border-strong, rgba(127, 127, 127, 0.5));
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.08));
    }
    .dsh-worktrees-row.is-blocked { background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.05)); }
    .dsh-worktrees-row-main { display: flex; flex-direction: column; gap: 3px; flex: 1; min-width: 0; }
    .dsh-worktrees-row-top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
    .dsh-worktrees-row-name { overflow-wrap: anywhere; }
    .dsh-worktrees-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .dsh-worktrees-row-size { font-weight: 600; white-space: nowrap; }
    .dsh-worktrees-path { overflow-wrap: anywhere; font-family: var(--dsw-alias-font-mono, monospace); font-size: 10px; }
    .dsh-worktrees-row-link {
      border: 0;
      background: transparent;
      color: var(--dsw-alias-text-accent, #2563eb);
      cursor: pointer;
      font: inherit;
      padding: 0;
      text-decoration: underline;
    }
    .dsh-worktrees-row-link:disabled { opacity: 0.5; cursor: default; }
    .dsh-worktrees-bulk {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-top: 10px;
      padding: 8px;
      border: 1px solid var(--dsw-alias-border-strong, rgba(127, 127, 127, 0.4));
      border-radius: 8px;
      position: sticky;
      bottom: 0;
      background: var(--dsw-alias-surface-primary, #ffffff);
    }
    .dsh-worktrees-bulk-info { font-weight: 600; }
    .dsh-worktrees-bulk-warn { color: #92400e; font-size: 11px; }
    .dsh-worktrees-btn {
      border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.32));
      border-radius: 6px;
      background: var(--dsw-alias-surface-primary, #ffffff);
      color: inherit;
      cursor: pointer;
      font: inherit;
      padding: 4px 10px;
    }
    .dsh-worktrees-btn.is-primary,
    .dsh-worktrees-btn-danger {
      border-color: transparent;
      background: var(--dsw-alias-surface-accent, #2563eb);
      color: #ffffff;
    }
    .dsh-worktrees-btn-danger { background: #b91c1c; }
    .dsh-worktrees-btn.is-danger,
    .dsh-worktrees-btn.is-danger:disabled {
      border-color: transparent;
      background: #b91c1c;
      color: #ffffff;
    }
    .dsh-worktrees-btn:disabled { opacity: 0.55; cursor: default; }
    .dsh-worktrees-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 10px;
    }
    .dsh-worktrees-empty { padding: 10px 0; }
    .dsh-worktrees-empty-title { margin: 0 0 4px; font-weight: 600; }
    .dsh-worktrees-error-text { color: var(--dsw-alias-text-danger, #b91c1c); margin: 6px 0; }
    .dsh-worktrees-state, .dsh-worktrees-refreshing, .dsh-worktrees-error { padding: 8px 0; }
    .dsh-worktrees-list-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin: 8px 0;
    }
    .dsh-worktrees-ws-tools { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .dsh-worktrees-search {
      flex: 1;
      min-width: 0;
      font: inherit;
      padding: 3px 6px;
      border-radius: 6px;
      border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.32));
      background: transparent;
      color: inherit;
    }
    .dsh-worktrees-ws-card { align-items: center; }
    .dsh-worktrees-ws-card.is-current { border-color: var(--dsw-alias-border-strong, rgba(127, 127, 127, 0.48)); }
    .dsh-worktrees-ws-main { flex: 1; min-width: 0; }
    .dsh-worktrees-ws-side { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
    .dsh-worktrees-ws-actions { display: flex; gap: 2px; }
    .dsh-worktrees-history-card { flex-direction: column; }
    .dsh-worktrees-report-section { margin-top: 4px; }
    .dsh-worktrees-report-list { list-style: none; margin: 0; padding: 0; }
    .dsh-worktrees-report-row { display: flex; align-items: baseline; gap: 6px; padding: 1px 0; }
    .dsh-worktrees-notice {
      margin: 6px 12px 0;
      padding: 5px 8px;
      border-radius: 6px;
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.12));
    }
    .dsh-worktrees-scrim {
      position: absolute;
      top: 34px;
      right: 0;
      bottom: 0;
      left: 0;
      background: rgba(17, 24, 39, 0.28);
      z-index: 2;
    }
    .dsh-worktrees-sheet {
      position: absolute;
      top: 34px;
      right: 0;
      bottom: 0;
      left: 0;
      z-index: 3;
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: auto;
      padding: 10px 12px 12px;
      background: var(--dsw-alias-surface-primary, #ffffff);
    }
    .dsh-worktrees-sheet-head { display: flex; align-items: flex-start; gap: 8px; }
    .dsh-worktrees-sheet-title { margin: 0 0 2px; font-size: 14px; }
    .dsh-worktrees-sheet-head .dsh-worktrees-icon-action { margin-left: auto; }
    .dsh-worktrees-review-summary { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
    .dsh-worktrees-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24)); margin-bottom: 8px; }
    .dsh-worktrees-tab {
      border: 0;
      background: transparent;
      color: var(--dsw-alias-text-secondary, #4b5563);
      cursor: pointer;
      font: inherit;
      padding: 5px 6px;
      border-bottom: 2px solid transparent;
    }
    .dsh-worktrees-tab.is-active { border-bottom-color: var(--dsw-alias-text-accent, #2563eb); color: var(--dsw-alias-text-primary, #111827); font-weight: 600; }
    .dsh-worktrees-commit-list { list-style: none; margin: 0 0 8px; padding: 0; }
    .dsh-worktrees-commit { display: flex; gap: 6px; padding: 2px 0; }
    .dsh-worktrees-commit code { color: var(--dsw-alias-text-tertiary, #6b7280); }
    .dsh-worktrees-diff-files { list-style: none; margin: 0 0 6px; padding: 0; }
    .dsh-worktrees-diff-file {
      display: flex;
      align-items: baseline;
      gap: 6px;
      width: 100%;
      border: 0;
      background: transparent;
      color: inherit;
      cursor: pointer;
      font: inherit;
      padding: 3px 4px;
      border-radius: 4px;
      text-align: left;
    }
    .dsh-worktrees-diff-file.is-selected { background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.12)); }
    .dsh-worktrees-diff-file .dsh-worktrees-path { flex: 1; }
    .dsh-worktrees-status-code { font-family: var(--dsw-alias-font-mono, monospace); font-weight: 600; }
    .dsh-worktrees-stats { display: inline-flex; gap: 5px; }
    .dsh-worktrees-stats .is-add { color: #15803d; }
    .dsh-worktrees-stats .is-del { color: #b91c1c; }
    .dsh-worktrees-diff-block {
      margin: 0;
      max-height: 260px;
      overflow: auto;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.08));
      font-family: var(--dsw-alias-font-mono, monospace);
      font-size: 10px;
      line-height: 1.45;
    }
    .dsh-worktrees-diff-line { display: block; white-space: pre; }
    .dsh-worktrees-diff-line.is-add { color: #15803d; background: rgba(21, 128, 61, 0.08); }
    .dsh-worktrees-diff-line.is-del { color: #b91c1c; background: rgba(185, 28, 28, 0.08); }
    .dsh-worktrees-diff-line.is-hunk { color: #1d4ed8; }
    .dsh-worktrees-force {
      border: 1px solid var(--dsw-alias-border-warning, #b45309);
      border-radius: 8px;
      margin-top: 10px;
      padding: 8px;
    }
    .dsh-worktrees-loss { color: #92400e; font-size: 11px; }
    .dsh-worktrees-ack { display: flex; align-items: center; gap: 6px; margin: 6px 0; }
    .dsh-worktrees-sheet-actions { display: flex; justify-content: flex-end; gap: 6px; }
    .dsh-worktrees-sheet-body { display: flex; flex-direction: column; gap: 8px; }
    .dsh-worktrees-sheet-group { display: flex; flex-direction: column; gap: 4px; }
    .dsh-worktrees-sheet-group .dsh-worktrees-group-label { display: flex; align-items: center; gap: 6px; }
    .dsh-worktrees-sheet-row { align-items: center; }
    .dsh-worktrees-sheet-row.is-blocked { opacity: 0.7; }
    .dsh-worktrees-sheet-hint { margin: 6px 0; }
    .dsh-worktrees-sheet-foot {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-top: auto;
      padding-top: 8px;
      border-top: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24));
    }
    .dsh-worktrees-outcomes { border-top: 1px dashed var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24)); padding-top: 6px; }
    @container worktrees (max-width: 520px) {
      .dsh-worktrees-hero { flex-direction: column; }
      .dsh-worktrees-hero-num { flex-direction: row; align-items: baseline; gap: 6px; }
      .dsh-worktrees-ws-card { flex-wrap: wrap; }
      .dsh-worktrees-ws-side { flex-direction: row; align-items: center; justify-content: space-between; width: 100%; }
      .dsh-worktrees-bulk { align-items: flex-start; }
      .dsh-worktrees-bulk-warn { flex-basis: 100%; }
    }
    `;
    return module.exports;
  },
});
