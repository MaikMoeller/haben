import { createVerify, generateKeyPairSync, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import { STORES_PORT } from "./durchlaeufe.ts";

/**
 * Nachgebaute APIs von Google Play (Token des Servicekontos, Bucket mit Einnahmenberichten) und App Store Connect
 * (Finanzberichte) für stores-abruf.spec.ts. Beide prüfen die signierte Anmeldung wie das Original mit dem öffentlichen
 * Schlüssel; das Schlüsselpaar entsteht bei jedem Lauf neu. Aufbau der Berichte und Quellen: packages/import/src/stores.
 */

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pem = (schluessel: KeyObject) => schluessel.export({ type: "pkcs8", format: "pem" }).toString();

const servicekonto = (schluessel: KeyObject) => JSON.stringify({ type: "service_account", client_email: GOOGLE.email, private_key: pem(schluessel) });

export const GOOGLE = {
  email: "haben@e2e-projekt.iam.gserviceaccount.com",
  bucket: "pubsite_prod_rev_01234567890123456789",
  schluesseldatei: () => servicekonto(rsa.privateKey),
  /** Gültige Datei mit einem Schlüssel, den Google nicht kennt */
  fremdeSchluesseldatei: () => servicekonto(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey),
};

export const APPLE = {
  issuerId: "57246542-96fe-1a63-e053-0824d011072a",
  keyId: "E2EKEY1234",
  vendor: "85012345",
  schluesseldatei: () => pem(ec.privateKey),
  fremdeSchluesseldatei: () => pem(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey),
};

/** Kopf und Inhalt eines JWT; null, wenn Verfahren, Unterschrift oder Laufzeit (höchstens `sekunden`) nicht stimmen */
function geprueftesJwt(jwt: string, alg: "RS256" | "ES256", sekunden: number) {
  const [kopf = "", inhalt = "", unterschrift = ""] = jwt.split(".");
  if (!kopf || !inhalt) return null;
  const lies = (teil: string) => JSON.parse(Buffer.from(teil, "base64url").toString()) as Record<string, unknown>;
  const schluessel = alg === "RS256" ? rsa.publicKey : { key: ec.publicKey, dsaEncoding: "ieee-p1363" as const };
  const signatur = Buffer.from(unterschrift, "base64url");
  // ES256 ist r‖s mit 64 Byte (RFC 7518); bei anderer Länge, etwa DER, wirft verify, statt false zu liefern
  if (alg === "ES256" && signatur.length !== 64) return null;
  const echt = createVerify("SHA256").update(`${kopf}.${inhalt}`).verify(schluessel, signatur);
  const jwtKopf = lies(kopf);
  const angaben = lies(inhalt);
  const jetzt = Date.now() / 1000;
  const [von, bis] = [Number(angaben.iat), Number(angaben.exp)];
  const gueltig = von <= jetzt && jetzt < bis && bis - von <= sekunden;
  return echt && gueltig && jwtKopf.alg === alg ? { ...jwtKopf, ...angaben } : null;
}

/** Monat YYYY-MM plus `n` Monate */
export const monatPlus = (monat: string, n: number) => {
  const [jahr, m] = monat.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(jahr, m - 1 + n, 1)).toISOString().slice(0, 7);
};

// ─── Berichte ────────────────────────────────────────────────────────────────

const GOOGLE_SPALTEN =
  "Description,Transaction Date,Transaction Time,Tax Type,Transaction Type,Refund Type,Product Title,Package ID,Product Type,SKU ID,Hardware,Buyer Country,Buyer State,Buyer Postcode,Buyer Currency,Amount (Buyer Currency),Currency Conversion Rate,Merchant Currency,Amount (Merchant Currency)";

