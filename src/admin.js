
import { closeDatabase, connectDatabase } from "./config/db.js";
import { User } from "./mongo/models.js";

const email = String(process.argv[2] || "").trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error("Usage: npm run admin:promote -- user@example.com");
  process.exitCode = 1;
} else {
  try {
    await connectDatabase();
    const user = await User.findOneAndUpdate(
      { email },
      { $set: { role: "admin" } },
      { returnDocument: "after" },
    );
    if (!user) {
      console.error("No account found for that email. Create the account before promoting it.");
      process.exitCode = 1;
    } else {
      console.log("Administrator access granted.");
    }
  } catch (error) {
    console.error("Could not grant administrator access.", error);
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
