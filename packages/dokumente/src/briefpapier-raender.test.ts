import {
  DEFAULT_OPTIONS,
  DEFAULT_PLAN_TEMPLATES,
  EINGEBAUTE_LAYOUTS,
  layoutVarianten,
  type LetterheadOptions,
  orderRateAmounts,
  planSchedule,
  steuerbescheinigung,
  ausschuettungAnteil,
} from "@haben/core";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dunningPdfData } from "./dunning.ts";
import type { Language } from "./i18n.ts";
import { BEISPIEL_PNG, musterMahnung, musterRechnung } from "./layout-beispiele.ts";
import { vorlageAlsDatei } from "./layout-startvorlage.ts";
import { confirmationPdfData, deliveryNotePdfData } from "./order.ts";
import { pdfData, renderJob, templateInputs } from "./pdf.ts";
import { quotePdfData } from "./quote.ts";
import { createRenderClient } from "./render-client.ts";
import { discountLines, gmbhSeller, sampleBuyer, sampleDocument } from "./samples.ts";
import { buildSteuerbescheinigungPdf, steuerbescheinigungPdfData } from "./steuerbescheinigung.ts";
import type { Letterhead } from "./types.ts";

/*
 * Eigene Ränder neben dem Briefpapier (#665): Neben dem Rand steht nichts, weder Schrift noch Logo, Linie oder GiroCode.
 * Gemessen am gerasterten Blatt (2 Punkte je mm) und an der Lage der Wörter (pdftotext -bbox).
 */

const client = createRenderClient({ timeoutMs: 20_000 });
afterAll(() => client.close());

/** Halbe Strichstärke und Kantenglättung am Rand */
const UNSCHAERFE = 0.5;
const PUNKTE_JE_MM = 2;
const PT_JE_MM = 72 / 25.4;

let vorhanden = true;
try {
  execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
} catch {
  vorhanden = false;
}

function imOrdner<T>(pdf: Uint8Array, lesen: (dir: string, datei: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "haben-raender-"));
  try {
    const datei = join(dir, "beleg.pdf");
    writeFileSync(datei, pdf);
    return lesen(dir, datei);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Punkt = { seite: number; x: number; y: number };

/** Bedruckte Stellen in mm, Seite für Seite */
function bedruckt(pdf: Uint8Array): Punkt[] {
  return imOrdner(pdf, (dir, datei) => {
    execFileSync("pdftoppm", ["-r", String(25.4 * PUNKTE_JE_MM), "-gray", datei, join(dir, "seite")]);
    const seiten = readdirSync(dir).filter((name) => name.endsWith(".pgm"));
    return seiten.sort().flatMap((name, index) => {
      const bild = readFileSync(join(dir, name));
      const kopf = /^P5\s+(\d+)\s+(\d+)\s+\d+\s/.exec(bild.subarray(0, 40).toString("latin1"))!;
      const breite = Number(kopf[1]);
      const punkte: Punkt[] = [];
      bild.subarray(kopf[0].length).forEach((wert, i) => {
        if (wert < 250) punkte.push({ seite: index + 1, x: (i % breite) / PUNKTE_JE_MM, y: Math.floor(i / breite) / PUNKTE_JE_MM });
      });
      return punkte;
    });
  });
}

type Wort = { seite: number; wort: string; links: number; rechts: number; oben: number };

/** Wörter mit ihrer Lage in mm, Seite für Seite */
const woerter = (pdf: Uint8Array): Wort[] =>
  imOrdner(pdf, (_dir, datei) => {
    const html = execFileSync("pdftotext", ["-bbox", datei, "-"], { encoding: "utf8" });
    return html
      .split("<page ")
      .slice(1)
      .flatMap((inhalt, index) =>
        [...inhalt.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)<\/word>/g)].map((m) => ({
          seite: index + 1,
          wort: m[4]!,
          links: Number(m[1]) / PT_JE_MM,
          rechts: Number(m[3]) / PT_JE_MM,
          oben: Number(m[2]) / PT_JE_MM,
        })),
      );
  });

/** Wörter derselben Zeile, die übereinander stehen */
const ueberdeckt = (liste: Wort[]): string[] =>
  liste.flatMap((a, i) =>
    liste
      .slice(i + 1)
      .filter((b) => a.seite === b.seite && Math.abs(a.oben - b.oben) < 1 && Math.min(a.rechts, b.rechts) - Math.max(a.links, b.links) > 0.3)
      .map((b) => `${a.wort} über ${b.wort}`),
  );

