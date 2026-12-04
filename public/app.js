const authSection = document.querySelector("#auth-section");
const memberApp = document.querySelector("#member-app");
const authForm = document.querySelector("#auth-form");
const authToggle = document.querySelector("#auth-toggle");
const authSubmit = document.querySelector("#auth-submit");
const authHeading = document.querySelector("#auth-heading");
const authSwitchCopy = document.querySelector("#auth-switch-copy");
const eventRoot = document.querySelector("#events");
const reservationRoot = document.querySelector("#reservations");
const paymentRoot = document.querySelector("#payments");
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
let dialogConfirmedPayment = null;
let pendingPaymentOrder = null;
let paymentFailureMessage = "";
let lastSelectedPaymentMethod = "upi";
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

    document.querySelector("#refresh-payments").addEventListener("click", () => refresh({ showErrors: true }));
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
  const checkoutButton = event.target.closest("[data-payment-checkout]");
  if (checkoutButton) {
    openRazorpayCheckout(checkoutButton.dataset.paymentCheckout || lastSelectedPaymentMethod);
    return;
  }
  const retryPaymentButton = event.target.closest("[data-retry-payment]");
  if (retryPaymentButton) {
    paymentFailureMessage = "";
    openRazorpayCheckout(lastSelectedPaymentMethod);
    return;
  }
  const paymentMethodButton = event.target.closest("[data-payment-method]");
  if (paymentMethodButton) {
    lastSelectedPaymentMethod = paymentMethodButton.dataset.paymentMethod;
    paymentFailureMessage = "";
    openRazorpayCheckout(lastSelectedPaymentMethod);
    return;
  }
  const ticketButton = event.target.closest("[data-download-ticket]");
  if (ticketButton && dialogConfirmedBooking) {
    downloadTicket(dialogConfirmedBooking, dialogConfirmedPayment);
    return;
  }
  const viewBookingsButton = event.target.closest("[data-view-bookings]");
  if (viewBookingsButton) {
    eventDialog.close();
    window.location.hash = "my-bookings";
    document.querySelector("#my-bookings").scrollIntoView({ behavior: "smooth" });
    return;
  }
  const selectAgain = event.target.closest("[data-select-seats-again]");
  if (selectAgain) {
    if (dialogHoldId) dismissedExpiredHoldIds.add(String(dialogHoldId));
    dialogHoldId = null;
    dialogConfirmedBooking = null;
    dialogConfirmedPayment = null;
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
    dialogConfirmedPayment = null;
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
  button.textContent = action === "confirm" ? "Preparing checkout…" : "Cancelling…";
  try {
    if (action === "confirm") {
      const eventId = button.dataset.eventId || eventDialog.dataset.eventId;
      if (eventId && (!eventDialog.open || String(eventDialog.dataset.eventId) !== String(eventId))) {
        openEvent(eventId);
      }
      dialogHoldId = Number(id);
      syncDialogReservation();
      await startPayment(id);
    } else {
      await api(`/api/${kind === "hold" ? "holds" : "bookings"}/${id}`, { method: "DELETE" });
      if (String(dialogHoldId) === String(id)) dialogHoldId = null;
      pendingPaymentOrder = null;
      dialogConfirmedPayment = null;
      notify(kind === "hold" ? "Your hold has been released." : "Booking cancelled.");
    }
    await refresh({ showErrors: true });
    if (eventDialog.open && !pendingPaymentOrder) await refreshDialogInventory({ preserveSelection: true });
  } catch (error) {
    notify(error.message, "error");
    button.disabled = false;
    button.textContent = originalLabel;
    await refresh();
    if (eventDialog.open) await refreshDialogInventory({ preserveSelection: true });
  }
}

async function startPayment(holdId) {
  const key = getPaymentIdempotencyKey(holdId);
  const result = await api(`/api/holds/${holdId}/payments/order`, {
    method: "POST",
    headers: { "Idempotency-Key": key },
  });
  if (result.free_booking) {
    const booking = await api(`/api/holds/${holdId}/confirm`, {
      method: "POST",
      headers: { "Idempotency-Key": getIdempotencyKey(holdId) },
    });
    dialogConfirmedBooking = booking.booking;
    dialogConfirmedPayment = null;
    pendingPaymentOrder = null;
    notify("Free booking confirmed.");
    syncDialogReservation();
    return;
  }
  pendingPaymentOrder = result;
  paymentFailureMessage = "";
  syncDialogReservation();
}

