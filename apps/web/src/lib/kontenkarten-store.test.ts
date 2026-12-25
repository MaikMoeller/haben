import { describe, expect, it } from "vitest";
import { abrufZugang, storeZugaenge } from "./kontenkarten-store.ts";
import { kontenkarten, type KontoEingabe } from "./kontenkarten.ts";
import { hinweisText, loesungFuer, nachDringlichkeit, sammelHinweis } from "./verbindungen.ts";

/*
 * Konto eines verbundenen App Stores oder von Google Play (#2900): Zwischen zwei Monatsberichten ist es nicht „Veraltet“, solange
 * der Abruf ohne Fehler lief. Ein ausbleibender oder fehlgeschlagener Abruf führt Status, Hinweis und Knopf zur Store-Verbindung.
 */

const JETZT = new Date("2026-12-14T12:00:00Z");
const vor = (tage: number) => new Date(JETZT.getTime() - tage * 86_400_000);

const STORES = [
  { store: "appstore", label: "App Store", konto: "App Store" },
  { store: "googleplay", label: "Google Play", konto: "Google Play" },
] as const;

type Konto = KontoEingabe & { provider: string; createdAt: Date };
const konto = (id: string, provider: string, letzterBericht: Date | null, teil: Partial<Konto> = {}): Konto => ({
  id,
  name: id,
  purpose: "zahlungsdienstleister",
  openCount: 0,
  providerBalance: 0,
  providerBalanceSince: null,
  lastImport: letzterBericht ? { format: "store-payout", createdAt: letzterBericht, closingBalance: null } : null,
  provider,
  createdAt: vor(300),
  ...teil,
});

/** Die Karte des Kontos, wie sie die Bankseite aus Konto und Verbindung des Stores baut */
function karte(store: string, label: string, verbindung: { lastSyncAt: Date | null; lastError: string | null } | null, letzterBericht: Date | null) {
  const accounts = [konto("k1", store, letzterBericht)];
  const verbindungen = verbindung ? [{ store, label, ...verbindung }] : [];
  const { karten } = kontenkarten({ accounts, zugaenge: storeZugaenge(verbindungen, accounts), konflikte: [], jetzt: JETZT });
  return karten[0]!;
}

