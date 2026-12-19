import { definePlugin } from "nitro";
import { announceSetupCode } from "../setup-code.ts";
import { holdAppRunningLock, modeStartupProblem } from "../sso-mode.ts";
import { ssoOnly } from "../sso-policy.ts";

// Betriebsart prüfen, dann den Einrichtungscode ins Log, solange Haben im Standardmodus kein Konto hat
export default definePlugin(async (nitroApp) => {
  // Solange die Anwendung läuft, verweigert die SSO-Übernahme auf der Kommandozeile die Arbeit; Anfragen warten, bis die
  // Sperre steht (app-lock-middleware.ts, #3433). Nitro wartet nicht auf Plugins, SIGTERM kann also kommen, während der
  // erste Erwerb noch läuft: deshalb den close-Hook vor dem ersten await anmelden; er bricht den Erwerb ab (#3429).
  const lock = holdAppRunningLock();
  // let: Erst der close-Hook weiß, dass ein abgebrochener Erwerb zum Herunterfahren gehört
  let closing = false;
  nitroApp.hooks.hook("close", () => {
    closing = true;
    return lock.release();
  });
  try {
    const problem = await modeStartupProblem();
    if (problem) {
      console.error(problem);
      process.exit(1);
    }
    await lock.held;
    if (!ssoOnly()) void announceSetupCode().catch((e: unknown) => console.error("Einrichtungscode", e));
  } catch (error) {
    // Beim Herunterfahren ist ein abgebrochener Erwerb keine gescheiterte Startprüfung
    if (closing) return;
    console.error(`Die Startprüfung ist fehlgeschlagen (${error instanceof Error ? error.name : "unbekannt"}). Datenbank und Serverkonfiguration prüfen.`);
    process.exit(1);
  }
});
