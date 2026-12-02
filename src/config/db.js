import "dotenv/config";
import mongoose from "mongoose";
import {
  Booking,
  Category,
  Counter,
  Event,
  Hold,
  MigrationMetadata,
  Payment,
  Seat,
  User,
  Venue,
} from "../mongo/models.js";

export async function connectDatabase(uri = process.env.MONGODB_URI) {
  if (!uri) throw new Error("MONGODB_URI must be set.");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  const models = [
    User,
    Category,
    Event,
    Venue,
    Hold,
    Booking,
    Seat,
    Payment,
    Counter,
    MigrationMetadata,
  ];
  for (const model of models) {
    try {
      await model.createCollection();
    } catch (error) {
      if (error.codeName !== "NamespaceExists") throw error;
    }
    await model.init();
  }
  return mongoose.connection;
}

export async function closeDatabase() {
  await mongoose.disconnect();
}

export async function withTransaction(operation) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await operation(session);
    }, {
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
      readPreference: "primary",
    });
    return result;
  } finally {
    await session.endSession();
  }
}

export async function nextId(name, session) {
  const counter = await Counter.findOneAndUpdate(
    { _id: name },
    { $inc: { value: 1 } },
    { returnDocument: "after", upsert: true, session, setDefaultsOnInsert: true },
  );
  return counter.value;
}

export async function lockEvent(eventId, session) {
  return Event.findOneAndUpdate(
    { _id: eventId },
    { $inc: { inventoryVersion: 1 } },
    { returnDocument: "after", session },
  );
}
