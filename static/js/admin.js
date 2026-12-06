/* Admin console: create / edit / delete events (FK-protected). */
(function () {
  "use strict";

  const form = document.getElementById("eventForm");
  if (!form) return;

  const formTitle = document.getElementById("formTitle");
  const formEyebrow = document.getElementById("formEyebrow");
  const submitBtn = document.getElementById("submitEventBtn");
  const cancelEditBtn = document.getElementById("cancelEditBtn");
  const alertBox = document.getElementById("adminAlert");
  const venueSelect = document.getElementById("fieldVenue");

  const fieldTitle = document.getElementById("fieldTitle");
  const fieldCategory = document.getElementById("fieldCategory");
  const fieldDate = document.getElementById("fieldDate");
  const fieldPrice = document.getElementById("fieldPrice");
  const fieldRows = document.getElementById("fieldRows");
  const fieldSeats = document.getElementById("fieldSeats");
  const layoutHint = document.getElementById("layoutHint");
  const seatLayoutFields = document.getElementById("seatLayoutFields");
  const editLayoutNote = document.getElementById("editLayoutNote");
  const statusWrapper = document.getElementById("statusWrapper");
  const fieldStatus = document.getElementById("fieldStatus");

  const rowsBody = document.getElementById("adminEventRows");
  const tableCount = document.getElementById("adminTableCount");
  const empty = document.getElementById("adminEmpty");
  const refreshBtn = document.getElementById("refreshAdminBtn");

  const statEvents = document.getElementById("adminStatEvents");
  const statSeats = document.getElementById("adminStatSeats");
  const statOccupancy = document.getElementById("adminStatOccupancy");
  const statRevenue = document.getElementById("adminStatRevenue");

  const state = {
    events: [],
    venues: [],
    editingId: null,
    inFlight: false,
  };

  function showAlert(message, type) {
    const isError = type !== "success";
    alertBox.className =
      "mt-4 flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] " +
      (isError
        ? "border-rose-200 bg-rose-50 text-rose-700"
        : "border-emerald-200 bg-emerald-50 text-emerald-700");
    alertBox.innerHTML =
      '<svg viewBox="0 0 24 24" class="mt-0.5 h-4 w-4 flex-none" fill="none" stroke="currentColor" stroke-width="2">' +
      (isError
        ? '<circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3v.5" stroke-linecap="round"/>'
        : '<path d="m5 13 4 4L19 7" stroke-linecap="round" stroke-linejoin="round"/>') +
      "</svg>";
    const span = document.createElement("span");
    span.textContent = message;
    alertBox.appendChild(span);
    alertBox.classList.remove("hidden");
    alertBox.classList.add("flex");
  }

  function hideAlert() {
    alertBox.classList.add("hidden");
    alertBox.classList.remove("flex");
    alertBox.innerHTML = "";
  }

  function derivedStatus(event) {
    if (event.status === "Available" && Number(event.available_seats) === 0) return "Sold Out";
    return event.status;
  }

  function statusPill(status) {
    if (status === "Available") return "status-pill status-available";
    if (status === "Sold Out") return "status-pill status-sold";
    return "status-pill status-cancelled";
  }

  function renderVenues() {
    const current = venueSelect.value;
    venueSelect.innerHTML =
      '<option value="">Select a venue</option>' +
      state.venues
        .map(
          (venue) =>
            '<option value="' + venue.venue_id + '" data-capacity="' + venue.total_capacity + '">' +
            UI.escapeHtml(venue.name) + " — " + UI.escapeHtml(venue.location) +
            " (" + venue.total_capacity + ")" +
            "</option>"
        )
        .join("");
    if (current && state.venues.some((venue) => String(venue.venue_id) === current)) {
      venueSelect.value = current;
    } else if (state.venues.length) {
      venueSelect.value = String(state.venues[0].venue_id);
    }
  }

  function selectedVenue() {
    return state.venues.find((venue) => String(venue.venue_id) === venueSelect.value) || null;
  }

  function updateLayoutHint() {
    const venue = selectedVenue();
    const capacity = venue ? venue.total_capacity : null;
    let seats;

    if (state.editingId) {
      const event = state.events.find((item) => item.event_id === state.editingId);
      seats = event ? Number(event.total_seats) : 0;
    } else {
      seats = (Number(fieldRows.value) || 0) * (Number(fieldSeats.value) || 0);
    }

    const over = capacity !== null && seats > capacity;
    layoutHint.textContent =
      seats + " seats" + (capacity !== null ? " · venue capacity " + capacity : "");
    layoutHint.className =
      "-mt-1 text-[10.5px] " + (over ? "font-semibold text-rose-600" : "text-ink/40");
  }

  function renderStats(stats) {
    if (!stats) return;
    if (statEvents) statEvents.textContent = String(stats.events);
    if (statSeats) statSeats.textContent = stats.seats_booked + " / " + stats.seats_total;
    if (statOccupancy) statOccupancy.textContent = stats.occupancy + "%";
    if (statRevenue) statRevenue.textContent = UI.money(stats.revenue);
  }

  function renderTable() {
    if (tableCount) {
      tableCount.textContent =
        state.events.length + (state.events.length === 1 ? " event record" : " event records");
    }
    if (!state.events.length) {
      rowsBody.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    rowsBody.innerHTML = state.events
      .map((event) => {
        const status = derivedStatus(event);
        const available = Number(event.available_seats) || 0;
        const total = Number(event.total_seats) || 0;
        return (
          '<tr class="transition hover:bg-black/[0.015]">' +
          '<td class="px-5 py-3.5 sm:px-6">' +
          '<p class="font-semibold text-ink/85">' + UI.escapeHtml(event.title) + "</p>" +
          '<p class="mt-0.5 text-[11px] text-ink/40">' + UI.escapeHtml(event.category) + " · " + UI.escapeHtml(event.venue_name) + " · " + UI.escapeHtml(event.venue_location) + "</p>" +
          "</td>" +
          '<td class="whitespace-nowrap px-3 py-3.5 text-[11.5px] text-ink/55">' + UI.escapeHtml(UI.fmtEventDate(event.event_date)) + "</td>" +
          '<td class="whitespace-nowrap px-3 py-3.5 font-medium tabular-nums">' + UI.money(event.ticket_price) + "</td>" +
          '<td class="px-3 py-3.5 tabular-nums"><span class="font-semibold">' + available + "</span><span class='text-ink/35'> / " + total + "</span>" +
          '<p class="text-[10px] text-ink/40">' + (total - available) + " taken</p></td>" +
          '<td class="px-3 py-3.5"><span class="' + statusPill(status) + '">' + UI.escapeHtml(status) + "</span></td>" +
          '<td class="px-5 py-3.5 text-right sm:px-6">' +
          '<div class="inline-flex items-center gap-0.5">' +
          '<a href="/events/' + event.event_id + '" class="btn-ghost btn-sm">View</a>' +
          '<button type="button" data-edit="' + event.event_id + '" class="btn-ghost btn-sm">Edit</button>' +
          '<button type="button" data-delete="' + event.event_id + '" class="btn-ghost btn-sm text-rose-600 hover:bg-rose-50 hover:text-rose-700">Delete</button>' +
          "</div></td></tr>"
        );
      })
      .join("");
  }

  async function loadData() {
    if (state.inFlight) return;
    state.inFlight = true;
    if (refreshBtn) UI.flashButton(refreshBtn);
    try {
      const results = await Promise.all([
        API.get("/api/events"),
        API.get("/api/venues"),
        API.get("/api/audit-logs?limit=1"),
      ]);
      state.events = results[0].events || [];
      state.venues = results[1].venues || [];
      renderVenues();
      renderTable();
      renderStats(results[2].stats);
      updateLayoutHint();
    } catch (error) {
      UI.toast(error.message, "error");
    } finally {
      state.inFlight = false;
    }
  }

  function resetForm() {
    state.editingId = null;
    form.reset();
    fieldRows.value = "5";
    fieldSeats.value = "6";
    fieldRows.disabled = false;
    fieldSeats.disabled = false;
    seatLayoutFields.classList.remove("hidden", "opacity-60");
    editLayoutNote.classList.add("hidden");
    statusWrapper.classList.add("hidden");
    fieldStatus.value = "";
    formTitle.textContent = "Add an event";
    formEyebrow.textContent = "New event";
    submitBtn.textContent = "Create event";
    cancelEditBtn.classList.add("hidden");
    hideAlert();
    if (state.venues.length) venueSelect.value = String(state.venues[0].venue_id);
    updateLayoutHint();
  }

  function startEdit(eventId) {
    const event = state.events.find((item) => item.event_id === eventId);
    if (!event) {
      UI.toast("That event is no longer in the database. Refresh first.", "warning");
      return;
    }

    state.editingId = eventId;
    fieldTitle.value = event.title;
    fieldCategory.value = event.category;
    fieldDate.value = String(event.event_date).replace(" ", "T");
    fieldPrice.value = String(event.ticket_price);
    seatLayoutFields.classList.add("hidden");
    editLayoutNote.classList.remove("hidden");
    statusWrapper.classList.remove("hidden");
    fieldStatus.value = "";
    venueSelect.value = String(event.venue_id);

    formTitle.textContent = "Edit event #" + eventId;
    formEyebrow.textContent = "Update record";
    submitBtn.textContent = "Save changes";
    cancelEditBtn.classList.remove("hidden");
    hideAlert();
    updateLayoutHint();
    form.scrollIntoView({ behavior: "smooth", block: "start" });
    fieldTitle.focus({ preventScroll: true });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    hideAlert();

    const title = fieldTitle.value.trim();
    const category = fieldCategory.value;
    const venueId = Number(venueSelect.value);
    const eventDate = fieldDate.value;
    const price = Number(fieldPrice.value);
    const rows = Number(fieldRows.value);
    const seatsPerRow = Number(fieldSeats.value);

    if (!title) return showAlert("Give the event a title.");
    if (!venueId) return showAlert("Pick a venue.");
    if (!eventDate) return showAlert("Pick a date and time.");
    if (!Number.isFinite(price) || price < 0) return showAlert("Ticket price must be zero or more.");

    const venue = selectedVenue();
    if (!state.editingId) {
      if (!Number.isInteger(rows) || rows < 1 || rows > 26) return showAlert("Rows must be between 1 and 26.");
      if (!Number.isInteger(seatsPerRow) || seatsPerRow < 1 || seatsPerRow > 60) {
        return showAlert("Seats per row must be between 1 and 60.");
      }
      if (venue && rows * seatsPerRow > venue.total_capacity) {
        return showAlert(
          "That layout creates " + rows * seatsPerRow + " seats, more than the venue's " +
            venue.total_capacity + " capacity."
        );
      }
    } else if (venue && state.editingId) {
      const edited = state.events.find((item) => item.event_id === state.editingId);
      if (edited && Number(edited.total_seats) > venue.total_capacity) {
        return showAlert("That venue is smaller than this event's existing seat count.");
      }
    }

    const payload = {
      title: title,
      category: category,
      venue_id: venueId,
      event_date: eventDate,
      ticket_price: price,
    };
    if (!state.editingId) {
      payload.rows = rows;
      payload.seats_per_row = seatsPerRow;
    } else if (fieldStatus.value) {
      payload.status = fieldStatus.value;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = state.editingId ? "Saving…" : "Creating…";

    try {
      if (state.editingId) {
        const data = await API.put("/api/events/" + state.editingId, payload);
        UI.toast(data.message || "Event updated.", "success");
      } else {
        const data = await API.post("/api/events", payload);
        UI.toast(data.message || "Event created.", "success");
      }
      await loadData();
      resetForm();
    } catch (error) {
      showAlert(error.message);
      UI.toast(error.message, "error", 5200);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = state.editingId ? "Save changes" : "Create event";
    }
  });

  rowsBody.addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-edit]");
    if (editButton) {
      startEdit(Number(editButton.dataset.edit));
      return;
    }

    const deleteButton = event.target.closest("[data-delete]");
    if (!deleteButton) return;
    const eventId = Number(deleteButton.dataset.delete);
    const target = state.events.find((item) => item.event_id === eventId);
    if (!target) return;

    const confirmed = await UI.confirm({
      title: "Delete this event?",
      message:
        '"' + target.title + '" will be removed from SQLite. If any booking references it, ' +
        "the foreign key will block the delete — which is exactly what we want to demonstrate.",
      confirmText: "Delete event",
      cancelText: "Keep it",
      danger: true,
    });
    if (!confirmed) return;

    deleteButton.disabled = true;
    deleteButton.textContent = "Deleting…";
    try {
      const data = await API.del("/api/events/" + eventId);
      UI.toast(data.message || "Event deleted.", "success");
      if (state.editingId === eventId) resetForm();
      await loadData();
    } catch (error) {
      showAlert(error.message);
      UI.toast("Delete blocked by the database.", "error", 5200);
      deleteButton.disabled = false;
      deleteButton.textContent = "Delete";
    }
  });

  cancelEditBtn.addEventListener("click", resetForm);
  if (refreshBtn) refreshBtn.addEventListener("click", loadData);
  [fieldRows, fieldSeats, venueSelect].forEach((input) => {
    input.addEventListener("input", updateLayoutHint);
    input.addEventListener("change", updateLayoutHint);
  });

  loadData();
})();