/** Einnahmenbericht: CSV in UTF-16 mit BOM, in einer ZIP; `vorgaenge`: Art und Betrag in Euro mit sechs Nachkommastellen */
function googleBericht(monat: string, vorgaenge: [art: string, betrag: string][]): Buffer {
  const tag = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${monat}-15T00:00:00Z`));
  const zeilen = vorgaenge.map(
    ([art, betrag]) =>
      `GPA.1234-1234-1234-12345,"${tag}",12:00:00 PM PDT,,${art},,"Meine App, Pro",com.example.app,One-time product,pro,,DE,,,EUR,${betrag},1.000000,EUR,${betrag}`,
  );
  const csv = Buffer.from(`\uFEFF${[GOOGLE_SPALTEN, ...zeilen, ""].join("\n")}`, "utf16le");
  return Buffer.from(zipSync({ [`earnings_${monat.replace("-", "")}.csv`]: new Uint8Array(csv) }));
}

const APPLE_SPALTEN =
  "Transaction Date,Settlement Date,Apple Identifier,SKU,Title,Developer Name,Product Type Identifier,Country of Sale,Quantity,Partner Share,Extended Partner Share,Partner Share Currency,Customer Price,Customer Currency,Sale or Return,Promo Code,Order Type,Region";

/**
 * Vereinfacht: Im Nachbau endet jede Fiskalperiode am letzten Samstag des Monats, die nächste beginnt am Sonntag danach. Bei
 * Apple endet sie manchmal erst am ersten Samstag des Folgemonats, etwa die für Oktober 2025 am 01.11. (appstore.ts)
 */
function letzterSamstag(monat: string): Date {
  const letzter = new Date(`${monatPlus(monat, 1)}-01T00:00:00Z`);
  letzter.setUTCDate(letzter.getUTCDate() - 1);
  letzter.setUTCDate(letzter.getUTCDate() - ((letzter.getUTCDay() + 1) % 7));
  return letzter;
}

const appleTag = (tag: Date) =>
  tag
    .toISOString()
    .slice(0, 10)
    .replace(/^(\d+)-(\d+)-(\d+)$/, "$2/$3/$1");

/** Finanzbericht „Detailed“ der Region Z1: gzip-TSV mit Vorspann, Vorgängen und Summenblock je Land; Beträge in Cent */
function appleBericht(monat: string, vorgaenge: [land: string, menge: number, anteil: number][]): Buffer {
  const beginn = letzterSamstag(monatPlus(monat, -1));
  beginn.setUTCDate(beginn.getUTCDate() + 1);
  const ende = letzterSamstag(monat);
  const euro = (cent: number) => (cent / 100).toFixed(2);
  const zeilen = vorgaenge.map(([land, menge, anteil]) =>
    [appleTag(ende), appleTag(ende), "1234567890", "pro", "Pro-Version", "Muster Apps", "1F", land, menge, euro(anteil), euro(menge * anteil), "EUR"]
      .concat(["4.99", "EUR", menge < 0 ? "R" : "S", "", "", "", ""])
      .join("\t"),
  );
  const text = [
    "Vendor Name\tMuster Apps",
    `Start Date\t${appleTag(beginn)}`,
    `End Date\t${appleTag(ende)}`,
    APPLE_SPALTEN.replaceAll(",", "\t"),
    ...zeilen,
    "Country Of Sale\tPartner Share Currency\tQuantity\tExtended Partner Share",
    ...vorgaenge.map(([land, menge, anteil]) => `${land}\tEUR\t${menge}\t${euro(menge * anteil)}`),
    "",
  ];
  return gzipSync(strToU8(text.join("\n")));
}

// ─── Server ──────────────────────────────────────────────────────────────────

/** Was im Bucket liegt (Name → ZIP) und welche Finanzberichte Apple hat (Fiskalperiode → gzip) */
const bucket = new Map<string, Buffer>();
const finanzberichte = new Map<string, Buffer>();

export function googleBerichtAblegen(monat: string, vorgaenge: Parameters<typeof googleBericht>[1]): void {
  bucket.set(`earnings/earnings_${monat.replace("-", "")}_1234567890-1.zip`, googleBericht(monat, vorgaenge));
}

/** Apples Periode 01 ist der Oktober des Vorjahres: Der Bericht für Oktober 2025 heißt 2026-01 */
export function appleBerichtAblegen(monat: string, vorgaenge: Parameters<typeof appleBericht>[1]): void {
  finanzberichte.set(monatPlus(monat, 3), appleBericht(monat, vorgaenge));
}

/** Was Haben gefragt hat: Methode und Pfad, bei Google der Name der Datei, bei Apple die Fiskalperiode */
export const anfragen: string[] = [];

type Antwort = { status: number; inhalt: Buffer | object; typ?: string };
const ZUGRIFF = "e2e-google-zugriff";

function googleToken(rumpf: string): Antwort {
  const felder = new URLSearchParams(rumpf);
  const jwt = geprueftesJwt(felder.get("assertion") ?? "", "RS256", 3600);
  if (!jwt) return { status: 400, inhalt: { error: "invalid_grant", error_description: "Invalid JWT Signature." } };
  const passt =
    felder.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" &&
    jwt.iss === GOOGLE.email &&
    jwt.aud === `http://127.0.0.1:${STORES_PORT}/token` &&
    jwt.scope === "https://www.googleapis.com/auth/devstorage.read_only";
  if (!passt) return { status: 400, inhalt: { error: "invalid_request", error_description: "Unerwartete Angaben im JWT" } };
  return { status: 200, inhalt: { access_token: ZUGRIFF, expires_in: 3599, token_type: "Bearer" } };
}

