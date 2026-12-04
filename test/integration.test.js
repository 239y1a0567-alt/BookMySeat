import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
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
  process.env.RAZORPAY_KEY_ID = "rzp_test_seatbook";
  process.env.RAZORPAY_KEY_SECRET = randomUUID() + randomUUID();
  process.env.RAZORPAY_WEBHOOK_SECRET = randomUUID() + randomUUID();
  process.env.GST_PERCENT = "18";

  const { connectDatabase, closeDatabase } = await import("../src/config/db.js");
  const mongoose = (await import("mongoose")).default;
  const { Booking, Payment, User } = await import("../src/mongo/models.js");
  const { app } = await import("../src/server.js");
  const originalFetch = globalThis.fetch;
  const paymentById = new Map();
  let gatewayOrderNumber = 0;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.razorpay.com") return originalFetch(input, options);
    if (url.pathname === "/v1/orders" && options.method === "POST") {
      const requestBody = JSON.parse(options.body);
      const number = ++gatewayOrderNumber;
      const order = {
        id: `order_test_${number}`,
        amount: requestBody.amount,
        currency: requestBody.currency,
      };
      paymentById.set(`pay_test_${number}`, {
        id: `pay_test_${number}`,
        order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        method: number === 1 ? "upi" : "card",
        status: "captured",
        captured: true,
        created_at: Math.floor(Date.now() / 1000),
      });
      return new Response(JSON.stringify(order), { status: 200 });
    }
    const paymentMatch = url.pathname.match(/^\/v1\/payments\/([^/]+)$/);
    if (paymentMatch && options.method !== "POST") {
      const payment = paymentById.get(decodeURIComponent(paymentMatch[1]));
      return new Response(JSON.stringify(payment || { error: "not_found" }), { status: payment ? 200 : 404 });
    }
    const refundMatch = url.pathname.match(/^\/v1\/payments\/([^/]+)\/refund$/);
    if (refundMatch && options.method === "POST") {
      return new Response(JSON.stringify({ id: `rfnd_${decodeURIComponent(refundMatch[1])}` }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "unexpected_mock_request" }), { status: 404 });
  };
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
    const health = await request("/healthz");
    assert.equal(health.response.status, 200);
    assert.deepEqual(health.body, { status: "ok", database: "connected" });
    const firstEmail = `${randomUUID()}@example.test`;
    const secondEmail = `${randomUUID()}@example.test`;
    const [firstUser, secondUser] = await Promise.all([signup(firstEmail), signup(secondEmail)]);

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

    const paidEvent = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({
        name: "Paid event",
        capacity: 3,
        seatingMode: "general",
        city: "Mumbai",
        venue: "Payment Test Hall",
        startsAt: "2030-07-14T18:00:00.000Z",
        endsAt: "2030-07-14T21:00:00.000Z",
        pricePerSeat: 125.5,
      }),
    });
    assert.equal(paidEvent.response.status, 201);
    const paidEventDates = await request(`/api/events/${paidEvent.body.event.id}/dates?city=Mumbai`, { token: firstUser });
    assert.equal(paidEventDates.body.dates.length, 1);
    assert.equal(paidEventDates.body.dates[0].event_date, "2030-07-14");
    assert.equal(paidEventDates.body.dates[0].ends_at, "2030-07-14T21:00:00.000Z");
    assert.deepEqual(
      (await request(`/api/events/${paidEvent.body.event.id}/dates?city=Delhi`, { token: firstUser })).body.dates,
      [],
    );
    const paidHold = await request(`/api/events/${paidEvent.body.event.id}/holds`, {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ seats: 2 }),
    });
    assert.equal(paidHold.response.status, 201);
    const paymentKey = "paid-event-order-retry";
    const orderRequest = () => request(`/api/holds/${paidHold.body.hold.id}/payments/order`, {
      token: firstUser,
      method: "POST",
      headers: { "Idempotency-Key": paymentKey },
    });
    const createdOrder = await orderRequest();
    assert.equal(createdOrder.response.status, 201);
    assert.equal(createdOrder.body.payment.amount, 29618);
    assert.equal(createdOrder.body.payment.subtotal, 25100);
    assert.equal(createdOrder.body.payment.tax, 4518);
    assert.equal((await orderRequest()).body.payment.order_id, createdOrder.body.payment.order_id);
    assert.equal(gatewayOrderNumber, 1, "an idempotent retry must not create another gateway order");
    const anotherPaidHold = await request(`/api/events/${paidEvent.body.event.id}/holds`, {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ seats: 1 }),
    });
    assert.equal(anotherPaidHold.response.status, 201);
    assert.equal((await request(`/api/holds/${anotherPaidHold.body.hold.id}/payments/order`, {
      token: firstUser,
      method: "POST",
      headers: { "Idempotency-Key": paymentKey },
    })).response.status, 409);
    assert.equal((await request(`/api/holds/${anotherPaidHold.body.hold.id}`, {
      token: firstUser,
      method: "DELETE",
    })).response.status, 204);
    const forbiddenDirectConfirmation = await request(`/api/holds/${paidHold.body.hold.id}/confirm`, {
      token: firstUser,
      method: "POST",
      headers: { "Idempotency-Key": "paid-booking-direct-confirm" },
    });
    assert.equal(forbiddenDirectConfirmation.response.status, 402);
    const orderId = createdOrder.body.payment.order_id;
    const gatewayPaymentId = "pay_test_1";
    const paymentSignature = createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${gatewayPaymentId}`)
      .digest("hex");
    const paymentPayload = {
      paymentId: createdOrder.body.payment.id,
      orderId,
      razorpayPaymentId: gatewayPaymentId,
      razorpaySignature: paymentSignature,
    };
    assert.equal((await request("/api/payments/verify", {
      token: secondUser,
      method: "POST",
      body: JSON.stringify(paymentPayload),
    })).response.status, 404);
    assert.equal((await request("/api/payments/verify", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ ...paymentPayload, razorpaySignature: "forged" }),
    })).response.status, 400);
    paymentById.get(gatewayPaymentId).status = "authorized";
    paymentById.get(gatewayPaymentId).captured = false;
    assert.equal((await request("/api/payments/verify", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify(paymentPayload),
    })).response.status, 402);
    paymentById.get(gatewayPaymentId).status = "captured";
    paymentById.get(gatewayPaymentId).captured = true;
    const verifiedPayment = await request("/api/payments/verify", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify(paymentPayload),
    });
    assert.equal(verifiedPayment.response.status, 200);
    assert.equal(verifiedPayment.body.booking.payment_status, "paid");
    assert.equal(verifiedPayment.body.booking.amount_minor, 29618);
    assert.equal(verifiedPayment.body.booking.confirmation_id.length > 0, true);
    assert.equal(verifiedPayment.body.booking.ends_at, "2030-07-14T21:00:00.000Z");
    const paymentRetry = await request("/api/payments/verify", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify(paymentPayload),
    });
    assert.equal(paymentRetry.response.status, 200);
    assert.equal(paymentRetry.body.booking.id, verifiedPayment.body.booking.id);
    assert.equal(await Booking.countDocuments({ holdId: paidHold.body.hold.id }), 1);
    const paidBookingRecord = await Booking.findById(verifiedPayment.body.booking.id).lean();
    assert.equal(paidBookingRecord.city, "Mumbai");
    assert.equal(paidBookingRecord.startsAt.toISOString(), "2030-07-14T18:00:00.000Z");
    assert.equal(paidBookingRecord.endsAt.toISOString(), "2030-07-14T21:00:00.000Z");
    assert.equal(paidBookingRecord.amountMinor, 29618);
    const paymentRecord = await Payment.findById(createdOrder.body.payment.id).lean();
    assert.equal(paymentRecord.status, "captured");
    assert.equal(paymentRecord.gatewayPaymentId, gatewayPaymentId);
    assert.equal(paymentRecord.method, "upi");
    const userPayments = await request("/api/me/payments", { token: firstUser });
    assert.ok(userPayments.body.payments.some((payment) => payment.id === paymentRecord._id && payment.status === "captured"));
    assert.equal((await request("/api/admin/payments", { token: firstUser })).response.status, 403);
    await User.updateOne({ email: firstEmail }, { $set: { role: "admin" } });
    const bookingDate = new Date().toISOString().slice(0, 10);
    const filteredAdminBookings = await request(
      `/api/admin/bookings?eventDate=2030-07-14&bookingDate=${bookingDate}`,
      { token: firstUser },
    );
    assert.equal(filteredAdminBookings.response.status, 200);
    assert.ok(filteredAdminBookings.body.reservations.some(
      (item) => item.id === verifiedPayment.body.booking.id && item.amount_minor === 29618,
    ));
    const filteredAdminPayments = await request(
      `/api/admin/payments?eventDate=2030-07-14&bookingDate=${bookingDate}&status=captured`,
      { token: firstUser },
    );
    assert.equal(filteredAdminPayments.response.status, 200);
    assert.ok(filteredAdminPayments.body.payments.some((item) => item.id === paymentRecord._id));
    assert.equal(filteredAdminPayments.body.summary.revenue_minor, 29618);
    assert.equal(filteredAdminPayments.body.summary.tickets_sold, 2);
    assert.equal((await request(`/api/bookings/${verifiedPayment.body.booking.id}`, { token: secondUser })).response.status, 404);
    assert.equal((await request(`/api/bookings/${verifiedPayment.body.booking.id}`, {
      token: firstUser,
      method: "DELETE",
    })).response.status, 204);
    assert.equal((await Payment.findById(paymentRecord._id)).status, "refunded");
    assert.equal((await Booking.findById(verifiedPayment.body.booking.id)).paymentStatus, "refunded");

    const webhookHold = await request(`/api/events/${paidEvent.body.event.id}/holds`, {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ seats: 1 }),
    });
    const webhookOrder = await request(`/api/holds/${webhookHold.body.hold.id}/payments/order`, {
      token: firstUser,
      method: "POST",
      headers: { "Idempotency-Key": "webhook-order-test" },
    });
    const webhookGatewayPayment = [...paymentById.values()].find((item) => item.order_id === webhookOrder.body.payment.order_id);
    const webhookPayload = Buffer.from(JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: webhookGatewayPayment } },
    }));
    const webhookSignature = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(webhookPayload)
      .digest("hex");
    assert.equal((await request("/api/payments/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": "forged" },
      body: webhookPayload,
    })).response.status, 400);
    const webhookRequest = () => request("/api/payments/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": webhookSignature },
      body: webhookPayload,
    });
    assert.equal((await webhookRequest()).response.status, 200);
    assert.equal((await webhookRequest()).response.status, 200);
    assert.equal(await Booking.countDocuments({ holdId: webhookHold.body.hold.id }), 1);
    assert.equal((await Payment.findById(webhookOrder.body.payment.id)).method, "card");

    const failedHold = await request(`/api/events/${paidEvent.body.event.id}/holds`, {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ seats: 1 }),
    });
    const failedOrder = await request(`/api/holds/${failedHold.body.hold.id}/payments/order`, {
      token: firstUser,
      method: "POST",
      headers: { "Idempotency-Key": "failed-payment-order" },
    });
    const failedGatewayPayment = [...paymentById.values()].find((item) => item.order_id === failedOrder.body.payment.order_id);
    failedGatewayPayment.status = "failed";
    failedGatewayPayment.captured = false;
    failedGatewayPayment.error_description = "Payment was declined.";
    const failedPayload = Buffer.from(JSON.stringify({
      event: "payment.failed",
      payload: { payment: { entity: failedGatewayPayment } },
    }));
    const failedSignature = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(failedPayload)
      .digest("hex");
    const failedWebhook = await request("/api/payments/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": failedSignature },
      body: failedPayload,
    });
    assert.equal(failedWebhook.response.status, 200);
    assert.equal((await Payment.findById(failedOrder.body.payment.id)).status, "failed");
    assert.equal((await Payment.findById(failedOrder.body.payment.id)).failureReason, "Payment was declined.");
    assert.equal(await Booking.countDocuments({ holdId: failedHold.body.hold.id }), 0);

    const expiringPaidEvent = await request("/api/events", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ name: "Expired paid event", capacity: 1, pricePerSeat: 20 }),
    });
    const expiringPaidHold = await request(`/api/events/${expiringPaidEvent.body.event.id}/holds`, {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({ seats: 1 }),
    });
    const expiringPaidOrder = await request(`/api/holds/${expiringPaidHold.body.hold.id}/payments/order`, {
      token: firstUser,
      method: "POST",
      headers: { "Idempotency-Key": "expired-payment-order" },
    });
    const expiredGatewayPayment = [...paymentById.values()].find((item) => item.order_id === expiringPaidOrder.body.payment.order_id);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const lateCapturedPayment = await request("/api/payments/verify", {
      token: firstUser,
      method: "POST",
      body: JSON.stringify({
        paymentId: expiringPaidOrder.body.payment.id,
        orderId: expiringPaidOrder.body.payment.order_id,
        razorpayPaymentId: expiredGatewayPayment.id,
        razorpaySignature: createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
          .update(`${expiringPaidOrder.body.payment.order_id}|${expiredGatewayPayment.id}`)
          .digest("hex"),
      }),
    });
    assert.equal(lateCapturedPayment.response.status, 409);
    assert.equal(lateCapturedPayment.body.payment_status, "refunded");
    assert.equal(await Booking.countDocuments({ holdId: expiringPaidHold.body.hold.id }), 0);
    assert.equal((await request("/api/events", { token: secondUser })).body.events.find((event) => event.id === expiringPaidEvent.body.event.id).available, 1);
    assert.equal((await Payment.findById(expiringPaidOrder.body.payment.id)).status, "refunded");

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
    globalThis.fetch = originalFetch;
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await closeDatabase();
  }
});