describe.each(STORES)("Konto von $label (#2900)", ({ store, label }) => {
  it("zeigt zwischen zwei Monatsberichten kein „Veraltet“: Abruf vor 2 Tagen ohne Fehler, letzter Bericht vor 8 Tagen", () => {
    const k = karte(store, label, { lastSyncAt: vor(2), lastError: null }, vor(8));
    expect(k.status).toBeNull();
    expect(k.quelle).toMatch(new RegExp(`^${label} · 12\\.12\\.$`));
    expect(loesungFuer(k)).toBeNull();
    expect(hinweisText(k)).toBe("");
    // Weder Hinweis über der Liste noch ein Konto mit Problem bei „Alle Konten“
    expect(sammelHinweis([k])).toBeNull();
  });

  it("schlägt der Abruf fehl: „Fehlgeschlagen“, Hinweis und Knopf führen zur Store-Verbindung", () => {
    const k = karte(store, label, { lastSyncAt: vor(1), lastError: "Abruf fehlgeschlagen: Zugriff abgelehnt" }, vor(8));
    expect(k.status).toMatchObject({ text: "Fehlgeschlagen", tone: "danger", emphasis: "urgent" });
    expect(k.zugang).toEqual({ art: "store", verbindungId: store });
    expect(k.fehler).toBe("Abruf fehlgeschlagen: Zugriff abgelehnt");
    expect(loesungFuer(k)).toEqual({ art: "store", label: "Zur Store-Verbindung" });
    expect(hinweisText(k)).toBe(`Der letzte Abruf bei ${label} ist fehlgeschlagen: Zugriff abgelehnt. Prüfe die Store-Verbindung.`);
  });

  it("nennt den Store im Hinweis nicht noch einmal, wenn das Konto schon so heißt", () => {
    const fehler = { ...karte(store, label, { lastSyncAt: vor(1), lastError: "Abruf fehlgeschlagen: Zugriff abgelehnt" }, vor(8)), name: label };
    expect(hinweisText(fehler)).toBe("Der letzte Abruf ist fehlgeschlagen: Zugriff abgelehnt. Prüfe die Store-Verbindung.");
    const veraltet = { ...karte(store, label, { lastSyncAt: vor(9), lastError: null }, vor(30)), name: label };
    expect(hinweisText(veraltet)).toBe("Der letzte Stand ist vom 05.12. Haben hat seitdem nichts abgerufen. Prüfe die Store-Verbindung.");
  });

  it("zählt einen fehlgeschlagenen Abruf nicht als Stand, auch wenn der Zeitplan ihn als Abruf vermerkt hat", () => {
    // runDueStoreSyncs setzt lastSyncAt auch nach einem Fehlschlag; der Stand bleibt der letzte Bericht
    const k = karte(store, label, { lastSyncAt: vor(1), lastError: "Abruf fehlgeschlagen: Zugriff abgelehnt" }, vor(20));
    expect(k.quelle).toBe(`${label} · 24.11.`);
  });

  it("zeigt „Veraltet“, wenn seit mehr als sieben Tagen kein Abruf gelang, mit Knopf und Hinweis zur Store-Verbindung", () => {
    const k = karte(store, label, { lastSyncAt: vor(9), lastError: null }, vor(30));
    expect(k.status).toMatchObject({ text: "Veraltet", tone: "warn", detail: "05.12." });
    expect(loesungFuer(k)).toEqual({ art: "store", label: "Zur Store-Verbindung" });
    const hinweis = hinweisText(k);
    expect(hinweis).toBe(`Der letzte Stand ist vom 05.12. Haben hat seitdem nichts von ${label} abgerufen. Prüfe die Store-Verbindung.`);
    expect(hinweis).not.toMatch(/Datei/);
  });

  it("zeigt „Veraltet“ auch ohne jeden Abruf, wenn der letzte Bericht länger als sieben Tage her ist", () => {
    const k = karte(store, label, { lastSyncAt: null, lastError: null }, vor(8));
    expect(k.status?.text).toBe("Veraltet");
    expect(loesungFuer(k)?.art).toBe("store");
  });

  it("nimmt das Späteste aus Datei-Import und gelungenem Abruf", () => {
    // Abruf vor 9 Tagen, aber ein Bericht von Hand vor einem Tag
    expect(karte(store, label, { lastSyncAt: vor(9), lastError: null }, vor(1)).status).toBeNull();
    // Abruf vor 1 Tag, Bericht vor 30 Tagen
    expect(karte(store, label, { lastSyncAt: vor(1), lastError: null }, vor(30)).status).toBeNull();
  });

  it("sortiert und zählt das fehlgeschlagene Store-Konto, nicht das aktuelle", () => {
    const aktuell = karte(store, label, { lastSyncAt: vor(2), lastError: null }, vor(8));
    const kaputt = { ...karte(store, label, { lastSyncAt: vor(1), lastError: "Abruf fehlgeschlagen: x" }, vor(8)), name: "Kaputt" };
    expect(nachDringlichkeit([aktuell, kaputt]).map((k) => k.name)).toEqual(["Kaputt", "k1"]);
    expect(sammelHinweis([aktuell, kaputt])).toBe("Ein Konto braucht dich: Kaputt (Fehlgeschlagen).");
  });
});

