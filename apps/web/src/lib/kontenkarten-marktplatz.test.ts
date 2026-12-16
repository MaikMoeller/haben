import { describe, expect, it } from "vitest";
import { AMAZON_INTERVALLE, type AmazonIntervall, istFaellig } from "../server/modules/amazon/zeitplan-regeln.ts";
import { abrufFaellig, ETSY_RHYTHMEN, type EtsyRhythmus } from "../server/modules/etsy/abruf-regeln.ts";
import { abrufZugang } from "./kontenkarten-store.ts";
import { amazonZugaenge, etsyZugaenge } from "./kontenkarten-marktplatz.ts";
import { type KontoEingabe, type KontoZugang, kontenkarten } from "./kontenkarten.ts";
import { hinweisText, loesungFuer, nachDringlichkeit, sammelHinweis, verbindungsAnker } from "./verbindungen.ts";

/*
 * Konto von Etsy Payments und Amazon (#3138): Zwischen zwei Abrufen ist es nicht „Veraltet“. Die Frist ist der eingestellte
 * Rhythmus plus sieben Tage (Entscheidung des Maintainers im Issue); ein ausgeschalteter Amazon-Zeitplan zählt nicht als Abruf.
 * Die Abstände der Rhythmen stehen nicht hier, sondern kommen aus den Regeln, nach denen der Zeitplan wirklich abruft.
 */

const TAG = 86_400_000;
const JETZT = new Date("2026-12-14T12:00:00Z");
const vor = (tage: number) => new Date(JETZT.getTime() - tage * TAG);
/** Aufschlag auf den Rhythmus, bis ein Konto „Veraltet“ heißt */
const PUFFER_TAGE = 7;

/** Kleinste Zahl ganzer Tage, nach der der Zeitplan abruft; ein Rhythmus innerhalb eines Tages zählt als ein Tag */
function etsyAbstandTage(rhythmus: EtsyRhythmus): number {
  if (rhythmus === "monatlich") {
    // Er ruft ab dem 5. ab: vom 5. Januar bis zum 5. Februar sind es 31 Tage, der längste Abstand
    const letzter = { zeit: new Date("2026-01-05T06:00:00Z"), tag: "2026-01-05", fehlgeschlagen: false };
    expect(abrufFaellig(rhythmus, letzter, new Date("2026-02-04T12:00:00Z"), "2026-02-04")).toBe(false);
    expect(abrufFaellig(rhythmus, letzter, new Date("2026-02-05T12:00:00Z"), "2026-02-05")).toBe(true);
    return 31;
  }
  for (let tage = 1; ; tage++) {
    const zeit = vor(tage);
    if (abrufFaellig(rhythmus, { zeit, tag: zeit.toISOString().slice(0, 10), fehlgeschlagen: false }, JETZT, "2026-12-14")) return tage;
  }
}

function amazonAbstandTage(intervall: AmazonIntervall): number {
  for (let tage = 1; ; tage++)
    if (istFaellig(intervall, { zeit: vor(tage), fehlgeschlagen: false, unvollstaendig: false }, JETZT, "2026-12-14", 13, 6)) return tage;
}

type Konto = KontoEingabe & { provider: string; createdAt: Date; excludedAt?: Date | null };
const konto = (id: string, provider: string, letzterImport: Date | null, teil: Partial<Konto> = {}): Konto => ({
  id,
  name: id,
  purpose: "zahlungsdienstleister",
  openCount: 0,
  providerBalance: 0,
  providerBalanceSince: null,
  lastImport: letzterImport ? { format: "datei", createdAt: letzterImport, closingBalance: null } : null,
  provider,
  createdAt: vor(300),
  ...teil,
});

type EtsyStand = { rhythmus: string; lastSyncAt: Date | null; lastError: string | null; konflikt?: boolean };
type AmazonStand = { intervall: string; aktiv: boolean; lastCheckAt: Date | null; lastError: string | null };

function etsyKarte(etsy: Partial<EtsyStand> | null, letzterImport: Date | null, rhythmus: string = "taeglich") {
  const accounts = [konto("e1", "etsy", letzterImport, { name: "Mein Shop" })];
  const verbindung = etsy && { rhythmus, lastSyncAt: null, lastError: null, ...etsy };
  const konflikte = verbindung?.konflikt ? [{ bankAccountId: "e1" }] : [];
  const { karten } = kontenkarten({ accounts, zugaenge: etsyZugaenge(verbindung, accounts), konflikte, jetzt: JETZT });
  return karten[0]!;
}