const ohneLeerraum = (text: string) => text.replaceAll(/\s/g, "").toLowerCase();
/** Was von den Texten nicht auf dem Blatt steht; Zeilenumbruch und Schreibweise der Vorlage zählen nicht */
const fehlt = (liste: Wort[], texte: string[]) => {
  const blatt = ohneLeerraum(liste.map((w) => w.wort).join(""));
  return texte.filter((text) => !blatt.includes(ohneLeerraum(text)));
};

/** Briefkopf mit Briefpapier, breitem Logo und den Rändern; ohne Falzmarken, die am Blattrand stehen müssen */
const briefkopf = (options: Partial<LetterheadOptions>, layout?: Letterhead["layout"]): Letterhead => ({
  options: { ...DEFAULT_OPTIONS, foldMarks: false, ...options },
  backgroundPdf: new Uint8Array([1]),
  logo: { data: BEISPIEL_PNG, format: "png" },
  accent: "#1F6F5C",
  ...(layout ? { layout } : {}),
});

/** Voller Beleg: Rabatte, Artikelnummern, langer Text, hoher Betrag, GiroCode, Pflichtangaben der GmbH und zwei Seiten */
function volleRechnung(lh: Letterhead, language: Language = "de") {
  const positionen = Array.from({ length: 4 }, () => discountLines).flat();
  const doc = sampleDocument({ lines: [...positionen, { ...discountLines[0]!, unitPrice: 1_234_567 }], discount: { kind: "prozent", value: 500 } });
  const lines = doc.lines.map((line, i) => ({
    ...line,
    itemNumber: `ART-2026-${i}`,
    detail: "Anbindung der Warenwirtschaft an den Onlineshop einschließlich Dokumentation:\n- Entwurf\n- Abnahme",
  }));
  const data = pdfData({ ...doc, ...lh, lines, language, seller: gmbhSeller });
  const referenz = [
    { group: "referenz" as const, label: "Ihre Bestellung", value: "PO-2026-551-BESTELLUNG" },
    { group: "referenz" as const, label: "Leitweg-ID", value: "04011000-1234512345-06" },
    { group: "referenz" as const, label: "Abrechnungszeitraum", value: "01.07.2026 – 31.07.2026" },
  ];
  return { ...data, meta: [...data.meta, ...referenz] };
}

/** Klar in der heutigen und der klassischen Fassung, die eigene Vorlagen hat (rechnung.typ, mahnung.typ) */
const KLAR: NonNullable<Letterhead["layout"]>[] = [
  { id: "klar", optionen: {} },
  { id: "klar", optionen: { fassung: "klassisch" } },
];
const varianten = EINGEBAUTE_LAYOUTS.flatMap((layout) => layoutVarianten(layout).map((optionen) => ({ id: layout.id, optionen })));
const mitRandspalte = varianten.filter(({ optionen }) => optionen.fuss === "rechts");
const ohneRandspalte = varianten.filter(({ optionen }) => optionen.fuss !== "rechts");

const setzen = (art: "beleg" | "mahnung", data: object, lh: Letterhead) => client.renderPdf(renderJob(art, data, lh), "2026-10-02");
const rechtsVon = (punkte: Punkt[], mm: number) => punkte.filter((p) => p.x > mm);
/** Im Anschriftfeld (DIN 5008 Form B, 45 bis 90 mm) steht die Anschrift weiter links, damit sie im Fenster bleibt */
const linksVon = (punkte: Punkt[], mm: number) => punkte.filter((p) => p.x < mm && !(p.seite === 1 && p.y >= 45 && p.y <= 90));

