import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("seat inventory, ownership, expiry, and confirmation retries", {
  skip: !process.env.TEST_DATABASE_URL && "Set TEST_DATABASE_URL to run PostgreSQL integration tests.",
}, async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  process.env.HOLD_TTL_SECONDS = "1";
  process.env.PORT = "0";

  const { pool } = await import("../src/db.js");
  const { app } = await import("../src/server.js");
  const schema = await import("node:fs/promises").then(({ readFile }) =>
    readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
  let server;
  let schemaReady = false;
  const userIds = [];
  const eventIds = [];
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
    const token = response.headers.get("set-cookie").split(";")[0];
    userIds.push(body.user.id);
    return token;
  }

  try {
    await pool.query(schema);
    schemaReady = true;
    server = app.listen(0);
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    const emails = [`${randomUUID()}@example.test`, `${randomUUID()}@example.test`];
    const [firstUser, secondUser] = await Promise.all(emails.map(signup));
    const created = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ name: "One seat only", capacity: 1 }),
    });
    assert.equal(created.response.status, 201);
    const eventId = created.body.event.id;
    eventIds.push(eventId);

    const claims = await Promise.all([
      request(`/api/events/${eventId}/holds`, {
        token: firstUser, method: "POST", body: JSON.stringify({ seats: 1 }),
      }),
      request(`/api/events/${eventId}/holds`, {
        token: secondUser, method: "POST", body: JSON.stringify({ seats: 1 }),
      }),
    ]);
    assert.deepEqual(claims.map(({ response }) => response.status).sort(), [201, 409]);
    const hold = claims.find(({ response }) => response.status === 201).body.hold;
    const holdOwner = claims[0].response.status === 201 ? firstUser : secondUser;
    const otherUser = holdOwner === firstUser ? secondUser : firstUser;

    const availability = await request("/api/events", { token: holdOwner });
    assert.equal(availability.body.events.find((event) => event.id === eventId).available, 0);
    assert.equal((await request(`/api/holds/${hold.id}/confirm`, {
      token: otherUser, method: "POST", headers: { "Idempotency-Key": "not-the-owner" },
    })).response.status, 404);
    assert.equal((await request(`/api/holds/${hold.id}`, {
      token: otherUser, method: "DELETE",
    })).response.status, 404);

    const headers = { "Idempotency-Key": "stable-confirm-key" };
    const firstConfirm = await request(`/api/holds/${hold.id}/confirm`, {
      token: holdOwner, method: "POST", headers,
    });
    const retry = await request(`/api/holds/${hold.id}/confirm`, {
      token: holdOwner, method: "POST", headers,
    });
    assert.equal(firstConfirm.response.status, 200);
    assert.equal(retry.body.booking.id, firstConfirm.body.booking.id);

    const bookingCancelled = await request(`/api/bookings/${firstConfirm.body.booking.id}`, {
      token: holdOwner, method: "DELETE",
    });
    assert.equal(bookingCancelled.response.status, 204);
    const availableAgain = await request("/api/events", { token: secondUser });
    assert.equal(availableAgain.body.events.find((event) => event.id === eventId).available, 1);

    const temporaryEvent = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ name: "Expiring hold", capacity: 1 }),
    });
    const expiringEventId = temporaryEvent.body.event.id;
    eventIds.push(expiringEventId);
    const temporaryHold = await request(`/api/events/${expiringEventId}/holds`, {
      token: firstUser, method: "POST", body: JSON.stringify({ seats: 1 }),
    });
    assert.equal(temporaryHold.response.status, 201);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const afterExpiry = await request(`/api/events/${expiringEventId}/holds`, {
      token: secondUser, method: "POST", body: JSON.stringify({ seats: 1 }),
    });
    assert.equal(afterExpiry.response.status, 201);
  } finally {
    if (schemaReady && eventIds.length) {
      await pool.query("DELETE FROM bookings WHERE event_id = ANY($1::bigint[])", [eventIds]);
      await pool.query("DELETE FROM holds WHERE event_id = ANY($1::bigint[])", [eventIds]);
      await pool.query("DELETE FROM events WHERE id = ANY($1::bigint[])", [eventIds]);
    }
    if (schemaReady && userIds.length) await pool.query("DELETE FROM users WHERE id = ANY($1::bigint[])", [userIds]);
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