function amazonKarte(amazon: Partial<AmazonStand> | null, letzterImport: Date | null, intervall: string = "taeglich") {
  const accounts = [konto("a1", "amazon", letzterImport, { name: "Marktplatz DE" })];
  const verbindung = amazon && { intervall, aktiv: true, lastCheckAt: null, lastError: null, ...amazon };
  const { karten } = kontenkarten({ accounts, zugaenge: amazonZugaenge(verbindung, accounts), konflikte: [], jetzt: JETZT });
  return karten[0]!;
}

describe.each(ETSY_RHYTHMEN.map((rhythmus) => ({ rhythmus, frist: etsyAbstandTage(rhythmus) + PUFFER_TAGE })))(
  "Konto von Etsy Payments, Rhythmus $rhythmus: Frist $frist Tage (#3138)",
  ({ rhythmus, frist }) => {
    it("zeigt am letzten Tag der Frist noch kein „Veraltet“, auch wenn der letzte Import länger zurückliegt", () => {
      const k = etsyKarte({ lastSyncAt: vor(frist) }, vor(frist + 60), rhythmus);
      expect(k.status).toBeNull();
      expect(loesungFuer(k)).toBeNull();
      expect(hinweisText(k)).toBe("");
      // Weder Hinweis über der Liste noch ein Konto mit Problem bei „Alle Konten“
      expect(sammelHinweis([k])).toBeNull();
    });

    it("zeigt einen Tag später „Veraltet“, mit Knopf und Hinweis zur Verbindung", () => {
      const k = etsyKarte({ lastSyncAt: vor(frist + 1) }, vor(frist + 60), rhythmus);
      expect(k.status).toMatchObject({ text: "Veraltet", tone: "warn", emphasis: "notice" });
      expect(k.zugang).toEqual({ art: "store", verbindungId: "etsy" });
      expect(loesungFuer(k)).toEqual({ art: "store", label: "Zur Verbindung" });
      expect(hinweisText(k)).toMatch(/^Der letzte Stand ist vom \d\d\.\d\d\. Haben hat seitdem nichts von Etsy Payments abgerufen\. Prüfe die Verbindung\.$/);
      expect(sammelHinweis([k])).toBe("Ein Konto braucht dich: Mein Shop (Veraltet).");
    });
  },
);

describe.each(AMAZON_INTERVALLE.map((intervall) => ({ intervall, frist: amazonAbstandTage(intervall) + PUFFER_TAGE })))(
  "Konto von Amazon, Intervall $intervall: Frist $frist Tage (#3138)",
  ({ intervall, frist }) => {
    it("zeigt am letzten Tag der Frist noch kein „Veraltet“, auch wenn der letzte Import länger zurückliegt", () => {
      const k = amazonKarte({ lastCheckAt: vor(frist) }, vor(frist + 60), intervall);
      expect(k.status).toBeNull();
      expect(loesungFuer(k)).toBeNull();
      expect(hinweisText(k)).toBe("");
      expect(sammelHinweis([k])).toBeNull();
    });

    it("zeigt einen Tag später „Veraltet“, mit Knopf und Hinweis zur Verbindung", () => {
      const k = amazonKarte({ lastCheckAt: vor(frist + 1) }, vor(frist + 60), intervall);
      expect(k.status).toMatchObject({ text: "Veraltet", tone: "warn", emphasis: "notice" });
      expect(k.zugang).toEqual({ art: "store", verbindungId: "amazon" });
      expect(loesungFuer(k)).toEqual({ art: "store", label: "Zur Verbindung" });
      expect(hinweisText(k)).toMatch(/^Der letzte Stand ist vom \d\d\.\d\d\. Haben hat seitdem nichts von Amazon abgerufen\. Prüfe die Verbindung\.$/);
    });

    it("lässt einen ausgeschalteten Zeitplan nicht als Abruf zählen: Frist sieben Tage, egal welches Intervall", () => {
      expect(amazonKarte({ aktiv: false, lastCheckAt: vor(1) }, vor(PUFFER_TAGE), intervall).status).toBeNull();
      const k = amazonKarte({ aktiv: false, lastCheckAt: vor(1) }, vor(PUFFER_TAGE + 1), intervall);
      expect(k.status).toMatchObject({ text: "Veraltet" });
      expect(loesungFuer(k)).toEqual({ art: "store", label: "Zur Verbindung" });
    });
  },
);

