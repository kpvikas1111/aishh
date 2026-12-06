/* Dashboard: live event catalogue with search + polling. */
(function () {
  "use strict";

  const grid = document.getElementById("eventGrid");
  if (!grid) return;

  const skeleton = document.getElementById("eventSkeleton");
  const empty = document.getElementById("eventEmpty");
  const emptyTitle = empty ? empty.querySelector("h2") : null;
  const searchInput = document.getElementById("searchInput");
  const clearSearch = document.getElementById("clearSearch");
  const searchForm = null;
  const refreshBtn = document.getElementById("refreshBtn");
  const autoPoll = document.getElementById("autoPoll");
  const lastSync = document.getElementById("lastSync");
  const liveDot = document.getElementById("liveDot");
  const headerLiveDot = document.getElementById("headerLiveDot");
  const statEvents = document.getElementById("statEvents");
  const statSeats = document.getElementById("statSeats");
  const statSoldOut = document.getElementById("statSoldOut");

  const CATEGORY_STYLES = {
    Music: "bg-indigo-50 text-indigo-700",
    Technology: "bg-sky-50 text-sky-700",
    Comedy: "bg-amber-50 text-amber-700",
    Theatre: "bg-rose-50 text-rose-700",
    Sports: "bg-emerald-50 text-emerald-700",
    Workshop: "bg-violet-50 text-violet-700",
  };

  const state = {
    events: [],
    query: "",
    timer: null,
    inFlight: false,
    hasLoaded: false,
  };

  function setLiveIndicator(online) {
    [liveDot, headerLiveDot].forEach((dot) => {
      if (!dot) return;
      dot.classList.toggle("is-off", !online);
    });
  }

  function statusOf(event) {
    if (event.status === "Available" && Number(event.available_seats) === 0) return "Sold Out";
    return event.status;
  }

  function statusClass(status) {
    if (status === "Available") return "status-pill status-available";
    if (status === "Sold Out") return "status-pill status-sold";
    return "status-pill status-cancelled";
  }

  function dateParts(value) {
    const date = UI.parseLocalDate(value);
    if (!date) return { month: "—", day: "—" };
    return {
      month: date.toLocaleDateString("en-IN", { month: "short" }).toUpperCase(),
      day: String(date.getDate()).padStart(2, "0"),
    };
  }

  function cardMarkup(event) {
    const status = statusOf(event);
    const total = Number(event.total_seats) || 0;
    const available = Number(event.available_seats) || 0;
    const openPct = total ? Math.round((available / total) * 100) : 0;
    const parts = dateParts(event.event_date);
    const categoryStyle = CATEGORY_STYLES[event.category] || "bg-black/[0.05] text-ink/60";
    const fillClass = available === 0 ? "is-empty" : openPct <= 20 ? "is-low" : "";
    const disabled = status !== "Available" || available === 0;

    const action = disabled
      ? '<span class="btn-secondary btn-sm cursor-not-allowed opacity-50">' +
        (event.status === "Cancelled" ? "Cancelled" : "Sold out") +
        "</span>"
      : '<a href="/events/' +
        encodeURIComponent(event.event_id) +
        '" class="btn-primary btn-sm">Choose seats' +
        '<svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14m-6-6 6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg></a>';

    return (
      '<article class="event-card fade-up" data-event-id="' + event.event_id + '">' +
      '<div class="flex items-start justify-between gap-3">' +
      '<div class="date-tile" title="' + UI.escapeHtml(UI.fmtEventDate(event.event_date)) + '">' +
      '<span class="text-[9px] font-bold tracking-[0.14em] text-ink/40">' + parts.month + "</span>" +
      '<span class="font-display text-[20px] font-semibold leading-none">' + parts.day + "</span>" +
      "</div>" +
      '<div class="flex flex-col items-end gap-1.5">' +
      '<span class="inline-flex items-center rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.08em] ' + categoryStyle + '">' + UI.escapeHtml(event.category) + "</span>" +
      '<span class="' + statusClass(status) + '">' + UI.escapeHtml(status) + "</span>" +
      "</div>" +
      "</div>" +
      '<h3 class="mt-5 font-display text-[18px] font-semibold leading-snug tracking-tight">' + UI.escapeHtml(event.title) + "</h3>" +
      '<p class="mt-1.5 flex items-start gap-1.5 text-[12px] leading-snug text-ink/50">' +
      '<svg viewBox="0 0 24 24" class="mt-[1px] h-3.5 w-3.5 flex-none text-ink/30" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 21s7-5.2 7-11a7 7 0 1 0-14 0c0 5.8 7 11 7 11Z" stroke-linejoin="round"/><circle cx="12" cy="10" r="2.4"/></svg>' +
      "<span>" + UI.escapeHtml(event.venue_name) + " · " + UI.escapeHtml(event.venue_location) + "</span></p>" +
      '<p class="mt-1.5 flex items-center gap-1.5 text-[12px] text-ink/50">' +
      '<svg viewBox="0 0 24 24" class="h-3.5 w-3.5 flex-none text-ink/30" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2" stroke-linecap="round"/></svg>' +
      UI.escapeHtml(UI.fmtEventDate(event.event_date)) + "</p>" +
      '<div class="mt-4">' +
      '<div class="flex items-center justify-between text-[10.5px] font-medium">' +
      '<span class="text-ink/45">' + available + " of " + total + " seats open</span>" +
      '<span class="' + (available === 0 ? "text-rose-500" : "text-emerald-600") + '">' + (available === 0 ? "Full" : openPct + "%") + "</span>" +
      "</div>" +
      '<div class="progress-track mt-1.5"><div class="progress-fill ' + fillClass + '" style="width:' + openPct + '%"></div></div>' +
      "</div>" +
      '<div class="mt-4 flex items-end justify-between gap-3 border-t border-black/[0.05] pt-4">' +
      '<div><p class="text-[9.5px] font-bold uppercase tracking-[0.13em] text-ink/35">From</p>' +
      '<p class="font-display text-[17px] font-semibold tabular-nums">' + UI.money(event.ticket_price) + "</p></div>" +
      action +
      "</div></article>"
    );
  }

  function render() {
    const soldOut = state.events.filter((event) => statusOf(event) === "Sold Out").length;
    const seats = state.events.reduce((sum, event) => sum + (Number(event.available_seats) || 0), 0);

    if (statEvents) statEvents.textContent = String(state.events.length);
    if (statSeats) statSeats.textContent = String(seats);
    if (statSoldOut) statSoldOut.textContent = String(soldOut);

    if (!state.events.length) {
      grid.classList.add("hidden");
      grid.innerHTML = "";
      empty.classList.remove("hidden");
      if (emptyTitle) {
        emptyTitle.textContent = state.query ? "No events match that search" : "No events in the database";
      }
      return;
    }

    empty.classList.add("hidden");
    grid.classList.remove("hidden");
    grid.innerHTML = state.events.map(cardMarkup).join("");
  }

  async function load(options) {
    const opts = options || {};
    if (state.inFlight) return;
    state.inFlight = true;

    if (!opts.silent && !state.hasLoaded) {
      skeleton.classList.remove("hidden");
      grid.classList.add("hidden");
      empty.classList.add("hidden");
    }
    if (refreshBtn) UI.flashButton(refreshBtn);

    try {
      const query = state.query ? "?q=" + encodeURIComponent(state.query) : "";
      const data = await API.get("/api/events" + query);
      state.events = data.events || [];
      state.hasLoaded = true;
      render();
      setLiveIndicator(true);
      if (lastSync) {
        lastSync.textContent = "Synced " + new Date().toLocaleTimeString("en-IN", {
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        });
      }
    } catch (error) {
      setLiveIndicator(false);
      if (!opts.silent) UI.toast(error.message, "error");
    } finally {
      state.inFlight = false;
      skeleton.classList.add("hidden");
    }
  }

  function schedulePolling() {
    if (state.timer) window.clearInterval(state.timer);
    state.timer = null;
    if (!autoPoll || !autoPoll.checked) return;
    state.timer = window.setInterval(() => {
      if (!document.hidden) load({ silent: true });
    }, 5000);
  }

  const debouncedSearch = UI.debounce(() => load({ silent: true }), 280);

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      state.query = searchInput.value.trim();
      clearSearch.classList.toggle("hidden", !searchInput.value);
      debouncedSearch();
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        searchInput.value = "";
        state.query = "";
        clearSearch.classList.add("hidden");
        load({ silent: true });
      }
    });
  }

  function clearQuery() {
    if (searchInput) searchInput.value = "";
    state.query = "";
    if (clearSearch) clearSearch.classList.add("hidden");
    load({ silent: true });
    if (searchInput) searchInput.focus();
  }

  if (clearSearch) clearSearch.addEventListener("click", clearQuery);
  const emptyClear = document.getElementById("emptyClearBtn");
  if (emptyClear) emptyClear.addEventListener("click", clearQuery);

  if (refreshBtn) refreshBtn.addEventListener("click", () => load());

  if (autoPoll) {
    autoPoll.addEventListener("change", () => {
      setLiveIndicator(autoPoll.checked);
      schedulePolling();
      if (autoPoll.checked) load({ silent: true });
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && autoPoll && autoPoll.checked) load({ silent: true });
  });

  const copyBtn = document.getElementById("copySyncBtn");
  const syncCommand = document.getElementById("syncCommand");
  if (copyBtn && syncCommand) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(syncCommand.textContent.trim());
        UI.toast("Command copied to clipboard.", "success", 2200);
        copyBtn.classList.add("text-emerald-300");
        window.setTimeout(() => copyBtn.classList.remove("text-emerald-300"), 1200);
      } catch (error) {
        UI.toast("Copy failed — select the command manually.", "warning");
      }
    });
  }

  load();
  schedulePolling();
})();