describe.each(STORES)("Konto von $label ohne Zugang (#3940)", ({ store }) => {
  it("nimmt keine Datei an: „Veraltet“ führt zur Einrichtung des Abrufs", () => {
    const k = karte(store, "egal", null, vor(8));
    expect(k).toMatchObject({ ohneDatei: true, einrichten: store, zugang: null });
    expect(loesungFuer(k)).toEqual({ art: "einrichten", label: "Abruf einrichten" });
    expect(hinweisText(k)).toBe("Der letzte Stand ist vom 06.12. Richte den Abruf ein.");
  });

  it("nimmt auch mit Zugang keine Datei an und hat nichts einzurichten", () => {
    expect(karte(store, "egal", { lastSyncAt: vor(1), lastError: null }, vor(8))).toMatchObject({ ohneDatei: true, einrichten: null });
  });

  it("hat stillgelegt nichts mehr einzurichten und nimmt weiter keine Datei an", () => {
    const accounts = [konto("k1", store, vor(8), { closedOn: "2026-12-01" })];
    const { karten } = kontenkarten({ accounts, zugaenge: [], konflikte: [], jetzt: JETZT });
    expect(karten[0]).toMatchObject({ ohneDatei: true, einrichten: null });
  });
});

describe("Zahlungsdienstleister-Konto ohne Verbindung (#2900, #3940)", () => {
  const karteVon = (provider: string) => kontenkarten({ accounts: [konto("k1", provider, vor(8))], zugaenge: [], konflikte: [], jetzt: JETZT }).karten[0]!;

  it("SumUp hat keinen Import: „Veraltet“ führt zum Eintragen von Hand", () => {
    const k = karteVon("sumup");
    expect(k).toMatchObject({ ohneDatei: true, einrichten: null, status: { text: "Veraltet" } });
    expect(loesungFuer(k)).toEqual({ art: "von-hand", label: "Umsatz eintragen …" });
    expect(hinweisText(k)).toBe("Der letzte Stand ist vom 06.12. Trag neue Umsätze von Hand ein.");
  });

  it.each(["paypal", "sonstige"])("%s nimmt weiter Dateien an", (provider) => {
    const k = karteVon(provider);
    expect(k).toMatchObject({ ohneDatei: false, einrichten: null });
    expect(loesungFuer(k)).toEqual({ art: "datei", label: "Datei importieren" });
    expect(hinweisText(k)).toBe("Der letzte Stand ist vom 06.12. Importiere eine neuere Datei oder verbinde das Konto.");
  });

  it("zeigt am App Store „Abruf einrichten“, wenn nur Google Play verbunden ist", () => {
    const accounts = [konto("k1", "appstore", vor(8))];
    const verbindungen = [{ store: "googleplay", label: "Google Play", lastSyncAt: vor(1), lastError: null }];
    const { karten } = kontenkarten({ accounts, zugaenge: storeZugaenge(verbindungen, accounts), konflikte: [], jetzt: JETZT });
    expect(karten[0]!.status?.text).toBe("Veraltet");
    expect(loesungFuer(karten[0]!)?.art).toBe("einrichten");
  });
});

describe.each(STORES)("Zweites Konto von $label (#3940)", ({ store, label }) => {
  const accounts = [konto("neu", store, vor(8), { createdAt: vor(10) }), konto("alt", store, vor(8), { createdAt: vor(100) })];
  const karten = (verbunden: boolean, liste = accounts) => {
    const verbindungen = verbunden ? [{ store, label, lastSyncAt: vor(1), lastError: null }] : [];
    const { karten } = kontenkarten({ accounts: liste, zugaenge: storeZugaenge(verbindungen, liste), konflikte: [], jetzt: JETZT });
    return Object.fromEntries(karten.map((k) => [k.id, k]));
  };

  it("ohne Verbindung richtet nur das älteste Konto den Abruf ein", () => {
    expect(karten(false).alt!.einrichten).toBe(store);
    expect(karten(false).neu).toMatchObject({ einrichten: null, ohneDatei: true });
  });

  it("mit Verbindung richtet keines etwas ein, das zweite verhält sich wie SumUp", () => {
    const k = karten(true);
    expect(k.alt!.einrichten).toBeNull();
    expect(k.neu!.einrichten).toBeNull();
    expect(loesungFuer(k.neu!)?.art).toBe("von-hand");
    expect(hinweisText(k.neu!)).toBe("Der letzte Stand ist vom 06.12. Trag neue Umsätze von Hand ein.");
  });

  it("richtet am zweiten auch nichts ein, wenn das älteste stillgelegt ist: Der Abruf schriebe weiter dorthin", () => {
    const liste = [accounts[0]!, { ...accounts[1]!, closedOn: "2026-12-01" }];
    expect(karten(false, liste).neu!.einrichten).toBeNull();
    expect(karten(true, liste).neu!.einrichten).toBeNull();
  });
});