describe("Abruf fehlgeschlagen (#3138)", () => {
  it("Etsy: „Fehlgeschlagen“, Hinweis und Knopf führen zur Verbindung", () => {
    const k = etsyKarte({ lastSyncAt: vor(0), lastError: "Abruf fehlgeschlagen: Zugriff abgelehnt" }, vor(2));
    expect(k.status).toMatchObject({ text: "Fehlgeschlagen", tone: "danger", emphasis: "urgent" });
    expect(k.zugang).toEqual({ art: "store", verbindungId: "etsy" });
    expect(k.fehler).toBe("Abruf fehlgeschlagen: Zugriff abgelehnt");
    expect(loesungFuer(k)).toEqual({ art: "store", label: "Zur Verbindung" });
    expect(hinweisText(k)).toBe("Der letzte Abruf bei Etsy Payments ist fehlgeschlagen: Zugriff abgelehnt. Prüfe die Verbindung.");
  });

  it("Amazon: „Fehlgeschlagen“, Hinweis und Knopf führen zur Verbindung", () => {
    const k = amazonKarte({ lastCheckAt: vor(0), lastError: "Zugriff abgelehnt" }, vor(2));
    expect(k.status).toMatchObject({ text: "Fehlgeschlagen", tone: "danger", emphasis: "urgent" });
    expect(k.zugang).toEqual({ art: "store", verbindungId: "amazon" });
    expect(loesungFuer(k)).toEqual({ art: "store", label: "Zur Verbindung" });
    expect(hinweisText(k)).toBe("Der letzte Abruf bei Amazon ist fehlgeschlagen: Zugriff abgelehnt. Prüfe die Verbindung.");
  });

  it("Amazon: ein Fehler zählt auch bei ausgeschaltetem Zeitplan", () => {
    const k = amazonKarte({ aktiv: false, lastCheckAt: vor(1), lastError: "Zugriff abgelehnt" }, vor(2));
    expect(k.status?.text).toBe("Fehlgeschlagen");
  });

  it("Etsy: ein offener Konflikt steht auch in lastError, die Karte zeigt „Konflikt“ mit „Klären“ statt „Fehlgeschlagen“", () => {
    const k = etsyKarte({ lastSyncAt: vor(0), lastError: "Abruf fehlgeschlagen: Konflikt mit schon übernommenen Umsätzen", konflikt: true }, vor(2));
    expect(k.status).toMatchObject({ text: "Konflikt", detail: "1 Umsatz" });
    expect(k.fehler).toBeNull();
    expect(loesungFuer(k)).toEqual({ art: "klaeren", label: "Klären" });
  });

  it("nennt das Konto nicht noch einmal, wenn es schon so heißt", () => {
    const k = { ...etsyKarte({ lastError: "Abruf fehlgeschlagen: x" }, vor(2)), name: "Etsy Payments" };
    expect(hinweisText(k)).toBe("Der letzte Abruf ist fehlgeschlagen: x. Prüfe die Verbindung.");
  });

  it("zählt einen fehlgeschlagenen Abruf nicht als Stand, auch wenn der Zeitplan ihn als Abruf vermerkt hat", () => {
    // Etsy setzt lastSyncAt auch nach einem Fehlschlag (runDueEtsySyncs), Amazon lastCheckAt (zeitplan.ts)
    expect(etsyKarte({ lastSyncAt: vor(1), lastError: "Abruf fehlgeschlagen: x" }, vor(20)).quelle).toBe("Etsy · 24.11.");
    expect(amazonKarte({ lastCheckAt: vor(1), lastError: "x" }, vor(20)).quelle).toBe("Amazon · 24.11.");
  });

  it("sortiert und zählt das fehlgeschlagene Konto, nicht das aktuelle", () => {
    const aktuell = amazonKarte({ lastCheckAt: vor(1) }, vor(30));
    const kaputt = etsyKarte({ lastError: "Abruf fehlgeschlagen: x" }, vor(2));
    expect(nachDringlichkeit([aktuell, kaputt]).map((k) => k.name)).toEqual(["Mein Shop", "Marktplatz DE"]);
    expect(sammelHinweis([aktuell, kaputt])).toBe("Ein Konto braucht dich: Mein Shop (Fehlgeschlagen).");
  });
});

describe("Konto ohne Verbindung (#3138)", () => {
  it.each([
    ["Etsy", () => etsyKarte(null, vor(8))],
    ["Amazon", () => amazonKarte(null, vor(8))],
  ])("%s: zeigt „Veraltet“ wie bisher, mit „Datei importieren“", (_, karte) => {
    const k = karte();
    expect(k.status?.text).toBe("Veraltet");
    expect(k.zugang).toBeNull();
    expect(loesungFuer(k)).toEqual({ art: "datei", label: "Datei importieren" });
    expect(hinweisText(k)).toMatch(/Importiere eine neuere Datei oder verbinde das Konto\.$/);
  });

  it("macht ohne Verbindung keinen Zugang", () => {
    const accounts = [konto("e1", "etsy", null), konto("a1", "amazon", null)];
    expect(etsyZugaenge(null, accounts)).toEqual([]);
    expect(amazonZugaenge(null, accounts)).toEqual([]);
  });
});

