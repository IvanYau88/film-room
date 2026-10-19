import { connectPostgres, migrateAndSeed } from "../src/db/connect";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set; nothing to migrate. (Local dev uses an embedded database and migrates itself.)");
  process.exit(1);
}

const handle = connectPostgres(url);
try {
  await migrateAndSeed(handle);
  console.log("Database is up to date.");
} finally {
  await handle.close();
}
