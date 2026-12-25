import { nurLeseHinweis } from "../nur-lesen.ts";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { count } from "drizzle-orm";
import { db, schema } from "../db/index.ts";
import { betreiberVerzeichnis } from "../betreiber-verzeichnis.ts";
import { listCustomPages } from "../modules/eigene-seiten/index.ts";
import { firmaInNavigation, navMark } from "../../lib/navigation.ts";
import { hasEmployees } from "../modules/lohn/index.ts";
import { type Company, loadCompany, loadEinrichtung, logoInfo } from "../modules/stammdaten/index.ts";
import { ausblendungLesen } from "../../lib/bereiche.ts";
import { fragenFehlen, type OffeneFrage } from "../../lib/einrichtung.ts";
import { betreiberAngaben, env } from "../env.ts";
import { andereFirmen } from "../../lib/firmen.ts";
import { oidcPublicConfig } from "../oidc.ts";
import { ssoInitialized } from "../sso-callback.ts";
import { ssoOnly, ssoSitzungAbgelaufen } from "../sso-policy.ts";
import { sessionUser } from "../rollen.ts";
import { today } from "../today.ts";

/** Eingerichtet heißt im Standardmodus: es gibt ein Konto. Im SSO-Modus: ein Inhaber hat sich für diesen Issuer angemeldet. */
async function initialized(): Promise<boolean> {
  if (ssoOnly()) return ssoInitialized(db, env().OIDC_ISSUER!);
  const [row] = await db.select({ n: count() }).from(schema.user);
  return (row?.n ?? 0) > 0;
}

function einrichtungFuerNavigation(
  company: Company | null,
  einrichtung: Awaited<ReturnType<typeof loadEinrichtung>>,
): { ausgeblendet: string[]; einrichtung: { fehlt: boolean; offen: OffeneFrage[] } | null } {
  if (!company) return { ausgeblendet: [], einrichtung: null };
  const fehlt = fragenFehlen({
    eingerichtet: einrichtung?.fragenAt != null,
    firmendatenGespeichert: company.companySavedAt !== null,
    firmenname: company.name,
  });
  return { ausgeblendet: ausblendungLesen(einrichtung?.ausgeblendeteBereiche ?? []), einrichtung: { fehlt, offen: einrichtung?.offen ?? [] } };
}

/** Öffentlich: Betriebsart, ob Haben schon eingerichtet ist und ob jemand angemeldet ist. */
export const getAuthState = createServerFn({ method: "GET" }).handler(async () => {
  const headers = getRequestHeaders();
  const [user, init] = await Promise.all([sessionUser(headers), initialized()]);
  const inhaber = user?.role === "inhaber";
  const [company, eigeneSeiten, hatMitarbeiter, einrichtung] = user
    ? await Promise.all([
        loadCompany(),
        inhaber ? listCustomPages() : Promise.resolve([]),
        inhaber ? hasEmployees() : Promise.resolve(false),
        inhaber ? loadEinrichtung() : Promise.resolve(null),
      ])
    : [null, [], false, null];
  const logo = company?.navLogo ? await logoInfo() : null;
  return {
    oidc: oidcPublicConfig(),
    // Öffentlich, auch vor der Anmeldung: nur die vier Angaben des Betreibers (#949), `null` ohne HABEN_BETREIBER_*
    betreiber: betreiberAngaben(),
    initialized: init,
    nurLeseHinweis: user ? nurLeseHinweis() : null,
    user: user
      ? {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          nurPasskey: user.nurPasskey,
          mitPasskey: user.mitPasskey,
          ssoExpiresAt: user.ssoExpiresAt,
        }
      : null,
    // Frist abgelaufen (#2048): die App führt dann zur Anmeldung, die von selbst startet und auf dieselbe Seite zurückkehrt
    sitzungAbgelaufen: ssoSitzungAbgelaufen(headers, user !== null),
    // Für die Navigation: eine GmbH oder UG hat keine Pauschalen; erst nach der Anmeldung
    rechtsform: company?.rechtsform ?? null,
    bilanzAbJahr: company?.bilanzAbJahr ?? null,
    bilanzEinstieg: company?.bilanzEinstieg ?? null,
    // Monat, in dem das Wirtschaftsjahr beginnt (#2880): Jahr, Quartale und „kumuliert“ der Auswertungen
    wirtschaftsjahrBeginn: company?.wirtschaftsjahrBeginn ?? 1,
    // Gründungstag (#2881): Name und Stichtag des ersten, oft kürzeren Wirtschaftsjahres auf den Seiten
    gruendung: company?.foundedOn ?? null,
    // Nummern der Konten vor den Kategorien (#1438)
    kontenrahmen: company?.kontenrahmen ?? null,
    // Mehrere Firmen (#504): in welcher Instanz man gerade arbeitet, für alle Rollen dieser Instanz
    firma: company ? firmaInNavigation(company.name) : null,
    // Zeichen der Firma (#504), getrennt von der Beleggestaltung; das Logo nur auf ausdrückliche Wahl
    zeichen: company ? navMark({ color: company.navColor, logo: company.navLogo }, logo?.sha256 ?? null) : null,
    // Je Position zuerst die Links der Instanz in Dateireihenfolge, eigene Seiten nur für den Inhaber (#3242).
    eigeneSeiten: user
      ? [...betreiberVerzeichnis().links, ...eigeneSeiten.map(({ id, name, url, position, openMode }) => ({ id, name, url, position, openMode }))]
      : [],
    // Menüpunkt SV-Meldeportal erst mit dem ersten Mitarbeiter; die Steuerberatung hat ihre eigene Navigation
    hatMitarbeiter,
    // Bereiche ohne Menüpunkt und Erinnerung an die Fragen zur Einrichtung (#266); die Steuerberatung hat ihre eigene Navigation
    ...einrichtungFuerNavigation(inhaber ? company : null, einrichtung),
    // Firma wechseln (#504): die Instanzen der anderen Firmen, nur für den Inhaber; die übrigen Einträge aus HABEN_FIRMEN
    // verlassen den Server nicht (#3918)
    firmen: user ? andereFirmen(env().HABEN_FIRMEN, env().BETTER_AUTH_URL, user.role, user.ssoCompanies) : [],
    // Mit Firmenportal (#504, Stufe 2) führt „Zum Firmenportal“ dorthin, ebenfalls nur für den Inhaber
    firmenportal: inhaber ? (env().HABEN_FIRMENPORTAL_URL ?? null) : null,
    // Heutiger Tag in Deutschland, für Vorgaben und Grenzen von Datumsfeldern (`lib/heute.ts`); vom Server, damit Server und Browser denselben Tag rendern
    heute: today(),
  };
});
