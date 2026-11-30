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
  music: {
    label: "Music",
    icon: "♫",
    image: "https://images.unsplash.com/photo-1506157786151-b8491531f063?auto=format&fit=crop&w=1200&q=85",
  },
  sports: {
    label: "Sports",
    icon: "◉",
    image: "https://images.unsplash.com/photo-1461896836934-ffe607ba8211?auto=format&fit=crop&w=1200&q=85",
  },
  workshops: {
    label: "Workshops",
    icon: "✳",
    image: "https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1200&q=85",
  },
  culture: {
    label: "Culture",
    icon: "✦",
    image: "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=1200&q=85",
  },
  shows: {
    label: "Shows",
    icon: "✧",
    image: "https://images.unsplash.com/photo-1503095396549-807759245b35?auto=format&fit=crop&w=1200&q=85",
  },
  experiences: {
    label: "Experiences",
    icon: "✦",
    image: "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=1200&q=85",
  },
};

let user = null;
let signupMode = false;
let activeCategory = "all";
let activeBookingFilter = "all";
let events = [];
let refreshInFlight = false;
let noticeTimer;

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

document.querySelectorAll(".filter-chip").forEach((button) => {
  button.addEventListener("click", () => {
    activeCategory = button.dataset.filter;
    document.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.classList.toggle("selected", chip === button);
      chip.setAttribute("aria-pressed", String(chip === button));
    });
    renderEvents();
  });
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
  const close = event.target.closest("#dialog-close");
  if (close) eventDialog.close();
  const step = event.target.closest("[data-quantity-step]");
  if (step) adjustQuantity(Number(step.dataset.quantityStep));
});

eventDialog.addEventListener("change", (event) => {
  if (event.target.id !== "seat-count") return;
  const currentEvent = events.find((item) => String(item.id) === String(eventDialog.dataset.eventId));
  const maximum = currentEvent ? Math.max(0, Number(currentEvent.available)) : 0;
  const quantity = clampQuantity(event.target.value, maximum);
  event.target.value = quantity;
  updateQuantityButtons(maximum, quantity);
});