describe.skipIf(!vorhanden)("Eigene Ränder neben dem Briefpapier in den eingebauten Layouts", () => {
  it.each(ohneRandspalte.map((layout) => [`${layout.id} ${JSON.stringify(layout.optionen)}`, layout] as const))("%s", async (_name, layout) => {
    for (const art of ["beleg", "mahnung"] as const) {
      const daten = (lh: Letterhead) => (art === "beleg" ? volleRechnung(lh) : dunningPdfData(musterMahnung(lh, gmbhSeller)));

      const rechts = briefkopf({ backgroundMarginRight: 55 }, layout);
      const inhalt = daten(rechts);
      const schmal = await setzen(art, inhalt, rechts);
      const punkte = bedruckt(schmal);
      expect(punkte.length, "das Blatt ist bedruckt").toBeGreaterThan(1000);
      expect(rechtsVon(punkte, 210 - 55 + UNSCHAERFE), `${art}, Rand rechts`).toEqual([]);
      const texte = woerter(schmal);
      // Ein Trennstrich am Zeilenende hängt um seine Breite über
      expect(
        texte.filter((w) => w.rechts > 210 - 55 + 1),
        `${art}, Text im Rand rechts`,
      ).toEqual([]);
      expect(ueberdeckt(texte), `${art}, übereinander`).toEqual([]);
      const tage = inhalt.meta.flatMap((m) => m.value.match(/\d{2}\.\d{2}\.\d{4}/g) ?? []);
      expect(
        tage.filter((tag) => !texte.some((w) => w.wort.includes(tag))),
        `${art}, im Datum umbrochen`,
      ).toEqual([]);
      const letzteSeite = texte.filter((w) => w.seite === texte.at(-1)!.seite).map((w) => w.wort);
      if (art === "mahnung") expect(letzteSeite.join(" "), "der Gruß steht nicht allein").toContain("Fragen beantworten wir gern");
      const nummern = "lines" in inhalt ? inhalt.lines.map((l) => l.itemNumber ?? "") : [];
      expect(fehlt(texte, [...inhalt.meta.map((m) => m.label), ...nummern]), `${art}, fehlt auf dem Blatt`).toEqual([]);

      const links = briefkopf({ backgroundMarginLeft: 65 }, layout);
      const pdf = await setzen(art, daten(links), links);
      expect(ueberdeckt(woerter(pdf)), `${art}, übereinander`).toEqual([]);
      expect(linksVon(bedruckt(pdf), 65 - UNSCHAERFE), `${art}, Rand links`).toEqual([]);
      const anschrift = woerter(pdf).find((w) => w.wort === "Beispiel" && w.oben > 60 && w.oben < 90)!;
      expect(anschrift.links, `${art}, Anschrift im Fenster`).toBeCloseTo(25, 0);
    }
  });

  const kurz = DEFAULT_PLAN_TEMPLATES[0]!.rows;
  const plaene = [kurz, kurz.map((zeile) => ({ ...zeile, label: `${zeile.label} nach Fertigstellung des Rohbaus` }))];
  it.each(varianten.map((layout) => [`${layout.id} ${JSON.stringify(layout.optionen)}`, layout] as const))(
    "im Zahlungsplan steht nichts übereinander, mit und ohne eigene Ränder: %s",
    async (_name, layout) => {
      for (const rand of [null, 40, 60])
        for (const [i, plan] of plaene.entries()) {
          const lh = briefkopf({ backgroundMarginRight: rand }, layout);
          const muster = musterRechnung(lh, gmbhSeller);
          const paymentPlan = planSchedule(plan, orderRateAmounts(muster.totals, "netto"), "netto");
          const texte = woerter(await setzen("beleg", quotePdfData({ ...muster, validUntil: "2026-11-30", paymentPlan }), lh));
          expect(ueberdeckt(texte), `Rand ${rand}, Plan ${i + 1}`).toEqual([]);
          expect(fehlt(texte, ["Auftragserteilung", "Schlussrechnung"]), `Rand ${rand}, Plan ${i + 1}`).toEqual([]);
        }
    },
  );

  it("ein langer Schlusstext der Mahnung bleibt vollständig", async () => {
    const zeilen = Array.from({ length: 80 }, (_, i) => `Zeile ${10 + i}.`);
    for (const layout of ohneRandspalte) {
      const lh = briefkopf({ backgroundMarginRight: 55 }, layout);
      const mahnung = { ...musterMahnung(lh, gmbhSeller), closing: zeilen.join("\n") };
      const texte = woerter(await setzen("mahnung", dunningPdfData(mahnung), lh));
      expect(fehlt(texte, [...zeilen, "Grüßen"]), JSON.stringify(layout)).toEqual([]);
    }
  }, 20_000);

  it("die Artikelnummer behält ihre Spalte, solange der Satz breit genug ist, sonst steht sie über der Beschreibung", async () => {
    for (const layout of KLAR) {
      const nummer = async (rand: number) => {
        const lh = briefkopf({ backgroundMarginRight: rand }, layout);
        const texte = woerter(await setzen("beleg", volleRechnung(lh), lh));
        const beschreibung = texte.find((w) => w.wort === "Beschreibung")!;
        return texte.find((w) => w.wort === "ART-2026-0")!.links - beschreibung.links;
      };
      expect(await nummer(40), "eigene Spalte vor der Beschreibung").toBeLessThan(-5);
      expect(await nummer(45), "in der Spalte der Beschreibung").toBeGreaterThanOrEqual(-0.5);
    }
  });

  it("ein Logo in der Mitte steht mittig zwischen den eigenen Rändern", async () => {
    for (const layout of KLAR) {
      const lh = briefkopf({ logoPosition: "mitte", backgroundMarginLeft: 15, backgroundMarginRight: 55 }, layout);
      const mitLogo = bedruckt(await setzen("beleg", pdfData({ ...sampleDocument(), ...lh }), lh)).filter((p) => p.seite === 1 && p.y > 18 && p.y < 40);
      const kanten = mitLogo.map((p) => p.x);
      expect(Math.abs((Math.min(...kanten) + Math.max(...kanten)) / 2 - (15 + 210 - 55) / 2)).toBeLessThan(1);
    }
  });

  it("die Layouts mit Randspalte behalten ihren Satzspiegel", () => {
    expect(mitRandspalte.map((l) => l.id)).toEqual(expect.arrayContaining(["elegant", "atelier"]));
    for (const layout of mitRandspalte) {
      const { look } = templateInputs({}, briefkopf({ backgroundMarginRight: 55 }, layout)) as { look: object };
      expect(look).not.toHaveProperty("marginRight");
    }
  });
});

