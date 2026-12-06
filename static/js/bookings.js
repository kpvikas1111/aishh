/* Booking history: list, totals, and trigger-driven cancellation. */
(function () {
  "use strict";

  const list = document.getElementById("bookingsList");
  if (!list) return;

  const skeleton = document.getElementById("bookingsSkeleton");
  const empty = document.getElementById("bookingsEmpty");
  const statConfirmed = document.getElementById("statConfirmed");
  const statSpent = document.getElementById("statSpent");
  const statCancelled = document.getElementById("statCancelled");
  const refreshBtn = document.getElementById("refreshBookingsBtn");

  const state = { bookings: [], inFlight: false };

  function bookingMarkup(booking) {
    const confirmed = booking.status === "confirmed";
    const statusClass = confirmed ? "status-pill status-confirmed" : "status-pill status-cancelled";
    const seatChips = booking.seats.length
      ? booking.seats
          .map(
            (seat) =>
              '<span class="inline-flex items-center rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-semibold tabular-nums text-ink/70">' +
              UI.escapeHtml(seat) +
              "</span>"
          )
          .join("")
      : '<span class="text-[11.5px] text-ink/35">No seat rows</span>';

    const cancelButton = confirmed
      ? '<button type="button" data-cancel="' + booking.booking_id + '" class="btn-secondary btn-sm">Cancel booking</button>'
      : "";

    return (
      '<article class="rounded-[20px] border border-black/[0.07] bg-white/85 p-5 shadow-card transition ' +
      (confirmed ? "" : "opacity-80") +
      '">' +
      '<div class="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">' +
      '<div class="min-w-0">' +
      '<div class="flex flex-wrap items-center gap-2">' +
      '<span class="' + statusClass + '">' + UI.escapeHtml(booking.status) + "</span>" +
      '<span class="chip">Booking #' + booking.booking_id + "</span>" +
      '<span class="chip">' + UI.escapeHtml(booking.category) + "</span>" +
      "</div>" +
      '<h2 class="mt-3 font-display text-[19px] font-semibold leading-snug tracking-tight">' +
      '<a href="/events/' + booking.event_id + '" class="transition hover:text-accent">' + UI.escapeHtml(booking.title) + "</a></h2>" +
      '<p class="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink/50">' +
      '<span class="inline-flex items-center gap-1.5">' +
      '<svg viewBox="0 0 24 24" class="h-3.5 w-3.5 text-ink/30" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2" stroke-linecap="round"/></svg>' +
      UI.escapeHtml(UI.fmtEventDate(booking.event_date)) + "</span>" +
      '<span class="inline-flex items-center gap-1.5">' +
      '<svg viewBox="0 0 24 24" class="h-3.5 w-3.5 text-ink/30" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 21s7-5.2 7-11a7 7 0 1 0-14 0c0 5.8 7 11 7 11Z" stroke-linejoin="round"/><circle cx="12" cy="10" r="2.4"/></svg>' +
      UI.escapeHtml(booking.venue_name) + " · " + UI.escapeHtml(booking.venue_location) + "</span>" +
      "</p></div>" +
      '<div class="flex-none sm:text-right">' +
      '<p class="text-[9.5px] font-bold uppercase tracking-[0.14em] text-ink/35">' + (confirmed ? "Paid" : "Amount") + "</p>" +
      '<p class="font-display text-[20px] font-semibold tabular-nums">' + UI.money(booking.total_amount) + "</p></div>" +
      "</div>" +
      '<div class="mt-4 flex flex-wrap items-center gap-1.5">' + seatChips + "</div>" +
      '<div class="mt-4 flex flex-col justify-between gap-3 border-t border-black/[0.05] pt-3.5 sm:flex-row sm:items-center">' +
      '<p class="text-[10.5px] text-ink/40">Booked ' + UI.escapeHtml(UI.fmtTimestamp(booking.booking_time)) + "</p>" +
      cancelButton +
      "</div></article>"
    );
  }

  function render() {
    const summary = state.summary || { confirmed: 0, cancelled: 0, total_spent: 0 };
    if (statConfirmed) statConfirmed.textContent = String(summary.confirmed);
    if (statSpent) statSpent.textContent = UI.money(summary.total_spent);
    if (statCancelled) statCancelled.textContent = String(summary.cancelled);

    if (!state.bookings.length) {
      list.classList.add("hidden");
      list.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }

    empty.classList.add("hidden");
    list.classList.remove("hidden");
    list.innerHTML = state.bookings.map(bookingMarkup).join("");
  }

  async function load() {
    if (state.inFlight) return;
    state.inFlight = true;
    if (refreshBtn) UI.flashButton(refreshBtn);
    try {
      const data = await API.get("/api/bookings/my");
      state.bookings = data.bookings || [];
      state.summary = data.summary || null;
      render();
    } catch (error) {
      UI.toast(error.message, "error");
    } finally {
      state.inFlight = false;
      skeleton.classList.add("hidden");
    }
  }

  list.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-cancel]");
    if (!button) return;
    const bookingId = Number(button.dataset.cancel);
    const booking = state.bookings.find((item) => item.booking_id === bookingId);

    const confirmed = await UI.confirm({
      title: "Cancel this booking?",
      message:
        "The seats for " +
        (booking ? '"' + booking.title + '"' : "this event") +
        " will be released by a SQLite trigger and become available again.",
      confirmText: "Cancel booking",
      cancelText: "Keep it",
      danger: true,
    });
    if (!confirmed) return;

    button.disabled = true;
    button.textContent = "Cancelling…";
    try {
      const data = await API.post("/api/bookings/" + bookingId + "/cancel", {});
      UI.toast(
        "Booking cancelled — seats " + data.seats.join(", ") + " were released by the trigger.",
        "success",
        4800
      );
      await load();
    } catch (error) {
      UI.toast(error.message, "error");
      button.disabled = false;
      button.textContent = "Cancel booking";
    }
  });

  if (refreshBtn) refreshBtn.addEventListener("click", load);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) load();
  });

  load();
})();