describe("Zugänge der Konten (#3138)", () => {
  const etsy: EtsyStand = { rhythmus: "woechentlich", lastSyncAt: vor(2), lastError: null };
  const amazon: AmazonStand = { intervall: "vierzehntaegig", aktiv: true, lastCheckAt: vor(3), lastError: null };

  it("Etsy: der Zugang gehört dem ältesten Zahlungsdienstleister-Konto, wie der Import (etsy/import.ts)", () => {
    const accounts = [konto("neu", "etsy", null, { createdAt: vor(10) }), konto("alt", "etsy", null, { createdAt: vor(100) }), konto("k", "paypal", null)];
    expect(etsyZugaenge(etsy, accounts)).toEqual([
      { bankAccountId: "alt", art: "store", verbindungId: "etsy", weg: "Etsy", lastSyncAt: vor(2), fehler: null, veraltetNachTagen: 14 },
    ]);
  });

  it("Etsy: ein Konto, das kein Zahlungsdienstleister ist, bekommt keinen", () => {
    expect(etsyZugaenge(etsy, [konto("k", "etsy", null, { purpose: "geschaeft" })])).toEqual([]);
  });

  it("Amazon: jedes aktive Konto bekommt einen Zugang, ein ausgeschlossenes keinen", () => {
    const accounts = [
      konto("de", "amazon", null),
      konto("fr", "amazon", null),
      konto("weg", "amazon", null, { excludedAt: vor(5) }),
      konto("p", "paypal", null),
    ];
    const zugaenge: KontoZugang[] = amazonZugaenge(amazon, accounts);
    expect(zugaenge.map((z) => z.bankAccountId)).toEqual(["de", "fr"]);
    expect(zugaenge[0]).toEqual({
      bankAccountId: "de",
      art: "store",
      verbindungId: "amazon",
      weg: "Amazon",
      lastSyncAt: vor(3),
      fehler: null,
      veraltetNachTagen: 21,
    });
  });

  it("Amazon: ohne aktiven Zeitplan kein Stand und die Frist der übrigen Wege", () => {
    const [z] = amazonZugaenge({ ...amazon, aktiv: false }, [konto("de", "amazon", null)]);
    expect(z).toMatchObject({ lastSyncAt: null, fehler: null });
    expect(z?.veraltetNachTagen).toBeUndefined();
  });

  it("ein Konto mit unbekanntem Rhythmus fällt auf die Frist der übrigen Wege zurück, statt nie zu veralten", () => {
    expect(etsyZugaenge({ ...etsy, rhythmus: "gestern" }, [konto("e", "etsy", null)])[0]?.veraltetNachTagen).toBeUndefined();
    expect(amazonZugaenge({ ...amazon, intervall: "gestern" }, [konto("a", "amazon", null)])[0]?.veraltetNachTagen).toBeUndefined();
  });

  it("am Konto gibt es keinen Abruf: „Jetzt abrufen“ entfällt wie bei den Stores", () => {
    const z = etsyZugaenge(etsy, [konto("e", "etsy", null)])[0]!;
    expect(abrufZugang({ art: z.art, verbindungId: z.verbindungId })).toBeNull();
  });
});

describe("Frist der übrigen Wege bleibt sieben Tage (#3138)", () => {
  const zugang = (art: KontoZugang["art"], tage: number): KontoZugang => ({
    bankAccountId: "k1",
    art,
    verbindungId: "v1",
    weg: "Weg",
    lastSyncAt: vor(tage),
    fehler: null,
  });
  const status = (art: KontoZugang["art"], tage: number) => {
    const accounts = [konto("k1", "sumup", vor(60))];
    return kontenkarten({ accounts, zugaenge: [zugang(art, tage)], konflikte: [], jetzt: JETZT }).karten[0]!.status?.text ?? null;
  };

  it.each(["fints", "enablebanking", "psp", "store"] as const)("%s: sieben Tage ohne Status, acht Tage „Veraltet“", (art) => {
    expect(status(art, 7)).toBeNull();
    expect(status(art, 8)).toBe("Veraltet");
  });

  it("ein Konto nur mit Datei: sieben Tage ohne Status, acht Tage „Veraltet“", () => {
    const veraltet = (tage: number) =>
      kontenkarten({ accounts: [konto("k1", "sumup", vor(tage))], zugaenge: [], konflikte: [], jetzt: JETZT }).karten[0]!.status?.text ?? null;
    expect(veraltet(7)).toBeNull();
    expect(veraltet(8)).toBe("Veraltet");
  });
});

describe("verbindungsAnker", () => {
  it("führt Etsy und Amazon zu ihrem Abschnitt, die Stores zu dem der Stores", () => {
    expect(verbindungsAnker("etsy")).toBe("etsy");
    expect(verbindungsAnker("amazon")).toBe("amazon");
    expect(verbindungsAnker("appstore")).toBe("stores");
    expect(verbindungsAnker("googleplay")).toBe("stores");
  });
});