describe.skipIf(!vorhanden)("Heruntergeladenes Layout mit Randspalte", () => {
  it.each(["layout-elegant-rechts", "layout-atelier-rechts"])("%s behält auch als eigenes Layout seinen Satzspiegel", async (vorlage) => {
    // Ein eigenes Layout bekommt die Ränder immer, ein eingebautes mit Randspalte nicht (vorlage-eingaben.ts)
    const lage = async (rand: number | null) => {
      const lh = briefkopf({ backgroundMarginLeft: rand });
      const job = renderJob("beleg", volleRechnung(lh), lh);
      const workspace = mkdtempSync(join(tmpdir(), "haben-eigenes-"));
      try {
        const main = join(workspace, "layout.typ");
        writeFileSync(main, vorlageAlsDatei(`${vorlage}.typ`));
        return woerter(await client.renderPdf({ ...job, workspace, main }, "2026-10-02"));
      } finally {
        rmSync(workspace, { recursive: true, force: true });
      }
    };
    expect(await lage(65)).toEqual(await lage(null));
  });
});

describe("Eigene Ränder in den Daten der Vorlage", () => {
  const look = (lh: Letterhead) => (templateInputs({}, lh) as { look: Record<string, unknown> }).look;

  it("nennt beide Ränder, sobald einer gesetzt ist, der andere bleibt wie im Layout", () => {
    expect(look(briefkopf({ backgroundMarginRight: 55 }))).toMatchObject({ marginLeft: 25, marginRight: 55 });
    expect(look(briefkopf({ backgroundMarginLeft: 60 }))).toMatchObject({ marginLeft: 60, marginRight: 20 });
  });

  it("fehlen ohne eigene Ränder, ohne Briefpapier und bei Unzulässigem, das Blatt bleibt dann wie bisher", () => {
    const { backgroundPdf: _papier, ...ohnePapier } = briefkopf({ backgroundMarginRight: 55 });
    for (const lh of [briefkopf({}), ohnePapier, briefkopf({ backgroundMarginRight: 5 }), briefkopf({ backgroundMarginLeft: 60, backgroundMarginRight: 60 })]) {
      expect(look(lh)).not.toHaveProperty("marginLeft");
      expect(look(lh)).not.toHaveProperty("marginRight");
    }
  });

  it("gelten auch neben einem Bild und für ein eigenes Layout", () => {
    const { backgroundPdf: _papier, ...bild } = briefkopf({ backgroundMarginRight: 55 });
    expect(look({ ...bild, background: { data: BEISPIEL_PNG, format: "png" } })).toMatchObject({ marginRight: 55 });
  });
});