async function openRazorpayCheckout(paymentMethod = "upi") {
  if (!pendingPaymentOrder?.payment?.order_id || !pendingPaymentOrder.key_id) {
    notify("Payment order is unavailable. Please try again.", "error");
    return;
  }
  const methods = {
    upi: { label: "UPI", instrument: { method: "upi", flows: ["intent", "qr"] } },
    google_pay: { label: "Google Pay", instrument: { method: "upi", flows: ["intent", "qr"], apps: ["google_pay"] } },
    phonepe: { label: "PhonePe", instrument: { method: "upi", flows: ["intent", "qr"], apps: ["phonepe"] } },
    paytm: { label: "Paytm", instrument: { method: "upi", flows: ["intent", "qr"], apps: ["paytm"] } },
    debit_card: { label: "Debit Card", instrument: { method: "card", types: ["debit"] } },
    credit_card: { label: "Credit Card", instrument: { method: "card", types: ["credit"] } },
    netbanking: { label: "Net Banking", instrument: { method: "netbanking" } },
  };
  const selectedMethod = methods[paymentMethod] || methods.upi;
  try {
    await loadRazorpayCheckout();
    const order = pendingPaymentOrder;
    const checkout = new window.Razorpay({
      key: order.key_id,
      amount: order.payment.amount,
      currency: order.payment.currency,
      name: "SeatBook",
      description: order.payment.event_name,
      order_id: order.payment.order_id,
      theme: { color: "#c3f56a" },
      config: {
        display: {
          blocks: {
            selected_method: {
              name: selectedMethod.label,
              instruments: [selectedMethod.instrument],
            },
          },
          sequence: ["block.selected_method"],
          preferences: { show_default_blocks: false },
        },
      },
      modal: {
        ondismiss: () => {
          paymentFailureMessage = "Checkout was closed before payment verification. Your hold remains active until its timer expires.";
          syncDialogReservation();
        },
      },
      handler: async (gatewayResult) => {
        try {
          const result = await api("/api/payments/verify", {
            method: "POST",
            body: JSON.stringify({
              paymentId: order.payment.id,
              orderId: gatewayResult.razorpay_order_id,
              razorpayPaymentId: gatewayResult.razorpay_payment_id,
              razorpaySignature: gatewayResult.razorpay_signature,
            }),
          });
          dialogConfirmedBooking = result.booking;
          dialogConfirmedPayment = result.payment;
          pendingPaymentOrder = null;
          paymentFailureMessage = "";
          notify("Payment verified and booking confirmed.");
          syncDialogReservation();
          await refresh({ showErrors: true });
        } catch (error) {
          paymentFailureMessage = error.message;
          syncDialogReservation();
          notify(error.message, "error");
          await refresh();
        }
      },
    });
    checkout.on("payment.failed", (failure) => {
      paymentFailureMessage = failure?.error?.description || "Payment was not completed. No booking was confirmed.";
      clearPaymentIdempotencyKey(order.payment.hold_id);
      syncDialogReservation();
      notify(paymentFailureMessage, "error");
    });
    checkout.open();
  } catch (error) {
    paymentFailureMessage = error.message;
    syncDialogReservation();
    notify(error.message, "error");
  }
}

