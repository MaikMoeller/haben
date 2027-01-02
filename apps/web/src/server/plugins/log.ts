import { definePlugin } from "nitro";
import { veralteteVariablen } from "../betreiber-css-namen.ts";
import { betreiberVerzeichnis } from "../betreiber-verzeichnis.ts";
import { env } from "../env.ts";
import { routeConsoleThroughLogger } from "../log.ts";

// Zuerst: Ein ungültiges HABEN_LOG_LEVEL oder HABEN_LOG_FORMAT lässt den Start scheitern, danach läuft console.* von Haben und
// Abhängigkeiten durch Stufe, Format und Filter (log.ts)
export default definePlugin(() => {
  const { dateien } = betreiberVerzeichnis(env().HABEN_BETREIBER_DIR, env().BETTER_AUTH_URL);
  routeConsoleThroughLogger();
  // Ohne Wirkung, aber kein Grund, nicht zu starten: Die Instanz zeigt dort die Vorgaben
  for (const zeile of veralteteVariablen(dateien.get("betreiber.css")?.daten.toString() ?? "")) console.warn(zeile);
});