eventDialog.addEventListener("submit", async (event) => {
  const form = event.target.closest("#hold-form");
  if (!form) return;
  event.preventDefault();
  const eventId = eventDialog.dataset.eventId;
  const currentEvent = events.find((item) => String(item.id) === String(eventId));
  if (!currentEvent) return;
  const seats = clampQuantity(new FormData(form).get("seats"), Number(currentEvent.available));
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.innerHTML = '<span class="spinner spinner-dark"></span> Holding…';
  try {
    const result = await api(`/api/events/${eventId}/holds`, {
      method: "POST",
      body: JSON.stringify({ seats }),
    });
    eventDialog.close();
    notify(`Your ${seats} seat${seats === 1 ? "" : "s"} ${seats === 1 ? "is" : "are"} held for ${formatRemaining(result.hold.expires_at)}.`);
    await refresh();
    document.querySelector("#my-bookings").scrollIntoView({ behavior: "smooth" });
  } catch (error) {
    notify(error.message, "error");
    await refresh();
    const refreshedEvent = events.find((item) => String(item.id) === String(eventId));
    if (refreshedEvent) openEvent(eventId);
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
  const { action, id, kind } = button.dataset;
  button.disabled = true;
  const originalLabel = button.textContent;
  button.textContent = action === "confirm" ? "Confirming…" : "Cancelling…";
  try {
    if (action === "confirm") {
      await api(`/api/holds/${id}/confirm`, {
        method: "POST",
        headers: { "Idempotency-Key": getIdempotencyKey(id) },
      });
      notify("Booking confirmed. Have a great time.");
    } else {
      await api(`/api/${kind === "hold" ? "holds" : "bookings"}/${id}`, { method: "DELETE" });
      notify(kind === "hold" ? "Your hold has been released." : "Booking cancelled.");
    }
    await refresh({ showErrors: true });
  } catch (error) {
    notify(error.message, "error");
    button.disabled = false;
    button.textContent = originalLabel;
    await refresh();
  }
});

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

function clampQuantity(value, maximum) {
  const count = Number.parseInt(value, 10);
  if (!Number.isFinite(count) || count < 1) return maximum > 0 ? 1 : 0;
  return Math.min(count, maximum);
}

function adjustQuantity(step) {
  const input = document.querySelector("#seat-count");
  if (!input) return;
  const maximum = Number(input.max);
  const quantity = clampQuantity(Number(input.value) + step, maximum);
  input.value = quantity;
  updateQuantityButtons(maximum, quantity);
}

function updateQuantityButtons(maximum, quantity) {
  const decrement = document.querySelector('[data-quantity-step="-1"]');
  const increment = document.querySelector('[data-quantity-step="1"]');
  const submit = document.querySelector("#hold-submit");
  if (decrement) decrement.disabled = quantity <= 1;
  if (increment) increment.disabled = quantity >= maximum;
  if (submit) submit.disabled = maximum < 1 || quantity < 1;
}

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

function renderEvents() {
  const query = searchInput.value.trim().toLowerCase();
  const visibleEvents = events.filter((event) => {
    const category = categoryForEvent(event.name);
    const text = `${event.name} ${event.organizer_email || ""} ${categoryDetails[category].label}`.toLowerCase();
    return (activeCategory === "all" || category === activeCategory) && text.includes(query);
  });
  document.querySelector("#event-count").textContent = `${visibleEvents.length} ${visibleEvents.length === 1 ? "event" : "events"}`;
  if (!visibleEvents.length) {
    const hasEvents = events.length > 0;
    eventRoot.innerHTML = `<div class="empty-state"><span class="empty-icon" aria-hidden="true">⌕</span><h3>${hasEvents ? "No events match that search" : "The calendar is open"}</h3><p>${hasEvents ? "Try another name or category." : "There are no events listed yet. Be the first to create one."}</p>${hasEvents ? '<button class="text-action" type="button" data-clear-search>Clear filters</button>' : ""}</div>`;
    return;
  }
  eventRoot.innerHTML = visibleEvents.map(renderEventCard).join("");
}

eventRoot.addEventListener("click", (event) => {
  if (event.target.closest("[data-clear-search]")) {
    searchInput.value = "";
    activeCategory = "all";
    document.querySelectorAll(".filter-chip").forEach((chip) => {
      const selected = chip.dataset.filter === "all";
      chip.classList.toggle("selected", selected);
      chip.setAttribute("aria-pressed", String(selected));
    });
    renderEvents();
  }
});

function renderEventCard(event) {
  const category = categoryForEvent(event.name);
  const details = categoryDetails[category];
  const available = Math.max(0, Number(event.available));
  const capacity = Number(event.capacity);
  const fill = capacity > 0 ? Math.max(0, Math.min(100, available / capacity * 100)) : 0;
  const date = eventDate(event);
  const venue = event.venue || event.location || "";
  return `<article class="event-card">
    <div class="event-image-wrap">
      <img class="event-image" src="${details.image}" alt="${escapeHtml(details.label)} event" loading="lazy">
      <span class="event-category"><span aria-hidden="true">${details.icon}</span>${escapeHtml(details.label)}</span>
      ${date ? `<span class="event-date">${escapeHtml(date)}</span>` : ""}
      <span class="image-glow" aria-hidden="true"></span>
    </div>
    <div class="event-card-body">
      <div class="event-card-heading"><span class="card-kicker">LIVE EXPERIENCE</span><span class="card-arrow" aria-hidden="true">↗</span></div>
      <h3>${escapeHtml(event.name)}</h3>
      <p class="event-host">Hosted by ${escapeHtml(event.organizer_email || "SeatBook organizer")}</p>
      ${venue ? `<p class="event-venue"><span aria-hidden="true">⌖</span>${escapeHtml(venue)}</p>` : ""}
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
  const category = categoryForEvent(event.name);
  const details = categoryDetails[category];
  const available = Math.max(0, Number(event.available));
  const date = eventDate(event);
  const venue = event.venue || event.location || "";
  eventDialog.dataset.eventId = event.id;
  dialogContent.innerHTML = `<div class="event-detail">
    <div class="detail-image event-image-wrap">
      <img class="event-image" src="${details.image}" alt="${escapeHtml(details.label)} event">
      <span class="event-category"><span aria-hidden="true">${details.icon}</span>${escapeHtml(details.label)}</span>
      <span class="detail-image-shade"></span>
    </div>
    <div class="detail-content">
      <p class="eyebrow">YOUR NEXT EXPERIENCE</p>
      <h2 id="dialog-title">${escapeHtml(event.name)}</h2>
      <p class="detail-host">Hosted by ${escapeHtml(event.organizer_email || "SeatBook organizer")}</p>
      <div class="detail-facts">
        ${date ? `<span><b aria-hidden="true">◷</b>${escapeHtml(date)}</span>` : ""}
        ${venue ? `<span><b aria-hidden="true">⌖</b>${escapeHtml(venue)}</span>` : ""}
        <span><b aria-hidden="true">◉</b>${available} of ${Number(event.capacity)} seats available</span>
      </div>
      <div class="detail-divider"></div>
      <form id="hold-form">
        <div class="hold-form-heading"><div><strong>Choose your seats</strong><span>Held briefly while you confirm</span></div><span class="hold-clock">◷ <span>Live timer</span></span></div>
        <div class="hold-controls">
          <div class="quantity-control">
            <button type="button" data-quantity-step="-1" aria-label="Remove one seat" ${available < 1 ? "disabled" : ""}>−</button>
            <label class="sr-only" for="seat-count">Number of seats</label>
            <input id="seat-count" name="seats" type="number" min="1" max="${available}" value="${available ? 1 : 0}" ${available < 1 ? "disabled" : ""}>
            <button type="button" data-quantity-step="1" aria-label="Add one seat" ${available < 2 ? "disabled" : ""}>＋</button>
          </div>
          <button class="button button-accent hold-submit" id="hold-submit" type="submit" ${available < 1 ? "disabled" : ""}>${available < 1 ? "Fully booked" : "Hold seats"} <span aria-hidden="true">→</span></button>
        </div>
        <p class="hold-footnote"><span aria-hidden="true">✓</span> You’ll see your countdown and can confirm from My Bookings.</p>
      </form>
    </div>
  </div>`;
  if (!eventDialog.open) eventDialog.showModal();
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
  const expiredByTime = isHold && item.status === "active" && new Date(item.expires_at) <= new Date();
  const status = expiredByTime ? "expired" : item.status;
  const category = categoryForEvent(item.event_name);
  const details = categoryDetails[category];
  const canConfirm = isHold && status === "active";
  const canCancel = item.kind === "booking" && status === "confirmed";
  const timeCopy = canConfirm
    ? `Hold expires in ${formatRemaining(item.expires_at)}`
    : `Added ${new Date(item.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
  const statusLabel = isHold ? (status === "active" ? "Hold active" : `Hold ${status}`) : status;
  return `<article class="reservation-card">
    <div class="reservation-cover event-image-wrap">
      <img class="event-image" src="${details.image}" alt="${escapeHtml(details.label)} event" loading="lazy">
      <span class="reservation-category">${escapeHtml(details.label)}</span>
    </div>
    <div class="reservation-content">
      <div class="reservation-title-row"><h3>${escapeHtml(item.event_name)}</h3><span class="status-pill status-${escapeHtml(status)}"><i></i>${escapeHtml(statusLabel)}</span></div>
      <p class="reservation-detail">${item.seats} seat${Number(item.seats) === 1 ? "" : "s"} <span class="detail-separator">·</span> ${escapeHtml(timeCopy)}</p>
      <div class="reservation-actions">
        ${canConfirm ? `<button class="button button-accent compact-button" data-action="confirm" data-kind="hold" data-id="${escapeHtml(item.id)}">Confirm booking <span aria-hidden="true">→</span></button><button class="quiet-button" data-action="cancel" data-kind="hold" data-id="${escapeHtml(item.id)}">Release hold</button>` : ""}
        ${canCancel ? `<button class="quiet-button" data-action="cancel" data-kind="booking" data-id="${escapeHtml(item.id)}">Cancel booking</button>` : ""}
      </div>
    </div>
  </article>`;
}

let reservations = [];

function renderDataError(root, message, retryAttribute) {
  root.innerHTML = `<div class="empty-state"><span class="empty-icon" aria-hidden="true">!</span><h3>We couldn’t load this just now</h3><p>${escapeHtml(message)}</p><button class="text-action" type="button" ${retryAttribute}>Try again</button></div>`;
}

async function refresh({ showErrors = false } = {}) {
  if (!user || refreshInFlight) return;
  refreshInFlight = true;
  try {
    const [eventResult, reservationResult] = await Promise.all([
      api("/api/events"),
      api("/api/me/reservations"),
    ]);
    events = eventResult.events;
    reservations = reservationResult.reservations;
    renderEvents();
    renderReservations();
  } catch (error) {
    if (showErrors) notify(error.message, "error");
    if (!events.length) renderDataError(eventRoot, error.message, "data-retry-events");
    if (!reservations.length) renderDataError(reservationRoot, error.message, "data-retry-reservations");
  } finally {
    refreshInFlight = false;
  }
}

function formatRemaining(expiry) {
  const seconds = Math.max(0, Math.ceil((new Date(expiry).getTime() - Date.now()) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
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
