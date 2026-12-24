import { nurLeseHinweis } from "./nur-lesen.ts";
import { isNotFound, isRedirect } from "@tanstack/react-router";
import { createMiddleware } from "@tanstack/react-start";
import { getRequestHeaders, setResponseHeader, setResponseStatus } from "@tanstack/react-start/server";
import { SSO_VORAB_HEADER, SSO_VORAB_VALUE } from "../lib/sso-vorab.ts";
import { ReadOnlyError, runReadOnly } from "./db/actor.ts";
import { clientError, reportInternalError, userClientError } from "./errors.ts";
import { withLogComponent } from "./log-kontext.ts";
import { NICHT_ANGEMELDET } from "../lib/anmeldestatus.ts";
import { darf, sessionUser, type Zugriff } from "./rollen.ts";
import { ssoSitzungAbgelaufen } from "./sso-policy.ts";

class UnauthorizedError extends Error {}
class ForbiddenError extends Error {}

/**
 * Übersetzt jeden Fehler aus Validator, Handler oder Sitzungsprüfung für den Browser:
 * Fachfehler und Eingabefehler mit ihrer Meldung, alles andere nur als „Interner Fehler“ mit der Fehler-ID der Zeile im Log.
 */
function toClientError(error: unknown): unknown {
  if (isRedirect(error) || isNotFound(error)) return error;
  if (error instanceof UnauthorizedError) {
    setResponseStatus(401);
    return clientError(NICHT_ANGEMELDET);
  }
  if (error instanceof ForbiddenError || error instanceof ReadOnlyError) {
    setResponseStatus(403);
    return clientError(nurLeseHinweis() ?? "Das darf nur der Inhaber. Die Steuerberatung hat nur Lesezugriff.");
  }
  const fachfehler = userClientError(error);
  if (fachfehler) return fachfehler;
  return clientError(reportInternalError("Unerwarteter Fehler in einer Server Function", error));
}

/**
 * Sitzung und Rolle prüfen, dann den Handler ausführen. Ohne Inhaber-Rolle oder bei gesperrter Instanz läuft er in `runReadOnly`: Jede Transaktion
 * mit Audit-Akteur wird dann abgelehnt, auch wenn eine lesende Funktion aus Versehen etwas schreibt.
 */
function withAccess(zugriff: Zugriff) {
  return createMiddleware({ type: "function" }).server(({ next, method }) =>
    // Jede Logzeile der Server Function trägt den Bereich server (log-kontext.ts), auch die eines unerwarteten Fehlers
    withLogComponent("server", async () => {
      try {
        const headers = getRequestHeaders();
        const user = await sessionUser(headers);
        if (!user) {
          if (ssoSitzungAbgelaufen(headers, false)) setResponseHeader(SSO_VORAB_HEADER, SSO_VORAB_VALUE);
          throw new UnauthorizedError();
        }
        if (!darf(user.role, zugriff)) throw new ForbiddenError();
        // Vor dem Handler stoppen, auch wenn er nur eine Mail verschickt oder eine Datei speichert.
        const gesperrt = nurLeseHinweis() !== null;
        if (gesperrt && method !== "GET") throw new ReadOnlyError();
        const run = () => next({ context: { user } });
        return await (user.role === "inhaber" && !gesperrt ? run() : runReadOnly(run));
      } catch (error) {
        throw toClientError(error);
      }
    }),
  );
}

/**
 * Vorgabe für jede Serverfunktion mit Daten: nur der Inhaber. Validator und Handler laufen innerhalb von `next()`.
 * Was die Steuerberatung auch sehen darf, nimmt stattdessen `readMiddleware`.
 */
export const authMiddleware = withAccess("inhaber");

/**
 * Nur für lesende GET-Funktionen, die die Steuerberatung braucht (Auswertungen, Journal, Konten, Belege, Rechnungen,
 * Export). `rollen.test.ts` prüft, dass sie nur an GET hängt, und führt die Liste dieser Funktionen.
 */
export const readMiddleware = withAccess("lesen");
