/* Live SQL trace viewer: polls /api/sql-log and streams statements. */
(function () {
  "use strict";

  const rows = document.getElementById("sqlLogRows");
  if (!rows) return;

  const empty = document.getElementById("sqlLogEmpty");
  const emptyTitle = document.getElementById("sqlEmptyTitle");
  const emptyText = document.getElementById("sqlEmptyText");
  const defaultTitle = emptyTitle ? emptyTitle.textContent : "Waiting for statements";
  const defaultText = emptyText ? emptyText.textContent : "";

  const totalEl = document.getElementById("sqlStatTotal");
  const bufferEl = document.getElementById("sqlStatBuffer");
  const enabledEl = document.getElementById("sqlStatEnabled");
  const fileEl = document.getElementById("sqlStatFile");
  const visibleEl = document.getElementById("sqlVisibleCount");
  const lastSync = document.getElementById("sqlLastSync");
  const liveDot = document.getElementById("sqlLiveDot");
  const pauseBtn = document.getElementById("sqlPauseBtn");
  const refreshBtn = document.getElementById("sqlRefreshBtn");
  const clearBtn = document.getElementById("sqlClearBtn");
  const filterInput = document.getElementById("sqlFilter");
  const triggersEl = document.getElementById("sqlTriggers");
  const triggerCountEl = document.getElementById("sqlTriggerCount");
  const triggerStatEl = document.getElementById("sqlStatTriggers");

  const MAX_ROWS = 300;
  const POLL_MS = 2000;

  const state = {
    lastId: 0,
    triggerLastId: 0,
    paused: false,
    timer: null,
    inFlight: false,
    filter: "",
    cleared: false,
    errorShown: false,
  };

  const triggerSql = {};

  const KIND_STYLES = {
    read: "bg-sky-50 text-sky-700",
    write: "bg-amber-50 text-amber-700",
    tx: "bg-violet-50 text-violet-700",
    trigger: "bg-fuchsia-50 text-fuchsia-700",
    other: "bg-black/[0.05] text-ink/60",
  };

  const KEYWORDS =
    /\b(SELECT|FROM|WHERE|JOIN|LEFT|INNER|OUTER|ON|AS|INSERT|INTO|VALUES|UPDATE|SET|DELETE|BEGIN|COMMIT|ROLLBACK|IMMEDIATE|AND|OR|NOT|NULL|GROUP BY|ORDER BY|LIMIT|OFFSET|COUNT|SUM|COALESCE|GROUP_CONCAT|PRAGMA|FOREIGN|KEYS|AUTOINCREMENT|DISTINCT|HAVING|CASE|WHEN|THEN|ELSE|END|CREATE|TABLE|TRIGGER|IF|EXISTS|UNIQUE|CHECK|REFERENCES|CASCADE|RESTRICT)\b/gi;

  function highlight(statement) {
    return UI.escapeHtml(statement).replace(
      KEYWORDS,
      '<span class="sql-highlight">$1</span>'
    );
  }

  function rowMarkup(entry) {
    const kindStyle = KIND_STYLES[entry.kind] || KIND_STYLES.other;
    const duration =
      entry.duration_ms != null
        ? '<span class="mt-0.5 block text-[10px] text-ink/30">' +
          entry.duration_ms +
          " ms</span>"
        : "";
    const parameters = entry.parameters
      ? '<div class="mt-1 flex flex-wrap items-baseline gap-1.5"><span class="text-[9px] font-bold uppercase tracking-[0.08em] text-ink/30">params</span><code class="sql-stmt text-[10.5px] text-ink/50">' +
        UI.escapeHtml(entry.parameters) +
        "</code></div>"
      : "";
    const error = entry.error
      ? '<div class="mt-1 rounded-md bg-rose-50 px-2 py-1 text-[10.5px] font-medium text-rose-600">' +
        UI.escapeHtml(entry.error) +
        "</div>"
      : "";
    return (
      '<tr class="audit-flash transition hover:bg-black/[0.015]" data-sql-key="a-' +
      entry.id +
      '">' +
      '<td class="px-5 py-2.5 align-top text-[11px] font-semibold tabular-nums text-ink/35 sm:px-6">' +
      entry.id +
      "</td>" +
      '<td class="whitespace-nowrap px-3 py-2.5 align-top text-[11px] tabular-nums text-ink/50">' +
      UI.escapeHtml(entry.time) +
      duration +
      "</td>" +
      '<td class="px-3 py-2.5 align-top text-[11px] text-ink/55"><span class="block max-w-[160px] truncate" title="' +
      UI.escapeHtml(entry.source) +
      '">' +
      UI.escapeHtml(entry.source) +
      "</span></td>" +
      '<td class="px-3 py-2.5 align-top"><span class="inline-flex rounded-md px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.06em] ' +
      kindStyle +
      '">' +
      UI.escapeHtml(entry.kind) +
      "</span></td>" +
      '<td class="px-5 py-2.5 align-top sm:px-6"><code class="sql-stmt text-ink/75">' +
      highlight(entry.statement) +
      "</code>" +
      parameters +
      error +
      "</td>" +
      "</tr>"
    );
  }

  let triggersRendered = false;

  function triggerRowMarkup(entry) {
    const sql = triggerSql[entry.trigger_name] || "";
    const details = entry.details
      ? '<div class="mt-1 text-[11px] leading-relaxed text-ink/60">' +
        UI.escapeHtml(entry.details) +
        "</div>"
      : "";
    const sqlBlock = sql
      ? '<details class="mt-1.5">' +
        '<summary class="cursor-pointer text-[10px] font-semibold uppercase tracking-[0.06em] text-fuchsia-700">view trigger SQL</summary>' +
        '<pre class="sql-stmt mt-1 max-h-64 overflow-auto rounded-lg bg-black/[0.035] p-2.5 text-[10.5px] text-ink/60">' +
        highlight(sql) +
        "</pre></details>"
      : "";
    const record =
      entry.record_id != null
        ? '<span class="text-[11px] text-ink/35">record ' +
          UI.escapeHtml(entry.record_id) +
          "</span>"
        : "";
    const time = String(entry.timestamp || "").split(" ")[1] || "";
    return (
      '<tr class="audit-flash transition hover:bg-fuchsia-50/40" data-sql-key="t-' +
      entry.trigger_log_id +
      '">' +
      '<td class="px-5 py-2.5 align-top text-[11px] font-semibold tabular-nums text-fuchsia-600/70 sm:px-6">T' +
      entry.trigger_log_id +
      "</td>" +
      '<td class="whitespace-nowrap px-3 py-2.5 align-top text-[11px] tabular-nums text-ink/50">' +
      UI.escapeHtml(time) +
      "</td>" +
      '<td class="px-3 py-2.5 align-top text-[11px] text-ink/55"><span class="block max-w-[160px] truncate font-mono text-[10.5px]" title="' +
      UI.escapeHtml(entry.trigger_name) +
      '">' +
      UI.escapeHtml(entry.trigger_name) +
      "</span></td>" +
      '<td class="px-3 py-2.5 align-top"><span class="inline-flex rounded-md px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.06em] ' +
      KIND_STYLES.trigger +
      '">trigger</span></td>' +
      '<td class="px-5 py-2.5 align-top sm:px-6">' +
      '<div class="flex flex-wrap items-center gap-1.5">' +
      '<span class="chip">' +
      UI.escapeHtml(entry.operation) +
      "</span>" +
      '<span class="text-[11px] text-ink/40">ON</span>' +
      '<span class="font-mono text-[11px] font-semibold text-ink/65">' +
      UI.escapeHtml(entry.table_name) +
      "</span>" +
      record +
      "</div>" +
      details +
      sqlBlock +
      "</td>" +
      "</tr>"
    );
  }

  function sortValue(value, fraction) {
    const match =
      /(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(
        String(value || "")
      );
    if (!match) return 0;
    const ms = Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
      Number((match[7] || "0").padEnd(3, "0"))
    );
    return ms + (fraction || 0);
  }

  function renderTriggers(triggers) {
    if (!Array.isArray(triggers) || !triggers.length) return;
    triggers.forEach((trigger) => {
      triggerSql[trigger.name] = trigger.sql || "";
    });
    if (triggerCountEl) {
      triggerCountEl.textContent = triggers.length + " installed";
    }
    if (triggersRendered) return;
    triggersRendered = true;
    triggersEl.innerHTML = triggers
      .map((trigger) => {
        return (
          '<details class="group px-5 py-3 sm:px-6">' +
          '<summary class="flex cursor-pointer list-none items-center justify-between gap-3">' +
          '<span class="flex min-w-0 items-center gap-2.5">' +
          '<span class="grid h-7 w-7 flex-none place-items-center rounded-md bg-violet-50 text-[8px] font-bold tracking-[0.04em] text-violet-700">TRG</span>' +
          '<span class="min-w-0"><span class="block truncate font-mono text-[11.5px] font-semibold text-ink/75">' +
          UI.escapeHtml(trigger.name) +
          '</span><span class="block text-[10px] text-ink/35">ON ' +
          UI.escapeHtml(trigger.table) +
          "</span></span></span>" +
          '<span class="chip flex-none">view SQL</span>' +
          "</summary>" +
          '<pre class="sql-stmt mt-3 overflow-x-auto rounded-xl bg-black/[0.03] p-3 text-ink/65">' +
          highlight(trigger.sql || "") +
          "</pre>" +
          "</details>"
        );
      })
      .join("");
  }

  function updateStats(data) {
    if (typeof data.total === "number" && totalEl) {
      totalEl.textContent = data.total.toLocaleString("en-IN");
    }
    if (typeof data.trigger_total === "number" && triggerStatEl) {
      triggerStatEl.textContent = data.trigger_total.toLocaleString("en-IN");
    }
    if (typeof data.buffer_size === "number" && bufferEl) {
      bufferEl.textContent = String(data.buffer_size);
    }
    if (enabledEl) {
      enabledEl.textContent = data.enabled ? "ON" : "OFF";
      enabledEl.className =
        "mt-1 font-display text-2xl font-semibold tabular-nums " +
        (data.enabled ? "text-emerald-600" : "text-rose-500");
    }
    if (fileEl && data.log_file) {
      fileEl.textContent = data.log_file;
      fileEl.title = data.log_file;
    }
  }

  function refreshEmptyState() {
    const all = Array.from(rows.children);
    const visible = all.filter((row) => !row.hidden);
    if (visibleEl) visibleEl.textContent = visible.length + " shown";

    if (!all.length) {
      empty.classList.remove("hidden");
      if (emptyTitle) emptyTitle.textContent = state.cleared ? "View cleared" : defaultTitle;
      if (emptyText) {
        emptyText.textContent = state.cleared
          ? "New statements will appear here as the app executes them."
          : defaultText;
      }
      return;
    }

    if (!visible.length) {
      empty.classList.remove("hidden");
      if (emptyTitle) emptyTitle.textContent = "No statements match that filter";
      if (emptyText) emptyText.textContent = "Try a different keyword, or clear the filter to see the live stream.";
    } else {
      empty.classList.add("hidden");
    }
  }

  function applyFilter() {
    const needle = state.filter.toLowerCase();
    Array.from(rows.children).forEach((row) => {
      row.hidden = Boolean(needle) && !row.textContent.toLowerCase().includes(needle);
    });
    refreshEmptyState();
  }

  function entryTimestamp(entry) {
    const datePart = String(entry.timestamp || "").split(" ")[0];
    if (datePart && entry.time) {
      return datePart + " " + entry.time;
    }
    return entry.timestamp;
  }

  function addTimeline(entries, triggerEntries) {
    const items = [];

    entries.forEach((entry) => {
      items.push({
        sort: sortValue(entryTimestamp(entry)),
        order: Number(entry.id) || 0,
        markup: rowMarkup(entry),
      });
    });

    triggerEntries.forEach((entry) => {
      items.push({
        sort: sortValue(entry.timestamp),
        order: Number(entry.trigger_log_id) || 0,
        markup: triggerRowMarkup(entry),
      });
    });

    if (!items.length) return;
    state.cleared = false;

    // Newest first, exactly how an operator wants to read a live trace.
    items.sort((left, right) => right.sort - left.sort || right.order - left.order);
    rows.insertAdjacentHTML(
      "afterbegin",
      items.map((item) => item.markup).join("")
    );

    while (rows.children.length > MAX_ROWS) {
      rows.lastElementChild.remove();
    }

    if (entries.length) {
      state.lastId = Math.max(
        state.lastId,
        ...entries.map((entry) => Number(entry.id) || 0)
      );
    }
    if (triggerEntries.length) {
      state.triggerLastId = Math.max(
        state.triggerLastId,
        ...triggerEntries.map((entry) => Number(entry.trigger_log_id) || 0)
      );
    }
    applyFilter();
  }

  function setLive(online) {
    if (liveDot) liveDot.classList.toggle("is-off", !online);
  }

  async function load() {
    if (state.inFlight) return;
    state.inFlight = true;
    if (refreshBtn) UI.flashButton(refreshBtn);
    try {
      const data = await API.get(
        "/api/sql-log?since=" +
          state.lastId +
          "&trigger_since=" +
          state.triggerLastId
      );
      updateStats(data);
      renderTriggers(data.triggers);
      if (
        typeof data.trigger_total === "number" &&
        data.trigger_total < state.triggerLastId
      ) {
        // Database was reset while this page stayed open.
        state.triggerLastId = 0;
      }
      addTimeline(data.entries || [], data.trigger_entries || []);
      setLive(true);
      state.errorShown = false;
      if (lastSync) {
        lastSync.textContent =
          "Synced " +
          new Date().toLocaleTimeString("en-IN", {
            hour: "numeric",
            minute: "2-digit",
            second: "2-digit",
          });
      }
    } catch (error) {
      setLive(false);
      if (!state.errorShown) {
        UI.toast(error.message, "error");
        state.errorShown = true;
      }
    } finally {
      state.inFlight = false;
    }
  }

  function schedule() {
    if (state.timer) window.clearInterval(state.timer);
    state.timer = null;
    if (state.paused) return;
    state.timer = window.setInterval(() => {
      if (!document.hidden) load();
    }, POLL_MS);
  }

  function setPaused(paused) {
    state.paused = paused;
    if (pauseBtn) {
      const label = pauseBtn.querySelector("span");
      if (label) label.textContent = paused ? "Resume" : "Pause";
      pauseBtn.classList.toggle("border-amber-300", paused);
      pauseBtn.classList.toggle("bg-amber-50", paused);
      pauseBtn.classList.toggle("text-amber-700", paused);
    }
    schedule();
    if (!paused) load();
  }

  if (pauseBtn) {
    pauseBtn.addEventListener("click", () => setPaused(!state.paused));
  }
  if (refreshBtn) refreshBtn.addEventListener("click", load);

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      rows.innerHTML = "";
      state.cleared = true;
      if (filterInput) {
        filterInput.value = "";
        state.filter = "";
      }
      refreshEmptyState();
      UI.toast("View cleared. New statements will appear on the next poll.", "info", 2600);
    });
  }

  if (filterInput) {
    filterInput.addEventListener("input", () => {
      state.filter = filterInput.value.trim();
      state.cleared = false;
      applyFilter();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !state.paused) load();
  });

  refreshEmptyState();
  load();
  schedule();
})();
