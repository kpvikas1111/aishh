/* Live audit log + aggregate DB stats. Polls every 3 seconds. */
(function () {
  "use strict";

  const rowsBody = document.getElementById("auditRows");
  if (!rowsBody) return;

  const statsWrap = document.getElementById("auditStats");
  const empty = document.getElementById("auditEmpty");
  const lastSync = document.getElementById("auditLastSync");
  const refreshBtn = document.getElementById("refreshAuditBtn");
  const liveDot = document.getElementById("auditLiveDot");
  const topCard = document.getElementById("topEventCard");
  const topTitle = document.getElementById("topEventTitle");
  const topRevenue = document.getElementById("topEventRevenue");
  const topMeta = document.getElementById("topEventMeta");

  const state = { lastMaxId: null, inFlight: false, timer: null, errorShown: false };

  function setLive(online) {
    if (liveDot) liveDot.classList.toggle("is-off", !online);
  }

  function actionClass(action) {
    if (action === "INSERT") return "status-pill status-confirmed";
    if (action === "UPDATE") return "status-pill status-update";
    return "status-pill status-sold";
  }

  function renderStats(stats) {
    if (!stats) return;
    const occupancy = Number(stats.occupancy) || 0;
    statsWrap.innerHTML =
      '<div class="rounded-2xl border border-black/[0.07] bg-white/70 px-4 py-3.5">' +
      '<p class="text-[10px] font-bold uppercase tracking-[0.14em] text-ink/40">Confirmed bookings</p>' +
      '<p class="mt-1 font-display text-2xl font-semibold tabular-nums">' + stats.confirmed_bookings + "</p>" +
      '<p class="mt-0.5 text-[10.5px] text-ink/40">' + stats.cancelled_bookings + " cancelled</p></div>" +

      '<div class="rounded-2xl border border-black/[0.07] bg-white/70 px-4 py-3.5">' +
      '<p class="text-[10px] font-bold uppercase tracking-[0.14em] text-ink/40">Revenue</p>' +
      '<p class="mt-1 font-display text-2xl font-semibold tabular-nums">' + UI.money(stats.revenue) + "</p>" +
      '<p class="mt-0.5 text-[10.5px] text-ink/40">SUM of confirmed bookings</p></div>' +

      '<div class="rounded-2xl border border-black/[0.07] bg-white/70 px-4 py-3.5">' +
      '<p class="text-[10px] font-bold uppercase tracking-[0.14em] text-ink/40">Occupancy</p>' +
      '<p class="mt-1 font-display text-2xl font-semibold tabular-nums">' + occupancy + "%</p>" +
      '<div class="progress-track mt-1.5"><div class="progress-fill" style="width:' + Math.min(100, occupancy) + '%"></div></div>' +
      '<p class="mt-1 text-[10.5px] text-ink/40">' + stats.seats_booked + " of " + stats.seats_total + " seats booked</p></div>" +

      '<div class="rounded-2xl border border-black/[0.07] bg-white/70 px-4 py-3.5">' +
      '<p class="text-[10px] font-bold uppercase tracking-[0.14em] text-ink/40">Database</p>' +
      '<p class="mt-1 font-display text-2xl font-semibold tabular-nums">' + stats.users + " users</p>" +
      '<p class="mt-0.5 text-[10.5px] text-ink/40">' + stats.events + " events · " + stats.audit_entries + " log rows</p></div>";

    if (stats.top_event) {
      if (topTitle) topTitle.textContent = stats.top_event.title;
      if (topRevenue) topRevenue.textContent = UI.money(stats.top_event.revenue);
      if (topMeta) {
        topMeta.textContent =
          stats.top_event.bookings + " booking(s) · " + stats.top_event.venue_name;
      }
      topCard.classList.remove("hidden");
      topCard.classList.add("flex");
    } else if (topCard) {
      topCard.classList.add("hidden");
      topCard.classList.remove("flex");
    }
  }

  function renderLogs(logs) {
    const previousMax = state.lastMaxId;
    const newIds = new Set();

    if (previousMax !== null) {
      logs.forEach((log) => {
        if (log.log_id > previousMax) newIds.add(log.log_id);
      });
    }

    if (!logs.length) {
      rowsBody.innerHTML = "";
      empty.classList.remove("hidden");
    } else {
      empty.classList.add("hidden");
      rowsBody.innerHTML = logs
        .map((log) => {
          const flash = newIds.has(log.log_id) ? " audit-flash" : "";
          return (
            '<tr class="transition hover:bg-black/[0.015]' + flash + '" data-log-id="' + log.log_id + '">' +
            '<td class="whitespace-nowrap px-5 py-3 text-[11.5px] tabular-nums text-ink/50 sm:px-6">' + UI.escapeHtml(UI.fmtTimestamp(log.timestamp)) + "</td>" +
            '<td class="px-3 py-3"><span class="' + actionClass(log.action) + '">' + UI.escapeHtml(log.action) + "</span></td>" +
            '<td class="px-3 py-3"><span class="chip">' + UI.escapeHtml(log.table_name) + "</span></td>" +
            '<td class="px-3 py-3 font-semibold tabular-nums text-ink/70">#' + UI.escapeHtml(log.record_id) + "</td>" +
            '<td class="px-5 py-3 text-[12px] leading-relaxed text-ink/65 sm:px-6">' + UI.escapeHtml(log.details) + "</td>" +
            "</tr>"
          );
        })
        .join("");
    }

    state.lastMaxId = logs.length ? Math.max.apply(null, logs.map((log) => log.log_id)) : previousMax;
  }

  async function load() {
    if (state.inFlight) return;
    state.inFlight = true;
    if (refreshBtn) UI.flashButton(refreshBtn);
    try {
      const data = await API.get("/api/audit-logs?limit=40");
      renderStats(data.stats);
      renderLogs(data.logs || []);
      setLive(true);
      state.errorShown = false;
      if (lastSync) {
        lastSync.textContent = "Synced " + new Date().toLocaleTimeString("en-IN", {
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

  if (refreshBtn) refreshBtn.addEventListener("click", load);

  state.timer = window.setInterval(() => {
    if (!document.hidden) load();
  }, 3000);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) load();
  });

  load();
})();
