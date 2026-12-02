const authSection = document.querySelector("#auth-section");
const memberApp = document.querySelector("#member-app");
const authForm = document.querySelector("#auth-form");
const authToggle = document.querySelector("#auth-toggle");
const authSubmit = document.querySelector("#auth-submit");
const authHeading = document.querySelector("#auth-heading");
const authSwitchCopy = document.querySelector("#auth-switch-copy");
const eventRoot = document.querySelector("#events");
const reservationRoot = document.querySelector("#reservations");
const eventDialog = document.querySelector("#event-dialog");
const dialogContent = document.querySelector("#dialog-content");
const notice = document.querySelector("#notice");
const searchInput = document.querySelector("#event-search");
const nav = document.querySelector("#main-nav");
const menuToggle = document.querySelector("#menu-toggle");
const idempotencyKeys = new Map();

const categoryDetails = {
  movies: {
    label: "Movies",
    icon: "▣",
    image: "/images/events/demo-movie-te.jpg",
  },
  cricket: {
    label: "Cricket",
    icon: "◉",
    image: "/images/events/demo-cricket-international.jpg",
  },
  entertainment: {
    label: "Entertainment",
    icon: "♫",
    image: "/images/events/demo-ent-live-music.jpg",
  },
  "other-events": {
    label: "Other Events",
    icon: "✦",
    image: "/images/events/demo-other-tech.jpg",
  },
  music: {
    label: "Music",
    icon: "♫",
    image: "/images/events/demo-ent-live-music.jpg",
  },
  sports: {
    label: "Sports",
    icon: "◉",
    image: "/images/events/demo-sport-football.jpg",
  },
  workshops: {
    label: "Workshops",
    icon: "✳",
    image: "/images/events/demo-other-workshop.jpg",
  },
  culture: {
    label: "Culture",
    icon: "✦",
    image: "/images/events/demo-other-culture.jpg",
  },
  shows: {
    label: "Shows",
    icon: "✧",
    image: "/images/events/demo-ent-comedy.jpg",
  },
  experiences: {
    label: "Experiences",
    icon: "✦",
    image: "/images/events/demo-other-college.jpg",
  },
};

let user = null;
let signupMode = false;
let activeCategory = "all";
let activeBookingFilter = "all";
let events = [];
let categories = [];
let refreshRequestId = 0;
let selectedCity = "all";
let selectedDate = "";
let noticeTimer;
let currentSeatMap = null;
let selectedSeatNumbers = new Set();
let seatDataByLabel = new Map();
let seatPage = 0;
let seatMapRequestId = 0;
let dialogHoldId = null;
let dialogConfirmedBooking = null;
let expiryRefreshInFlight = false;
let lastExpiryRefreshAt = 0;
let dismissedExpiredHoldIds = new Set();
let serverTimeAtSync = Date.now();
let monotonicTimeAtSync = performance.now();

document.querySelector("#year").textContent = new Date().getFullYear();

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function categoryForEvent(name) {
  const title = String(name || "").toLowerCase();
  if (/concert|music|dj|gig|band|live/.test(title)) return "music";
  if (/cricket|football|sport|match|stadium|run\b|race/.test(title)) return "sports";
  if (/workshop|class|learn|tech|design|conference|meetup|seminar/.test(title)) return "workshops";
  if (/college|campus|cultural|culture|festival|fest/.test(title)) return "culture";
  if (/show|theatre|theater|comedy|film|performance|play\b/.test(title)) return "shows";
  return "experiences";
}

function notify(message, type = "info") {
  notice.textContent = message;
  notice.className = `toast visible ${type}`;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.classList.remove("visible"), 3800);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Something went wrong. Please try again.");
  return result;
}

function renderSession() {
  const signedIn = Boolean(user);
  authSection.hidden = signedIn;
  memberApp.hidden = !signedIn;
  document.querySelector("#admin-dashboard").hidden = !signedIn || !user.isAdmin;
  document.querySelector("#admin-nav-link").hidden = !signedIn || !user.isAdmin;
  document.querySelector("#account-actions").innerHTML = signedIn
    ? `<div class="profile-summary"><span class="profile-avatar">${escapeHtml(user.email.slice(0, 1).toUpperCase())}</span><span class="profile-email">${escapeHtml(user.email)}</span></div><button class="profile-button logout-button" id="logout" type="button">Log out <span aria-hidden="true">↗</span></button>`
    : '<a class="login-link" href="#auth-section">Log in</a><a class="profile-button" href="#auth-section">Get started <span aria-hidden="true">↗</span></a>';

  document.querySelector("#logout")?.addEventListener("click", async () => {
    const button = document.querySelector("#logout");
    button.disabled = true;
    try {
      await api("/api/auth/logout", { method: "POST" });
      user = null;
      renderSession();
      notify("You’re signed out.");
    } catch (error) {
      button.disabled = false;
      notify(error.message, "error");
    }
  });

  if (signedIn) refresh();
}

function setSignupMode(enabled) {
  signupMode = enabled;
  authHeading.textContent = enabled ? "Create your account" : "Welcome back";
  authSubmit.innerHTML = enabled ? 'Create account <span aria-hidden="true">→</span>' : 'Sign in <span aria-hidden="true">→</span>';
  authSwitchCopy.textContent = enabled ? "Already have an account?" : "New to SeatBook?";
  authToggle.textContent = enabled ? "Sign in" : "Create an account";
  document.querySelector("#auth-password").autocomplete = enabled ? "new-password" : "current-password";
}

