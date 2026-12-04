import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

const h = React.createElement;

const categoryVisuals = {
  movies: { icon: "▣", image: "/images/events/demo-movie-te.jpg" },
  cricket: { icon: "◉", image: "/images/events/demo-cricket-international.jpg" },
  sports: { icon: "◈", image: "/images/events/demo-sport-football.jpg" },
  entertainment: { icon: "♫", image: "/images/events/demo-ent-live-music.jpg" },
  "other-events": { icon: "✦", image: "/images/events/demo-other-tech.jpg" },
};

function categoryVisual(event) {
  const slug = event.parent_category_slug || event.category_slug;
  return categoryVisuals[slug] || categoryVisuals["other-events"];
}

function dateTimeLocal(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function displayDate(value) {
  if (!value) return "Date to be announced";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date to be announced";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

function priceText(event) {
  if (event.price_per_seat === null || event.price_per_seat === undefined) return null;
  const amount = Number(event.price_per_seat);
  if (!Number.isFinite(amount)) return null;
  const currency = /^[A-Z]{3}$/.test(event.currency || "") ? event.currency : "INR";
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
}

function EventCard({ event }) {
  const visual = categoryVisual(event);
  const price = priceText(event);
  const availability = Math.max(0, Number(event.available) || 0);
  const capacity = Math.max(0, Number(event.capacity) || 0);
  const percent = capacity ? Math.max(0, Math.min(100, availability / capacity * 100)) : 0;
  const [imageFailed, setImageFailed] = useState(false);
  return h("article", { className: "event-card catalog-event-card" },
    h("div", { className: `event-image-wrap catalog-event-cover ${imageFailed || !event.poster_url ? "image-fallback" : ""}` },
      event.poster_url && !imageFailed
        ? h("img", { className: "event-image", src: event.poster_url, alt: event.name, loading: "lazy", onError: () => setImageFailed(true) })
        : h("div", {
          className: "catalog-cover-fallback",
          "aria-hidden": true,
          style: { backgroundImage: `linear-gradient(180deg,rgba(8,12,20,.14),rgba(8,12,20,.78)),url("${visual.image}")` },
        }, h("span", null, visual.icon)),
      h("span", { className: "event-category" }, h("span", { "aria-hidden": true }, visual.icon), event.category_name || event.parent_category_name || "Event"),
      event.starts_at ? h("span", { className: "event-date" }, displayDate(event.starts_at)) : null,
      event.is_demo ? h("span", { className: "catalog-demo-badge" }, "DEMO") : null,
    ),
    h("div", { className: "event-card-body" },
      h("div", { className: "event-card-heading" },
        h("span", { className: "card-kicker" }, event.featured ? "FEATURED EXPERIENCE" : "LIVE INVENTORY"),
        h("span", { className: "card-arrow", "aria-hidden": true }, "↗"),
      ),
      h("h3", null, event.name),
      h("p", { className: "event-host" }, event.is_demo ? "Sample listing · replaceable by an administrator" : `Hosted by ${event.organizer_email || "SeatBook organizer"}`),
      h("p", { className: "event-venue" }, `${event.venue || "Venue to be announced"}${event.city ? ` · ${event.city}` : ""}`),
      price ? h("p", { className: "event-price" }, `From ${price}`) : null,
      event.offer_label ? h("span", { className: "catalog-offer" }, event.offer_label) : null,
      h("div", { className: "seat-meter" },
        h("div", { className: "seat-meter-label" }, h("span", null, "Tickets available"), h("strong", null, `${availability} / ${capacity}`)),
        h("div", { className: "seat-track", role: "progressbar", "aria-label": "Available seats", "aria-valuemin": 0, "aria-valuemax": capacity, "aria-valuenow": availability }, h("span", { style: { width: `${percent}%` } })),
      ),
      h("button", { className: "event-book-button", type: "button", "data-view-event": String(event.id), disabled: availability < 1 },
        h("span", null, availability < 1 ? "Fully booked" : "View event"),
        h("span", { className: "button-arrow", "aria-hidden": true }, "→"),
      ),
    ),
  );
}

function Catalog({ data }) {
  const [category, setCategory] = useState("all");
  const [subcategory, setSubcategory] = useState("all");
  const [city, setCity] = useState(data?.city || "all");
  const [dateFilter, setDateFilter] = useState(data?.date || "");
  const [sort, setSort] = useState("upcoming");
  const events = data?.events || [];
  const categories = data?.categories || [];
  const query = (data?.query || "").trim().toLowerCase();
  const parents = categories.filter((item) => !item.parent_id);
  const children = categories.filter((item) => item.parent_id);
  const activeParent = parents.find((item) => item.slug === category);
  const cities = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Kochi", "Mumbai"];

  useEffect(() => {
    setCity(data?.city || "all");
    setDateFilter(data?.date || "");
  }, [data?.city, data?.date]);

  const updateCity = (value) => {
    setCity(value);
    window.seatBookFilterEvents?.({ city: value, date: dateFilter });
  };
  const updateDate = (value) => {
    setDateFilter(value);
    window.seatBookFilterEvents?.({ city, date: value });
  };
  const clearCityAndDate = () => {
    setCity("all");
    setDateFilter("");
    window.seatBookFilterEvents?.({ city: "all", date: "" });
  };

  const filtered = useMemo(() => {
    let result = events.filter((event) => {
      const matchesSearch = !query || `${event.name} ${event.description || ""} ${event.venue || ""} ${event.city || ""}`.toLowerCase().includes(query);
      const matchesParent = category === "all" || event.parent_category_slug === category || (!event.parent_category_slug && event.category_slug === category);
      const matchesChild = subcategory === "all" || event.category_slug === subcategory;
      const matchesCity = city === "all" || event.city === city;
      const starts = event.starts_at ? new Date(event.starts_at) : null;
      const matchesDate = !dateFilter || (starts && !Number.isNaN(starts.getTime()) && starts.toISOString().slice(0, 10) === dateFilter);
      return matchesSearch && matchesParent && matchesChild && matchesCity && matchesDate;
    });
    result = [...result].sort((a, b) => {
      if (sort === "popular") return Number(b.booked_seats || 0) - Number(a.booked_seats || 0) || Number(a.available) - Number(b.available);
      if (sort === "price") return Number(a.price_per_seat ?? Number.MAX_SAFE_INTEGER) - Number(b.price_per_seat ?? Number.MAX_SAFE_INTEGER);
      const firstDate = a.starts_at ? new Date(a.starts_at).getTime() : Number.MAX_SAFE_INTEGER;
      const secondDate = b.starts_at ? new Date(b.starts_at).getTime() : Number.MAX_SAFE_INTEGER;
      return firstDate - secondDate;
    });
    return result;
  }, [events, query, category, subcategory, city, dateFilter, sort]);

  const featured = filtered.filter((event) => event.featured).slice(0, 4);
  const shelves = category === "all" && !query && subcategory === "all" && city === "all" && !dateFilter
    ? parents.map((parent) => ({ parent, events: filtered.filter((event) => event.parent_category_slug === parent.slug).slice(0, 4) })).filter((shelf) => shelf.events.length)
    : [];

  return h(React.Fragment, null,
    h("div", { className: "catalog-toolbar" },
      h("div", { className: "category-filters", role: "group", "aria-label": "Event categories" },
        h("button", { type: "button", className: `filter-chip ${category === "all" ? "selected" : ""}`, "aria-pressed": category === "all", onClick: () => { setCategory("all"); setSubcategory("all"); } }, "All events"),
        parents.map((item) => {
          const visual = categoryVisuals[item.slug] || categoryVisuals["other-events"];
          return h("button", { key: item.id, type: "button", className: `filter-chip ${category === item.slug ? "selected" : ""}`, "aria-pressed": category === item.slug, onClick: () => { setCategory(item.slug); setSubcategory("all"); } },
            h("span", { "aria-hidden": true }, visual.icon), item.name,
          );
        }),
      ),
      h("div", { className: "catalog-filters" },
        h("label", null, "City", h("select", { value: city, onChange: (event) => updateCity(event.target.value) },
          h("option", { value: "all" }, "All Cities"), cities.map((value) => h("option", { key: value, value }, value)),
        )),
        h("label", null, "Date", h("input", { type: "date", value: dateFilter, onChange: (event) => updateDate(event.target.value) })),
        h("label", null, "Sort by", h("select", { value: sort, onChange: (event) => setSort(event.target.value) },
          h("option", { value: "upcoming" }, "Upcoming"), h("option", { value: "popular" }, "Popularity"), h("option", { value: "price" }, "Price"),
        )),
      ),
    ),
    activeParent && children.some((item) => item.parent_id === activeParent.id)
      ? h("div", { className: "subcategory-filters", role: "group", "aria-label": `${activeParent.name} subcategories` },
        h("button", { type: "button", className: `filter-chip ${subcategory === "all" ? "selected" : ""}`, "aria-pressed": subcategory === "all", onClick: () => setSubcategory("all") }, `All ${activeParent.name}`),
        children.filter((item) => item.parent_id === activeParent.id).map((item) =>
          h("button", { key: item.id, type: "button", className: `filter-chip ${subcategory === item.slug ? "selected" : ""}`, "aria-pressed": subcategory === item.slug, onClick: () => setSubcategory(item.slug) }, item.name),
        ),
      )
      : null,
    h("div", { className: "catalog-results-heading" },
      h("p", { className: "eyebrow" }, query || category !== "all" ? "YOUR NEXT EXPERIENCE" : "CURATED FOR YOUR NEXT DAY OUT"),
      h("span", { className: "catalog-city-indicator", "aria-live": "polite" }, `Showing ${city === "all" ? "all cities" : city}${dateFilter ? ` · ${dateFilter}` : ""}`),
      h("span", null, `${filtered.length} event${filtered.length === 1 ? "" : "s"}`),
    ),
    featured.length && category === "all" && !query && subcategory === "all"
      ? h("section", { className: "catalog-shelf" }, h("div", { className: "catalog-shelf-heading" }, h("h3", null, "Trending now"), h("span", null, "A little something for your calendar")), h("div", { className: "event-grid" }, featured.map((event) => h(EventCard, { key: event.id, event })))
      )
      : null,
    shelves.length
      ? shelves.map((shelf) => h("section", { key: shelf.parent.id, className: "catalog-shelf" },
        h("div", { className: "catalog-shelf-heading" }, h("h3", null, shelf.parent.name), h("button", { type: "button", className: "catalog-see-all", onClick: () => { setCategory(shelf.parent.slug); setSubcategory("all"); } }, "Explore category →")),
        h("div", { className: "event-grid" }, shelf.events.map((event) => h(EventCard, { key: event.id, event }))),
      ))
      : h("div", { className: "event-grid catalog-main-grid" },
        filtered.length
          ? filtered.map((event) => h(EventCard, { key: event.id, event }))
          : h("div", { className: "empty-state" },
            h("span", { className: "empty-icon", "aria-hidden": true }, "⌕"),
            h("h3", null, city !== "all" ? "No events available in this city" : "No events match those filters"),
            h("p", null, city !== "all" && dateFilter
              ? `There are no events in ${city} on ${dateFilter}. Try another date or city.`
              : city !== "all" ? `There are no current listings in ${city}. Try another date or choose a different city.`
                : "Try another category, city, or date."),
            h("button", {
              className: "text-action",
              type: "button",
              "data-clear-search": "",
              onClick: clearCityAndDate,
            }, "Clear filters"),
          ),
      ),
  );
}

function CatalogRoot() {
  const [data, setData] = useState({ events: [], categories: [], query: "" });
  useEffect(() => {
    window.seatBookUpdateCatalog = setData;
    return () => { delete window.seatBookUpdateCatalog; };
  }, []);
  return h(Catalog, { data });
}

const adminEmpty = {
  name: "", capacity: 100, seatsPerRow: 6, categoryId: "", description: "",
  imageUrl: "", venue: "", city: "", startsAt: "", endsAt: "", pricePerSeat: "",
  currency: "INR", seatingMode: "reserved", offerLabel: "",
};

async function adminRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.body && typeof options.body === "string" ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
  });
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Admin request failed.");
  return result;
}