describe("Konto mit externer Quelle (#3940)", () => {
  it.each(["googleplay", "appstore", "sumup", "paypal"])("%s: weder von Hand noch einrichten, der Hinweis nennt die Quelle", (provider) => {
    // Letzter Import von Hand: Die Quelle zählt, nicht das Format
    const accounts = [konto("k1", provider, vor(8), { lastImport: { format: "hand", createdAt: vor(8), closingBalance: null } })];
    const { karten } = kontenkarten({ accounts, zugaenge: [], konflikte: [], externe: ["k1"], jetzt: JETZT });
    expect(karten[0]).toMatchObject({ externeQuelle: true, einrichten: null, status: { text: "Veraltet" } });
    expect(loesungFuer(karten[0]!)).toBeNull();
    expect(hinweisText(karten[0]!)).toBe("Der letzte Stand ist vom 06.12. Die Umsätze liefert eine externe Quelle. Prüfe den Dienst.");
  });
});

describe("storeZugaenge", () => {
  it("ordnet die Verbindung dem ältesten Zahlungsdienstleister-Konto des Stores zu, wie der Import der Berichte", () => {
    const accounts = [konto("neu", "appstore", null, { createdAt: vor(10) }), konto("alt", "appstore", null, { createdAt: vor(100) })];
    const verbindungen = [{ store: "appstore", label: "App Store", lastSyncAt: vor(1), lastError: null }];
    expect(storeZugaenge(verbindungen, accounts)).toEqual([
      { bankAccountId: "alt", art: "store", verbindungId: "appstore", weg: "App Store", lastSyncAt: vor(1), fehler: null },
    ]);
  });

  it("macht aus einer Verbindung ohne Konto keinen Zugang", () => {
    const verbindungen = [{ store: "appstore", label: "App Store", lastSyncAt: vor(1), lastError: null }];
    expect(storeZugaenge(verbindungen, [])).toEqual([]);
    expect(storeZugaenge(verbindungen, [konto("k", "googleplay", null)])).toEqual([]);
  });

  it("übernimmt den Stand nur aus einem Abruf ohne Fehler", () => {
    const accounts = [konto("k", "googleplay", null)];
    const fehler = [{ store: "googleplay", label: "Google Play", lastSyncAt: vor(1), lastError: "Abruf fehlgeschlagen: x" }];
    expect(storeZugaenge(fehler, accounts)[0]).toMatchObject({ lastSyncAt: null, fehler: "Abruf fehlgeschlagen: x" });
  });
});

describe("abrufZugang", () => {
  it("lässt Zugänge mit Abruf am Konto durch und blendet den eines Stores aus", () => {
    expect(abrufZugang({ art: "fints", verbindungId: "f1" })).toEqual({ art: "fints", verbindungId: "f1" });
    expect(abrufZugang({ art: "psp", verbindungId: "p1" })).toEqual({ art: "psp", verbindungId: "p1" });
    expect(abrufZugang({ art: "store", verbindungId: "appstore" })).toBeNull();
    expect(abrufZugang(null)).toBeNull();
    expect(abrufZugang(undefined)).toBeNull();
  });
});
