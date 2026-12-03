window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-notifications",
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

    // packages/plugin-notifications/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      REGISTRATION_ID: () => REGISTRATION_ID,
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);

    // packages/plugin-notifications/src/client/i18n.ts
    var NS = "dsh-studio-notifications";
    var EN = {
      "notice.region": "Notifications",
      "notice.finished": "Turn finished",
      "notice.summary": "{count} sessions finished",
      "notice.untitled": "Session",
      "notice.waiting": "Waiting for you",
      "notice.approval": "Approval needed",
      "notice.question": "A question needs your answer",
      "notice.planReview": "A plan needs your review",
      "os.finished": "Turn finished",
      "os.summary": "{count} sessions finished",
      "os.waiting": "Waiting for you",
      "os.approval": "Approval needed",
      "os.question": "A question needs your answer",
      "os.planReview": "A plan needs your review",
      "settings.title": "Notifications",
      "settings.enabled": "Notify when a turn finishes or an interaction waits",
      "settings.sound": "Play a sound",
      "settings.system": "Use system notifications",
      "settings.permission": "Allow system notifications",
      "settings.permissionDenied": "System notifications are blocked in the browser settings.",
      "settings.permissionUnsupported": "This surface has no system notifications."
    };
    function interactionLabel(kind) {
      switch (kind) {
        case "approval":
          return "notice.approval";
        case "question":
          return "notice.question";
        case "plan-review":
          return "notice.planReview";
        default:
          return "notice.waiting";
      }
    }

    // packages/plugin-notifications/src/client/notice.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var NOTICE_CSS = `
    .dsh-notifications-stack {
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 60;
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-width: min(360px, calc(100vw - 32px));
      color: var(--dsw-alias-label-primary, #111827);
    }
    .dsh-notifications-notice {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      padding: 10px 14px;
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.14));
      border-left: 3px solid var(--dsw-alias-label-secondary, #6b7280);
      border-radius: 10px;
      background: var(--dsw-alias-bg-base, #fff);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
      font: inherit;
      color: inherit;
      text-align: left;
      cursor: pointer;
    }
    .dsh-notifications-notice:focus-visible {
      outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
      outline-offset: 2px;
    }
    .dsh-notifications-notice.is-waiting {
      border-left-color: var(--dsw-alias-state-warning, #d97706);
    }
    .dsh-notifications-notice.is-finished,
    .dsh-notifications-notice.is-summary {
      border-left-color: var(--dsw-alias-state-success, #16a34a);
    }
    .dsh-notifications-title {
      font-size: 13px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .dsh-notifications-detail {
      font-size: 12px;
      color: var(--dsw-alias-label-secondary, #4b5563);
    }
    `;
    function detailOf(entry, t) {
      if (entry.kind === "waiting") return t(interactionLabel(entry.interactionKind));
      if (entry.kind === "finished") return t("notice.finished");
      return void 0;
    }
    function activate(entry, props) {
      if (entry.kind === "summary") {
        props.focus();
        props.dismiss(entry.id);
        return;
      }
      if (entry.sessionId !== void 0) props.open(entry.sessionId);
      if (entry.kind !== "waiting") props.dismiss(entry.id);
    }
    function NoticesHost(props) {
      const state = props.useNotices((value) => value);
      if (state.entries.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "section",
        {
          className: "dsh-notifications-stack",
          "aria-label": props.t("notice.region"),
          "aria-live": "polite",
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: NOTICE_CSS }),
            state.entries.map((entry) => {
              const detail = detailOf(entry, props.t);
              return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                "button",
                {
                  type: "button",
                  className: `dsh-notifications-notice is-${entry.kind}`,
                  onClick: () => activate(entry, props),
                  onKeyDown: (event) => {
                    if (event.key !== "Escape" || entry.kind === "waiting") return;
                    event.stopPropagation();
                    props.dismiss(entry.id);
                  },
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-notifications-title", children: entry.kind === "summary" ? props.t("notice.summary", { count: entry.count ?? 0 }) : entry.title }),
                    detail === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-notifications-detail", children: detail })
                  ]
                },
                entry.id
              );
            })
          ]
        }
      );
    }

    // packages/plugin-notifications/src/client/engine.ts
    var FINISH_DEBOUNCE_MS = 2e3;
    var LONG_TURN_MS = 15e3;
    var BURST_WINDOW_MS = 5e3;
    var SOUND_RATE_LIMIT_MS = 5e3;
    function isRootSession(observation) {
      return observation.parentId === void 0 && observation.origin !== "subagent";
    }
    function viewing(facts, sessionId) {
      return facts.focused && facts.conversationPanel && facts.visibleSessionId === sessionId;
    }
    function canUseSystem(facts) {
      return facts.system && facts.hasNotification && facts.notificationPermission === "granted";
    }
    function canUseSound(facts) {
      return facts.sound && facts.hasAudio && facts.audioUnlocked;
    }
    var AttentionEngine = class {
      clock;
      runs = /* @__PURE__ */ new Map();
      pending = /* @__PURE__ */ new Map();
      waiting = /* @__PURE__ */ new Map();
      finishedTrace = /* @__PURE__ */ new Set();
      waitingTrace = /* @__PURE__ */ new Map();
      burst;
      lastSoundAt;
      muted = false;
      constructor(clock = Date.now) {
        this.clock = clock;
      }
      /** The earliest time `flush` has work; the client schedules a timer for it. */
      nextDue() {
        let due;
        for (const finish of this.pending.values()) {
          if (due === void 0 || finish.due < due) due = finish.due;
        }
        if (this.burst !== void 0 && (due === void 0 || this.burst.due < due)) {
          due = this.burst.due;
        }
        return due;
      }
      /** The current title trace: waiting sessions plus unseen finished sessions. */
      trace() {
        const sessions = [.../* @__PURE__ */ new Set([...this.waitingTrace.keys(), ...this.finishedTrace])];
        return { sessions, count: sessions.length };
      }
      /** Remove a viewed session from a queued burst and clear its unseen finished trace. */
      markViewed(sessionId) {
        this.finishedTrace.delete(sessionId);
        this.pending.delete(sessionId);
        if (this.burst !== void 0) {
          this.burst.members.delete(sessionId);
          if (this.burst.members.size === 0) this.burst = void 0;
        }
      }
      /** Apply one full snapshot; waiting signals and closed notices leave immediately. */
      observe(observations, facts) {
        const now = this.clock();
        const events = [];
        const present = /* @__PURE__ */ new Set();
        const root = /* @__PURE__ */ new Set();
        for (const observation of observations) {
          present.add(observation.id);
          if (!isRootSession(observation)) continue;
          root.add(observation.id);
        }
        if (facts.visibleSessionId !== void 0 && viewing(facts, facts.visibleSessionId)) {
          this.markViewed(facts.visibleSessionId);
        }
        for (const observation of observations) {
          const id = observation.id;
          if (!root.has(id)) {
            this.dropSession(id, events);
            continue;
          }
          this.observeRun(id, observation.running, now);
          this.observeWaiting(id, observation.pendingInteraction, facts, now, events);
        }
        for (const id of [...this.runs.keys(), ...this.waiting.keys(), ...this.finishedTrace]) {
          if (!present.has(id)) this.dropSession(id, events);
        }
        if (!facts.enabled) {
          if (!this.muted) {
            this.muted = true;
            for (const [id, key] of this.waiting) {
              if (this.waitingTrace.has(id)) {
                events.push({ kind: "waiting-closed", sessionId: id, key });
              }
            }
          }
          this.pending.clear();
          this.burst = void 0;
          this.finishedTrace.clear();
          this.waitingTrace.clear();
          return events;
        }
        this.muted = false;
        return events;
      }
      /** Deliver the debounced finishes and the coalesced burst whose time arrived. */
      flush(facts) {
        const now = this.clock();
        const events = [];
        if (!facts.enabled) {
          this.pending.clear();
          this.burst = void 0;
          this.finishedTrace.clear();
          this.waitingTrace.clear();
          return events;
        }
        for (const [id, finish] of [...this.pending]) {
          if (finish.due > now) continue;
          this.pending.delete(id);
          if (viewing(facts, id)) {
            this.finishedTrace.delete(id);
            continue;
          }
          this.finishedTrace.add(id);
          this.enqueueBurst(id, finish.long, finish.due, now);
        }
        if (this.burst !== void 0 && this.burst.due <= now) {
          const burst = this.burst;
          this.burst = void 0;
          const ids = [];
          const longs = /* @__PURE__ */ new Map();
          for (const id of burst.order) {
            const member = burst.members.get(id);
            if (member === void 0) continue;
            if (viewing(facts, id)) {
              this.markViewed(id);
              continue;
            }
            ids.push(id);
            longs.set(id, member.long);
          }
          if (ids.length > 0) {
            const system = !facts.focused && canUseSystem(facts);
            const sound = this.takeSound(
              canUseSound(facts) && (system === false || [...longs.values()].some((long) => long)),
              now
            );
            events.push({
              kind: "finished",
              sessionIds: ids,
              channels: { notice: facts.focused || !system, system, sound }
            });
          }
        }
        return events;
      }
      observeRun(id, running, now) {
        const seen = this.runs.get(id);
        if (seen === void 0) {
          this.runs.set(id, {
            running,
            startedAt: running ? now : void 0,
            startedUnknown: running
          });
          return;
        }
        if (!seen.running && running) {
          seen.running = true;
          seen.startedAt = now;
          seen.startedUnknown = false;
          this.pending.delete(id);
          return;
        }
        if (seen.running && !running) {
          seen.running = false;
          const long = seen.startedUnknown || seen.startedAt === void 0 || now - seen.startedAt > LONG_TURN_MS;
          seen.startedAt = void 0;
          seen.startedUnknown = false;
          this.pending.set(id, { due: now + FINISH_DEBOUNCE_MS, long });
        }
      }
      observeWaiting(id, interaction, facts, now, events) {
        const known = this.waiting.get(id);
        if (interaction === void 0) {
          if (known === void 0) return;
          this.waiting.delete(id);
          this.waitingTrace.delete(id);
          events.push({ kind: "waiting-closed", sessionId: id, key: known });
          return;
        }
        if (interaction.key === known) return;
        if (known !== void 0) {
          this.waitingTrace.delete(id);
          events.push({ kind: "waiting-closed", sessionId: id, key: known });
        }
        this.waiting.set(id, interaction.key);
        if (!facts.enabled) return;
        const visible = viewing(facts, id);
        if (!visible) this.waitingTrace.set(id, interaction.key);
        if (visible) return;
        const system = !facts.focused && canUseSystem(facts);
        const sound = this.takeSound(canUseSound(facts), now);
        events.push({
          kind: "waiting",
          sessionId: id,
          key: interaction.key,
          interactionKind: interaction.kind,
          channels: { notice: !system, system, sound }
        });
      }
      enqueueBurst(id, long, readyAt, now) {
        if (this.burst === void 0) {
          this.burst = {
            due: Math.max(now, readyAt + BURST_WINDOW_MS),
            members: /* @__PURE__ */ new Map(),
            order: []
          };
        } else if (readyAt + BURST_WINDOW_MS < this.burst.due) {
          this.burst = {
            due: Math.max(now, readyAt + BURST_WINDOW_MS),
            members: this.burst.members,
            order: this.burst.order
          };
        }
        if (!this.burst.members.has(id)) this.burst.order.push(id);
        this.burst.members.set(id, { long });
      }
      takeSound(eligible, now) {
        if (!eligible) return false;
        if (this.lastSoundAt !== void 0 && now - this.lastSoundAt < SOUND_RATE_LIMIT_MS) {
          return false;
        }
        this.lastSoundAt = now;
        return true;
      }
      dropSession(id, events) {
        this.runs.delete(id);
        this.pending.delete(id);
        this.finishedTrace.delete(id);
        const key = this.waiting.get(id);
        if (key !== void 0) {
          this.waiting.delete(id);
          this.waitingTrace.delete(id);
          events.push({ kind: "waiting-closed", sessionId: id, key });
        }
        if (this.burst !== void 0) {
          this.burst.members.delete(id);
          if (this.burst.members.size === 0) this.burst = void 0;
        }
      }
    };

    // packages/plugin-notifications/src/client/notices.ts
    var FINISHED_NOTICE_MS = 8e3;
    var EMPTY = Object.freeze({ entries: [] });
    function waitingId(sessionId) {
      return `waiting:${sessionId}`;
    }
    function createNoticeStore() {
      let state = EMPTY;
      const listeners = /* @__PURE__ */ new Set();
      const publish = (entries) => {
        state = entries.length === 0 ? EMPTY : Object.freeze({ entries: Object.freeze([...entries]) });
        for (const listener of listeners) listener();
      };
      return {
        getSnapshot: () => state,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        waiting(sessionId, key, interactionKind, title) {
          const entry = {
            id: waitingId(sessionId),
            kind: "waiting",
            sessionId,
            interactionKey: key,
            interactionKind,
            title
          };
          publish([...state.entries.filter((item) => item.id !== entry.id), entry]);
        },
        closeWaiting(sessionId, key) {
          const id = waitingId(sessionId);
          const found = state.entries.find((item) => item.id === id);
          if (found?.interactionKey !== key) return;
          publish(state.entries.filter((item) => item.id !== id));
        },
        finished(sessionIds, titles, now) {
          const expiresAt = now + FINISHED_NOTICE_MS;
          const entries = sessionIds.length === 1 ? [
            {
              id: `finished:${sessionIds[0] ?? ""}:${String(now)}`,
              kind: "finished",
              sessionId: sessionIds[0],
              title: titles[sessionIds[0] ?? ""] ?? "",
              expiresAt
            }
          ] : [
            {
              id: `summary:${String(now)}`,
              kind: "summary",
              title: "",
              count: sessionIds.length,
              expiresAt
            }
          ];
          publish([...state.entries, ...entries]);
        },
        remove(id) {
          publish(state.entries.filter((item) => item.id !== id));
        },
        expire(now) {
          const kept = state.entries.filter(
            (item) => item.expiresAt === void 0 || item.expiresAt > now
          );
          if (kept.length !== state.entries.length) publish(kept);
        },
        nextDue() {
          let due;
          for (const entry of state.entries) {
            if (entry.expiresAt === void 0) continue;
            if (due === void 0 || entry.expiresAt < due) due = entry.expiresAt;
          }
          return due;
        },
        clear() {
          if (state.entries.length > 0) publish([]);
        }
      };
    }

    // packages/plugin-notifications/src/client/permission.ts
    function read(face) {
      const value = face?.permission;
      if (value === "granted" || value === "denied" || value === "default") return value;
      return value === void 0 ? "unsupported" : "default";
    }
    function notificationFace(scope) {
      const face = scope?.Notification;
      if (face === void 0 || face === null) return void 0;
      if (typeof face !== "object" && typeof face !== "function") return void 0;
      return face;
    }
    function notificationPermissionOf(scope) {
      return read(notificationFace(scope ?? globalThis));
    }
    function createPermissionSource(scope) {
      const face = notificationFace(scope ?? globalThis);
      let current = read(face);
      const listeners = /* @__PURE__ */ new Set();
      const publish = (next) => {
        if (next === current) return;
        current = next;
        for (const listener of listeners) listener();
      };
      return {
        getSnapshot: () => current,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        refresh() {
          publish(read(face));
        },
        async request() {
          try {
            const result = face?.requestPermission?.();
            if (result !== void 0) await result;
          } catch {
          }
          publish(read(face));
          return current;
        }
      };
    }

    // packages/plugin-notifications/src/client/notifier.ts
    var UNSUPPORTED = {
      supported: false,
      permission: () => "unsupported",
      request: async () => "unsupported",
      waiting: () => false,
      finished: () => false,
      dismiss: () => void 0
    };
    function constructorOf(scope) {
      const face = scope?.Notification;
      return typeof face === "function" ? face : void 0;
    }
    function bodyKey(kind) {
      switch (kind) {
        case "approval":
          return "os.approval";
        case "question":
          return "os.question";
        case "plan-review":
          return "os.planReview";
        default:
          return "os.waiting";
      }
    }
    function createNotifier(scope, t) {
      const Constructor = constructorOf(scope);
      if (Constructor === void 0) return UNSUPPORTED;
      const permission = () => notificationPermissionOf(scope);
      const active = /* @__PURE__ */ new Map();
      const show = (title, options, activate2) => {
        if (permission() !== "granted") return false;
        const tag = options.tag;
        try {
          const previous = tag === void 0 ? void 0 : active.get(tag);
          if (tag !== void 0 && previous !== void 0) {
            active.delete(tag);
            try {
              previous.close();
            } catch {
            }
          }
          const notification = new Constructor(title, options);
          if (tag !== void 0) active.set(tag, notification);
          notification.onclick = () => {
            try {
              activate2();
            } finally {
              try {
                notification.close();
              } catch {
              }
              if (tag !== void 0 && active.get(tag) === notification) active.delete(tag);
            }
          };
          return true;
        } catch {
          return false;
        }
      };
      return {
        supported: true,
        permission,
        async request() {
          try {
            const result = Constructor.requestPermission?.();
            if (result !== void 0) await result;
          } catch {
          }
          return permission();
        },
        waiting(title, kind, tag, activate2) {
          return show(
            title,
            { body: t(bodyKey(kind)), tag, silent: true, requireInteraction: true },
            activate2
          );
        },
        finished(title, count, tag, activate2) {
          const single = count === 1 && title !== void 0;
          return show(
            single ? title : t("os.summary", { count }),
            single ? { body: t("os.finished"), tag, silent: true } : { tag, silent: true },
            activate2
          );
        },
        dismiss(tag) {
          const notification = active.get(tag);
          if (notification === void 0) return;
          active.delete(tag);
          try {
            notification.close();
          } catch {
          }
        }
      };
    }

    // packages/plugin-notifications/src/client/preferences.ts
    var PREFERENCES_KEY = "dsh-setup-notifications";
    var DEFAULT_PREFERENCES = Object.freeze({
      enabled: true,
      sound: true,
      system: true
    });
    function acquireStorage(scope) {
      try {
        const target = scope ?? globalThis;
        return target.localStorage ?? void 0;
      } catch {
        return void 0;
      }
    }
    function parsePreferences(raw) {
      if (raw === null) return DEFAULT_PREFERENCES;
      try {
        const value = JSON.parse(raw);
        if (typeof value !== "object" || value === null) return DEFAULT_PREFERENCES;
        const record = value;
        if (typeof record.enabled !== "boolean" || typeof record.sound !== "boolean" || typeof record.system !== "boolean") {
          return DEFAULT_PREFERENCES;
        }
        return { enabled: record.enabled, sound: record.sound, system: record.system };
      } catch {
        return DEFAULT_PREFERENCES;
      }
    }
    function createPreferences(storage) {
      let current = DEFAULT_PREFERENCES;
      if (storage !== void 0) {
        try {
          current = parsePreferences(storage.getItem(PREFERENCES_KEY));
        } catch {
          current = DEFAULT_PREFERENCES;
        }
      }
      const listeners = /* @__PURE__ */ new Set();
      return {
        getSnapshot: () => current,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        set(name, value) {
          if (current[name] === value) return;
          current = { ...current, [name]: value };
          if (storage !== void 0) {
            try {
              storage.setItem(PREFERENCES_KEY, JSON.stringify(current));
            } catch {
            }
          }
          for (const listener of listeners) listener();
        },
        persistent: storage !== void 0
      };
    }

    // packages/plugin-notifications/src/client/sound.ts
    var SILENT = {
      available: false,
      unlocked: () => false,
      unlock: () => void 0,
      play: () => void 0
    };
    function createSound(scope) {
      const Constructor = scope?.AudioContext ?? scope?.webkitAudioContext;
      if (Constructor === void 0) return SILENT;
      let context;
      let ready = false;
      const settle = () => {
        if (context?.state === "running") ready = true;
      };
      const tone = (frequency, start, duration) => {
        if (context === void 0) return;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime?.(1e-4, start);
        gain.gain.linearRampToValueAtTime?.(0.12, start + 0.02);
        gain.gain.linearRampToValueAtTime?.(1e-4, start + duration);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(start);
        oscillator.stop(start + duration + 0.01);
      };
      return {
        available: true,
        unlocked: () => ready,
        unlock() {
          try {
            context ??= new Constructor();
            settle();
            if (ready) return;
            const resumed = context.resume?.();
            if (resumed !== void 0) {
              void Promise.resolve(resumed).then(settle, () => void 0);
            }
            settle();
          } catch {
            ready = false;
          }
        },
        play() {
          if (!ready || context === void 0) return;
          try {
            const start = context.currentTime;
            tone(660, start, 0.12);
            tone(880, start + 0.16, 0.14);
          } catch {
          }
        }
      };
    }

    // packages/plugin-notifications/src/client/title.ts
    var NOOP = {
      update: () => void 0,
      sync: () => void 0,
      current: () => "",
      dispose: () => void 0
    };
    function createTitleTrace(doc) {
      if (doc === void 0) return NOOP;
      let hostTitle = doc.title;
      let count = 0;
      let applied = doc.title;
      const prefix = () => count > 0 ? `(${String(count)}) ` : "";
      const apply2 = () => {
        const next = `${prefix()}${hostTitle}`;
        applied = next;
        if (doc.title !== next) doc.title = next;
      };
      const sync = () => {
        if (doc.title === applied) return;
        hostTitle = doc.title;
        applied = doc.title;
        if (count > 0) apply2();
      };
      let observer;
      if (typeof MutationObserver === "function" && doc.head !== void 0) {
        try {
          observer = new MutationObserver(sync);
          observer.observe(doc.head, {
            childList: true,
            subtree: true,
            characterData: true
          });
        } catch {
          observer = void 0;
        }
      }
      return {
        update(next) {
          sync();
          count = next;
          apply2();
        },
        sync,
        current: () => doc.title,
        dispose() {
          observer?.disconnect();
          if (count > 0 && doc.title === applied) doc.title = hostTitle;
        }
      };
    }

    // packages/plugin-notifications/src/client/runtime.ts
    function service(ctx, name) {
      try {
        return ctx.get(name) ?? void 0;
      } catch {
        return void 0;
      }
    }
    function resolveDocument(options) {
      if (options.document !== void 0) return options.document;
      return typeof document === "undefined" ? void 0 : document;
    }
    function resolveWindow(options) {
      if (options.window !== void 0) return options.window;
      return typeof window === "undefined" ? void 0 : window;
    }
    function notificationTag(kind, key) {
      return `dsh-studio-notifications:${kind}:${key}`;
    }
    function createRuntime(ctx, options) {
      const t = options.translate;
      const now = options.now ?? Date.now;
      const doc = resolveDocument(options);
      const win = resolveWindow(options);
      const sessions = service(ctx, "sessions");
      const uiSession = service(ctx, "uiSession");
      const layout = service(ctx, "layout");
      const preferences = options.preferences ?? createPreferences(
        options.storage === void 0 ? acquireStorage(win) : options.storage ?? void 0
      );
      const permission = options.permission ?? createPermissionSource(win);
      const sound = options.sound ?? createSound(win);
      const notifier = options.notifier ?? createNotifier(win, t);
      const title = options.title ?? createTitleTrace(doc);
      const notices = options.notices ?? createNoticeStore();
      const engine = new AttentionEngine(now);
      let timer;
      let started = false;
      let stopped = false;
      const rows = () => {
        let status;
        let list;
        try {
          status = uiSession?.sessionStatus?.getSnapshot();
        } catch {
          status = void 0;
        }
        try {
          list = sessions?.list?.getSnapshot();
        } catch {
          list = void 0;
        }
        if (status === void 0 && list === void 0) return void 0;
        const ids = /* @__PURE__ */ new Set([...status?.keys() ?? [], ...list?.ids ?? []]);
        const observations = [];
        for (const id of ids) {
          const row = list?.byId?.[id];
          const entry = status?.get(id);
          const running = typeof entry?.running === "boolean" ? entry.running : row?.running === true;
          observations.push({
            id,
            running,
            ...entry?.pendingInteraction === void 0 ? {} : { pendingInteraction: entry.pendingInteraction },
            ...row?.parentId === void 0 ? {} : { parentId: row.parentId },
            ...row?.origin === void 0 ? {} : { origin: row.origin }
          });
        }
        return observations;
      };
      const visibleSessionId = () => {
        let list;
        try {
          list = sessions?.list?.getSnapshot();
        } catch {
          list = void 0;
        }
        const byId = list?.byId ?? {};
        for (const [id, row] of Object.entries(byId)) {
          if ((row.retainedBy?.mainView ?? 0) > 0) return id;
        }
        return void 0;
      };
      const panelShowsConversation = () => {
        try {
          return layout?.panelInfo?.getSnapshot().activePanelId === null;
        } catch {
          return true;
        }
      };
      const factsOf = () => {
        const prefs = preferences.getSnapshot();
        const current = permission.getSnapshot();
        const visible = visibleSessionId();
        return {
          enabled: prefs.enabled,
          sound: prefs.sound,
          system: prefs.system,
          notificationPermission: current,
          hasNotification: notifier.supported,
          audioUnlocked: sound.unlocked(),
          hasAudio: sound.available,
          // A hidden window counts as unfocused even when the platform still reports focus.
          focused: doc?.hasFocus?.() === true && doc?.visibilityState !== "hidden",
          conversationPanel: panelShowsConversation(),
          ...visible === void 0 ? {} : { visibleSessionId: visible }
        };
      };
      const titleOf = (sessionId) => {
        try {
          const row = sessions?.list?.getSnapshot().byId?.[sessionId];
          return row?.displayTitle ?? row?.title ?? t("notice.untitled");
        } catch {
          return t("notice.untitled");
        }
      };
      const titlesOf = (sessionIds) => {
        const titles = {};
        for (const id of sessionIds) titles[id] = titleOf(id);
        return titles;
      };
      const open = (sessionId) => {
        engine.markViewed(sessionId);
        try {
          service(ctx, "uiWorkspace")?.openSession?.(sessionId);
        } catch {
        }
        try {
          win?.focus?.();
        } catch {
        }
        run();
      };
      const focus = () => {
        try {
          win?.focus?.();
        } catch {
        }
      };
      const activate2 = (entry) => {
        if (entry.sessionId !== void 0) {
          open(entry.sessionId);
          return;
        }
        focus();
        notices.remove(entry.id);
        run();
      };
      const deliver = (event) => {
        switch (event.kind) {
          case "waiting": {
            if (event.channels.notice) {
              notices.waiting(
                event.sessionId,
                event.key,
                event.interactionKind,
                titleOf(event.sessionId)
              );
            }
            if (event.channels.system) {
              notifier.waiting(
                titleOf(event.sessionId),
                event.interactionKind,
                notificationTag("waiting", `${event.sessionId}:${event.key}`),
                () => open(event.sessionId)
              );
            }
            if (event.channels.sound) sound.play();
            return;
          }
          case "waiting-closed": {
            notices.closeWaiting(event.sessionId, event.key);
            notifier.dismiss(notificationTag("waiting", `${event.sessionId}:${event.key}`));
            return;
          }
          case "finished": {
            if (event.channels.notice) {
              notices.finished(event.sessionIds, titlesOf(event.sessionIds), now());
            }
            if (event.channels.system) {
              if (event.sessionIds.length === 1) {
                const sessionId = event.sessionIds[0] ?? "";
                notifier.finished(
                  titleOf(sessionId),
                  1,
                  notificationTag("finished", sessionId),
                  () => open(sessionId)
                );
              } else {
                notifier.finished(
                  void 0,
                  event.sessionIds.length,
                  notificationTag("summary", String(now())),
                  focus
                );
              }
            }
            if (event.channels.sound) sound.play();
            return;
          }
        }
      };
      const schedule = () => {
        if (timer !== void 0) {
          clearTimeout(timer);
          timer = void 0;
        }
        const due = [engine.nextDue(), notices.nextDue()].filter(
          (value) => value !== void 0
        );
        if (due.length === 0) return;
        const next = Math.min(...due);
        timer = setTimeout(
          () => {
            timer = void 0;
            run();
          },
          Math.max(0, next - now())
        );
      };
      const run = () => {
        if (stopped) return;
        const observations = rows();
        if (observations === void 0) return;
        const facts = factsOf();
        for (const event of engine.observe(observations, facts)) deliver(event);
        for (const event of engine.flush(facts)) deliver(event);
        if (!facts.enabled) notices.clear();
        title.update(engine.trace().count);
        permission.refresh();
        notices.expire(now());
        schedule();
      };
      const start = () => {
        if (started) return () => void 0;
        started = true;
        stopped = false;
        const disposers = [];
        const listen = (target, type, listener) => {
          if (target?.addEventListener === void 0) return;
          target.addEventListener(type, listener);
          if (target.removeEventListener !== void 0) {
            disposers.push(() => target.removeEventListener?.(type, listener));
          }
        };
        const status = uiSession?.sessionStatus;
        if (status !== void 0) disposers.push(status.subscribe(run));
        if (sessions?.list !== void 0) disposers.push(sessions.list.subscribe(run));
        if (layout?.panelInfo !== void 0) disposers.push(layout.panelInfo.subscribe(run));
        disposers.push(preferences.subscribe(run));
        listen(doc, "visibilitychange", run);
        listen(win, "focus", run);
        listen(win, "blur", run);
        const gesture = () => {
          sound.unlock();
          run();
        };
        listen(doc, "pointerdown", gesture);
        listen(doc, "keydown", gesture);
        run();
        return () => {
          stopped = true;
          started = false;
          if (timer !== void 0) clearTimeout(timer);
          for (const dispose of disposers.splice(0)) dispose();
          title.dispose();
        };
      };
      return {
        preferences,
        permission,
        notices,
        title,
        sound,
        notifier,
        start,
        run,
        open,
        focus,
        dismiss: (id) => {
          notices.remove(id);
          run();
        },
        activate: activate2,
        requestPermission() {
          void permission.request().then(() => run());
        },
        setPreference(name, value) {
          preferences.set(name, value);
          run();
        }
      };
    }

    // packages/plugin-notifications/src/client/settings.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    var SETTINGS_CSS = `
    .dsh-notifications-settings {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 16px 0;
      border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.1));
      color: var(--dsw-alias-label-primary, #111827);
      font-size: 14px;
      line-height: 22px;
    }
    .dsh-notifications-settings-title {
      font-weight: 600;
    }
    .dsh-notifications-switch {
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
    }
    .dsh-notifications-switch input {
      accent-color: var(--dsw-alias-brand-primary, #4d6bfe);
    }
    .dsh-notifications-permission {
      align-self: flex-start;
      padding: 4px 10px;
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.16));
      border-radius: 6px;
      background: transparent;
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    .dsh-notifications-hint {
      margin: 0;
      color: var(--dsw-alias-label-secondary, #4b5563);
      font-size: 12px;
    }
    `;
    function Switch(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("label", { className: "dsh-notifications-switch", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "input",
          {
            type: "checkbox",
            checked: props.checked,
            onChange: (event) => props.onChange(event.currentTarget.checked)
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: props.label })
      ] });
    }
    function NotificationsSettingsRow(props) {
      const preferences = props.usePreferences((value) => value);
      const permission = props.usePermission((value) => value);
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-notifications-settings", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("style", { children: SETTINGS_CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "dsh-notifications-settings-title", children: props.t("settings.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          Switch,
          {
            label: props.t("settings.enabled"),
            checked: preferences.enabled,
            onChange: (value) => props.setPreference("enabled", value)
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          Switch,
          {
            label: props.t("settings.sound"),
            checked: preferences.sound,
            onChange: (value) => props.setPreference("sound", value)
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          Switch,
          {
            label: props.t("settings.system"),
            checked: preferences.system,
            onChange: (value) => props.setPreference("system", value)
          }
        ),
        permission === "default" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "button",
          {
            type: "button",
            className: "dsh-notifications-permission",
            onClick: props.requestPermission,
            children: props.t("settings.permission")
          }
        ) : null,
        permission === "denied" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-notifications-hint", role: "status", children: props.t("settings.permissionDenied") }) : null,
        permission === "unsupported" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-notifications-hint", role: "status", children: props.t("settings.permissionUnsupported") }) : null
      ] });
    }

    // packages/plugin-notifications/src/client/index.tsx
    var inject = ["slots", "locale"];
    var REGISTRATION_ID = "dsh-studio-notifications";
    function apply(ctx) {
      const slots = ctx.get("slots");
      const locale = ctx.get("locale");
      if (slots === void 0 || locale === void 0) return;
      const effect = (callback) => {
        if (ctx.effect !== void 0) {
          ctx.effect(callback);
          return;
        }
        callback();
      };
      effect(() => locale.register(NS, "en", { ...EN }));
      const runtime = createRuntime(ctx, { translate: locale.bind(NS) });
      effect(() => runtime.start());
      effect(
        () => slots.inject(
          "shell.overlay",
          () => slots.register(
            {
              name: "shell.overlay",
              id: REGISTRATION_ID,
              order: 60,
              locale: NS,
              inject: () => ({
                hooks: { notices: runtime.notices },
                open: runtime.open,
                focus: runtime.focus,
                dismiss: runtime.dismiss
              })
            },
            NoticesHost
          )
        )
      );
      effect(
        () => slots.inject(
          "settings.general.item",
          () => slots.register(
            {
              name: "settings.general.item",
              id: REGISTRATION_ID,
              order: 60,
              locale: NS,
              inject: () => ({
                hooks: { preferences: runtime.preferences, permission: runtime.permission },
                setPreference: runtime.setPreference,
                requestPermission: runtime.requestPermission
              })
            },
            NotificationsSettingsRow
          )
        )
      );
    }
    return module.exports;
  },
});
