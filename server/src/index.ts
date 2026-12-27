import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeDb, getDb } from "./db/index.js";
import { seedDatabase } from "./db/seed.js";

const env = getEnv();
const db = getDb();

// Ensure official dataset is present on first boot (never overwrites non-empty data).
const restaurantCount = (
  db.prepare("SELECT COUNT(*) as c FROM restaurants").get() as { c: number }
).c;

if (restaurantCount === 0) {
  console.log("Database is empty — seeding official dataset...");
  const summary = seedDatabase(db, env.resolvedDatasetDir);
  console.log(
    `Seeded ${summary.restaurantsLoaded} restaurants and ${summary.dishesLoaded} dishes.`,
  );
}

const app = createApp(db);

const server = app.listen(env.PORT, "0.0.0.0", () => {
  console.log(`Twiggy Genie server listening on http://0.0.0.0:${env.PORT}`);
  console.log(`Endpoints: UI=/ | Health=/api/health | MCP=/mcp | Env=${env.NODE_ENV}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    closeDb();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
