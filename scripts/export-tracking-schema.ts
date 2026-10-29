import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { trackingJsonSchemaFiles } from "../src/tracking/json-schema";

// Writes the worker's copy of the tracking schema. Run after editing src/tracking/schema.ts.
const dir = fileURLToPath(new URL("../tracker/src/film_room_tracker/schema/", import.meta.url));
for (const [name, contents] of Object.entries(trackingJsonSchemaFiles())) {
  writeFileSync(dir + name, contents);
  console.log(`wrote tracker/src/film_room_tracker/schema/${name}`);
}