/** Cloud Storage: Liste mit einer Datei je Seite, damit Haben blättern muss, und Download mit `alt=media` */
function googleSpeicher(url: URL, anmeldung: string): Antwort {
  const fehler = (code: number, message: string): Antwort => ({ status: code, inhalt: { error: { code, message } } });
  if (anmeldung !== `Bearer ${ZUGRIFF}`) return fehler(401, "Invalid Credentials");
  const liste = `/storage/v1/b/${GOOGLE.bucket}/o`;
  if (url.pathname === liste) {
    const namen = [...bucket.keys()].filter((name) => name.startsWith(url.searchParams.get("prefix") ?? "")).sort();
    const seite = Number(url.searchParams.get("pageToken") ?? 0);
    const items = namen.slice(seite, seite + 1).map((name) => ({ name, size: String(bucket.get(name)!.length) }));
    // Annahme, nicht am Original geprüft: Cloud Storage nennt nextPageToken nur, wenn `fields` es anfragt oder fehlt. Haben
    // fragt es ausdrücklich an (googleplay.ts); ließe es das weg, endete die Liste hier nach der ersten Seite
    const weiter = seite + 1 < namen.length && (url.searchParams.get("fields") ?? "nextPageToken").includes("nextPageToken");
    return { status: 200, inhalt: { items, ...(weiter ? { nextPageToken: String(seite + 1) } : {}) } };
  }
  const datei = bucket.get(decodeURIComponent(url.pathname.slice(liste.length + 1)));
  if (!datei || url.searchParams.get("alt") !== "media") return fehler(404, "No such object");
  return { status: 200, inhalt: datei, typ: "application/zip" };
}

function appleFinanzbericht(url: URL, anmeldung: string): Antwort {
  const fehler = (status: number, title: string, detail: string): Antwort => ({ status, inhalt: { errors: [{ status: String(status), title, detail }] } });
  const jwt = geprueftesJwt(anmeldung.replace(/^Bearer /, ""), "ES256", 20 * 60);
  if (jwt?.kid !== APPLE.keyId || jwt.iss !== APPLE.issuerId || jwt.aud !== "appstoreconnect-v1")
    return fehler(401, "Authentication credentials are missing or invalid.", "Provide a properly configured and signed bearer token");
  const filter = (name: string) => url.searchParams.get(`filter[${name}]`);
  if (filter("vendorNumber") !== APPLE.vendor || filter("regionCode") !== "Z1" || filter("reportType") !== "FINANCE_DETAIL")
    return fehler(400, "A parameter has an invalid value", "Unerwarteter Filter");
  const bericht = finanzberichte.get(filter("reportDate") ?? "");
  if (!bericht) return fehler(404, "The specified resource does not exist", "There were no sales for the date specified.");
  return { status: 200, inhalt: bericht, typ: "application/a-gzip" };
}

/** Startet beide APIs auf STORES_PORT */
export async function storesAttrappe(): Promise<Server> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const teile: Buffer[] = [];
    request.on("data", (teil: Buffer) => teile.push(teil));
    request.on("end", () => {
      anfragen.push([request.method, decodeURIComponent(url.pathname), url.searchParams.get("filter[reportDate]")].filter(Boolean).join(" "));
      const anmeldung = request.headers.authorization ?? "";
      const antwort: Antwort =
        url.pathname === "/token"
          ? googleToken(Buffer.concat(teile).toString())
          : url.pathname === "/v1/financeReports"
            ? appleFinanzbericht(url, anmeldung)
            : googleSpeicher(url, anmeldung);
      response.writeHead(antwort.status, { "content-type": antwort.typ ?? "application/json" });
      response.end(Buffer.isBuffer(antwort.inhalt) ? antwort.inhalt : JSON.stringify(antwort.inhalt));
    });
  });
  await new Promise<void>((resolve) => server.listen(STORES_PORT, "127.0.0.1", resolve));
  return server;
}
