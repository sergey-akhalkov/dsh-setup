window.__ModuleLoader__.load({
  id: "@dsh-setup/plugin-settings",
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

    // packages/plugin-settings/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      SectionIcon: () => SectionIcon,
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);
    var import_dsh_client_ui_primitives2 = require("@deepseek-ai/dsh-client-ui-primitives");

    // packages/plugin-settings/src/client/locale.ts
    var NS = "dsh-setup-settings";
    var EN = {
      nav: "DSH setup",
      title: "Setup settings",
      intro: "Live settings for the rows this setup installs. Each change applies to the running plugin without a reload.",
      readOnly: "This profile does not accept writes. Saving, resetting, and importing are disabled; export still works.",
      loading: "Loading settings\u2026",
      retry: "Retry",
      error: "The settings could not be read: {message}",
      searchLabel: "Search setup rows",
      searchPlaceholder: "Search by name or row id",
      rowsLabel: "Setup rows",
      listEmpty: "No setup-owned row exposes a live setting in this profile.",
      noMatch: "No setup row matches this search.",
      explicit: "Explicit value",
      explicitDefault: "Explicit default (same as inherited)",
      rowLabel: "Open settings for {name}",
      fileOnlyTitle: "Configuration that stays in the profile file",
      fileOnlyIntro: "These fields are registration-bound, mirrored, or read by a timer, so a live edit would not describe the effective behavior. Edit them in the profile patch instead.",
      fileOnlyQuestionTimeout: "The question timeout and its preset switch: the timeout is derived into the preset rows during apply.",
      fileOnlyHindsight: "The Hindsight server address, server mode, autostart switch, and export timers: the export timer is created during apply, and the machine-local hindsight-export.json overrides them.",
      fileOnlyGoalSwitches: "The goal-continuity checkpoint enable, automation, and periodic switches: they install tools, guards, and listeners during apply.",
      fileOnlyWatchdogs: "The goal-continuity idle watchdog timers: the timer is created only when its initial value is positive.",
      fileOnlyMirrored: "The mirrored checkpoint thresholds: goal-continuity checkpoint.minToolCalls, requireWrite, stepInterval, bottleneckAge, enforceParallel, and the workflows checkpointApplicability copies must agree, so both sides stay file-only.",
      fileOnlyWorkflowMirror: "The workflow checkpoint mirror and the verify commands and reviewers: the engine caches these structural definitions.",
      fileOnlySweepAt: "The worktree sweep time: changing it cannot re-arm the running daily timer.",
      fileOnlyMcpServers: "The MCP server fleet: the lazy proxy resolves its servers when it starts.",
      fileOnlyObservability: "The observability rows and hypotheses: they are the shipped signal map, not user preference.",
      formExplicit: "Explicit value in the profile",
      formExplicitDefault: "Explicit default (same as inherited)",
      formInherited: "Inherited: {value}",
      formInheritingNone: "No inherited value",
      formChoiceNone: "Choose a value",
      formResetNote: "Reset restores the inherited values in one write and discards this row\u2019s unsaved drafts. If the result equals the inherited config, the Host may remove the stored profile config of the row, including explicit defaults the reset did not name; their effective values are unchanged. A secret field is never named, so its effective value is unchanged; an explicit secret record equal to the inherited value can be dropped with the rest of the stored row config.",
      formResetDefaultNote: "A field still recorded equal to its inherited value is shown as an explicit default.",
      formDisabled: "This field is disabled in its schema and cannot be edited.",
      formUnsupported: "{count} value(s) are read-only because their shape cannot be edited here.",
      formExpressions: "{count} unevaluated expression(s) are read-only and excluded from export.",
      formNestedSecrets: "Configured secrets inside read-only values",
      formSecretConfigured: "Configured",
      formSecretMissing: "Not configured",
      formSecretHint: "Secret values are never shown, edited, exported, or imported.",
      formReasonExpression: "Unevaluated expression; edit it in the profile file.",
      formReasonArray: "A list cannot be edited in this form.",
      formReasonMap: "A map cannot be edited in this form.",
      formReasonObjectUnion: "A union of object shapes cannot be edited in this form.",
      formReasonUnsupported: "This schema shape cannot be edited in this form.",
      formReasonSecret: "Secret values are never shown.",
      formInvalidNumber: "Enter a finite number.",
      formSave: "Save",
      formSaving: "Saving\u2026",
      formReset: "Reset values",
      formResetting: "Resetting\u2026",
      formDiscard: "Discard changes",
      formSaved: "Saved and applied to the running plugin.",
      formNoChanges: "No change to save.",
      formConflict: "Another writer changed this row. The stored value is unchanged and your draft is kept.",
      formRefused: "The Host refused the write. The stored value is unchanged and your draft is kept.",
      formUnconfirmed: "The write may have been applied, but its response was lost. Re-read the row and check the values: {message}",
      formResetDone: "Inherited values restored.",
      formResetConflict: "Another writer changed this row, so the reset was refused. Your draft is kept.",
      formResetRefused: "The Host refused the reset. Your draft is kept.",
      formResetUnconfirmed: "The reset may have been applied, but its response was lost. Re-read the row: {message}",
      formObservedRevision: "Re-read revision {revision}.",
      formLastObservedRevision: "Last observed revision {revision}.",
      formResetNothing: "No explicit editable value to reset.",
      exportButton: "Export settings",
      exportStale: "The last successful settings read is shown; the latest refresh failed, so export uses that held snapshot.",
      exportEmpty: "No value exists: the exported document has an empty settings object.",
      exportEmptyExcluded: "No portable value exists; {count} non-portable value(s), including configured secrets, were excluded.",
      exportDone: "Exported the setup settings; {count} non-portable value(s) were excluded.",
      importButton: "Apply settings file",
      importHint: "Import applies only the values the file names and never removes a value; a re-import of an export is a no-op. Each row is written atomically, and a rejected row does not block the others. Import preserves effective values, not stored override records: if the write makes a row equal to its inherited config, the Host may drop the stored explicit-default records, and their effective values are unchanged.",
      importInvalid: "The file was not applied: {reason}",
      importMissingFile: "Choose a JSON settings file first.",
      importUnreadable: "The selected file could not be read; nothing was applied.",
      importStale: "The settings snapshot is stale and could not be refreshed; nothing was applied.",
      importReadOnly: "The profile became read-only; nothing was applied.",
      importReport: "Import report",
      importApplied: "applied",
      importUnchanged: "unchanged",
      importMissing: "missing",
      importRejected: "rejected",
      importUnconfirmed: "unconfirmed",
      importConflict: "conflict",
      importRefused: "refused"
    };

    // packages/plugin-settings/src/client/page.tsx
    var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var import_react = require("react");

    // packages/plugin-settings/src/client/model.ts
    var SETUP_PREFIX = "dsh-setup-";
    function pathKey(path) {
      return path.map((segment) => segment.replaceAll("%", "%25").replaceAll("/", "%2F")).join("/");
    }
    function pathStartsWith(path, prefix) {
      return prefix.length <= path.length && prefix.every((segment, index) => segment === path[index]);
    }
    function isPlainObject(value) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
      const proto = Object.getPrototypeOf(value);
      return proto === Object.prototype || proto === null;
    }
    function isExpression(value) {
      return isPlainObject(value) && typeof value.__jsExpr === "string";
    }
    function getPath(value, path) {
      let current = value;
      for (const key of path) {
        if (!isPlainObject(current) && !Array.isArray(current)) return void 0;
        current = current[key];
      }
      return current;
    }
    function hasPath(value, path) {
      if (path.length === 0) return value !== void 0;
      const parent = getPath(value, path.slice(0, -1));
      if (Array.isArray(parent)) return Number(path[path.length - 1]) < parent.length;
      return isPlainObject(parent) && Object.hasOwn(parent, path[path.length - 1]);
    }
    function humanize(key) {
      const words = key.replaceAll("-", " ").replaceAll("_", " ").trim();
      return words === "" ? key : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
    }
    function displayName(id) {
      return humanize(id.startsWith(SETUP_PREFIX) ? id.slice(SETUP_PREFIX.length) : id);
    }
    function nodeOf(envelope, ref) {
      if (typeof ref !== "number" && typeof ref !== "string") return void 0;
      return envelope.refs[String(ref)];
    }
    function isScalarLiteral(value) {
      return typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value);
    }
    function literalsOf(envelope, node) {
      if (node.type === "const") return isScalarLiteral(node.value) ? [node.value] : void 0;
      if (node.type !== "union") return void 0;
      const values = [];
      for (const member of node.list ?? []) {
        const child = nodeOf(envelope, member);
        if (child?.type !== "const" || !isScalarLiteral(child.value)) return void 0;
        values.push(child.value);
      }
      return values.length === 0 ? void 0 : values;
    }
    function unsupportedReason(node, envelope) {
      if (node.type === "array") return "array";
      if (node.type === "dict") return "map";
      if (node.type === "union") {
        const members = (node.list ?? []).map((member) => nodeOf(envelope, member));
        return members.every((member) => member?.type === "object") ? "object-union" : "unsupported";
      }
      return "unsupported";
    }
    function secretConfigured(secrets, path) {
      return secrets.some((secret) => secret.set && pathStartsWith(path, secret.path));
    }
    function secretAt(secrets, path) {
      return secrets.some((secret) => pathStartsWith(path, secret.path));
    }
    function buildFormModel(namespace) {
      const editable = [];
      let excluded = 0;
      let expressions = 0;
      let unsupported = 0;
      let hasExplicit = false;
      const secrets = namespace.secrets ?? [];
      const empty = () => Object.freeze({
        fields: [],
        editable: [],
        declaresEditable: false,
        excluded: 0,
        hiddenExcluded: 0,
        expressions: 0,
        unsupported: 0,
        hasExplicit: false
      });
      if (typeof namespace.schema !== "object" || namespace.schema === null) return empty();
      const envelope = namespace.schema;
      if (typeof envelope.refs !== "object" || envelope.refs === null) return empty();
      const schema = envelope;
      const root = nodeOf(schema, schema.uid);
      const countHidden = (node, path) => {
        let count = 0;
        for (const [key, ref] of Object.entries(node.dict ?? {})) {
          const child = nodeOf(schema, ref);
          if (child === void 0) continue;
          const childPath = [...path, key];
          if (child.meta?.hidden === true) {
            if (!secretAt(secrets, childPath) && hasPath(namespace.user, childPath)) count += 1;
          } else if (child.type === "object") {
            count += countHidden(child, childPath);
          }
        }
        return count;
      };
      const hiddenExcluded = root === void 0 ? 0 : root.meta?.hidden === true ? secretAt(secrets, []) || !hasPath(namespace.user, []) || isExpression(namespace.user) ? 0 : 1 : countHidden(root, []);
      const rootSecret = secretAt(secrets, []) || root?.meta?.role === "secret";
      const declaresEditable = (node, path) => {
        if (node.meta?.role === "secret" || node.meta?.disabled === true || secretAt(secrets, path)) {
          return false;
        }
        if (node.type === "object") {
          return Object.entries(node.dict ?? {}).some(([key, ref]) => {
            const child = nodeOf(schema, ref);
            return child !== void 0 && child.meta?.hidden !== true && declaresEditable(child, [...path, key]);
          });
        }
        return node.type === "boolean" || node.type === "number" || node.type === "string" || literalsOf(schema, node) !== void 0;
      };
      const fieldsOf = (node, path, disabled2, inheritedSecret) => {
        const children = [];
        for (const [key, ref] of Object.entries(node.dict ?? {})) {
          const child = nodeOf(schema, ref);
          if (child === void 0 || child.meta?.hidden === true) continue;
          children.push(...fieldOf(child, [...path, key], disabled2, inheritedSecret));
        }
        return children;
      };
      const fieldOf = (node, path, inheritedDisabled, inheritedSecret) => {
        const user = getPath(namespace.user, path);
        const value = getPath(namespace.value, path);
        const inherited = getPath(namespace.base, path);
        const explicit = hasPath(namespace.user, path);
        const secret = inheritedSecret || node.meta?.role === "secret" || secretAt(secrets, path);
        const disabled2 = inheritedDisabled || node.meta?.disabled === true;
        const label = humanize(path[path.length - 1] ?? "");
        const common = {
          path,
          label,
          ...node.meta?.description === void 0 ? {} : { description: node.meta.description },
          value,
          inherited,
          explicit,
          explicitDefault: explicit && (typeof user === "boolean" || typeof user === "number" || typeof user === "string") && user === inherited,
          disabled: disabled2,
          secret,
          secretConfigured: secretConfigured(secrets, path)
        };
        if (secret) {
          return [{ ...common, kind: "unsupported", reason: "secret" }];
        }
        if (isExpression(user) || isExpression(value)) {
          expressions += 1;
          return [{ ...common, kind: "expression", reason: "expression" }];
        }
        if (node.type === "object") {
          return [
            {
              ...common,
              kind: "group",
              children: fieldsOf(node, path, disabled2, secret)
            }
          ];
        }
        const literals = literalsOf(schema, node);
        if (literals !== void 0) {
          return [{ ...common, kind: "choice", choices: literals }];
        }
        if (node.type === "boolean") return [{ ...common, kind: "boolean" }];
        if (node.type === "number") {
          return [
            {
              ...common,
              kind: "number",
              ...node.meta?.min === void 0 ? {} : { min: node.meta.min },
              ...node.meta?.max === void 0 ? {} : { max: node.meta.max },
              ...node.meta?.step === void 0 ? {} : { step: node.meta.step }
            }
          ];
        }
        if (node.type === "string") return [{ ...common, kind: "string" }];
        unsupported += 1;
        return [{ ...common, kind: "unsupported", reason: unsupportedReason(node, schema) }];
      };
      const flatten = (list) => {
        for (const field of list) {
          if (field.kind === "group") {
            flatten(field.children ?? []);
            continue;
          }
          if (field.explicit) hasExplicit = true;
          if (field.kind === "expression" || field.kind === "unsupported") {
            if (field.explicit && !field.secret) excluded += 1;
            continue;
          }
          if (field.disabled) {
            if (field.explicit && !field.secret) excluded += 1;
            continue;
          }
          if (field.secret) continue;
          editable.push(field);
        }
      };
      const fields = [];
      const disabled = root?.meta?.disabled === true;
      const declares = root !== void 0 && !rootSecret && declaresEditable(root, []);
      if (root?.meta?.hidden === true) {
        return Object.freeze({
          fields: [],
          editable: [],
          declaresEditable: false,
          excluded: 0,
          hiddenExcluded,
          expressions: 0,
          unsupported: 0,
          hasExplicit: false
        });
      }
      if (!rootSecret && (isExpression(namespace.user) || isExpression(namespace.value))) {
        expressions += 1;
        hasExplicit = isExpression(namespace.user);
        if (hasExplicit) excluded += 1;
        return Object.freeze({
          fields: [],
          editable: [],
          declaresEditable: declares,
          excluded,
          hiddenExcluded,
          expressions,
          unsupported,
          hasExplicit
        });
      }
      for (const [key, ref] of Object.entries(root?.dict ?? {})) {
        const node = nodeOf(schema, ref);
        if (node === void 0 || node.meta?.hidden === true) continue;
        const list = fieldOf(node, [key], disabled, rootSecret);
        fields.push(...list);
        flatten(list);
      }
      return Object.freeze({
        fields,
        editable,
        declaresEditable: declares,
        excluded,
        hiddenExcluded,
        expressions,
        unsupported,
        hasExplicit
      });
    }
    function settingsView(snapshot) {
      const view = snapshot.view;
      const canExport = view !== void 0;
      const stale = canExport && snapshot.error !== null;
      if (view === void 0) {
        return {
          status: snapshot.status,
          writable: false,
          canExport: false,
          stale: false,
          error: snapshot.error,
          rows: [],
          knownRows: []
        };
      }
      const rows = [];
      const knownRows = [];
      for (const namespace of view.namespaces) {
        if (!namespace.ns.startsWith(SETUP_PREFIX)) continue;
        const model = buildFormModel(namespace);
        const settingsRow = {
          id: namespace.ns,
          name: displayName(namespace.ns),
          revision: namespace.revision,
          value: namespace.value,
          base: namespace.base,
          user: namespace.user,
          secrets: namespace.secrets ?? [],
          writable: view.writable,
          model
        };
        knownRows.push(settingsRow);
        if (model.declaresEditable) rows.push(settingsRow);
      }
      rows.sort((left, right) => left.id.localeCompare(right.id));
      knownRows.sort((left, right) => left.id.localeCompare(right.id));
      return {
        status: snapshot.status,
        writable: view.writable,
        canExport,
        stale,
        error: snapshot.error,
        rows,
        knownRows
      };
    }
    function matchesQuery(row, query) {
      const text = query.trim().toLowerCase();
      return text === "" || row.name.toLowerCase().includes(text) || row.id.toLowerCase().includes(text);
    }
    function sameScalar(field, value) {
      if (field.kind === "number") {
        return value === void 0 ? field.value === void 0 || field.value === null : typeof value === "number" && value === field.value;
      }
      return value === field.value;
    }
    function resetPaths(row) {
      return row.model.editable.filter((field) => field.explicit).map((field) => field.path);
    }

    // packages/plugin-settings/src/client/portable.ts
    var EXPORT_VERSION = 1;
    var EXPORT_FILENAME = "dsh-setup-settings.json";
    function insert(target, path, value) {
      let node = target;
      for (const key of path.slice(0, -1)) {
        const child = node[key];
        if (!isPlainObject(child)) node[key] = {};
        node = node[key];
      }
      node[path[path.length - 1]] = value;
    }
    function sorted(value) {
      if (Array.isArray(value)) return value.map(sorted);
      if (!isPlainObject(value)) return value;
      return Object.fromEntries(
        Object.keys(value).sort().map((key) => [key, sorted(value[key])])
      );
    }
    function portable(field, value) {
      if (field.kind === "boolean") return typeof value === "boolean";
      if (field.kind === "number") return typeof value === "number" && Number.isFinite(value);
      if (field.kind === "string") return typeof value === "string";
      if (field.kind === "choice") return (field.choices ?? []).some((choice) => choice === value);
      return false;
    }
    function countConfiguredSecrets(row, excluded) {
      const seen = /* @__PURE__ */ new Set();
      for (const secret of row.secrets) {
        if (!secret.set) continue;
        const key = pathKey(secret.path);
        if (seen.has(key)) continue;
        seen.add(key);
        excluded.count += 1;
      }
    }
    function collect(field, user, target, excluded) {
      if (field.secret) return;
      const present = hasPath(user, field.path);
      if (field.disabled) {
        if (present) excluded.count += 1;
        return;
      }
      if (field.kind === "group") {
        const value2 = getPath(user, field.path);
        if (!present) return;
        if (isExpression(value2) || !isPlainObject(value2)) {
          excluded.count += 1;
          return;
        }
        for (const child of field.children ?? []) collect(child, user, target, excluded);
        return;
      }
      if (field.kind === "expression" || field.kind === "unsupported") {
        if (present) excluded.count += 1;
        return;
      }
      if (!present) return;
      const value = getPath(user, field.path);
      if (!portable(field, value)) {
        excluded.count += 1;
        return;
      }
      insert(target, field.path, value);
    }
    function exportDocument(view) {
      const excluded = { count: 0 };
      const entries = [];
      for (const row of view.knownRows) {
        excluded.count += row.model.hiddenExcluded;
        countConfiguredSecrets(row, excluded);
        if (isExpression(row.user)) {
          excluded.count += 1;
          continue;
        }
        const values = {};
        for (const field of row.model.fields) collect(field, row.user, values, excluded);
        if (Object.keys(values).length > 0)
          entries.push([row.id, sorted(values)]);
      }
      entries.sort(([left], [right]) => left.localeCompare(right));
      const settings = Object.fromEntries(entries);
      const document2 = Object.freeze({
        version: EXPORT_VERSION,
        settings: Object.freeze(settings)
      });
      const text = `${JSON.stringify(document2, null, 2)}
    `;
      return {
        document: document2,
        text,
        excluded: excluded.count,
        empty: Object.keys(settings).length === 0
      };
    }
    function parseExportDocument(text) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ok: false, reason: "The file is not valid JSON." };
      }
      if (!isPlainObject(parsed)) return { ok: false, reason: "The document root must be an object." };
      if (parsed.version !== EXPORT_VERSION) {
        return { ok: false, reason: `The document version must be ${String(EXPORT_VERSION)}.` };
      }
      if (!isPlainObject(parsed.settings)) {
        return { ok: false, reason: "The document needs a settings object." };
      }
      return {
        ok: true,
        document: {
          version: EXPORT_VERSION,
          settings: parsed.settings
        }
      };
    }
    function decimalShift(data, digits) {
      const text = data.toString();
      if (text.includes("e")) return data * 10 ** digits;
      const dot = text.indexOf(".");
      if (dot === -1) return data * 10 ** digits;
      const fraction = text.slice(dot + 1);
      const integer = text.slice(0, dot);
      if (fraction.length <= digits) return Number(`${integer}${fraction.padEnd(digits, "0")}`);
      return Number(`${integer}${fraction.slice(0, digits)}.${fraction.slice(digits)}`);
    }
    function isMultipleOf(value, min, step) {
      const absolute = Math.abs(step);
      if (!/^\d+\.\d+$/u.test(absolute.toString())) return (value - min) % absolute === 0;
      const digits = absolute.toString().split(".")[1]?.length ?? 0;
      return Math.abs(decimalShift(value, digits) - decimalShift(min, digits)) % decimalShift(absolute, digits) === 0;
    }
    function shapeError(field, value) {
      if (value === null) return "null is not an accepted value";
      if (field.kind === "boolean") return typeof value === "boolean" ? void 0 : "must be a boolean";
      if (field.kind === "number") {
        if (typeof value !== "number" || !Number.isFinite(value)) return "must be a finite number";
        if (field.min !== void 0 && value < field.min) return `must be at least ${String(field.min)}`;
        if (field.max !== void 0 && value > field.max) return `must be at most ${String(field.max)}`;
        if (field.step !== void 0 && field.step > 0) {
          if (!isMultipleOf(value, field.min ?? 0, field.step)) {
            return `must be a multiple of ${String(field.step)}`;
          }
        }
        return void 0;
      }
      if (field.kind === "string") return typeof value === "string" ? void 0 : "must be a string";
      if (field.kind === "choice") {
        return (field.choices ?? []).some((choice) => choice === value) ? void 0 : `must be one of ${(field.choices ?? []).map((choice) => JSON.stringify(choice)).join(", ")}`;
      }
      return "is not a portable scalar field";
    }
    function planSection(row, section) {
      const ops = [];
      const walk = (fields, values, prefix) => {
        for (const [key, value] of Object.entries(values)) {
          const path = [...prefix, key];
          const field = fields.find(
            (candidate) => candidate.path.length === path.length && candidate.path[prefix.length] === key
          );
          if (field === void 0) {
            return `"${path.join(".")}" is not an editable, portable field of ${row.id}`;
          }
          if (field.secret) {
            return `"${path.join(".")}" is a secret field and cannot be imported`;
          }
          if (field.disabled) {
            return `"${path.join(".")}" is disabled by its schema and cannot be imported`;
          }
          if (field.kind === "group") {
            if (isExpression(value)) {
              return `uses an unevaluated expression at "${path.join(".")}"`;
            }
            if (!isPlainObject(value)) {
              return `"${path.join(".")}" is not a portable scalar field`;
            }
            if (Object.keys(value).length === 0) continue;
            const nested = walk(field.children ?? [], value, path);
            if (nested !== void 0) return nested;
            continue;
          }
          if (isExpression(value)) {
            return `uses an unevaluated expression at "${path.join(".")}"`;
          }
          if (field.kind === "expression" || field.kind === "unsupported") {
            return `"${path.join(".")}" cannot be reproduced from a portable file`;
          }
          const shape = shapeError(field, value);
          if (shape !== void 0) return `"${path.join(".")}" ${shape}`;
          if (!sameScalar(field, value)) ops.push({ op: "set", path: [...field.path], value });
        }
        return void 0;
      };
      const reason = walk(row.model.fields, section, []);
      return reason === void 0 ? { ops } : { reason };
    }
    function planImport(rows, document2) {
      const plans = [];
      for (const id of Object.keys(document2.settings).sort()) {
        const row = rows.find((candidate) => candidate.id === id);
        if (row === void 0) {
          plans.push({ id, status: "missing", ops: [] });
          continue;
        }
        const section = document2.settings[id];
        if (!isPlainObject(section)) {
          plans.push({
            id,
            row,
            status: "rejected",
            reason: "the row value must be an object",
            ops: []
          });
          continue;
        }
        if (isExpression(section)) {
          plans.push({
            id,
            row,
            status: "rejected",
            reason: `the row value for ${id} is an unevaluated expression`,
            ops: []
          });
          continue;
        }
        if (Object.keys(section).length === 0) {
          plans.push({ id, row, status: "unchanged", ops: [] });
          continue;
        }
        const plan = planSection(row, section);
        if ("reason" in plan) {
          plans.push({ id, row, status: "rejected", reason: plan.reason, ops: [] });
        } else if (plan.ops.length === 0) {
          plans.push({ id, row, status: "unchanged", ops: [] });
        } else {
          plans.push({ id, row, ops: plan.ops });
        }
      }
      return plans;
    }

    // packages/plugin-settings/src/client/actions.ts
    async function write(forms, row, ops) {
      const form = forms.get(row.id);
      try {
        const accepted = await form.mutate(ops, row.revision);
        if (accepted) return { kind: "saved" };
      } catch (error) {
        let observed;
        let observedFrom = "cached";
        try {
          const describe = forms.describe();
          const refresh = describe.load;
          if (typeof refresh === "function") {
            await refresh.call(describe);
          } else if (describe.getSnapshot().status !== "ready") {
            await describe.ensure();
          } else {
            throw new Error("no fresh read available");
          }
          const settled = describe.getSnapshot();
          const containsRow = settled.view?.namespaces.some((namespace) => namespace.ns === row.id) === true;
          if (settled.error === null && containsRow) observedFrom = "fresh";
          observed = forms.get(row.id).getSnapshot().revision;
        } catch {
          observed = form.getSnapshot().revision;
        }
        return {
          kind: "unconfirmed",
          message: error instanceof Error ? error.message : String(error),
          ...observed === void 0 ? {} : { revision: observed },
          observed: observedFrom
        };
      }
      const revision = form.getSnapshot().revision;
      if (revision !== void 0 && revision > row.revision) return { kind: "conflict", revision };
      return { kind: "refused" };
    }
    async function saveRow(forms, row, drafts) {
      const ops = [];
      for (const field of row.model.editable) {
        const key = pathKey(field.path);
        if (!Object.hasOwn(drafts, key)) continue;
        const value = drafts[key];
        if (field.kind === "number" && !(typeof value === "number" && Number.isFinite(value))) {
          return { kind: "refused", message: "a number field holds no finite number" };
        }
        if (sameScalar(field, value)) continue;
        ops.push({ op: "set", path: [...field.path], value });
      }
      if (ops.length === 0) return { kind: "noop" };
      return write(forms, row, ops);
    }
    async function resetRow(forms, row) {
      const paths = resetPaths(row);
      if (paths.length === 0) return { kind: "noop" };
      return write(
        forms,
        row,
        paths.map((path) => ({ op: "unset", path: [...path] }))
      );
    }
    async function importSettings(forms, rows, text) {
      const parsed = parseExportDocument(text);
      if (!parsed.ok) return parsed;
      const results = [];
      for (const plan of planImport(rows, parsed.document)) {
        const writable = plan.row === void 0 ? forms.describe().getSnapshot().view?.writable === true : forms.get(plan.row.id).getSnapshot().writable;
        if (!writable) {
          results.push({
            id: plan.id,
            status: "rejected",
            classification: "refused",
            reason: "the profile is read-only"
          });
          continue;
        }
        if (plan.status === "missing") {
          results.push({ id: plan.id, status: "missing" });
          continue;
        }
        if (plan.status === "rejected") {
          results.push({
            id: plan.id,
            status: "rejected",
            classification: "refused",
            ...plan.reason === void 0 ? {} : { reason: plan.reason }
          });
          continue;
        }
        if (plan.status === "unchanged" || plan.row === void 0) {
          results.push({ id: plan.id, status: "unchanged" });
          continue;
        }
        const outcome = await write(forms, plan.row, plan.ops);
        if (outcome.kind === "saved") results.push({ id: plan.id, status: "applied" });
        else if (outcome.kind === "conflict") {
          results.push({
            id: plan.id,
            status: "rejected",
            classification: "conflict",
            reason: "the row changed after the page read it"
          });
        } else if (outcome.kind === "unconfirmed") {
          const revision = outcome.revision === void 0 ? "" : outcome.observed === "fresh" ? ` (re-read revision ${String(outcome.revision)})` : ` (last observed revision ${String(outcome.revision)})`;
          results.push({
            id: plan.id,
            status: "unconfirmed",
            reason: `${outcome.message}${revision}`
          });
        } else if (outcome.kind === "refused") {
          results.push({
            id: plan.id,
            status: "rejected",
            classification: "refused",
            ...outcome.message === void 0 ? {} : { reason: outcome.message }
          });
        } else {
          results.push({ id: plan.id, status: "unchanged" });
        }
      }
      return { ok: true, results };
    }

    // packages/plugin-settings/src/client/page.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var FILE_ONLY_KEYS = [
      "fileOnlyQuestionTimeout",
      "fileOnlyHindsight",
      "fileOnlyGoalSwitches",
      "fileOnlyWatchdogs",
      "fileOnlyMirrored",
      "fileOnlyWorkflowMirror",
      "fileOnlySweepAt",
      "fileOnlyMcpServers",
      "fileOnlyObservability"
    ];
    function valueText(value) {
      if (value === void 0) return "\u2014";
      if (typeof value === "string") return value;
      if (typeof value === "boolean" || typeof value === "number") return String(value);
      try {
        return JSON.stringify(value) ?? String(value);
      } catch {
        return String(value);
      }
    }
    function outcomeNotice(t, outcome, verb) {
      const reset = verb === "reset";
      switch (outcome.kind) {
        case "saved":
          return { tone: "success", text: t(reset ? "formResetDone" : "formSaved") };
        case "noop":
          return { tone: "warning", text: t(reset ? "formResetNothing" : "formNoChanges") };
        case "conflict":
          return { tone: "error", text: t(reset ? "formResetConflict" : "formConflict") };
        case "refused":
          return {
            tone: "error",
            text: outcome.message === void 0 ? t(reset ? "formResetRefused" : "formRefused") : `${t(reset ? "formResetRefused" : "formRefused")} (${outcome.message})`
          };
        case "unconfirmed": {
          const observed = outcome.revision === void 0 ? "" : ` ${t(
            outcome.observed === "fresh" ? "formObservedRevision" : "formLastObservedRevision",
            {
              revision: outcome.revision
            }
          )}`;
          return {
            tone: "warning",
            text: `${t(reset ? "formResetUnconfirmed" : "formUnconfirmed", { message: outcome.message })}${observed}`
          };
        }
      }
    }
    function reasonText(t, field) {
      switch (field.reason) {
        case "expression":
          return t("formReasonExpression");
        case "array":
          return t("formReasonArray");
        case "map":
          return t("formReasonMap");
        case "object-union":
          return t("formReasonObjectUnion");
        case "secret":
          return t("formReasonSecret");
        default:
          return t("formReasonUnsupported");
      }
    }
    function FieldMeta(props) {
      const { t, field } = props;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        field.kind !== "group" && field.explicit ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-setup-badge", children: t(field.explicitDefault ? "formExplicitDefault" : "formExplicit") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-setup-hint", children: [
          field.description === void 0 ? null : `${field.description} \xB7 `,
          t(
            field.inherited === void 0 ? "formInheritingNone" : "formInherited",
            field.inherited === void 0 ? {} : { value: valueText(field.inherited) }
          )
        ] })
      ] });
    }
    function FieldControl(props) {
      const { t, rowId, field, draft, readOnly, onEdit } = props;
      const id = `dsh-setup-${rowId}-${pathKey(field.path)}`;
      const key = pathKey(field.path);
      const fieldReadOnly = readOnly || field.disabled;
      if (field.kind === "group") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("fieldset", { className: "dsh-setup-group", disabled: field.disabled, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("legend", { children: field.label }),
          field.description === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: field.description }),
          field.disabled ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: t("formDisabled") }) : null,
          (field.children ?? []).map((child) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            FieldControl,
            {
              t,
              rowId,
              field: child,
              draft,
              readOnly,
              onEdit
            },
            pathKey(child.path)
          ))
        ] });
      }
      if (field.kind === "expression" || field.kind === "unsupported") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-setup-readonly", "data-kind": field.kind, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-setup-label", children: field.label }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-setup-readonly-value", children: field.secret ? field.secretConfigured ? t("formSecretConfigured") : t("formSecretMissing") : valueText(field.value) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: reasonText(t, field) }),
          field.secret ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: t("formSecretHint") }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldMeta, { t, field })
        ] });
      }
      const hasDraft = Object.hasOwn(draft, key);
      const current = hasDraft ? draft[key] : field.value;
      const invalid = field.kind === "number" && hasDraft && !(typeof current === "number" && Number.isFinite(current));
      let control;
      if (field.kind === "boolean") {
        control = /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          import_dsh_client_ui_primitives.Checkbox,
          {
            checked: current === true,
            disabled: fieldReadOnly,
            label: field.label,
            onChange: (next) => {
              onEdit(key, next);
            }
          }
        );
      } else if (field.kind === "choice") {
        const choices = field.choices ?? [];
        const selected = choices.findIndex((choice) => choice === current);
        control = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-setup-control", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: id, children: field.label }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "select",
            {
              id,
              value: selected === -1 ? "" : String(selected),
              disabled: fieldReadOnly,
              onChange: (event) => {
                const choice = choices[Number(event.target.value)];
                if (choice !== void 0) onEdit(key, choice);
              },
              children: [
                selected === -1 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "", disabled: true, children: t("formChoiceNone") }) : null,
                choices.map((choice, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: String(index), children: String(choice) }, `${typeof choice}:${String(choice)}`))
              ]
            }
          )
        ] });
      } else if (field.kind === "number") {
        control = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-setup-control", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: id, children: field.label }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Input,
            {
              id,
              type: "number",
              value: current === void 0 ? "" : String(current),
              min: field.min,
              max: field.max,
              step: field.step,
              disabled: fieldReadOnly,
              "aria-invalid": invalid ? "true" : void 0,
              onChange: (event) => {
                const text = event.target.value.trim();
                onEdit(key, text === "" ? void 0 : Number(text));
              }
            }
          ),
          invalid ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-error", role: "alert", children: t("formInvalidNumber") }) : null
        ] });
      } else {
        control = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-setup-control", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: id, children: field.label }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Input,
            {
              id,
              type: "text",
              value: typeof current === "string" ? current : current === void 0 ? "" : valueText(current),
              placeholder: current === void 0 ? t("formInheritingNone") : void 0,
              disabled: fieldReadOnly,
              onChange: (event) => {
                onEdit(key, event.target.value);
              }
            }
          )
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-setup-field", children: [
        control,
        field.disabled ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: t("formDisabled") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldMeta, { t, field })
      ] });
    }
    function FileOnlyNote(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-setup-file-only", "aria-labelledby": "dsh-setup-file-only-title", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: "dsh-setup-file-only-title", children: props.t("fileOnlyTitle") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: props.t("fileOnlyIntro") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { children: FILE_ONLY_KEYS.map((key) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: props.t(key) }, key)) })
      ] });
    }
    function findField(fields, key) {
      for (const field of fields) {
        if (pathKey(field.path) === key) return field;
        const child = findField(field.children ?? [], key);
        if (child !== void 0) return child;
      }
      return void 0;
    }
    function hiddenConfiguredSecrets(row) {
      const rendered = /* @__PURE__ */ new Set();
      const collect2 = (fields) => {
        for (const field of fields) {
          if (field.secret) rendered.add(pathKey(field.path));
          else collect2(field.children ?? []);
        }
      };
      collect2(row.model.fields);
      return row.secrets.filter((secret) => secret.set && !rendered.has(pathKey(secret.path)));
    }
    function RowForm(props) {
      const { t, row, draft, notice, busy, readOnly } = props;
      const controlsReadOnly = readOnly || props.editingDisabled === true;
      let dirty = false;
      let invalid = false;
      for (const field of row.model.editable) {
        const key = pathKey(field.path);
        if (!Object.hasOwn(draft, key)) continue;
        const value = draft[key];
        if (field.kind === "number" && !(typeof value === "number" && Number.isFinite(value))) {
          if (value === void 0 && (field.value === void 0 || field.value === null)) continue;
          invalid = true;
          continue;
        }
        if (!sameScalar(field, value)) dirty = true;
      }
      const resettable = resetPaths(row).length > 0;
      const hiddenSecrets = hiddenConfiguredSecrets(row);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-setup-form", "aria-labelledby": `dsh-setup-row-${row.id}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { id: `dsh-setup-row-${row.id}`, children: row.name }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: row.id }) })
        ] }),
        readOnly ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-notice", role: "note", children: t("readOnly") }) : null,
        row.model.expressions > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-notice", role: "note", children: t("formExpressions", { count: row.model.expressions }) }) : null,
        row.model.unsupported > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-notice", role: "note", children: t("formUnsupported", { count: row.model.unsupported }) }) : null,
        row.model.fields.map((field) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          FieldControl,
          {
            t,
            rowId: row.id,
            field,
            draft,
            readOnly: controlsReadOnly,
            onEdit: props.onEdit
          },
          pathKey(field.path)
        )),
        hiddenSecrets.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-setup-readonly", "data-kind": "secret", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-setup-label", children: t("formNestedSecrets") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { children: hiddenSecrets.map((secret) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: secret.path.join(".") }),
            " ",
            t("formSecretConfigured")
          ] }, pathKey(secret.path))) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: t("formSecretHint") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-reset-note", children: t("formResetNote") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-reset-note", children: t("formResetDefaultNote") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-setup-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "primary",
              size: "sm",
              disabled: !dirty || invalid || busy || readOnly,
              onClick: props.onSave,
              children: busy ? t("formSaving") : t("formSave")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              disabled: !resettable || busy || readOnly,
              onClick: props.onReset,
              children: busy ? t("formResetting") : t("formReset")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "ghost",
              size: "sm",
              disabled: !dirty || busy,
              onClick: props.onDiscard,
              children: t("formDiscard")
            }
          )
        ] }),
        notice === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "p",
          {
            className: `dsh-setup-result dsh-setup-result-${notice.tone}`,
            role: notice.tone === "success" ? "status" : "alert",
            children: notice.text
          }
        )
      ] });
    }
    function SettingsList(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-setup-list", "aria-label": props.t("rowsLabel"), children: props.rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "button",
        {
          type: "button",
          className: "dsh-setup-row",
          "aria-current": row.id === props.selected ? "true" : void 0,
          "aria-label": props.t("rowLabel", { name: row.name }),
          onClick: () => {
            props.onSelect(row.id);
          },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-setup-row-name", children: row.name }),
            row.model.hasExplicit ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-setup-badge", children: props.t("explicit") }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { className: "dsh-setup-row-id", children: row.id })
          ]
        }
      ) }, row.id)) });
    }
    function ImportReport(props) {
      if (!props.state.ok) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-result dsh-setup-result-error", role: "alert", children: props.t("importInvalid", { reason: props.state.text }) });
      }
      const report = props.state.value;
      if (!report.ok) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-result dsh-setup-result-error", role: "alert", children: props.t("importInvalid", { reason: report.reason }) });
      }
      const label = {
        applied: "importApplied",
        unchanged: "importUnchanged",
        missing: "importMissing",
        rejected: "importRejected",
        unconfirmed: "importUnconfirmed"
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-setup-import-report", "aria-label": props.t("importReport"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: props.t("importReport") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { children: report.results.map((result) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { "data-status": result.status, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: result.id }),
          " ",
          props.t(label[result.status] ?? "importRejected"),
          result.classification === void 0 ? null : ` (${props.t(result.classification === "conflict" ? "importConflict" : "importRefused")})`,
          result.reason === void 0 ? null : `: ${result.reason}`
        ] }, result.id)) })
      ] });
    }
    function download(text) {
      if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return;
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = EXPORT_FILENAME;
      anchor.click();
      URL.revokeObjectURL(url);
    }
    function SettingsPage(props) {
      const { t, configForms } = props;
      const snapshot = props.useSettings((value) => value);
      const view = settingsView(snapshot);
      const [query, setQuery] = (0, import_react.useState)("");
      const [selected, setSelected] = (0, import_react.useState)(void 0);
      const [drafts, setDrafts] = (0, import_react.useState)({});
      const [notices, setNotices] = (0, import_react.useState)({});
      const [busy, setBusy] = (0, import_react.useState)(false);
      const [pendingRow, setPendingRow] = (0, import_react.useState)(void 0);
      const [exportNotice, setExportNotice] = (0, import_react.useState)(void 0);
      const [importState, setImportState] = (0, import_react.useState)(void 0);
      const rows = view.rows.filter((row2) => matchesQuery(row2, query));
      const row = rows.find((candidate) => candidate.id === selected);
      const setNotice = (id, notice) => {
        setNotices((previous) => {
          const next = { ...previous };
          if (notice === void 0) delete next[id];
          else next[id] = notice;
          return next;
        });
      };
      const clearDrafts = (id) => {
        setDrafts((previous) => {
          const next = { ...previous };
          delete next[id];
          return next;
        });
      };
      const clearSubmitted = (id, submitted) => {
        setDrafts((previous) => {
          const current = previous[id];
          if (current === void 0) return previous;
          const remaining = { ...current.values };
          for (const [key, value] of Object.entries(submitted)) {
            if (Object.hasOwn(remaining, key) && Object.is(remaining[key], value)) delete remaining[key];
          }
          const next = { ...previous };
          if (Object.keys(remaining).length === 0) delete next[id];
          else next[id] = { ...current, values: remaining };
          return next;
        });
      };
      const save = async (target) => {
        const draft = drafts[target.id];
        const submitted = draft?.values ?? {};
        setBusy(true);
        setPendingRow(target.id);
        try {
          const captured = { ...target, revision: draft?.revision ?? target.revision };
          const outcome = await saveRow(configForms, captured, submitted);
          setNotice(target.id, outcomeNotice(t, outcome, "save"));
          if (outcome.kind === "saved") {
            clearSubmitted(target.id, submitted);
          }
        } finally {
          setBusy(false);
          setPendingRow(void 0);
        }
      };
      const reset = async (target) => {
        const revision = drafts[target.id]?.revision ?? target.revision;
        setBusy(true);
        setPendingRow(target.id);
        try {
          const outcome = await resetRow(configForms, { ...target, revision });
          setNotice(target.id, outcomeNotice(t, outcome, "reset"));
          if (outcome.kind === "saved") clearDrafts(target.id);
        } finally {
          setBusy(false);
          setPendingRow(void 0);
        }
      };
      const exportAll = () => {
        if (!view.canExport) return;
        const result = exportDocument(view);
        setExportNotice(
          result.empty ? result.excluded === 0 ? t("exportEmpty") : t("exportEmptyExcluded", { count: result.excluded }) : t("exportDone", { count: result.excluded })
        );
        download(result.text);
      };
      const importFile = async (file) => {
        if (file === void 0) {
          setImportState({ ok: false, text: t("importMissingFile") });
          return;
        }
        setBusy(true);
        try {
          let text;
          try {
            text = await file.text();
          } catch {
            setImportState({ ok: false, text: t("importUnreadable") });
            return;
          }
          const describe = configForms.describe();
          let snapshot2 = describe.getSnapshot();
          if (snapshot2.view !== void 0 && !snapshot2.view.writable) {
            setImportState({ ok: false, text: t("importReadOnly") });
            return;
          }
          if (snapshot2.view === void 0) {
            setImportState({ ok: false, text: t("importStale") });
            return;
          }
          if (snapshot2.error !== null) {
            const load = describe.load;
            let refreshed = false;
            if (typeof load === "function") {
              try {
                await load.call(describe);
              } catch {
                refreshed = false;
              }
              snapshot2 = describe.getSnapshot();
              refreshed = snapshot2.error === null && snapshot2.view !== void 0;
            }
            if (!refreshed) {
              setImportState({ ok: false, text: t("importStale") });
              return;
            }
          }
          if (snapshot2.view === void 0) {
            setImportState({ ok: false, text: t("importStale") });
            return;
          }
          if (!snapshot2.view.writable) {
            setImportState({ ok: false, text: t("importReadOnly") });
            return;
          }
          const outcome = await importSettings(configForms, settingsView(snapshot2).knownRows, text);
          setImportState({ ok: true, value: outcome });
        } finally {
          setBusy(false);
        }
      };
      let body;
      if (view.error !== null && !view.canExport && view.status !== "loading") {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-setup-result dsh-setup-result-error", role: "alert", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("error", { message: view.error }) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              onClick: () => {
                void configForms.describe().ensure();
              },
              children: t("retry")
            }
          )
        ] });
      } else if (view.status === "loading" || view.status === "idle" && view.rows.length === 0) {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-state", role: "status", children: t("loading") });
      } else if (view.rows.length === 0) {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-state", children: t("listEmpty") });
      } else {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-setup-search", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: "dsh-setup-search", children: t("searchLabel") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Input,
              {
                id: "dsh-setup-search",
                type: "search",
                value: query,
                placeholder: t("searchPlaceholder"),
                onChange: (event) => {
                  setQuery(event.target.value);
                }
              }
            )
          ] }),
          rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-state", children: t("noMatch") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            SettingsList,
            {
              t,
              rows,
              ...row === void 0 ? {} : { selected: row.id },
              onSelect: setSelected
            }
          ),
          row === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            RowForm,
            {
              t,
              row,
              draft: drafts[row.id]?.values ?? {},
              ...notices[row.id] === void 0 ? {} : { notice: notices[row.id] },
              busy,
              readOnly: !view.writable,
              editingDisabled: pendingRow === row.id,
              onEdit: (key, value) => {
                const field = findField(row.model.fields, key);
                setDrafts((previous) => {
                  const current = previous[row.id];
                  const clearedAbsent = field !== void 0 && field.kind === "number" && value === void 0 && (field.value === void 0 || field.value === null);
                  if (field !== void 0 && (clearedAbsent || sameScalar(field, value))) {
                    if (current === void 0) return previous;
                    const values = { ...current.values };
                    delete values[key];
                    const next = { ...previous };
                    if (Object.keys(values).length === 0) delete next[row.id];
                    else next[row.id] = { revision: current.revision, values };
                    return next;
                  }
                  const base = current ?? { revision: row.revision, values: {} };
                  return {
                    ...previous,
                    [row.id]: {
                      revision: base.revision,
                      values: { ...base.values, [key]: value }
                    }
                  };
                });
              },
              onDiscard: () => {
                clearDrafts(row.id);
                setNotice(row.id, void 0);
              },
              onSave: () => {
                void save(row);
              },
              onReset: () => {
                void reset(row);
              }
            }
          )
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-setup-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { children: t("title") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-intro", children: t("intro") }),
        view.writable ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-notice", role: "note", children: t("readOnly") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-setup-page-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              disabled: !view.canExport,
              onClick: exportAll,
              children: t("exportButton")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-setup-control", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: "dsh-setup-import", children: t("importButton") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "input",
              {
                id: "dsh-setup-import",
                type: "file",
                accept: "application/json,.json",
                disabled: !view.writable || busy,
                onChange: (event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  void importFile(file);
                }
              }
            )
          ] })
        ] }),
        view.stale ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-notice", role: "note", children: t("exportStale") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-hint", children: t("importHint") }),
        exportNotice === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-setup-result dsh-setup-result-success", role: "status", children: exportNotice }),
        importState === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ImportReport, { t, state: importState }),
        body,
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FileOnlyNote, { t })
      ] });
    }

    // packages/plugin-settings/src/client/index.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    var inject = ["slots", "locale", "configForms"];
    function SectionIcon(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives2.IconSlidersTwoOutlineMedium, { size: props.size }) });
    }
    function apply(ctx) {
      const slots = ctx.get("slots");
      const locale = ctx.get("locale");
      const configForms = ctx.get("configForms");
      if (slots === void 0 || locale === void 0 || configForms === void 0) return;
      const t = locale.bind(NS);
      ctx.effect(() => locale.register(NS, "en", EN));
      ctx.effect(
        () => slots.inject(
          "settings.section",
          () => slots.register(
            {
              name: "settings.section",
              id: "dsh-setup",
              order: 40,
              label: () => t("nav"),
              locale: NS,
              inject: () => ({
                hooks: { settings: configForms.describe() },
                configForms
              })
            },
            SettingsPage
          )
        )
      );
      ctx.effect(
        () => slots.inject(
          "settings.section.icon",
          () => slots.register(
            { name: "settings.section.icon", id: "dsh-setup", order: 40 },
            SectionIcon
          )
        )
      );
      void configForms.describe().ensure();
    }
    return module.exports;
  },
});