describe.skipIf(!vorhanden)("Eigene Ränder je Belegart", () => {
  const lh = briefkopf({ backgroundMarginRight: 55 });
  const muster = musterRechnung(lh, gmbhSeller);
  const bestellung = {
    ...muster,
    validUntil: "2026-11-30",
    paymentPlan: planSchedule(
      [{ label: "Anzahlung bei Auftragserteilung", share: { kind: "rest" }, due: "Bei Auftrag" }],
      orderRateAmounts(muster.totals, "netto"),
      "netto",
    ),
  };
  const lieferschein = {
    reference: { kind: "rechnung" as const, number: "2026-034", issueDate: "2026-10-02" },
    deliveryDate: "2026-10-01",
    date: "2026-10-01",
    seller: gmbhSeller,
    buyer: sampleBuyer,
    lines: muster.lines,
    note: "Ware geprüft",
    ...lh,
  };
  it.each<[string, object]>([
    ["Rechnung auf Englisch", volleRechnung(lh, "en")],
    ["Angebot mit Zahlungsplan", quotePdfData(bestellung)],
    ["Auftragsbestätigung", confirmationPdfData(bestellung, "2026-10-05")],
    ["Lieferschein", deliveryNotePdfData(lieferschein)],
    ["Stornorechnung", pdfData({ ...sampleDocument({ kind: "storno" }), ...lh })],
  ])("%s", async (_name, data) => {
    expect(rechtsVon(bedruckt(await setzen("beleg", data, lh)), 210 - 55 + UNSCHAERFE)).toEqual([]);
  });

  it("Steuerbescheinigung", () => {
    const r = steuerbescheinigung({
      aussteller: { name: "Nordlicht Software GmbH", strasse: "Hafenallee 3", plz: "28217", ort: "Bremen", steuernummer: "60/145/12345" },
      glaeubiger: { name: "Erika Muster", strasse: "Lindenweg 1", plzOrt: "28195 Bremen", idnr: "86095742719", religionsgemeinschaft: "römisch-katholisch" },
      anteil: { ...ausschuettungAnteil({ brutto: 1_000_000, ausEinlagekonto: 200_000, kirchensteuer: 9 }), religionsschluessel: "026300" },
      beschluss: { datum: "2026-04-28", geschaeftsjahr: 2025 },
      zahlungstag: "2026-05-05",
      ausstellungstag: "2026-05-06",
    });
    if (!r.ok) throw new Error(r.fehlend.join(" "));
    const { bescheinigung } = r;
    const blatt = (options: Partial<LetterheadOptions>) => buildSteuerbescheinigungPdf({ bescheinigung, ...briefkopf(options) });
    const setze = (options: Partial<LetterheadOptions>) => bedruckt(blatt(options));
    const angaben = steuerbescheinigungPdfData({ bescheinigung, ...briefkopf({}) }).meta.map((m) => m.label);
    for (const options of [{}, { backgroundMarginRight: 35 }, { backgroundMarginRight: 55 }, { backgroundMarginLeft: 65 }]) {
      const texte = woerter(blatt(options));
      expect(fehlt(texte, angaben), JSON.stringify(options)).toEqual([]);
      expect(ueberdeckt(texte), JSON.stringify(options)).toEqual([]);
      const anschrift = texte.find((w) => w.wort === "Lindenweg" && w.oben > 45 && w.oben < 90)!;
      expect(anschrift.links, "Anschrift im Fenster").toBeCloseTo(20, 0);
    }
    for (const rand of [35, 55]) expect(rechtsVon(setze({ backgroundMarginRight: rand }), 210 - rand + 1), `${rand} mm rechts`).toEqual([]);
    // Falz- und Lochmarken stehen hier immer am Blattrand
    const ohneMarken = setze({ backgroundMarginLeft: 65 }).filter((p) => p.x > 10);
    expect(linksVon(ohneMarken, 65 - 1)).toEqual([]);
    // Ein Bild als Briefpapier liegt hier nicht unter dem Blatt, also gelten auch seine Ränder nicht
    const { backgroundPdf: _papier, ...kopf } = briefkopf({ backgroundMarginRight: 55 });
    const mitBild = bedruckt(buildSteuerbescheinigungPdf({ bescheinigung, ...kopf, background: { data: BEISPIEL_PNG, format: "png" } }));
    expect(rechtsVon(mitBild, 210 - 55 + 1)).not.toEqual([]);
  });
});

describe.skipIf(!vorhanden)("Kerndaten neben oder unter der Anschrift", () => {
  const lage = async (rand: number, layout?: Letterhead["layout"]) => {
    const lh = briefkopf({ backgroundMarginRight: rand }, layout);
    const liste = woerter(await setzen("beleg", pdfData({ ...sampleDocument(), ...lh }), lh));
    return liste.find((w) => w.wort === "Rechnungsnummer")!;
  };

  it.each([
    ["Klar", undefined],
    ["Klar klassisch", { id: "klar", optionen: { fassung: "klassisch" } }],
    ["Strukturiert mit Gitter", { id: "strukturiert", optionen: { infoblock: "gitter" } }],
  ] as const)("%s: bis 35 mm daneben, mit breiterem Rand darunter", async (_name, layout) => {
    const daneben = await lage(35, layout);
    expect(daneben.oben).toBeLessThan(65);
    expect(daneben.links).toBeGreaterThanOrEqual(110);
    const darunter = await lage(55, layout);
    expect(darunter.oben).toBeGreaterThan(90);
    expect(darunter.links).toBeLessThan(35);
  });
});
