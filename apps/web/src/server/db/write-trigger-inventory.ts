import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { frischeDatenbank } from "./frische-datenbank.ts";
import { readTriggerInventory } from "./trigger-inventory.ts";

await frischeDatenbank(async (client) => {
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../../drizzle", import.meta.url)) });
  const inventory = await readTriggerInventory(db);
  const file = fileURLToPath(new URL("./trigger-inventory.json", import.meta.url));
  const formatted = spawnSync(process.execPath, ["--bun", "biome", "format", "--stdin-file-path", file], {
    input: JSON.stringify(inventory),
    encoding: "utf8",
    cwd: fileURLToPath(new URL("../../../../../", import.meta.url)),
  });
  if (formatted.status !== 0) throw new Error(`Sollbestand konnte nicht formatiert werden: ${formatted.stderr}`);
  writeFileSync(file, formatted.stdout);
  console.info(
    `Sollbestand aus frischen Migrationen: ${inventory.triggers.length} Trigger, ${inventory.functions.length} Funktionen, ` +
      `${inventory.defaults.length} Standardwerte in ${inventory.sealedTables.length} Tabellen, ` +
      `${inventory.builtins.functions.length} eingebaute Funktionen von PostgreSQL ${inventory.builtins.major}, ` +
      `${inventory.extensions.functions.length + inventory.extensions.operators.length + inventory.extensions.casts.length} Objekte aus Erweiterungen`,
  );
});