function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-razorpay-checkout]');
    if (existing) {
      existing.addEventListener("load", resolve, { once: true });
      existing.addEventListener("error", () => reject(new Error("Razorpay Checkout could not be loaded.")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.dataset.razorpayCheckout = "true";
    script.onload = resolve;
    script.onerror = () => reject(new Error("Razorpay Checkout could not be loaded."));
    document.head.appendChild(script);
  });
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
  dialogConfirmedPayment = null;
  pendingPaymentOrder = null;
  paymentFailureMessage = "";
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
        ${event.ends_at ? `<span><b aria-hidden="true">◴</b>Ends ${escapeHtml(formatOptionalDate(event.ends_at))}</span>` : ""}
        ${venue || event.city ? `<span><b aria-hidden="true">⌖</b>${escapeHtml([venue, event.city].filter(Boolean).join(" · "))}</span>` : ""}
        ${event.category_name ? `<span><b aria-hidden="true">${details.icon}</b>${escapeHtml(event.parent_category_name)} · ${escapeHtml(event.category_name)}</span>` : ""}
        ${event.price_per_seat !== null && event.price_per_seat !== undefined ? `<span><b aria-hidden="true">₹</b>From ${escapeHtml(formatPrice(event.price_per_seat, event.currency))}</span>` : ""}
        <span><b aria-hidden="true">◉</b><span id="detail-available-seats">${available} of ${Number(event.capacity)} seats available</span></span>
      </div>
      ${event.starts_at ? `<label class="event-date-picker">Select event date and time<select id="event-date-select" disabled><option>Loading available dates…</option></select></label>` : ""}
      <div class="detail-divider"></div>
      <div id="dialog-hold-panel" class="dialog-hold-panel" hidden></div>
      ${renderBookingInterface(event, available)}
    </div>
  </div>`;
  if (!eventDialog.open) eventDialog.showModal();
  syncDialogReservation();
  if (event.starts_at) loadEventDates(event);
  if (event.seating_mode === "general") {
    currentSeatMap = { event };
    updateSeatSummary();
  } else {
    loadSeatMap(event.id);
  }
}

async function loadEventDates(event) {
  const select = document.querySelector("#event-date-select");
  if (!select) return;
  try {
    const city = event.city ? `?city=${encodeURIComponent(event.city)}` : "";
    const result = await api(`/api/events/${event.id}/dates${city}`);
    const dates = Array.isArray(result.dates) ? result.dates : [];
    if (!dates.length) {
      select.innerHTML = '<option value="">No event dates are available</option>';
      select.disabled = true;
      return;
    }
    select.innerHTML = dates.map((item) => {
      const label = [formatOptionalDate(item.starts_at), item.ends_at ? `Ends ${formatOptionalDate(item.ends_at)}` : ""]
        .filter(Boolean).join(" · ");
      return `<option value="${escapeHtml(item.starts_at)}">${escapeHtml(label)}</option>`;
    }).join("");
    select.disabled = false;
  } catch (error) {
    select.innerHTML = '<option value="">Event dates could not be loaded</option>';
    select.disabled = true;
    notify(error.message, "error");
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
    const booking = dialogConfirmedBooking;
    const payment = dialogConfirmedPayment;
    const paid = booking.payment_status === "paid" && payment?.status === "captured";
    const paymentMethod = payment?.method ? paymentMethodLabel(payment.method) : "Not required";
    panel.innerHTML = `<section class="dialog-hold-confirmed payment-success-page">
      <p class="eyebrow">${paid ? "PAYMENT SUCCESSFUL!" : "BOOKING CONFIRMED"}</p>
      <h3>${paid ? "Your payment is confirmed." : "Your seats are yours."}</h3>
      <div class="payment-success-details">
        <p><span>Booking ID</span><strong>${escapeHtml(booking.confirmation_id || booking.id)}</strong></p>
        ${paid ? `<p><span>Transaction ID</span><strong>${escapeHtml(payment.payment_id || "Verified")}</strong></p>` : ""}
        <p><span>Event</span><strong>${escapeHtml(booking.event_name || "Event")}</strong></p>
        <p><span>Event date &amp; time</span><strong>${escapeHtml(formatOptionalDate(booking.starts_at) || "Not specified")}</strong></p>
        <p><span>Booking date &amp; time</span><strong>${escapeHtml(formatOptionalDate(booking.booked_at || booking.created_at) || "Not available")}</strong></p>
        <p><span>City</span><strong>${escapeHtml(booking.city || "Not specified")}</strong></p>
        <p><span>Selected seats</span><strong>${seats.length ? seats.map(escapeHtml).join(", ") : "General admission"}</strong></p>
        <p><span>Ticket quantity</span><strong>${escapeHtml(booking.seats)}</strong></p>
        <p><span>Total amount paid</span><strong>${escapeHtml(formatMinorAmount(payment?.amount_minor ?? booking.amount_minor, booking.currency))}</strong></p>
        <p><span>Payment method</span><strong>${escapeHtml(paymentMethod)}</strong></p>
        <p><span>Payment status</span><strong>${paid ? "SUCCESSFUL" : "Not required"}</strong></p>
      </div>
      <div class="dialog-hold-actions">
        <button class="button button-accent" type="button" data-download-ticket>Download Ticket</button>
        <button class="quiet-button" type="button" data-view-bookings>View My Bookings</button>
      </div>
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
    if (pendingPaymentOrder && String(pendingPaymentOrder.payment.hold_id) === String(hold.id)) {
      const payment = pendingPaymentOrder.payment;
      panel.innerHTML = `<section class="dialog-payment-page${paymentFailureMessage ? " payment-failed-page" : ""}">
        <p class="eyebrow">SECURE CHECKOUT · TEST MODE</p>
        <h3>${paymentFailureMessage ? "Payment Failed" : "Choose a payment method"}</h3>
        <div class="payment-review-details">
          <strong>${escapeHtml(payment.event_name || hold.event_name)}</strong>
          <span>${escapeHtml(payment.city || hold.city || "")}</span>
          <span>${hold.seats} ticket${Number(hold.seats) === 1 ? "" : "s"} · ${seatNumbers.map(escapeHtml).join(", ")}</span>
          ${(payment.starts_at || hold.starts_at) ? `<span>${escapeHtml(formatOptionalDate(payment.starts_at || hold.starts_at))}${(payment.ends_at || hold.ends_at) ? ` · Ends ${escapeHtml(formatOptionalDate(payment.ends_at || hold.ends_at))}` : ""}</span>` : ""}
        </div>
        <div class="payment-breakdown">
          <p><span>Tickets</span><strong>${escapeHtml(formatMinorAmount(payment.subtotal, payment.currency))}</strong></p>
          <p><span>Taxes</span><strong>${escapeHtml(formatMinorAmount(payment.tax, payment.currency))}</strong></p>
          <p class="payment-total"><span>Total payable</span><strong>${escapeHtml(formatMinorAmount(payment.amount, payment.currency))}</strong></p>
        </div>
        <p class="payment-methods">Choose a secure payment option. UPI apps and bank availability depend on your device and gateway support.</p>
        ${paymentFailureMessage ? `<p class="payment-error" role="alert">${escapeHtml(paymentFailureMessage)}</p>` : ""}
        <p class="payment-expiry">Seat hold expires in <strong data-payment-expiry="${escapeHtml(hold.expires_at)}">${escapeHtml(formatRemaining(hold.expires_at))}</strong>.</p>
        <div class="payment-method-grid" aria-label="Available payment methods">
          <button type="button" data-payment-method="upi"><span aria-hidden="true">↗</span>UPI</button>
          <button type="button" data-payment-method="google_pay"><span aria-hidden="true">G</span>Google Pay</button>
          <button type="button" data-payment-method="phonepe"><span aria-hidden="true">P</span>PhonePe</button>
          <button type="button" data-payment-method="paytm"><span aria-hidden="true">P</span>Paytm</button>
          <button type="button" data-payment-method="debit_card"><span aria-hidden="true">▰</span>Debit Card</button>
          <button type="button" data-payment-method="credit_card"><span aria-hidden="true">▰</span>Credit Card</button>
          <button type="button" data-payment-method="netbanking"><span aria-hidden="true">⌂</span>Net Banking</button>
        </div>
        <div class="dialog-hold-actions">
          ${paymentFailureMessage ? '<button class="button button-accent" type="button" data-retry-payment>Retry Payment <span aria-hidden="true">→</span></button>' : ""}
          <button class="quiet-button" type="button" data-action="cancel" data-kind="hold" data-id="${escapeHtml(hold.id)}">Release hold</button>
        </div>
      </section>`;
      panel.hidden = false;
      seatSelection.hidden = true;
      return;
    }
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
        <button class="button button-accent" type="button" data-action="confirm" data-kind="hold" data-id="${escapeHtml(hold.id)}">PROCEED TO PAYMENT <span aria-hidden="true">→</span></button>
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
      ${paymentFailureMessage ? `<p class="payment-error" role="alert">${escapeHtml(paymentFailureMessage)}</p>` : ""}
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

function formatMinorAmount(amount, currency = "INR") {
  const minor = Number(amount);
  if (!Number.isSafeInteger(minor) || minor < 0 || !/^[A-Z]{3}$/.test(currency)) return "—";
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(minor / 100);
}

function paymentMethodLabel(method) {
  const labels = {
    upi: "UPI",
    card: "Card",
    netbanking: "Net Banking",
    wallet: "Wallet",
    emi: "EMI",
    paylater: "Pay Later",
  };
  return labels[method] || String(method).replace(/[_-]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function downloadTicket(booking, payment) {
  const ticketRows = [
    `Booking ID: ${booking.confirmation_id || booking.id}`,
    ...(payment?.payment_id ? [`Transaction ID: ${payment.payment_id}`] : []),
    `Event: ${booking.event_name || "Event"}`,
    `Event date and time: ${formatOptionalDate(booking.starts_at) || "Not specified"}`,
    `Booking date and time: ${formatOptionalDate(booking.booked_at || booking.created_at) || "Not available"}`,
    `City: ${booking.city || "Not specified"}`,
    `Selected seats: ${booking.seat_numbers?.length ? booking.seat_numbers.join(", ") : "General admission"}`,
    `Ticket quantity: ${booking.seats}`,
    `Total amount: ${formatMinorAmount(payment?.amount_minor ?? booking.amount_minor, booking.currency)}`,
    `Payment method: ${payment?.method ? paymentMethodLabel(payment.method) : "Not required"}`,
    `Payment status: ${payment?.status === "captured" ? "SUCCESSFUL" : "Not required"}`,
  ];
  const escapePdfText = (value) => String(value)
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/([\\()])/g, "\\$1");
  const lines = ticketRows.flatMap((row) => {
    const text = String(row);
    const wrapped = [];
    for (let offset = 0; offset < text.length; offset += 78) wrapped.push(text.slice(offset, offset + 78));
    return wrapped.length ? wrapped : [""];
  });
  const stream = [
    "BT",
    "/F1 17 Tf",
    "50 760 Td",
    "(SEATBOOK - EVENT TICKET) Tj",
    "/F1 10 Tf",
    ...lines.flatMap((line) => ["0 -24 Td", `(${escapePdfText(line)}) Tj`]),
    "ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  const blobUrl = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
  const link = document.createElement("a");
  const ticketId = String(booking.confirmation_id || booking.id || "booking").replace(/[^a-z0-9_-]/gi, "-");
  link.href = blobUrl;
  link.download = `SeatBook-ticket-${ticketId}.pdf`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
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
        <p class="hold-footnote"><span aria-hidden="true">✓</span> Your server-timed hold expires in two minutes.</p>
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

function renderPaymentHistory() {
  if (!paymentRoot) return;
  if (!paymentHistory.length) {
    paymentRoot.innerHTML = '<div class="empty-state payment-empty"><span class="empty-icon" aria-hidden="true">₹</span><h3>No payments yet</h3><p>Payment attempts and completed transactions will appear here.</p></div>';
    return;
  }
  paymentRoot.innerHTML = paymentHistory.map((payment) => `
    <article class="payment-history-row">
      <div class="payment-history-event">
        <strong>${escapeHtml(payment.event_name || "SeatBook event")}</strong>
        <span>${escapeHtml([payment.city, payment.event_date ? formatOptionalDate(payment.event_date) : ""].filter(Boolean).join(" · ") || "Event details unavailable")}</span>
        <span>${payment.method ? `${escapeHtml(paymentMethodLabel(payment.method))} · ` : ""}Order ${escapeHtml(payment.order_id || "pending")}${payment.payment_id ? ` · Payment ${escapeHtml(payment.payment_id)}` : ""}</span>
      </div>
      <div class="payment-history-amount"><strong>${escapeHtml(formatMinorAmount(payment.amount_minor, payment.currency))}</strong><span>${escapeHtml(formatOptionalDate(payment.payment_date || payment.booking_date))}</span></div>
      <span class="payment-status status-${escapeHtml(payment.status)}">${escapeHtml(paymentStatusLabel(payment.status))}</span>
    </article>
  `).join("");
}

function paymentStatusLabel(status) {
  return ({
    captured: "Paid",
    pending: "Pending",
    creating: "Starting",
    failed: "Failed",
    refunded: "Refunded",
    refund_required: "Refund pending",
    refund_failed: "Refund needs attention",
  })[status] || status || "Unknown";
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
      ${item.kind === "booking" ? `<div class="booking-payment-details">
        <span>${Number.isSafeInteger(item.amount_minor) ? (item.payment_status === "not_required" ? "Free booking" : `${item.payment_status === "paid" ? "Paid" : "Total"} ${escapeHtml(formatMinorAmount(item.amount_minor, item.currency))}`) : "Payment details unavailable"}</span>
        <span>Payment: ${escapeHtml(paymentStatusLabel(item.payment_status))}</span>
        <span>Booked: ${escapeHtml(formatOptionalDate(item.booked_at || item.created_at))}</span>
        <span>Confirmation: ${escapeHtml(item.confirmation_id || `SB-${item.id}`)}</span>
      </div>` : ""}
      <div class="reservation-actions">
        ${canConfirm ? `<button class="button button-accent compact-button" data-action="confirm" data-kind="hold" data-id="${escapeHtml(item.id)}" data-event-id="${escapeHtml(item.event_id)}">Review & pay <span aria-hidden="true">→</span></button><button class="quiet-button" data-action="cancel" data-kind="hold" data-id="${escapeHtml(item.id)}">Release hold</button>` : ""}
        ${canCancel ? `<button class="quiet-button" data-action="cancel" data-kind="booking" data-id="${escapeHtml(item.id)}">Cancel booking</button>` : ""}
      </div>
    </div>
  </article>`;
}

let reservations = [];
let paymentHistory = [];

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
    const [eventResult, reservationResult, categoryResult, paymentResult] = await Promise.all([
      api(eventPath),
      api("/api/me/reservations"),
      api("/api/categories"),
      api("/api/me/payments"),
    ]);
    if (requestId !== refreshRequestId) return;
    events = eventResult.events;
    reservations = reservationResult.reservations;
    categories = categoryResult.categories;
    paymentHistory = paymentResult.payments;
    syncServerTime(reservationResult.server_time);
    if (eventDialog.open && pendingPaymentOrder &&
        String(pendingPaymentOrder.payment.hold_id) === String(dialogHoldId)) {
      const completedPayment = paymentHistory.find((payment) =>
        String(payment.id) === String(pendingPaymentOrder.payment.id) &&
        payment.status === "captured" &&
        payment.booking_id
      );
      if (completedPayment) {
        const bookingResult = await api(`/api/bookings/${completedPayment.booking_id}`);
        if (requestId !== refreshRequestId) return;
        dialogConfirmedBooking = bookingResult.booking;
        dialogConfirmedPayment = completedPayment;
        pendingPaymentOrder = null;
        paymentFailureMessage = "";
      }
    }
    renderEvents();
    renderReservations();
    renderPaymentHistory();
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
  for (const timer of document.querySelectorAll("[data-payment-expiry]")) {
    timer.textContent = formatRemaining(timer.dataset.paymentExpiry);
    if (new Date(timer.dataset.paymentExpiry).getTime() <= now) hasExpiredHold = true;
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

function getPaymentIdempotencyKey(holdId) {
  const storageKey = `seatbook-payment-idempotency-${holdId}`;
  let key = idempotencyKeys.get(storageKey);
  try {
    key = localStorage.getItem(storageKey) || key;
  } catch {
    // Keep retries stable for this page session when browser storage is unavailable.
  }
  if (!key) {
    key = crypto.randomUUID();
    idempotencyKeys.set(storageKey, key);
    try {
      localStorage.setItem(storageKey, key);
    } catch {
      // The in-memory key still covers retries until this page is closed.
    }
  }
  return key;
}

function clearPaymentIdempotencyKey(holdId) {
  const storageKey = `seatbook-payment-idempotency-${holdId}`;
  idempotencyKeys.delete(storageKey);
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // Nothing else is needed for an in-memory-only key.
  }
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
