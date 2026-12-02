import "dotenv/config";
import pg from "pg";

const { Pool } = pg;
const connectionString = process.env.POSTGRES_SOURCE_URL || process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("POSTGRES_SOURCE_URL or DATABASE_URL must be set for PostgreSQL data import.");
}

export const pool = new Pool({
  connectionString,
  ssl: process.env.PGSSLMODE === "require" ? { rejectUnauthorized: false } : undefined,
});

export async function inTransaction(operation) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
