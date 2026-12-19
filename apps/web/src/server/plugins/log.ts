import { definePlugin } from "nitro";
import { betreiberVerzeichnis } from "../betreiber-verzeichnis.ts";
import { env } from "../env.ts";
import { routeConsoleThroughLogger } from "../log.ts";

// Zuerst: Ein ungültiges HABEN_LOG_LEVEL oder HABEN_LOG_FORMAT lässt den Start scheitern, danach läuft console.* von Haben und
// Abhängigkeiten durch Stufe, Format und Filter (log.ts)
export default definePlugin(() => {
  betreiberVerzeichnis(env().HABEN_BETREIBER_DIR, env().BETTER_AUTH_URL);
  routeConsoleThroughLogger();
});
