/* Database explorer: live table browser + read-only query shortcuts. */
(function () {
  "use strict";

  const tableList = document.getElementById("dbTableList");
  if (!tableList) return;

  const el = (id) => document.getElementById(id);

  const state = {
    table: null,
    offset: 0,
    limit: 50,
    total: 0,
    overview: null,
  };

  const PRESETS = {
    "booked-seats": {
      sql:
        "SELECT e.title AS event, s.seat_number, s.status\n" +
        "  FROM Seats s\n" +
        "  JOIN Events e ON e.event_id = s.event_id\n" +
        " WHERE s.status = 'booked'\n" +
        " ORDER BY e.event_id, s.row_label, CAST(SUBSTR(s.seat_number, 2) AS INTEGER)\n" +
        " LIMIT 100;",
    },
    bookings: {
      sql:
        "SELECT b.booking_id, u.name AS user, e.title AS event,\n" +
        "       b.total_amount, b.status, b.booking_time\n" +
        "  FROM Bookings b\n" +
        "  JOIN Users u  ON u.user_id  = b.user_id\n" +
        "  JOIN Events e ON e.event_id = b.event_id\n" +
        " ORDER BY b.booking_id DESC\n" +
        " LIMIT 100;",
    },
    audit: {
      sql:
        "SELECT log_id, timestamp, action, table_name, record_id, details\n" +
        "  FROM Audit_Log\n" +
        " ORDER BY log_id DESC\n" +
        " LIMIT 100;",
    },
    availability: {
      sql:
        "SELECT e.event_id, e.title, e.status,\n" +
        "       COUNT(s.seat_id) AS total_seats,\n" +
        "       SUM(CASE WHEN s.status = 'available' THEN 1 ELSE 0 END) AS available,\n" +
        "       SUM(CASE WHEN s.status = 'booked'    THEN 1 ELSE 0 END) AS booked\n" +
        "  FROM Events e\n" +
        "  LEFT JOIN Seats s ON s.event_id = e.event_id\n" +
        " GROUP BY e.event_id\n" +
        " ORDER BY e.event_id;",
    },
  };

  const STATUS_CLASSES = {
    available: "status-available",
    booked: "status-booked",
    reserved: "status-reserved",
    "sold out": "status-sold",
    cancelled: "status-cancelled",
    confirmed: "status-confirmed",
  };

  function fmtBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return value + " B";
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + " KB";
    return (value / (1024 * 1024)).toFixed(2) + " MB";
  }

  function syncedLabel() {
    return (
      "Synced " +
      new Date().toLocaleTimeString("en-IN", {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      })
    );
  }

  function statusPill(value) {
    const cls = STATUS_CLASSES[String(value).toLowerCase()];
    if (!cls) return null;
    return '<span class="status-pill ' + cls + '">' + UI.escapeHtml(value) + "</span>";
  }

  function cellHtml(value, columnName) {
    if (value === null || value === undefined) {
      return '<span class="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-ink/25">NULL</span>';
    }
    if (typeof value === "number") {
      return '<span class="tabular-nums">' + UI.escapeHtml(value) + "</span>";
    }
    const text = String(value);
    if (/status/i.test(columnName)) {
      const pill = statusPill(text);
      if (pill) return pill;
    }
    const shown = text.length > 90 ? text.slice(0, 87) + "…" : text;
    return (
      '<span class="text-ink/70" title="' +
      UI.escapeHtml(text) +
      '">' +
      UI.escapeHtml(shown) +
      "</span>"
    );
  }

  function headerHtml(columns) {
    return (
      "<tr>" +
      columns
        .map((column) => {
          const name = typeof column === "string" ? column : column.name;
          const type = typeof column === "string" ? "" : column.type || "";
          const pk = typeof column === "object" && column.primary_key;
          return (
            '<th class="whitespace-nowrap border-b border-black/[0.06] px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.1em] text-ink/40">' +
            UI.escapeHtml(name) +
            (pk ? ' <span class="text-accent" title="Primary key">PK</span>' : "") +
            (type
              ? '<span class="ml-1.5 font-mono text-[9px] font-medium normal-case tracking-normal text-ink/25">' +
                UI.escapeHtml(type) +
                "</span>"
              : "") +
            "</th>"
          );
        })
        .join("") +
      "</tr>"
    );
  }

  function bodyHtml(rows, columns) {
    return rows
      .map((row) => {
        return (
          "<tr class=\"transition hover:bg-black/[0.015]\">" +
          row
            .map((value, index) => {
              const name =
                typeof columns[index] === "string"
                  ? columns[index]
                  : columns[index].name;
              return (
                '<td class="max-w-[320px] px-4 py-2.5 align-top">' +
                cellHtml(value, name) +
                "</td>"
              );
            })
            .join("") +
          "</tr>"
        );
      })
      .join("");
  }

  function renderTableList(tables) {
    tableList.innerHTML = tables
      .map((table) => {
        const active = table.name === state.table;
        return (
          '<button type="button" data-table="' +
          UI.escapeHtml(table.name) +
          '" class="db-table-btn' +
          (active ? " is-active" : "") +
          '">' +
          '<span class="truncate">' +
          UI.escapeHtml(table.label) +
          "</span>" +
          '<span class="chip' +
          (active ? " is-active" : "") +
          '">' +
          table.rows +
          "</span>" +
          "</button>"
        );
      })
      .join("");
  }

  function markActiveTable() {
    tableList.querySelectorAll("[data-table]").forEach((button) => {
      const active = button.dataset.table === state.table;
      button.classList.toggle("is-active", active);
      const chip = button.querySelector(".chip");
      if (chip) chip.classList.toggle("is-active", active);
    });
  }

  function renderTable(data) {
    state.total = data.total;
    el("dbTableTitle").textContent = data.label;
    el("dbTableSubtitle").textContent =
      "SELECT * FROM " +
      data.table +
      " ORDER BY " +
      (data.table === "Seats" ? "event, row, seat" : "primary key") +
      " · live rows";
    el("dbTableCount").textContent = data.total + " rows";

    el("dbTableHead").innerHTML = headerHtml(data.columns);
    el("dbTableBody").innerHTML = bodyHtml(data.rows, data.columns);
    el("dbTableEmpty").classList.toggle("hidden", data.rows.length > 0);

    const start = data.total === 0 ? 0 : data.offset + 1;
    const end = Math.min(data.offset + data.rows.length, data.total);
    el("dbPageInfo").textContent =
      data.total === 0
        ? "No rows"
        : "Showing " + start + "–" + end + " of " + data.total;
    el("dbPrevBtn").disabled = data.offset <= 0;
    el("dbNextBtn").disabled = data.offset + data.limit >= data.total;

    markActiveTable();
  }

  async function loadTable(name, offset) {
    state.table = name;
    state.offset = Math.max(offset || 0, 0);
    if (window.location.hash !== "#" + name) {
      window.history.replaceState(null, "", "#" + name);
    }
    el("dbTableTitle").textContent = "Loading…";
    el("dbTableSubtitle").textContent = "Reading from SQLite";
    markActiveTable();
    try {
      const data = await API.get(
        "/api/database/table/" +
          encodeURIComponent(name) +
          "?limit=" +
          state.limit +
          "&offset=" +
          state.offset
      );
      renderTable(data);
    } catch (error) {
      el("dbTableTitle").textContent = "Could not load table";
      el("dbTableSubtitle").textContent = error.message;
      el("dbTableHead").innerHTML = "";
      el("dbTableBody").innerHTML = "";
      el("dbTableEmpty").classList.remove("hidden");
      UI.toast(error.message, "error");
    }
  }

  function renderTriggers(triggers) {
    el("dbTriggerCount").textContent = triggers.length + " installed";
    el("dbTriggers").innerHTML = triggers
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
          UI.escapeHtml(trigger.sql || "") +
          "</pre>" +
          "</details>"
        );
      })
      .join("");
  }

  function renderOverview(data) {
    state.overview = data;
    el("dbStatFile").textContent = data.database;
    el("dbStatSize").textContent =
      fmtBytes(data.size_bytes) + " · " + data.tables.length + " tables";
    el("dbStatRows").textContent = Number(data.total_rows).toLocaleString("en-IN");
    el("dbStatTables").textContent = data.tables.length;
    el("dbStatTriggers").textContent = data.triggers.length;
    el("dbStatSqlite").textContent = "SQLite " + data.sqlite_version;
    el("dbLastSync").textContent = syncedLabel();
    renderTableList(data.tables);
    renderTriggers(data.triggers);
  }

  async function loadOverview() {
    const data = await API.get("/api/database/overview");
    renderOverview(data);
    return data;
  }

  async function refreshAll() {
    UI.flashButton(el("dbRefreshBtn"));
    try {
      await loadOverview();
      await loadTable(state.table || "Seats", state.offset);
    } catch (error) {
      UI.toast(error.message, "error");
    }
  }

  function renderQueryResult(data) {
    const columns = data.columns || [];
    const rows = data.rows || [];
    el("dbQueryStatus").textContent =
      data.row_count +
      " row" +
      (data.row_count === 1 ? "" : "s") +
      " · " +
      data.duration_ms +
      " ms" +
      (data.truncated ? " · first 200 shown" : "");

    if (!columns.length) {
      el("dbQueryHead").innerHTML = "";
      el("dbQueryBody").innerHTML = "";
      el("dbQueryEmpty").classList.remove("hidden");
      el("dbQueryEmpty").innerHTML =
        '<p class="font-display text-base font-semibold">Query ran</p>' +
        '<p class="mx-auto mt-1 max-w-sm text-[12px] text-ink/45">It did not return a result set.</p>';
      return;
    }

    el("dbQueryHead").innerHTML = headerHtml(columns);
    el("dbQueryBody").innerHTML = bodyHtml(rows, columns);
    const empty = el("dbQueryEmpty");
    if (rows.length === 0) {
      empty.classList.remove("hidden");
      empty.innerHTML =
        '<p class="font-display text-base font-semibold">No rows matched</p>' +
        '<p class="mx-auto mt-1 max-w-sm text-[12px] text-ink/45">Book a seat first, then run this again.</p>';
    } else {
      empty.classList.add("hidden");
    }
  }

  function renderQueryError(message) {
    el("dbQueryStatus").textContent = "Query failed";
    el("dbQueryHead").innerHTML = "";
    el("dbQueryBody").innerHTML = "";
    const empty = el("dbQueryEmpty");
    empty.classList.remove("hidden");
    empty.innerHTML =
      '<p class="font-display text-base font-semibold text-rose-600">Query failed</p>' +
      '<p class="mx-auto mt-1 max-w-lg rounded-lg bg-rose-50 px-3 py-2 text-[12px] text-rose-600">' +
      UI.escapeHtml(message) +
      "</p>";
  }

  async function runQuery(sql) {
    const query = String(sql || "").trim();
    if (!query) {
      UI.toast("Enter a query first", "error");
      return;
    }
    UI.setButtonLoading(el("dbRunBtn"), true, "Running…");
    el("dbQueryStatus").textContent = "Running…";
    try {
      const data = await API.post("/api/database/query", { sql: query });
      renderQueryResult(data);
    } catch (error) {
      renderQueryError(error.message);
      UI.toast(error.message, "error");
    } finally {
      UI.setButtonLoading(el("dbRunBtn"), false);
    }
  }

  function clearQuery() {
    el("dbQueryHead").innerHTML = "";
    el("dbQueryBody").innerHTML = "";
    el("dbQueryStatus").textContent = "Choose a shortcut above.";
    const empty = el("dbQueryEmpty");
    empty.classList.remove("hidden");
    empty.innerHTML =
      '<p class="font-display text-base font-semibold">Pick a shortcut</p>' +
      '<p class="mx-auto mt-1 max-w-sm text-[12px] leading-relaxed text-ink/45">“Booked seats” after a booking is the quickest way to show a trigger at work.</p>';
  }

  tableList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-table]");
    if (!button) return;
    loadTable(button.dataset.table, 0);
  });

  el("dbRefreshBtn").addEventListener("click", refreshAll);

  el("dbPrevBtn").addEventListener("click", () => {
    if (state.offset > 0) {
      loadTable(state.table, Math.max(0, state.offset - state.limit));
    }
  });

  el("dbNextBtn").addEventListener("click", () => {
    if (state.offset + state.limit < state.total) {
      loadTable(state.table, state.offset + state.limit);
    }
  });

  document.querySelectorAll("[data-preset]").forEach((button) => {
    button.addEventListener("click", () => {
      const preset = PRESETS[button.dataset.preset];
      if (!preset) return;
      el("dbQueryInput").value = preset.sql;
      runQuery(preset.sql);
      el("dbQuerySection").scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  el("dbRunBtn").addEventListener("click", () => {
    runQuery(el("dbQueryInput").value);
  });

  el("dbQueryClearBtn").addEventListener("click", clearQuery);

  el("dbQueryInput").addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      runQuery(el("dbQueryInput").value);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.overview) {
      refreshAll();
    }
  });

  (async function init() {
    try {
      const overview = await loadOverview();
      const names = overview.tables.map((table) => table.name);
      const fromHash = decodeURIComponent(window.location.hash.replace("#", ""));
      const initial = names.includes(fromHash) ? fromHash : "Seats";
      await loadTable(initial, 0);
    } catch (error) {
      UI.toast(error.message, "error");
      el("dbLastSync").textContent = "Could not load the database";
    }
  })();
})();
