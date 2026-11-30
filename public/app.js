const authSection = document.querySelector("#auth-section");
const signedIn = document.querySelector("#signed-in");
const authForm = document.querySelector("#auth-form");
const authToggle = document.querySelector("#auth-toggle");
const authSubmit = document.querySelector("#auth-submit");
const notice = document.querySelector("#notice");
let user = null;
let signupMode = false;
let noticeTimer;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function notify(message) {
  notice.textContent = message;
  notice.classList.add("visible");
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.classList.remove("visible"), 3500);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Request failed.");
  return result;
}

function renderSession() {
  authSection.hidden = Boolean(user);
  signedIn.hidden = !user;
  document.querySelector("#account-actions").innerHTML = user
    ? `<span class="account-email">${escapeHtml(user.email)}</span><button class="outline-button" id="logout">Log out</button>`
    : "";
  document.querySelector("#logout")?.addEventListener("click", async () => {
    await api("/api/auth/logout", { method: "POST" });
    user = null;
    renderSession();
  });
  if (user) refresh();
}

authToggle.addEventListener("click", () => {
  signupMode = !signupMode;
  authSubmit.textContent = signupMode ? "Create account" : "Log in";
  authForm.querySelector('input[name="password"]').autocomplete = signupMode ? "new-password" : "current-password";
  authToggle.textContent = signupMode ? "Already have an account? Log in" : "Need an account? Sign up";
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(authForm));
  try {
    const result = await api(`/api/auth/${signupMode ? "signup" : "login"}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    user = result.user;
    authForm.reset();
    renderSession();
    notify(signupMode ? "Account created. Welcome to Seatbook." : "You're signed in.");
  } catch (error) {
    notify(error.message);
  }
});

document.querySelector("#event-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  data.capacity = Number(data.capacity);
  try {
    await api("/api/events", { method: "POST", body: JSON.stringify(data) });
    form.reset();
    notify("Event created.");
    await refresh();
  } catch (error) {
    notify(error.message);
  }
});

document.querySelector("#events").addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-hold-form]");
  if (!form) return;
  event.preventDefault();
  const eventId = form.dataset.eventId;
  const seats = Number(new FormData(form).get("seats"));
  try {
    await api(`/api/events/${eventId}/holds`, { method: "POST", body: JSON.stringify({ seats }) });
    notify("Seats held. Confirm before the timer runs out.");
    await refresh();
  } catch (error) {
    notify(error.message);
  }
});

document.querySelector("#reservations").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, id, kind } = button.dataset;
  try {
    if (action === "confirm") {
      const keyName = `seatbook-idempotency-${id}`;
      const key = localStorage.getItem(keyName) || crypto.randomUUID();
      localStorage.setItem(keyName, key);
      await api(`/api/holds/${id}/confirm`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
      });
      notify("Booking confirmed.");
    } else {
      await api(`/api/${kind === "hold" ? "holds" : "bookings"}/${id}`, { method: "DELETE" });
      notify(kind === "hold" ? "Hold cancelled." : "Booking cancelled.");
    }
    await refresh();
  } catch (error) {
    notify(error.message);
    await refresh();
  }
});

async function refresh() {
  try {
    const [eventResult, reservationResult] = await Promise.all([
      api("/api/events"),
      api("/api/me/reservations"),
    ]);
    renderEvents(eventResult.events);
    renderReservations(reservationResult.reservations);
  } catch (error) {
    notify(error.message);
  }
}

function renderEvents(events) {
  const root = document.querySelector("#events");
  if (!events.length) {
    root.innerHTML = '<div class="empty">No events yet. Create the first one above.</div>';
    return;
  }
  root.innerHTML = events.map((event) => {
    const available = Math.max(0, Number(event.available));
    const percent = event.capacity ? Math.max(0, Math.min(100, available / event.capacity * 100)) : 0;
    return `<article class="event-card">
      <h3>${escapeHtml(event.name)}</h3>
      <span class="organizer">Hosted by ${escapeHtml(event.organizer_email)}</span>
      <div class="availability"><span>Availability</span><strong>${available} / ${event.capacity} seats</strong></div>
      <div class="availability-bar"><span style="width:${percent}%"></span></div>
      <form class="event-actions" data-hold-form data-event-id="${escapeHtml(event.id)}">
        <label>Seats<input name="seats" type="number" min="1" max="${available}" value="1" required ${available < 1 ? "disabled" : ""}></label>
        <button class="primary" type="submit" ${available < 1 ? "disabled" : ""}>Hold seats</button>
      </form>
    </article>`;
  }).join("");
}

function renderReservations(reservations) {
  const root = document.querySelector("#reservations");
  if (!reservations.length) {
    root.innerHTML = '<div class="empty">Your holds and bookings will show up here.</div>';
    return;
  }
  root.innerHTML = reservations.map((item) => {
    const isHold = item.kind === "hold";
    const status = isHold && item.status === "active" && new Date(item.expires_at) <= new Date()
      ? "expired" : item.status;
    const action = isHold && status === "active"
      ? `<button class="primary" data-action="confirm" data-kind="hold" data-id="${item.id}">Confirm</button>
         <button class="outline-button" data-action="cancel" data-kind="hold" data-id="${item.id}">Cancel</button>`
      : item.kind === "booking" && status === "confirmed"
        ? `<button class="outline-button" data-action="cancel" data-kind="booking" data-id="${item.id}">Cancel booking</button>`
        : "";
    const timeLabel = isHold && status === "active"
      ? `Hold expires in ${formatRemaining(item.expires_at)}`
      : new Date(item.created_at).toLocaleString();
    return `<article class="reservation">
      <div class="reservation-info">
        <div class="reservation-title">${escapeHtml(item.event_name)} · ${item.seats} seat${Number(item.seats) === 1 ? "" : "s"}</div>
        <div class="reservation-detail">${escapeHtml(timeLabel)}</div>
      </div>
      <span class="badge ${escapeHtml(status)}">${escapeHtml(isHold ? `Hold · ${status}` : status)}</span>
      ${action}
    </article>`;
  }).join("");
}

function formatRemaining(expiry) {
  const seconds = Math.max(0, Math.ceil((new Date(expiry).getTime() - Date.now()) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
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
