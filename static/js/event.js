/* Event details: live seat map, manual selection + smart allocation + booking. */
(function () {
  "use strict";

  const root = document.getElementById("eventPage");
  if (!root) return;

  const eventId = Number(root.dataset.eventId);
  const header = document.getElementById("eventHeader");
  const layout = document.getElementById("eventLayout");
  const notFound = document.getElementById("eventNotFound");
  const notice = document.getElementById("eventNotice");
  const mapLoading = document.getElementById("seatMapLoading");
  const mapWrap = document.getElementById("seatMapWrap");
  const seatMap = document.getElementById("seatMap");
  const formArea = document.getElementById("bookingFormArea");
  const successArea = document.getElementById("bookingSuccess");

  const selectedCount = document.getElementById("selectedCount");
  const selectedList = document.getElementById("selectedSeatsList");
  const clearBtn = document.getElementById("clearSelectionBtn");
  const totalEl = document.getElementById("bookingTotal");
  const unitPriceEl = document.getElementById("unitPrice");
  const autoCount = document.getElementById("autoCount");
  const autoBtn = document.getElementById("autoAllocateBtn");
  const confirmBtn = document.getElementById("confirmBookingBtn");

  const successId = document.getElementById("successBookingId");
  const successSeats = document.getElementById("successSeats");
  const successTotal = document.getElementById("successTotal");
  const bookMoreBtn = document.getElementById("successBookMore");

  const state = {
    event: null,
    seats: [],
    counts: null,
    selected: new Set(),
    finished: false,
    firstLoad: true,
    inFlight: false,
    timer: null,
  };

  function selectedSeats() {
    return state.seats
      .filter((seat) => state.selected.has(seat.seat_id))
      .sort((a, b) => a.seat_number.localeCompare(b.seat_number, undefined, { numeric: true }));
  }

  function displayStatus(event) {
    if (event.status === "Available" && Number(event.available_seats) === 0) return "Sold Out";
    return event.status;
  }

  function statusPill(status) {
    if (status === "Available") return "status-pill status-available";
    if (status === "Sold Out") return "status-pill status-sold";
    return "status-pill status-cancelled";
  }

  function renderHeader() {
    const event = state.event;
    if (!event) return;
    const status = displayStatus(event);
    const available = Number(event.available_seats) || 0;
    const total = Number(event.total_seats) || 0;

    document.title = event.title + " · SeatSync";
    header.innerHTML =
      '<div class="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">' +
      '<div class="min-w-0">' +
      '<div class="flex flex-wrap items-center gap-2">' +
      '<span class="chip">' + UI.escapeHtml(event.category) + "</span>" +
      '<span class="' + statusPill(status) + '">' + UI.escapeHtml(status) + "</span>" +
      "</div>" +
      '<h1 class="mt-3 font-display text-[30px] font-semibold leading-[1.1] tracking-tight sm:text-[38px]">' + UI.escapeHtml(event.title) + "</h1>" +
      '<div class="mt-3 flex flex-col gap-1.5 text-[12.5px] text-ink/55 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-5">' +
      '<span class="inline-flex items-center gap-1.5">' +
      '<svg viewBox="0 0 24 24" class="h-3.5 w-3.5 text-ink/35" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2" stroke-linecap="round"/></svg>' +
      UI.escapeHtml(UI.fmtEventDate(event.event_date)) + "</span>" +
      '<span class="inline-flex items-center gap-1.5">' +
      '<svg viewBox="0 0 24 24" class="h-3.5 w-3.5 text-ink/35" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 21s7-5.2 7-11a7 7 0 1 0-14 0c0 5.8 7 11 7 11Z" stroke-linejoin="round"/><circle cx="12" cy="10" r="2.4"/></svg>' +
      UI.escapeHtml(event.venue_name) + " · " + UI.escapeHtml(event.venue_location) + "</span>" +
      "</div></div>" +
      '<div class="flex flex-none items-center gap-5 rounded-2xl border border-black/[0.07] bg-white/70 px-4 py-3">' +
      '<div><p class="text-[9.5px] font-bold uppercase tracking-[0.14em] text-ink/40">Per seat</p>' +
      '<p class="mt-0.5 font-display text-xl font-semibold tabular-nums">' + UI.money(event.ticket_price) + "</p></div>" +
      '<div class="h-9 w-px bg-black/[0.08]"></div>' +
      '<div class="text-right"><p class="text-[9.5px] font-bold uppercase tracking-[0.14em] text-ink/40">Open</p>' +
      '<p class="mt-0.5 font-display text-xl font-semibold tabular-nums">' + available + "<span class='text-[12px] font-medium text-ink/35'> / " + total + "</span></p></div>" +
      "</div></div>";

    const isCancelled = event.status === "Cancelled";
    const isSoldOut = status === "Sold Out";
    if (isCancelled) {
      notice.className =
        "mt-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-[12.5px] text-rose-700";
      notice.innerHTML =
        '<svg viewBox="0 0 24 24" class="mt-0.5 h-4 w-4 flex-none" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3v.5" stroke-linecap="round"/></svg>' +
        "<span>This event was marked <strong>Cancelled</strong> in the database. Booking is disabled, but existing bookings remain visible in your history.</span>";
      notice.classList.remove("hidden");
    } else if (isSoldOut) {
      notice.className =
        "mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-[12.5px] text-amber-800";
      notice.innerHTML =
        '<svg viewBox="0 0 24 24" class="mt-0.5 h-4 w-4 flex-none" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4 3.5 19h17L12 4Z" stroke-linejoin="round"/><path d="M12 9v4m0 3v.5" stroke-linecap="round"/></svg>' +
        "<span>Every seat is booked — the availability trigger set this event to <strong>Sold Out</strong>.</span>";
      notice.classList.remove("hidden");
    } else if (available > 0 && available <= 8) {
      notice.className =
        "mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-[12.5px] text-amber-800";
      notice.innerHTML =
        '<svg viewBox="0 0 24 24" class="mt-0.5 h-4 w-4 flex-none" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4 3.5 19h17L12 4Z" stroke-linejoin="round"/><path d="M12 9v4m0 3v.5" stroke-linecap="round"/></svg>' +
        "<span>Only <strong>" + available + " seat(s)</strong> left. The event flips to Sold Out automatically when the last one goes.</span>";
      notice.classList.remove("hidden");
    } else {
      notice.classList.add("hidden");
      notice.innerHTML = "";
    }
  }

  function seatClass(seat) {
    if (state.selected.has(seat.seat_id)) return "seat seat-selected";
    if (seat.status === "available") return "seat seat-available";
    if (seat.status === "booked") return "seat seat-booked";
    return "seat seat-reserved";
  }

  function renderSeats() {
    const groups = new Map();
    state.seats.forEach((seat) => {
      if (!groups.has(seat.row_label)) groups.set(seat.row_label, []);
      groups.get(seat.row_label).push(seat);
    });

    if (!groups.size) {
      seatMap.innerHTML =
        '<p class="rounded-xl border border-dashed border-black/10 px-4 py-8 text-center text-[12.5px] text-ink/40">No seats have been generated for this event. Add seats from the admin console.</p>';
      return;
    }

    const cancelled = state.event && state.event.status === "Cancelled";
    const rows = [];
    groups.forEach((seats, label) => {
      seats.sort((a, b) => a.seat_number.localeCompare(b.seat_number, undefined, { numeric: true }));
      const buttons = seats
        .map((seat) => {
          const disabled = seat.status !== "available" || cancelled;
          const pressed = state.selected.has(seat.seat_id);
          const digit = String(seat.seat_number).replace(/^[A-Za-z]+/, "");
          const labelText = seat.seat_number + " — " + seat.status + (pressed ? " (selected)" : "");
          return (
            '<button type="button" class="' + seatClass(seat) + '" data-seat-id="' + seat.seat_id + '" ' +
            'title="' + UI.escapeHtml(labelText) + '" aria-label="' + UI.escapeHtml(labelText) + '" ' +
            'aria-pressed="' + String(pressed) + '" ' + (disabled ? "disabled" : "") + ">" +
            UI.escapeHtml(digit) +
            "</button>"
          );
        })
        .join("");
      rows.push(
        '<div class="seat-row">' +
        '<span class="row-label">' + UI.escapeHtml(label) + "</span>" +
        '<div class="seat-grid">' + buttons + "</div></div>"
      );
    });
    seatMap.innerHTML = rows.join("");
  }

  function renderSummary() {
    const seats = selectedSeats();
    const count = seats.length;
    const price = state.event ? Number(state.event.ticket_price) || 0 : 0;
    const cancelled = state.event && state.event.status === "Cancelled";
    const soldOut = state.event && displayStatus(state.event) === "Sold Out";

    if (selectedCount) selectedCount.textContent = count + (count === 1 ? " seat" : " seats");
    if (unitPriceEl && state.event) unitPriceEl.textContent = UI.money(price);
    if (totalEl) totalEl.textContent = UI.money(count * price);

    if (selectedList) {
      if (!count) {
        selectedList.innerHTML =
          '<p class="rounded-xl border border-dashed border-black/10 bg-black/[0.015] px-3 py-2.5 text-[12px] text-ink/40">' +
          "No seats selected yet. Pick seats on the map or use smart allocation.</p>";
      } else {
        selectedList.innerHTML =
          '<div class="flex flex-wrap gap-1.5">' +
          seats
            .map(
              (seat) =>
                '<button type="button" data-remove-seat="' + seat.seat_id + '" ' +
                'class="inline-flex items-center gap-1 rounded-lg bg-accent-soft px-2 py-1 text-[11.5px] font-semibold text-accent transition hover:bg-indigo-100" ' +
                'title="Remove ' + UI.escapeHtml(seat.seat_number) + '">' +
                UI.escapeHtml(seat.seat_number) +
                '<svg viewBox="0 0 24 24" class="h-3 w-3" fill="none" stroke="currentColor" stroke-width="2.4"><path d="m6 6 12 12M18 6 6 18" stroke-linecap="round"/></svg>' +
                "</button>"
            )
            .join("") +
          "</div>";
      }
    }

    if (clearBtn) clearBtn.classList.toggle("hidden", count === 0);
    if (confirmBtn) {
      confirmBtn.disabled = count === 0 || cancelled || soldOut || state.finished;
    }
    if (autoBtn) autoBtn.disabled = cancelled;
    if (autoCount) {
      const max = Math.min(10, Number(state.counts && state.counts.available) || 10);
      autoCount.max = String(Math.max(1, max));
      if (Number(autoCount.value) > max) autoCount.value = String(Math.max(1, max));
    }
  }

  function reconcileSelection(silent) {
    const available = new Set(
      state.seats.filter((seat) => seat.status === "available").map((seat) => seat.seat_id)
    );
    let dropped = 0;
    Array.from(state.selected).forEach((seatId) => {
      if (!available.has(seatId)) {
        state.selected.delete(seatId);
        dropped += 1;
      }
    });
    if (dropped && !silent) {
      UI.toast(
        dropped + " selected seat(s) were just taken. Your selection was updated.",
        "warning"
      );
    }
    return dropped;
  }

  async function load(options) {
    const opts = options || {};
    if (state.inFlight) return;
    state.inFlight = true;
    try {
      const data = await API.get("/api/events/" + eventId + "/seats");
      state.event = data.event;
      state.seats = data.seats || [];
      state.counts = data.counts || null;
      const dropped = reconcileSelection(state.firstLoad);
      state.firstLoad = false;

      renderHeader();
      renderSeats();
      renderSummary();

      mapLoading.classList.add("hidden");
      mapWrap.classList.remove("hidden");
      layout.classList.remove("hidden");
      notFound.classList.add("hidden");

      if (dropped) {
        // Re-render after the warning so the selection UI is accurate.
        renderSeats();
        renderSummary();
      }
    } catch (error) {
      if (!opts.silent) UI.toast(error.message, "error");
      if (/not found/i.test(error.message)) {
        layout.classList.add("hidden");
        header.classList.add("hidden");
        notFound.classList.remove("hidden");
      }
    } finally {
      state.inFlight = false;
    }
  }

  function startPolling() {
    if (state.timer) window.clearInterval(state.timer);
    state.timer = window.setInterval(() => {
      if (!document.hidden && !state.finished) load({ silent: true });
    }, 5000);
  }

  seatMap.addEventListener("click", (event) => {
    const button = event.target.closest("[data-seat-id]");
    if (!button || button.disabled) return;
    const seatId = Number(button.dataset.seatId);
    if (state.selected.has(seatId)) {
      state.selected.delete(seatId);
    } else {
      if (state.selected.size >= 10) {
        UI.toast("You can select up to 10 seats per booking.", "warning");
        return;
      }
      state.selected.add(seatId);
    }
    renderSeats();
    renderSummary();
  });

  selectedList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-seat]");
    if (!button) return;
    state.selected.delete(Number(button.dataset.removeSeat));
    renderSeats();
    renderSummary();
  });

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      state.selected.clear();
      renderSeats();
      renderSummary();
    });
  }

  if (autoBtn) {
    autoBtn.addEventListener("click", async () => {
      const count = Number(autoCount.value);
      if (!Number.isInteger(count) || count < 1 || count > 10) {
        UI.toast("Enter a seat count between 1 and 10.", "warning");
        return;
      }
      UI.setButtonLoading(autoBtn, true, "Searching…");
      try {
        const data = await API.post("/api/events/" + eventId + "/auto-allocate", { count });
        state.selected = new Set(data.seats.map((seat) => seat.seat_id));
        renderSeats();
        renderSummary();
        UI.toast(data.message || "Best block selected.", "success", 3200);
      } catch (error) {
        UI.toast(error.message, "error", 5200);
      } finally {
        UI.setButtonLoading(autoBtn, false);
        if (autoBtn && state.event && state.event.status === "Cancelled") autoBtn.disabled = true;
      }
    });
  }

  if (confirmBtn) {
    confirmBtn.addEventListener("click", async () => {
      const seats = selectedSeats();
      if (!seats.length) return;
      UI.setButtonLoading(confirmBtn, true, "Booking…");
      try {
        const data = await API.post("/api/bookings", {
          event_id: eventId,
          seat_ids: seats.map((seat) => seat.seat_id),
        });
        state.finished = true;
        state.selected.clear();
        if (state.timer) window.clearInterval(state.timer);
        UI.setButtonLoading(confirmBtn, false);

        if (successId) successId.textContent = "#" + data.booking_id;
        if (successSeats) successSeats.textContent = data.seats.join(", ");
        if (successTotal) successTotal.textContent = UI.money(data.total_amount);
        formArea.classList.add("hidden");
        successArea.classList.remove("hidden");
        UI.toast("Booking confirmed — SQLite triggers fired.", "success", 4200);

        await load({ silent: true });
      } catch (error) {
        UI.toast(error.message, "error", 6000);
        UI.setButtonLoading(confirmBtn, false);
        await load({ silent: true });
      }
    });
  }

  if (bookMoreBtn) {
    bookMoreBtn.addEventListener("click", () => {
      state.finished = false;
      state.selected.clear();
      successArea.classList.add("hidden");
      formArea.classList.remove("hidden");
      renderSeats();
      renderSummary();
      startPolling();
      load({ silent: true });
    });
  }

  load().then(startPolling);
})();