function AdminDashboard({ data }) {
  const [form, setForm] = useState(adminEmpty);
  const [editingId, setEditingId] = useState(null);
  const [status, setStatus] = useState("published");
  const [featured, setFeatured] = useState(false);
  const [demo, setDemo] = useState(false);
  const [bookings, setBookings] = useState([]);
  const [payments, setPayments] = useState([]);
  const [paymentSummary, setPaymentSummary] = useState({ revenue_minor: 0, tickets_sold: 0, successful: 0, pending: 0, failed: 0 });
  const [eventDateFilter, setEventDateFilter] = useState("");
  const [bookingDateFilter, setBookingDateFilter] = useState("");
  const [paymentStatusFilter, setPaymentStatusFilter] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const categories = data?.categories || [];
  const [adminEvents, setAdminEvents] = useState(data?.events || []);
  const events = adminEvents;
  const categoryChoices = categories;
  const categoryTitle = (event) => [event.parent_category_name, event.category_name].filter(Boolean).join(" / ") || "Uncategorized";

  async function loadBookings() {
    try {
      const query = new URLSearchParams();
      if (eventDateFilter) query.set("eventDate", eventDateFilter);
      if (bookingDateFilter) query.set("bookingDate", bookingDateFilter);
      const suffix = query.toString();
      const result = await adminRequest(`/api/admin/bookings${suffix ? `?${suffix}` : ""}`);
      setBookings(result.reservations);
    } catch (error) {
      setMessage(error.message);
    }
  }
  async function loadPayments() {
    try {
      const query = new URLSearchParams();
      if (eventDateFilter) query.set("eventDate", eventDateFilter);
      if (bookingDateFilter) query.set("bookingDate", bookingDateFilter);
      if (paymentStatusFilter) query.set("status", paymentStatusFilter);
      const suffix = query.toString();
      const result = await adminRequest(`/api/admin/payments${suffix ? `?${suffix}` : ""}`);
      setPayments(result.payments);
      setPaymentSummary(result.summary);
    } catch (error) {
      setMessage(error.message);
    }
  }
  async function loadAdminEvents() {
    try {
      const result = await adminRequest("/api/admin/events");
      setAdminEvents(result.events);
    } catch (error) {
      setMessage(error.message);
    }
  }
  useEffect(() => { loadBookings(); loadPayments(); loadAdminEvents(); }, []);
  useEffect(() => {
    window.seatBookRefreshAdmin = async () => {
      await Promise.all([loadBookings(), loadPayments(), loadAdminEvents()]);
    };
    return () => { delete window.seatBookRefreshAdmin; };
  }, []);
  useEffect(() => {
    if (!adminEvents.length && data?.events?.length) setAdminEvents(data.events);
  }, [data?.events]);

  function updateField(event) {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
  }
  function editEvent(event) {
    setEditingId(event.id);
    setStatus(event.status || "published");
    setFeatured(Boolean(event.featured));
    setDemo(Boolean(event.is_demo));
    setForm({
      name: event.name || "",
      capacity: event.capacity,
      seatsPerRow: event.seats_per_row || 6,
      categoryId: event.category_id || "",
      description: event.description || "",
      imageUrl: event.image_url || "",
      venue: event.venue || "",
      city: event.city || "",
      startsAt: event.starts_at ? dateTimeLocal(event.starts_at) : "",
      endsAt: event.ends_at ? dateTimeLocal(event.ends_at) : "",
      pricePerSeat: event.price_per_seat ?? "",
      currency: event.currency || "INR",
      seatingMode: event.seating_mode || "reserved",
      offerLabel: event.offer_label || "",
    });
    document.querySelector("#admin-dashboard")?.scrollIntoView({ behavior: "smooth" });
  }
  function resetForm() {
    setForm(adminEmpty);
    setEditingId(null);
    setStatus("published");
    setFeatured(false);
    setDemo(false);
  }
  async function submitEvent(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const payload = {
      ...form,
      capacity: Number(form.capacity),
      seatsPerRow: Number(form.seatsPerRow),
      categoryId: form.categoryId ? Number(form.categoryId) : null,
      pricePerSeat: form.pricePerSeat === "" ? null : Number(form.pricePerSeat),
      startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : null,
      endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null,
      status,
      featured,
      isDemo: demo,
    };
    try {
      const result = await adminRequest(editingId ? `/api/admin/events/${editingId}` : "/api/admin/events", {
        method: editingId ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
      if (result?.event?.id) setEditingId(result.event.id);
      setMessage(editingId ? "Event updated." : "Event created.");
      resetForm();
      await Promise.all([window.seatBookRefresh?.(), loadAdminEvents()]);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }
  async function uploadPoster(eventId, file) {
    if (!file) return;
    setBusy(true);
    try {
      await adminRequest(`/api/admin/events/${eventId}/poster`, {
        method: "PUT",
        headers: { "Content-Type": file.type },
        body: file,
      });
      setMessage("Poster uploaded.");
      await Promise.all([window.seatBookRefresh?.(), loadAdminEvents()]);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }
  async function deleteEvent(eventId) {
    if (!window.confirm("Cancel this event? Active reservations must be cancelled first.")) return;
    setBusy(true);
    try {
      await adminRequest(`/api/admin/events/${eventId}`, { method: "DELETE" });
      setMessage("Event cancelled.");
      await Promise.all([window.seatBookRefresh?.(), loadAdminEvents()]);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }
  async function cancelBooking(bookingId) {
    setBusy(true);
    try {
      await adminRequest(`/api/admin/bookings/${bookingId}/cancel`, { method: "POST" });
      setMessage("Booking cancelled and inventory released.");
      await Promise.all([loadBookings(), window.seatBookRefresh?.(), loadAdminEvents()]);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  return h("div", { className: "admin-panel" },
    h("div", { className: "admin-heading" }, h("div", null, h("p", { className: "eyebrow" }, "EVENT OPERATIONS"), h("h2", null, "Admin dashboard"), h("p", null, "Manage published listings, schedules, posters, capacity, and reservations.")), h("button", { type: "button", className: "button button-quiet", onClick: () => window.seatBookRefreshAdmin?.() }, "Refresh data ↻")),
    message ? h("p", { className: "admin-message", role: "status" }, message) : null,
    h("div", { className: "admin-columns" },
      h("form", { className: "admin-event-form", onSubmit: submitEvent },
        h("h3", null, editingId ? "Edit event" : "Create event"),
        h("label", null, "Event name", h("input", { name: "name", value: form.name, onChange: updateField, maxLength: 160, required: true })),
        h("div", { className: "admin-field-row" },
          h("label", null, "Capacity", h("input", { name: "capacity", type: "number", min: 1, max: 1000000, value: form.capacity, onChange: updateField, required: true })),
          h("label", null, "Seats per row", h("input", { name: "seatsPerRow", type: "number", min: 2, max: 12, value: form.seatsPerRow, onChange: updateField, required: true })),
        ),
        h("label", null, "Category", h("select", { name: "categoryId", value: form.categoryId, onChange: updateField }, h("option", { value: "" }, "Select category"), categoryChoices.map((item) => h("option", { key: item.id, value: item.id }, item.parent_name ? `${item.parent_name} / ${item.name}` : item.name)))),
        h("label", null, "Description", h("textarea", { name: "description", value: form.description, onChange: updateField, rows: 3, maxLength: 10000 })),
        h("label", null, "Poster image URL (HTTPS)", h("input", { name: "imageUrl", type: "url", value: form.imageUrl, onChange: updateField, placeholder: "https://..." })),
        h("div", { className: "admin-field-row" },
          h("label", null, "Venue", h("input", { name: "venue", value: form.venue, onChange: updateField, maxLength: 200 })),
          h("label", null, "City", h("input", { name: "city", value: form.city, onChange: updateField, maxLength: 120 })),
        ),
        h("div", { className: "admin-field-row" },
          h("label", null, "Date & time", h("input", { name: "startsAt", type: "datetime-local", value: form.startsAt, onChange: updateField })),
          h("label", null, "End date & time", h("input", { name: "endsAt", type: "datetime-local", value: form.endsAt, onChange: updateField })),
        ),
        h("div", { className: "admin-field-row" },
          h("label", null, "Ticket price", h("input", { name: "pricePerSeat", type: "number", min: 0, step: "0.01", value: form.pricePerSeat, onChange: updateField })),
        ),
        h("div", { className: "admin-field-row" },
          h("label", null, "Currency", h("input", { name: "currency", value: form.currency, onChange: updateField, maxLength: 3 })),
          h("label", null, "Booking type", h("select", { name: "seatingMode", value: form.seatingMode, onChange: updateField }, h("option", { value: "reserved" }, "Assigned seats"), h("option", { value: "general" }, "General admission"))),
        ),
        h("label", null, "Offer label", h("input", { name: "offerLabel", value: form.offerLabel, onChange: updateField, maxLength: 100 })),
        h("div", { className: "admin-field-row" },
          h("label", null, "Visibility", h("select", { value: status, onChange: (event) => setStatus(event.target.value) }, h("option", { value: "draft" }, "Draft"), h("option", { value: "published" }, "Published"), h("option", { value: "cancelled" }, "Cancelled"))),
          h("label", { className: "admin-checkbox" }, h("input", { type: "checkbox", checked: featured, onChange: (event) => setFeatured(event.target.checked) }), "Featured"),
          h("label", { className: "admin-checkbox" }, h("input", { type: "checkbox", checked: demo, onChange: (event) => setDemo(event.target.checked) }), "Demo data"),
        ),
        h("div", { className: "summary-actions" }, h("button", { className: "button button-accent", type: "submit", disabled: busy }, busy ? "Saving…" : editingId ? "Save changes" : "Create event"), editingId ? h("button", { className: "button button-quiet", type: "button", onClick: resetForm }, "Cancel edit") : null),
      ),
      h("section", { className: "admin-list" }, h("h3", null, `Events (${events.length})`),
        events.length ? events.map((event) => h("article", { className: "admin-event-row", key: event.id },
          h("div", null, h("strong", null, event.name), h("span", null, `${categoryTitle(event)} · ${event.city || "No city"} · ${event.available}/${event.capacity} available · ${event.status}`)),
          h("div", { className: "admin-row-actions" },
            h("button", { type: "button", className: "text-action", onClick: () => editEvent(event) }, "Edit"),
            h("label", { className: "admin-upload" }, "Poster", h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", disabled: busy, onChange: (inputEvent) => uploadPoster(event.id, inputEvent.target.files?.[0]) })),
            event.status !== "cancelled" ? h("button", { type: "button", className: "text-action danger-action", disabled: busy, onClick: () => deleteEvent(event.id) }, "Cancel event") : null,
          ),
        )) : h("p", { className: "admin-empty" }, "No events yet."),
      ),
    ),
    h("section", { className: "admin-bookings" },
      h("div", { className: "admin-subheading" }, h("h3", null, "Customer bookings and payments")),
      h("div", { className: "admin-payment-filters" },
        h("label", null, "Event date", h("input", { type: "date", value: eventDateFilter, onChange: (event) => setEventDateFilter(event.target.value) })),
        h("label", null, "Booking date", h("input", { type: "date", value: bookingDateFilter, onChange: (event) => setBookingDateFilter(event.target.value) })),
        h("label", null, "Payment status", h("select", { value: paymentStatusFilter, onChange: (event) => setPaymentStatusFilter(event.target.value) },
          h("option", { value: "" }, "All statuses"),
          ["pending", "captured", "failed", "refunded", "refund_required", "refund_failed"].map((value) => h("option", { key: value, value }, value.replaceAll("_", " "))),
        )),
        h("button", { type: "button", className: "button button-quiet", onClick: () => { loadBookings(); loadPayments(); } }, "Apply filters"),
      ),
      h("div", { className: "admin-payment-metrics" },
        h("article", null, h("span", null, "Captured revenue"), h("strong", null, formatMinor(paymentSummary.revenue_minor))),
        h("article", null, h("span", null, "Tickets sold"), h("strong", null, paymentSummary.tickets_sold)),
        h("article", null, h("span", null, "Successful / pending / failed"), h("strong", null, `${paymentSummary.successful} / ${paymentSummary.pending} / ${paymentSummary.failed}`)),
      ),
      h("div", { className: "admin-subheading" }, h("h4", null, `Bookings (${bookings.length})`), h("button", { type: "button", className: "text-action", onClick: loadBookings }, "Refresh bookings")),
      bookings.length ? h("div", { className: "admin-booking-list" }, bookings.map((item) => h("article", { key: `${item.kind}-${item.id}`, className: "admin-booking-row" },
        h("div", null, h("strong", null, item.event_name), h("span", null, `${item.user_email} · ${item.city || "No city"} · event ${item.starts_at ? formatDate(item.starts_at) : "date not set"} · booked ${formatDate(item.booked_at || item.created_at)} · ${item.seats} ticket${Number(item.seats) === 1 ? "" : "s"} · ${item.kind} · ${item.status}${item.kind === "booking" ? ` · ${item.payment_status} · ${formatMinor(item.amount_minor || 0, item.currency)}` : ""}${item.confirmation_id ? ` · ${item.confirmation_id}` : ""}`)),
        item.kind === "booking" && item.status === "confirmed" ? h("button", { type: "button", className: "text-action danger-action", disabled: busy, onClick: () => cancelBooking(item.id) }, "Cancel booking") : null,
      ))) : h("p", { className: "admin-empty" }, "No reservations found."),
      h("div", { className: "admin-subheading" }, h("h4", null, `Payment transactions (${payments.length})`), h("button", { type: "button", className: "text-action", onClick: loadPayments }, "Refresh payments")),
      payments.length ? h("div", { className: "admin-booking-list" }, payments.map((payment) => h("article", { key: payment.id, className: "admin-booking-row" },
        h("div", null, h("strong", null, `${payment.event_name || "SeatBook event"} · ${formatMinor(payment.amount_minor, payment.currency)}`), h("span", null, `${payment.status} · ${payment.city || "No city"} · event ${payment.event_date ? formatDate(payment.event_date) : "date not set"} · booked ${formatDate(payment.booking_date)} · ${payment.order_id || "order pending"}${payment.payment_id ? ` · ${payment.payment_id}` : ""}`)),
      ))) : h("p", { className: "admin-empty" }, "No payment transactions match these filters."),
    ),
  );
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function formatMinor(amount, currency = "INR") {
  const value = Number(amount);
  if (!Number.isSafeInteger(value) || !/^[A-Z]{3}$/.test(currency || "")) return "—";
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value / 100);
}

function AdminRoot() {
  const [data, setData] = useState({ events: [], categories: [] });
  useEffect(() => {
    window.seatBookUpdateAdmin = (nextData) => {
      setData(nextData);
    };
    return () => { delete window.seatBookUpdateAdmin; };
  }, []);
  return h(AdminDashboard, { data });
}

createRoot(document.getElementById("events")).render(h(CatalogRoot));
createRoot(document.getElementById("admin-root")).render(h(AdminRoot));
