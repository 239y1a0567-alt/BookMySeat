import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("MongoDB booking inventory, ownership, expiry, and confirmation retries", {
  skip: !process.env.TEST_MONGODB_URI && "Set TEST_MONGODB_URI to an isolated replica-set database.",
}, async () => {
  const testUrl = new URL(process.env.TEST_MONGODB_URI);
  const databaseName = decodeURIComponent(testUrl.pathname.slice(1));
  assert.match(databaseName, /test/i, "TEST_MONGODB_URI must use a database name containing 'test'.");
  testUrl.pathname = `/${databaseName}_${randomUUID().replaceAll("-", "")}`;
  process.env.MONGODB_URI = testUrl.toString();
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  process.env.HOLD_TTL_SECONDS = "1";
  process.env.PORT = "0";

  const { connectDatabase, closeDatabase } = await import("../src/config/db.js");
  const mongoose = (await import("mongoose")).default;
  const { Booking, User } = await import("../src/mongo/models.js");
  const { app } = await import("../src/server.js");
  let server;
  let origin;

  async function request(path, { token, ...options } = {}) {
    const response = await fetch(`${origin}${path}`, {
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Cookie: token } : {}),
        ...(options.headers || {}),
      },
    });
    const body = response.status === 204 ? null : await response.json();
    return { response, body };
  }

  async function signup(email) {
    const { response, body } = await request("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email, password: "correct-horse-battery" }),
    });
    assert.equal(response.status, 201);
    return response.headers.get("set-cookie").split(";")[0];
  }

  try {
    await connectDatabase();
    server = app.listen(0);
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    const [firstUser, secondUser] = await Promise.all([
      signup(`${randomUUID()}@example.test`),
      signup(`${randomUUID()}@example.test`),
    ]);

    const cities = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Kochi", "Mumbai"];
    const cityDate = "2030-07-14";
    const cityEvents = [];
    for (const city of cities) {
      const createdCityEvent = await request("/api/events", {
        token: firstUser,
        method: "POST",
        body: JSON.stringify({
          name: `${city} city filter event`,
          capacity: 2,
          city,
          startsAt: `${cityDate}T12:00:00.000Z`,
        }),
      });
      assert.equal(createdCityEvent.response.status, 201);
      cityEvents.push(createdCityEvent.body.event);
    }
    const differentDateEvent = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({
        name: "Hyderabad date filter event",
        capacity: 2,
        city: "Hyderabad",
        startsAt: "2030-07-15T12:00:00.000Z",
      }),
    });
    assert.equal(differentDateEvent.response.status, 201);

    for (const city of cities) {
      const cityResult = await request(`/api/events?city=${encodeURIComponent(city)}`, { token: firstUser });
      assert.ok(cityResult.body.events.length > 0);
      assert.ok(cityResult.body.events.every((event) => event.city === city));
    }
    assert.equal(
      (await request(`/api/events?city=bengaluru&date=${cityDate}`, { token: firstUser })).body.events[0].city,
      "Bengaluru",
    );
    assert.equal(
      (await request(`/api/events?city=Hyderabad&date=${cityDate}`, { token: firstUser })).body.events.length,
      1,
    );
    assert.deepEqual(
      (await request(`/api/events?city=Kochi&date=2030-07-15`, { token: firstUser })).body.events,
      [],
    );
    assert.equal((await request("/api/events?date=2030-02-30", { token: firstUser })).response.status, 400);

    const cityHold = await request(`/api/events/${cityEvents[0].id}/holds`, {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ seats: 1 }),
    });
    const cityBooking = await request(`/api/holds/${cityHold.body.hold.id}/confirm`, {
      token: firstUser,
      method: "POST",
      headers: { "Idempotency-Key": "city-history-booking" },
    });
    assert.equal(cityBooking.response.status, 200);
    const persistedCityBooking = await Booking.findById(cityBooking.body.booking.id).lean();
    assert.equal(persistedCityBooking.city, "Bengaluru");
    assert.equal(persistedCityBooking.startsAt.toISOString(), `${cityDate}T12:00:00.000Z`);
    const cityHistory = await request("/api/me/reservations", { token: firstUser });
    const historyBooking = cityHistory.body.reservations.find((item) => item.id === cityBooking.body.booking.id);
    assert.equal(historyBooking.city, "Bengaluru");
    assert.equal(new Date(historyBooking.starts_at).toISOString(), `${cityDate}T12:00:00.000Z`);

    const created = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ name: "One seat only", capacity: 1 }),
    });
    assert.equal(created.response.status, 201);
    const eventId = created.body.event.id;
    assert.equal((await request(`/api/events/${eventId}/holds`, {
      token: firstUser, method: "POST", body: JSON.stringify({ seats: 2, seatNumbers: ["A1", "A1"] }),
    })).response.status, 400);
    assert.equal((await request(`/api/events/${eventId}/holds`, {
      token: firstUser, method: "POST", body: JSON.stringify({ seats: 1, seatNumbers: ["A2"] }),
    })).response.status, 400);
    assert.equal((await request(`/api/seats/${eventId}`, { token: firstUser })).body.seats[0].status, "available");

    const claims = await Promise.all([
      request(`/api/events/${eventId}/holds`, {
        token: firstUser, method: "POST", body: JSON.stringify({ seats: 1, seatNumbers: ["A1"] }),
      }),
      request(`/api/events/${eventId}/holds`, {
        token: secondUser, method: "POST", body: JSON.stringify({ seats: 1, seatNumbers: ["A1"] }),
      }),
    ]);
    assert.deepEqual(claims.map(({ response }) => response.status).sort(), [201, 409]);
    const winner = claims.find(({ response }) => response.status === 201);
    const hold = winner.body.hold;
    assert.deepEqual(hold.seat_numbers, ["A1"]);
    assert.ok(new Date(hold.expires_at).getTime() > new Date(hold.created_at).getTime());
    const holdOwner = winner === claims[0] ? firstUser : secondUser;
    const otherUser = holdOwner === firstUser ? secondUser : firstUser;
    assert.equal((await request(`/api/events/${eventId}/seats`, { token: holdOwner })).body.seats[0].status, "held");
    assert.equal((await request("/api/events", { token: holdOwner })).body.events.find((event) => event.id === eventId).available, 0);
    assert.equal((await request(`/api/holds/${hold.id}/confirm`, {
      token: otherUser, method: "POST", headers: { "Idempotency-Key": "not-the-owner" },
    })).response.status, 404);
    assert.equal((await request(`/api/holds/${hold.id}`, { token: otherUser, method: "DELETE" })).response.status, 404);

    const confirmHeaders = { "Idempotency-Key": "stable-confirm-key" };
    const firstConfirm = await request(`/api/holds/${hold.id}/confirm`, {
      token: holdOwner, method: "POST", headers: confirmHeaders,
    });
    const retry = await request("/api/bookings/confirm", {
      token: holdOwner,
      method: "POST",
      headers: confirmHeaders,
      body: JSON.stringify({ holdId: hold.id }),
    });
    assert.equal(firstConfirm.response.status, 200);
    assert.equal(retry.body.booking.id, firstConfirm.body.booking.id);
    assert.deepEqual(firstConfirm.body.booking.seat_numbers, ["A1"]);
    assert.equal((await request(`/api/bookings/${firstConfirm.body.booking.id}`, { token: holdOwner })).response.status, 200);
    assert.equal((await request(`/api/bookings/${firstConfirm.body.booking.id}`, { token: otherUser })).response.status, 404);
    assert.equal((await request(`/api/bookings/${firstConfirm.body.booking.id}`, {
      token: otherUser, method: "DELETE",
    })).response.status, 404);
    assert.equal((await request(`/api/events/${eventId}/seats`, { token: holdOwner })).body.seats[0].status, "booked");

    assert.equal((await request(`/api/bookings/${firstConfirm.body.booking.id}`, {
      token: holdOwner, method: "DELETE",
    })).response.status, 204);
    assert.equal((await request("/api/events", { token: secondUser })).body.events.find((event) => event.id === eventId).available, 1);
    assert.equal((await request(`/api/events/${eventId}/seats`, { token: secondUser })).body.seats[0].status, "available");

    const temporaryEvent = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ name: "Expiring hold", capacity: 1 }),
    });
    const expiringEventId = temporaryEvent.body.event.id;
    const temporaryHold = await request(`/api/events/${expiringEventId}/holds`, {
      token: firstUser, method: "POST", body: JSON.stringify({ seats: 1 }),
    });
    assert.equal(temporaryHold.response.status, 201);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const expiredConfirmation = await request(`/api/holds/${temporaryHold.body.hold.id}/confirm`, {
      token: firstUser, method: "POST", headers: { "Idempotency-Key": "expired-hold-key" },
    });
    assert.equal(expiredConfirmation.response.status, 409);
    const expiredReservation = await request("/api/me/reservations", { token: firstUser });
    const expired = expiredReservation.body.reservations.find((item) => item.id === temporaryHold.body.hold.id);
    assert.equal(expired.status, "expired");
    assert.ok(Number.isFinite(new Date(expiredReservation.body.server_time).getTime()));
    assert.equal((await request("/api/events", { token: secondUser })).body.events.find((event) => event.id === expiringEventId).available, 1);
    const rebooked = await request(`/api/events/${expiringEventId}/holds`, {
      token: secondUser, method: "POST", body: JSON.stringify({ seats: 1 }),
    });
    assert.equal(rebooked.response.status, 201);
    const refreshedReservations = await request("/api/me/reservations", { token: secondUser });
    const stillSameHold = refreshedReservations.body.reservations.find((item) => item.id === rebooked.body.hold.id);
    assert.equal(new Date(stillSameHold.expires_at).getTime(), new Date(rebooked.body.hold.expires_at).getTime());
    assert.equal((await request(`/api/holds/${rebooked.body.hold.id}`, {
      token: secondUser, method: "DELETE",
    })).response.status, 204);
    assert.equal((await request(`/api/events/${expiringEventId}/seats`, { token: secondUser })).body.seats[0].status, "available");

    const layoutEvent = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ name: "Configurable rows", capacity: 7, seatsPerRow: 3 }),
    });
    const layoutMap = await request(`/api/events/${layoutEvent.body.event.id}/seats`, { token: firstUser });
    assert.deepEqual(layoutMap.body.seats.map((seat) => seat.label), [
      "A1", "A2", "A3", "B1", "B2", "B3", "C1",
    ]);

    const pagedEvent = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ name: "Paged seating", capacity: 123, seatsPerRow: 6 }),
    });
    const firstPage = await request(`/api/events/${pagedEvent.body.event.id}/seats?page=0`, { token: firstUser });
    const secondPage = await request(`/api/events/${pagedEvent.body.event.id}/seats?page=1`, { token: firstUser });
    assert.equal(firstPage.body.seats.length, 120);
    assert.equal(secondPage.body.seats[0].label, "U1");
    assert.equal(secondPage.body.pageCount, 2);

    const generalEvent = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({
        name: "General admission inventory",
        capacity: 3,
        seatingMode: "general",
        city: "Hyderabad",
        venue: "Test Arena",
        pricePerSeat: 25,
      }),
    });
    assert.equal(generalEvent.response.status, 201);
    const generalId = generalEvent.body.event.id;
    const metadata = await request(`/api/events/${generalId}`, { token: firstUser });
    assert.equal(metadata.body.event.seating_mode, "general");
    assert.equal(metadata.body.event.city, "Hyderabad");
    assert.equal(Number(metadata.body.event.price_per_seat), 25);
    assert.equal((await request("/api/admin/events", { token: firstUser })).response.status, 403);

    const generalHold = await request(`/api/events/${generalId}/holds`, {
      token: firstUser, method: "POST", body: JSON.stringify({ seats: 2 }),
    });
    assert.equal(generalHold.response.status, 201);
    assert.equal(generalHold.body.hold.seats, 2);
    assert.equal(generalHold.body.hold.seat_numbers.length, 2);
    assert.equal(new Set(generalHold.body.hold.seat_numbers).size, 2);
    assert.equal((await request(`/api/events/${generalId}/holds`, {
      token: secondUser, method: "POST", body: JSON.stringify({ seats: 2 }),
    })).response.status, 409);
    assert.equal((await request(`/api/holds/${generalHold.body.hold.id}`, {
      token: firstUser, method: "DELETE",
    })).response.status, 204);
    assert.equal((await request("/api/events", { token: secondUser })).body.events.find((event) => event.id === generalId).available, 3);

    const collections = await mongoose.connection.db.listCollections().toArray();
    const names = new Set(collections.map((item) => item.name));
    for (const name of ["users", "events", "categories", "venues", "seats", "bookings", "seatHolds", "payments"]) {
      assert.ok(names.has(name), `expected MongoDB collection ${name}`);
    }
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await closeDatabase();
  }
});