authToggle.addEventListener("click", () => setSignupMode(!signupMode));

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(authForm));
  authSubmit.disabled = true;
  authSubmit.classList.add("is-loading");
  authSubmit.innerHTML = '<span class="spinner spinner-dark"></span> One moment…';
  try {
    const result = await api(`/api/auth/${signupMode ? "signup" : "login"}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    user = result.user;
    authForm.reset();
    renderSession();
    notify(signupMode ? "Your SeatBook account is ready." : "Welcome back.");
  } catch (error) {
    notify(error.message, "error");
  } finally {
    authSubmit.disabled = false;
    authSubmit.classList.remove("is-loading");
    authSubmit.innerHTML = signupMode ? 'Create account <span aria-hidden="true">→</span>' : 'Sign in <span aria-hidden="true">→</span>';
  }
});

document.querySelector("#event-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const data = Object.fromEntries(new FormData(form));
  data.capacity = Number(data.capacity);
  button.disabled = true;
  button.innerHTML = '<span class="spinner spinner-dark"></span> Creating…';
  try {
    await api("/api/events", { method: "POST", body: JSON.stringify(data) });
    form.reset();
    notify("Your event is live.");
    await refresh();
    document.querySelector("#explore").scrollIntoView({ behavior: "smooth" });
  } catch (error) {
    notify(error.message, "error");
  } finally {
    button.disabled = false;
    button.innerHTML = '<span>Create event</span><span aria-hidden="true">＋</span>';
  }
});

document.querySelector("#search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!user) {
    document.querySelector("#auth-section").scrollIntoView({ behavior: "smooth", block: "center" });
    document.querySelector("#auth-email").focus({ preventScroll: true });
    notify("Sign in to explore live events.");
    return;
  }
  renderEvents();
  document.querySelector("#explore").scrollIntoView({ behavior: "smooth" });
});

document.querySelectorAll(".booking-filter").forEach((button) => {
  button.addEventListener("click", () => {
    activeBookingFilter = button.dataset.bookingFilter;
    document.querySelectorAll(".booking-filter").forEach((filter) => {
      filter.classList.toggle("selected", filter === button);
      filter.setAttribute("aria-pressed", String(filter === button));
    });
    renderReservations();
  });
});

eventRoot.addEventListener("click", (event) => {
  const retry = event.target.closest("[data-retry-events]");
  if (retry) {
    refresh({ showErrors: true });
    return;
  }
  const viewButton = event.target.closest("[data-view-event]");
  if (viewButton) openEvent(viewButton.dataset.viewEvent);
});

searchInput.addEventListener("input", () => renderEvents());

eventDialog.addEventListener("click", (event) => {
  if (event.target === eventDialog) eventDialog.close();
  const retryMap = event.target.closest("#retry-seat-map");
  if (retryMap) {
    loadSeatMap(eventDialog.dataset.eventId, { preserveSelection: true });
    return;
  }
  const pageButton = event.target.closest("[data-seat-page]");
  if (pageButton) {
    loadSeatMap(eventDialog.dataset.eventId, {
      page: Number(pageButton.dataset.seatPage),
      preserveSelection: true,
    });
    return;
  }
  const close = event.target.closest("#dialog-close");
  if (close) eventDialog.close();
  const closeConfirmed = event.target.closest("#close-confirmed-booking");
  if (closeConfirmed) eventDialog.close();
  const actionButton = event.target.closest("button[data-action]");
  if (actionButton) {
    handleReservationAction(actionButton);
    return;
  }
  const selectAgain = event.target.closest("[data-select-seats-again]");
  if (selectAgain) {
    if (dialogHoldId) dismissedExpiredHoldIds.add(String(dialogHoldId));
    dialogHoldId = null;
    dialogConfirmedBooking = null;
    selectedSeatNumbers = new Set();
    document.querySelector("#dialog-hold-panel").hidden = true;
    document.querySelector(".seat-selection").hidden = false;
    refreshDialogInventory();
    return;
  }
  const cancel = event.target.closest("#cancel-seat-selection");
  if (cancel) eventDialog.close();
  const quantityStep = event.target.closest("[data-quantity-step]");
  if (quantityStep) {
    const quantity = document.querySelector("#ga-ticket-quantity");
    if (quantity && !quantity.disabled) {
      quantity.value = String(Number(quantity.value) + Number(quantityStep.dataset.quantityStep));
      updateSeatSummary();
    }
    return;
  }
  const seat = event.target.closest("button[data-seat-label]");
  if (seat && seat.dataset.status === "available") {
    const label = seat.dataset.seatLabel;
    if (selectedSeatNumbers.has(label)) selectedSeatNumbers.delete(label);
    else selectedSeatNumbers.add(label);
    renderSeatMap();
  }
});

eventDialog.addEventListener("input", (event) => {
  if (event.target.matches("#ga-ticket-quantity")) updateSeatSummary();
});

eventDialog.addEventListener("submit", async (event) => {
  const form = event.target.closest("#seat-hold-form");
  if (!form) return;
  event.preventDefault();
  const eventId = eventDialog.dataset.eventId;
  const currentEvent = currentSeatMap?.event;
  const selected = getSelectedSeats();
  const generalAdmission = currentEvent?.seating_mode === "general";
  const quantityInput = document.querySelector("#ga-ticket-quantity");
  const quantity = generalAdmission ? Number(quantityInput?.value) : selected.length;
  if (!currentEvent || !Number.isSafeInteger(quantity) || quantity < 1) return;
  const button = document.querySelector("#hold-seat-button");
  button.disabled = true;
  button.innerHTML = '<span class="spinner spinner-dark"></span> Holding tickets…';
  try {
    const result = await api(`/api/events/${eventId}/holds`, {
      method: "POST",
      body: JSON.stringify(generalAdmission
        ? { seats: quantity }
        : { seats: selected.length, seatNumbers: selected.map((seat) => seat.label) }),
    });
    syncServerTime(result.hold.created_at);
    dialogHoldId = result.hold.id;
    dialogConfirmedBooking = null;
    reservations = [
      {
        kind: "hold",
        id: result.hold.id,
        event_id: result.hold.event_id,
        event_name: currentEvent.name,
        seats: result.hold.seats,
        status: result.hold.status,
        created_at: result.hold.created_at,
        expires_at: result.hold.expires_at,
        seat_numbers: result.hold.seat_numbers,
      },
      ...reservations.filter((item) => !(item.kind === "hold" && String(item.id) === String(result.hold.id))),
    ];
    syncDialogReservation();
    await refresh();
    await refreshDialogInventory();
    syncDialogReservation();
    notify(`${generalAdmission ? "Tickets" : "Seats"} ${result.hold.seat_numbers.join(", ")} are held for ${formatRemaining(result.hold.expires_at)}. Confirm before the timer ends.`);
  } catch (error) {
    notify(error.message, "error");
    await refresh();
    await refreshDialogInventory();
  } finally {
    button.innerHTML = `${generalAdmission ? "Hold tickets" : "Hold selected seats"} <span aria-hidden="true">→</span>`;
    updateSeatSummary();
  }
});

reservationRoot.addEventListener("click", async (event) => {
  const retry = event.target.closest("[data-retry-reservations]");
  if (retry) {
    refresh({ showErrors: true });
    return;
  }
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  await handleReservationAction(button);
});

async function handleReservationAction(button) {
  const { action, id, kind } = button.dataset;
  button.disabled = true;
  const originalLabel = button.textContent;
  button.textContent = action === "confirm" ? "Confirming…" : "Cancelling…";
  try {
    if (action === "confirm") {
      const result = await api(`/api/holds/${id}/confirm`, {
        method: "POST",
        headers: { "Idempotency-Key": getIdempotencyKey(id) },
      });
      if (String(dialogHoldId) === String(id)) dialogConfirmedBooking = result.booking;
      notify("Booking confirmed. Have a great time.");
    } else {
      await api(`/api/${kind === "hold" ? "holds" : "bookings"}/${id}`, { method: "DELETE" });
      if (String(dialogHoldId) === String(id)) dialogHoldId = null;
      notify(kind === "hold" ? "Your hold has been released." : "Booking cancelled.");
    }
    await refresh({ showErrors: true });
    if (eventDialog.open) await refreshDialogInventory({ preserveSelection: true });
  } catch (error) {
    notify(error.message, "error");
    button.disabled = false;
    button.textContent = originalLabel;
    await refresh();
    if (eventDialog.open) await refreshDialogInventory({ preserveSelection: true });
  }
}

document.querySelector("#menu-toggle").addEventListener("click", () => {
  const isOpen = menuToggle.getAttribute("aria-expanded") === "true";
  menuToggle.setAttribute("aria-expanded", String(!isOpen));
  menuToggle.setAttribute("aria-label", isOpen ? "Open navigation" : "Close navigation");
  nav.classList.toggle("open", !isOpen);
});

nav.querySelectorAll("a").forEach((link) => {
  link.addEventListener("click", () => {
    nav.classList.remove("open");
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "Open navigation");
  });
});

document.addEventListener("click", (event) => {
  const protectedLink = event.target.closest('a[href="#explore"], a[href="#my-bookings"]');
  if (!user && protectedLink) {
    event.preventDefault();
    authSection.scrollIntoView({ behavior: "smooth", block: "center" });
    notify("Sign in to browse events and manage bookings.");
  }
});

document.addEventListener("error", (event) => {
  if (!(event.target instanceof HTMLImageElement)) return;
  event.target.hidden = true;
  event.target.closest(".event-image-wrap, .hero")?.classList.add("image-fallback");
}, true);

function formatOptionalDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function eventDate(event) {
  return formatOptionalDate(event.starts_at || event.start_at || event.date);
}

function formatPrice(value, currency = "INR") {
  const amount = Number(value);
  if (!Number.isFinite(amount) || !/^[A-Z]{3}$/.test(currency || "")) return "";
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
}

function renderEvents() {
  window.seatBookUpdateCatalog?.({
    events,
    categories,
    query: searchInput.value.trim(),
    city: selectedCity,
    date: selectedDate,
  });
}

window.seatBookFilterEvents = ({ city = selectedCity, date = selectedDate } = {}) => {
  selectedCity = city || "all";
  selectedDate = date || "";
  refresh({ showErrors: true });
};

eventRoot.addEventListener("click", (event) => {
  const retry = event.target.closest("[data-retry-events]");
  if (retry) {
    refresh({ showErrors: true });
    return;
  }
  if (event.target.closest("[data-clear-search]")) {
    searchInput.value = "";
    renderEvents();
    return;
  }
});

document.querySelector("#admin-root").addEventListener("click", (event) => {
  if (event.target.closest("[data-retry-admin]")) window.seatBookRefreshAdmin?.();
});

function renderEventCard(event) {
  const category = event.parent_category_slug || categoryForEvent(event.name);
  const details = categoryDetails[category] || categoryDetails.experiences;
  const available = Math.max(0, Number(event.available));
  const capacity = Number(event.capacity);
  const fill = capacity > 0 ? Math.max(0, Math.min(100, available / capacity * 100)) : 0;
  const date = eventDate(event);
  const venue = event.venue || event.location || "";
  return `<article class="event-card">
    <div class="event-image-wrap">
      <img class="event-image" src="${escapeHtml(event.poster_url || event.image_url || details.image)}" alt="${escapeHtml(event.name)}" loading="lazy">
      <span class="event-category"><span aria-hidden="true">${details.icon}</span>${escapeHtml(details.label)}</span>
      ${date ? `<span class="event-date">${escapeHtml(date)}</span>` : ""}
      <span class="image-glow" aria-hidden="true"></span>
    </div>
    <div class="event-card-body">
      <div class="event-card-heading"><span class="card-kicker">${event.is_demo ? "DEMO LISTING" : "LIVE EXPERIENCE"}</span><span class="card-arrow" aria-hidden="true">↗</span></div>
      <h3>${escapeHtml(event.name)}</h3>
      <p class="event-host">Hosted by ${escapeHtml(event.organizer_email || "SeatBook organizer")}</p>
      ${venue ? `<p class="event-venue"><span aria-hidden="true">⌖</span>${escapeHtml(venue)}${event.city ? ` · ${escapeHtml(event.city)}` : ""}</p>` : ""}
      ${event.price_per_seat !== null && event.price_per_seat !== undefined ? `<p class="event-price">From ${escapeHtml(formatPrice(event.price_per_seat, event.currency))}</p>` : ""}
      <div class="seat-meter">
        <div class="seat-meter-label"><span>Seats available</span><strong>${available}<span> / ${capacity}</span></strong></div>
        <div class="seat-track" role="progressbar" aria-label="Available seats" aria-valuemin="0" aria-valuemax="${capacity}" aria-valuenow="${available}"><span style="width:${fill}%"></span></div>
      </div>
      <button class="event-book-button" type="button" data-view-event="${escapeHtml(event.id)}" ${available < 1 ? "disabled" : ""}>
        <span>${available < 1 ? "Fully booked" : "View event"}</span><span class="button-arrow" aria-hidden="true">→</span>
      </button>
    </div>
  </article>`;
}

function openEvent(eventId) {
  const event = events.find((item) => String(item.id) === String(eventId));
  if (!event) return;
  const category = event.parent_category_slug || categoryForEvent(event.name);
  const details = categoryDetails[category] || categoryDetails.experiences;
  const categoryLabel = event.category_name || event.parent_category_name || details.label;
  const available = Math.max(0, Number(event.available));
  const date = eventDate(event);
  const venue = event.venue || event.location || "";
  const poster = event.poster_url || event.image_url || details.image;
  const eventHolds = reservations.filter((item) =>
    item.kind === "hold" && String(item.event_id) === String(eventId)
  );
  dialogHoldId = (eventHolds.find((item) => item.status === "active") ||
    eventHolds.find((item) =>
      item.status === "expired" && !dismissedExpiredHoldIds.has(String(item.id))
    ))?.id || null;
  dialogConfirmedBooking = null;
  eventDialog.dataset.eventId = event.id;
  selectedSeatNumbers = new Set();
  seatDataByLabel = new Map();
  seatPage = 0;
  currentSeatMap = null;
  dialogContent.innerHTML = `<div class="event-detail">
    <div class="detail-image event-image-wrap">
      <img class="event-image" src="${escapeHtml(poster)}" alt="${escapeHtml(event.name)}">
      <span class="event-category"><span aria-hidden="true">${details.icon}</span>${escapeHtml(categoryLabel)}</span>
      ${event.is_demo ? '<span class="demo-event-label">DEMO LISTING · SAMPLE DATA</span>' : ""}
      <span class="detail-image-shade"></span>
    </div>
    <div class="detail-content">
      <p class="eyebrow">YOUR NEXT EXPERIENCE</p>
      <h2 id="dialog-title">${escapeHtml(event.name)}</h2>
      <p class="detail-host">Hosted by ${escapeHtml(event.organizer_email || "SeatBook organizer")}</p>
      ${event.description ? `<p class="detail-description">${escapeHtml(event.description)}</p>` : ""}
      <div class="detail-facts">
        ${date ? `<span><b aria-hidden="true">◷</b>${escapeHtml(date)}</span>` : ""}
        ${venue || event.city ? `<span><b aria-hidden="true">⌖</b>${escapeHtml([venue, event.city].filter(Boolean).join(" · "))}</span>` : ""}
        ${event.category_name ? `<span><b aria-hidden="true">${details.icon}</b>${escapeHtml(event.parent_category_name)} · ${escapeHtml(event.category_name)}</span>` : ""}
        ${event.price_per_seat !== null && event.price_per_seat !== undefined ? `<span><b aria-hidden="true">₹</b>From ${escapeHtml(formatPrice(event.price_per_seat, event.currency))}</span>` : ""}
        <span><b aria-hidden="true">◉</b><span id="detail-available-seats">${available} of ${Number(event.capacity)} seats available</span></span>
      </div>
      <div class="detail-divider"></div>
      <div id="dialog-hold-panel" class="dialog-hold-panel" hidden></div>
      ${renderBookingInterface(event, available)}
    </div>
  </div>`;
  if (!eventDialog.open) eventDialog.showModal();
  syncDialogReservation();
  if (event.seating_mode === "general") {
    currentSeatMap = { event };
    updateSeatSummary();
  } else {
    loadSeatMap(event.id);
  }
}

function timerColor(seconds) {
  if (seconds > 120) return "timer-green";
  if (seconds >= 60) return "timer-yellow";
  return "timer-red";
}

function renderCountdown(item) {
  const createdAt = new Date(item.created_at).getTime();
  const expiresAt = new Date(item.expires_at).getTime();
  const duration = Math.max(1, Math.ceil((expiresAt - createdAt) / 1000));
  const seconds = Math.max(0, Math.ceil((expiresAt - currentServerTime()) / 1000));
  const circumference = 283;
  const offset = circumference * (1 - Math.min(1, seconds / duration));
  return `<div class="hold-countdown ${timerColor(seconds)}" data-hold-expiry="${escapeHtml(item.expires_at)}" data-hold-duration="${duration}">
    <svg class="countdown-ring" viewBox="0 0 100 100" aria-hidden="true">
      <circle class="countdown-ring-track" cx="50" cy="50" r="45"></circle>
      <circle class="countdown-ring-progress" data-countdown-ring cx="50" cy="50" r="45" style="stroke-dasharray:${circumference};stroke-dashoffset:${offset}"></circle>
    </svg>
    <div class="countdown-time"><strong data-countdown-label>${formatRemaining(item.expires_at)}</strong><span>MIN : SEC</span></div>
  </div>`;
}

function syncDialogReservation() {
  if (!eventDialog.open) return;
  const panel = document.querySelector("#dialog-hold-panel");
  const seatSelection = document.querySelector(".seat-selection");
  if (!panel || !seatSelection) return;

  if (dialogConfirmedBooking) {
    const seats = Array.isArray(dialogConfirmedBooking.seat_numbers) ? dialogConfirmedBooking.seat_numbers : [];
    panel.innerHTML = `<section class="dialog-hold-confirmed">
      <p class="eyebrow">BOOKING CONFIRMED</p>
      <h3>Your seats are yours.</h3>
      <p>${seats.length ? `Confirmed seats: ${seats.map(escapeHtml).join(", ")}.` : "Your booking is confirmed."}</p>
      <button class="button button-accent" type="button" id="close-confirmed-booking">Done <span aria-hidden="true">✓</span></button>
    </section>`;
    panel.hidden = false;
    seatSelection.hidden = true;
    return;
  }

  if (!dialogHoldId) {
    panel.hidden = true;
    seatSelection.hidden = false;
    return;
  }
  const hold = reservations.find((item) =>
    item.kind === "hold" && String(item.id) === String(dialogHoldId)
  );
  if (!hold) return;
  if (hold.status === "active" && new Date(hold.expires_at).getTime() > currentServerTime()) {
    const seatNumbers = Array.isArray(hold.seat_numbers) ? hold.seat_numbers : [];
    panel.innerHTML = `<section class="dialog-hold-active">
      <p class="eyebrow">YOUR SEATS ARE TEMPORARILY RESERVED!</p>
      <div class="dialog-hold-summary">
        <div>${renderCountdown(hold)}<span class="countdown-caption">Time remaining to confirm</span></div>
        <div class="dialog-hold-facts">
          <strong>${escapeHtml(hold.event_name)}</strong>
          <span>${hold.seats} seat${Number(hold.seats) === 1 ? "" : "s"}</span>
          <span class="reservation-seats">${seatNumbers.map(escapeHtml).join(", ")}</span>
        </div>
      </div>
      <div class="dialog-hold-actions">
        <button class="button button-accent" type="button" data-action="confirm" data-kind="hold" data-id="${escapeHtml(hold.id)}">CONFIRM BOOKING <span aria-hidden="true">→</span></button>
        <button class="quiet-button" type="button" data-action="cancel" data-kind="hold" data-id="${escapeHtml(hold.id)}">Release hold</button>
      </div>
    </section>`;
    panel.hidden = false;
    seatSelection.hidden = true;
    return;
  }
  if (hold.status === "expired" || (hold.status === "active" && new Date(hold.expires_at).getTime() <= currentServerTime())) {
    panel.innerHTML = `<section class="dialog-hold-expired">
      <p class="eyebrow">HOLD EXPIRED</p>
      <p>Your seat reservation time has expired. Please select your seats again.</p>
      <button class="button button-accent" type="button" data-select-seats-again>Select Seats Again <span aria-hidden="true">→</span></button>
    </section>`;
    panel.hidden = false;
    seatSelection.hidden = false;
    selectedSeatNumbers = new Set();
    return;
  }
  dialogHoldId = null;
  panel.hidden = true;
  seatSelection.hidden = false;
}

function renderPriceSummary(event) {
  const rawPrice = event.price_per_seat ?? event.price;
  if (rawPrice === undefined || rawPrice === null || rawPrice === "") return "";
  const price = Number(rawPrice);
  if (!Number.isFinite(price) || price < 0) return "";
  const currency = /^[A-Z]{3}$/.test(event.currency || "") ? event.currency : "INR";
  return `<div class="summary-total-row summary-price-row"><span>Total price</span><strong id="summary-total-price">${new Intl.NumberFormat(undefined, { style: "currency", currency }).format(0)}</strong></div>`;
}

function renderBookingInterface(event, available) {
  if (event.seating_mode === "general") {
    return `<section class="seat-selection general-admission" aria-labelledby="seat-selection-heading">
      <div class="seat-selection-heading">
        <div><p class="eyebrow">GENERAL ADMISSION</p><h3 id="seat-selection-heading">CHOOSE TICKETS</h3></div>
        <span class="seat-map-availability"><span class="live-dot"></span><span id="seat-map-available">${available} available</span></span>
      </div>
      <p class="general-admission-copy">Choose your quantity. Tickets are reserved only after the server checks live inventory.</p>
      <div class="booking-summary">
        <div class="summary-top"><div><span class="summary-kicker">BOOKING SUMMARY</span><strong class="summary-event-name">${escapeHtml(event.name)}</strong></div><span class="summary-seat-count" id="summary-seat-count">1 ticket</span></div>
        <div class="ga-quantity-control" role="group" aria-label="Ticket quantity">
          <button type="button" class="quantity-step" data-quantity-step="-1" aria-label="Remove one ticket">−</button>
          <input id="ga-ticket-quantity" type="number" min="1" max="${available}" value="${available ? 1 : 0}" aria-label="Ticket quantity" ${available ? "" : "disabled"}>
          <button type="button" class="quantity-step" data-quantity-step="1" aria-label="Add one ticket" ${available ? "" : "disabled"}>＋</button>
        </div>
        <div class="summary-total-row"><span>Tickets selected</span><strong id="summary-selected-count">${available ? "1" : "0"}</strong></div>
        ${renderPriceSummary(event)}
        <form id="seat-hold-form">
          <div class="summary-actions">
            <button class="button button-accent" id="hold-seat-button" type="submit" ${available ? "" : "disabled"}>Hold tickets <span aria-hidden="true">→</span></button>
            <button class="button button-quiet" id="cancel-seat-selection" type="button">Cancel</button>
          </div>
        </form>
        <p class="hold-footnote"><span aria-hidden="true">✓</span> Your server-timed hold expires in five minutes.</p>
      </div>
    </section>`;
  }
  return `<section class="seat-selection" aria-labelledby="seat-selection-heading">
    <div class="seat-selection-heading">
      <div><p class="eyebrow">YOUR VIEW, YOUR CHOICE</p><h3 id="seat-selection-heading">SELECT YOUR SEATS</h3></div>
      <span class="seat-map-availability"><span class="live-dot"></span><span id="seat-map-available">${available} available</span></span>
    </div>
    <div class="stage-label"><span>STAGE</span></div>
    <div id="seat-map" class="seat-map" aria-live="polite"><div class="seat-map-message"><span class="spinner"></span>Loading the live seat map…</div></div>
    <div class="seat-legend" aria-label="Seat status legend">
      <span><i class="seat-swatch available"></i>Available</span>
      <span><i class="seat-swatch selected"></i>Selected</span>
      <span><i class="seat-swatch booked"></i>Booked</span>
      <span><i class="seat-swatch held"></i>On hold</span>
      <span><i class="seat-swatch unavailable"></i>Unavailable</span>
    </div>
    <div class="booking-summary">
      <div class="summary-top"><div><span class="summary-kicker">BOOKING SUMMARY</span><strong class="summary-event-name">${escapeHtml(event.name)}</strong></div><span class="summary-seat-count" id="summary-seat-count">0 seats</span></div>
      <div id="selected-seat-numbers" class="selected-seat-numbers"><span class="summary-empty">Choose available seats to get started.</span></div>
      <div class="summary-total-row"><span>Selected seats</span><strong id="summary-selected-count">0</strong></div>
      ${renderPriceSummary(event)}
      <form id="seat-hold-form">
        <div class="summary-actions">
          <button class="button button-accent" id="hold-seat-button" type="submit" disabled>Hold selected seats <span aria-hidden="true">→</span></button>
          <button class="button button-quiet" id="cancel-seat-selection" type="button">Cancel</button>
        </div>
      </form>
      <p class="hold-footnote"><span aria-hidden="true">✓</span> Holds have a visible countdown. Confirm yours from My Bookings.</p>
    </div>
  </section>`;
}

async function loadSeatMap(eventId, { page = seatPage, preserveSelection = false } = {}) {
  const requestId = ++seatMapRequestId;
  const previousSelection = preserveSelection ? new Set(selectedSeatNumbers) : new Set();
  const mapRoot = document.querySelector("#seat-map");
  if (!mapRoot || !eventDialog.open) return;
  mapRoot.innerHTML = '<div class="seat-map-message"><span class="spinner"></span>Refreshing seat availability…</div>';
  try {
    const result = await api(`/api/events/${eventId}/seats?page=${page}`);
    if (
      requestId !== seatMapRequestId ||
      String(eventDialog.dataset.eventId) !== String(eventId) ||
      !eventDialog.open
    ) return;
    const catalogEvent = events.find((item) => String(item.id) === String(eventId));
    currentSeatMap = {
      ...result,
      event: { ...(catalogEvent || {}), ...result.event },
    };
    seatPage = result.page;
    if (!preserveSelection) {
      selectedSeatNumbers = new Set();
      seatDataByLabel = new Map();
    }
    for (const seat of result.seats) {
      seatDataByLabel.set(seat.label, seat);
      if (seat.status !== "available") selectedSeatNumbers.delete(seat.label);
    }
    selectedSeatNumbers = new Set([...selectedSeatNumbers].filter((label) =>
      previousSelection.has(label) || !result.seats.some((seat) => seat.label === label),
    ));
    renderSeatMap();
  } catch (error) {
    if (requestId !== seatMapRequestId || String(eventDialog.dataset.eventId) !== String(eventId)) return;
    mapRoot.innerHTML = `<div class="seat-map-message seat-map-error">${escapeHtml(error.message)} <button type="button" class="text-action" id="retry-seat-map">Try again</button></div>`;
    currentSeatMap = null;
    updateSeatSummary();
  }
}

async function refreshDialogInventory({ preserveSelection = false } = {}) {
  const eventId = eventDialog.dataset.eventId;
  const event = events.find((item) => String(item.id) === String(eventId));
  if (event?.seating_mode === "general") {
    currentSeatMap = { event };
    updateSeatSummary();
    return;
  }
  await loadSeatMap(eventId, { preserveSelection });
}

function getSelectedSeats() {
  return [...selectedSeatNumbers]
    .map((label) => seatDataByLabel.get(label))
    .filter(Boolean)
    .sort((first, second) => first.index - second.index);
}

function renderSeatMap() {
  const mapRoot = document.querySelector("#seat-map");
  if (!mapRoot || !currentSeatMap) return;
  const rows = new Map();
  for (const seat of currentSeatMap.seats) {
    if (!rows.has(seat.row)) rows.set(seat.row, []);
    rows.get(seat.row).push(seat);
  }
  const seatRows = [...rows.entries()].map(([row, seats]) => `
    <div class="seat-map-row">
      <span class="seat-row-label" aria-hidden="true">${escapeHtml(row)}</span>
      <div class="seat-row-seats">${seats.map((seat) => {
        const selected = selectedSeatNumbers.has(seat.label);
        const status = selected ? "selected" : seat.status;
        const unavailable = seat.status !== "available";
        const accessibleStatus = selected ? "selected" : seat.status;
        return `<button type="button" class="seat-button seat-${escapeHtml(status)}" data-seat-label="${escapeHtml(seat.label)}" data-status="${escapeHtml(seat.status)}" aria-label="${escapeHtml(seat.label)}, ${escapeHtml(accessibleStatus)}" aria-pressed="${selected}" ${unavailable ? "disabled" : ""}>${escapeHtml(seat.label)}</button>`;
      }).join("")}</div>
    </div>`).join("");
  const pageControls = currentSeatMap.pageCount > 1
    ? `<div class="seat-map-pagination">
        <button type="button" class="seat-page-button" data-seat-page="${currentSeatMap.page - 1}" ${currentSeatMap.page === 0 ? "disabled" : ""}>← Previous rows</button>
        <span>Page ${currentSeatMap.page + 1} of ${currentSeatMap.pageCount}</span>
        <button type="button" class="seat-page-button" data-seat-page="${currentSeatMap.page + 1}" ${currentSeatMap.page + 1 >= currentSeatMap.pageCount ? "disabled" : ""}>Next rows →</button>
      </div>`
    : "";
  mapRoot.innerHTML = `${seatRows}${pageControls}`;
  updateSeatSummary();
}

function updateSeatSummary() {
  const availableCount = currentSeatMap?.event.available ?? 0;
  const generalAdmission = currentSeatMap?.event.seating_mode === "general";
  const quantityInput = document.querySelector("#ga-ticket-quantity");
  if (quantityInput) {
    quantityInput.max = String(availableCount);
    quantityInput.value = String(Math.min(availableCount, Math.max(availableCount ? 1 : 0, Number(quantityInput.value) || 0)));
    quantityInput.disabled = availableCount < 1;
    document.querySelectorAll("[data-quantity-step]").forEach((button) => {
      button.disabled = availableCount < 1 ||
        (Number(button.dataset.quantityStep) < 0 && Number(quantityInput.value) <= 1) ||
        (Number(button.dataset.quantityStep) > 0 && Number(quantityInput.value) >= availableCount);
    });
  }
  const availableLabel = document.querySelector("#seat-map-available");
  const detailAvailability = document.querySelector("#detail-available-seats");
  if (availableLabel) availableLabel.textContent = `${availableCount} available`;
  if (detailAvailability && currentSeatMap) {
    detailAvailability.textContent = `${availableCount} of ${currentSeatMap.event.capacity} seats available`;
  }
  const selected = getSelectedSeats();
  const count = generalAdmission
    ? Math.max(0, Math.min(availableCount, Math.floor(Number(quantityInput?.value) || 0)))
    : selected.length;
  const selectedRoot = document.querySelector("#selected-seat-numbers");
  if (selectedRoot) {
    selectedRoot.innerHTML = generalAdmission
      ? `<span class="selected-seat-pill">${count} general admission ticket${count === 1 ? "" : "s"}</span>`
      : count
      ? selected.map((seat) => `<span class="selected-seat-pill">${escapeHtml(seat.label)}</span>`).join("")
      : '<span class="summary-empty">Choose available seats to get started.</span>';
  }
  const countRoot = document.querySelector("#summary-selected-count");
  const countBadge = document.querySelector("#summary-seat-count");
  const holdButton = document.querySelector("#hold-seat-button");
  if (countRoot) countRoot.textContent = String(count);
  if (countBadge) countBadge.textContent = `${count} ${generalAdmission ? "ticket" : "seat"}${count === 1 ? "" : "s"}`;
  if (holdButton) holdButton.disabled = count < 1;
  const priceRaw = currentSeatMap?.event.price_per_seat ?? currentSeatMap?.event.price;
  const price = Number(priceRaw);
  const totalPrice = document.querySelector("#summary-total-price");
  if (totalPrice && Number.isFinite(price) && price >= 0) {
    const currency = /^[A-Z]{3}$/.test(currentSeatMap.event.currency || "") ? currentSeatMap.event.currency : "INR";
    totalPrice.textContent = new Intl.NumberFormat(undefined, { style: "currency", currency }).format(price * count);
  }
}

function renderReservations() {
  const displayedReservations = reservations.filter((item) => !(item.kind === "hold" && item.status === "confirmed"));
  const filtered = displayedReservations.filter((item) => activeBookingFilter === "all" || item.kind === activeBookingFilter);
  document.querySelectorAll("[data-booking-filter]").forEach((button) => {
    const selected = button.dataset.bookingFilter === activeBookingFilter;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  if (!filtered.length) {
    const hasReservations = displayedReservations.length > 0;
    reservationRoot.innerHTML = `<div class="empty-state booking-empty"><span class="empty-icon" aria-hidden="true">✦</span><h3>${hasReservations ? "Nothing in this view" : "Your next story starts here"}</h3><p>${hasReservations ? "Choose another filter to see more reservations." : "When you hold or book seats, your plans will show up here."}</p></div>`;
    return;
  }
  reservationRoot.innerHTML = filtered.map(renderReservation).join("");
}

function renderReservation(item) {
  const isHold = item.kind === "hold";
  const expiredByTime = isHold && item.status === "active" && new Date(item.expires_at).getTime() <= currentServerTime();
  const status = expiredByTime ? "expired" : item.status;
  const category = item.parent_category_slug || categoryForEvent(item.event_name);
  const details = categoryDetails[category] || categoryDetails.experiences;
  const canConfirm = isHold && status === "active";
  const canCancel = item.kind === "booking" && status === "confirmed";
  const timeCopy = canConfirm
    ? `Hold expires in ${formatRemaining(item.expires_at)}`
    : `Added ${new Date(item.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
  const statusLabel = isHold ? (status === "active" ? "Hold active" : `Hold ${status}`) : status;
  const seatNumbers = Array.isArray(item.seat_numbers) ? item.seat_numbers : [];
  const eventSchedule = formatOptionalDate(item.starts_at);
  const eventLocation = item.city || "";
  return `<article class="reservation-card">
    <div class="reservation-cover event-image-wrap">
      <img class="event-image" src="${escapeHtml(item.poster_url || details.image)}" alt="${escapeHtml(item.event_name)}" loading="lazy">
      <span class="reservation-category">${escapeHtml(details.label)}</span>
    </div>
    <div class="reservation-content">
      <div class="reservation-title-row"><h3>${escapeHtml(item.event_name)}</h3><span class="status-pill status-${escapeHtml(status)}"><i></i>${escapeHtml(statusLabel)}</span></div>
      ${eventLocation || eventSchedule ? `<p class="reservation-event-meta">${eventLocation ? `<span>${escapeHtml(eventLocation)}</span>` : ""}${eventLocation && eventSchedule ? '<span class="detail-separator">·</span>' : ""}${eventSchedule ? `<span>${escapeHtml(eventSchedule)}</span>` : ""}</p>` : ""}
      <p class="reservation-detail">${item.seats} seat${Number(item.seats) === 1 ? "" : "s"} <span class="detail-separator">·</span> ${escapeHtml(timeCopy)}</p>
      ${seatNumbers.length ? `<p class="reservation-seats">Seat${seatNumbers.length === 1 ? "" : "s"} ${seatNumbers.map(escapeHtml).join(", ")}</p>` : ""}
      ${canConfirm ? `<section class="reservation-hold-timer"><p class="eyebrow">YOUR SEATS ARE TEMPORARILY RESERVED!</p>${renderCountdown(item)}<span class="countdown-caption">Time remaining to confirm</span></section>` : ""}
      <div class="reservation-actions">
        ${canConfirm ? `<button class="button button-accent compact-button" data-action="confirm" data-kind="hold" data-id="${escapeHtml(item.id)}">CONFIRM BOOKING <span aria-hidden="true">→</span></button><button class="quiet-button" data-action="cancel" data-kind="hold" data-id="${escapeHtml(item.id)}">Release hold</button>` : ""}
        ${canCancel ? `<button class="quiet-button" data-action="cancel" data-kind="booking" data-id="${escapeHtml(item.id)}">Cancel booking</button>` : ""}
      </div>
    </div>
  </article>`;
}

let reservations = [];

function renderDataError(root, message, retryAttribute) {
  if (root === eventRoot) {
    window.dispatchEvent(new CustomEvent("seatbook:catalog-error", { detail: { message } }));
    return;
  }
  root.innerHTML = `<div class="empty-state"><span class="empty-icon" aria-hidden="true">!</span><h3>We couldn’t load this just now</h3><p>${escapeHtml(message)}</p><button class="text-action" type="button" ${retryAttribute}>Try again</button></div>`;
}

async function refresh({ showErrors = false } = {}) {
  if (!user) return;
  const requestId = ++refreshRequestId;
  const eventQuery = new URLSearchParams();
  if (selectedCity !== "all") eventQuery.set("city", selectedCity);
  if (selectedDate) eventQuery.set("date", selectedDate);
  const eventQueryString = eventQuery.toString();
  const eventPath = eventQueryString ? `/api/events?${eventQueryString}` : "/api/events";
  try {
    const [eventResult, reservationResult, categoryResult] = await Promise.all([
      api(eventPath),
      api("/api/me/reservations"),
      api("/api/categories"),
    ]);
    if (requestId !== refreshRequestId) return;
    events = eventResult.events;
    reservations = reservationResult.reservations;
    categories = categoryResult.categories;
    syncServerTime(reservationResult.server_time);
    renderEvents();
    renderReservations();
    window.seatBookUpdateAdmin?.({ categories, events });
    syncDialogReservation();
    if (eventDialog.open && eventDialog.dataset.eventId) {
      await refreshDialogInventory({ preserveSelection: true });
    }
  } catch (error) {
    if (requestId !== refreshRequestId) return;
    if (showErrors) notify(error.message, "error");
    if (!events.length) renderDataError(eventRoot, error.message, "data-retry-events");
    if (!reservations.length) renderDataError(reservationRoot, error.message, "data-retry-reservations");
  }
}

window.seatBookRefresh = () => refresh({ showErrors: true });

function formatRemaining(expiry) {
  const seconds = Math.max(0, Math.ceil((new Date(expiry).getTime() - currentServerTime()) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function updateHoldCountdowns() {
  const now = currentServerTime();
  let hasExpiredHold = reservations.some((item) =>
    item.kind === "hold" && item.status === "active" && new Date(item.expires_at).getTime() <= now
  );
  for (const countdown of document.querySelectorAll("[data-hold-expiry]")) {
    const expiresAt = new Date(countdown.dataset.holdExpiry).getTime();
    const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
    const duration = Number(countdown.dataset.holdDuration);
    const label = countdown.querySelector("[data-countdown-label]");
    const ring = countdown.querySelector("[data-countdown-ring]");
    countdown.classList.remove("timer-green", "timer-yellow", "timer-red");
    countdown.classList.add(timerColor(seconds));
    if (label) label.textContent = formatRemaining(countdown.dataset.holdExpiry);
    if (ring) ring.style.strokeDashoffset = String(283 * (1 - Math.min(1, seconds / duration)));
    if (seconds === 0) hasExpiredHold = true;
  }
  if (hasExpiredHold && !expiryRefreshInFlight && performance.now() - lastExpiryRefreshAt >= 3000) {
    expiryRefreshInFlight = true;
    lastExpiryRefreshAt = performance.now();
    refresh({ showErrors: true }).finally(() => {
      expiryRefreshInFlight = false;
    });
  } else if (!hasExpiredHold) {
    expiryRefreshInFlight = false;
    lastExpiryRefreshAt = 0;
  }
}

function syncServerTime(serverTime) {
  const timestamp = new Date(serverTime).getTime();
  if (!Number.isFinite(timestamp)) return;
  serverTimeAtSync = timestamp;
  monotonicTimeAtSync = performance.now();
}

function currentServerTime() {
  return serverTimeAtSync + performance.now() - monotonicTimeAtSync;
}

function getIdempotencyKey(holdId) {
  const storageKey = `seatbook-idempotency-${holdId}`;
  let key = idempotencyKeys.get(storageKey);
  try {
    key = localStorage.getItem(storageKey) || key;
  } catch {
    // Keep retries idempotent for this page session when storage is unavailable.
  }
  if (!key) {
    key = crypto.randomUUID();
    idempotencyKeys.set(storageKey, key);
    try {
      localStorage.setItem(storageKey, key);
    } catch {
      // The in-memory key remains available for retries until this page is closed.
    }
  }
  return key;
}

async function start() {
  try {
    const result = await api("/api/auth/me");
    user = result.user;
  } catch {
    user = null;
  }
  renderSession();
}

start();
setInterval(() => {
  if (user) refresh();
}, 5000);
setInterval(updateHoldCountdowns, 1000);
