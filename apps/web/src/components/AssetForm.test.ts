import { type AssetKind, type BikePrivateUse, CAR_DRIVES, type CarPrivateUse, type PrivateUse } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssetForm, type AssetFormValues, kindPatch, privateUseShown } from "./AssetForm.tsx";
import { AssetBasics, AssetDepreciation, methodChoices, rateOptions } from "./AssetFormTeile.tsx";
import { assetState, readAsset, type AssetState } from "./asset-form-lesen.ts";

const pkw: AssetFormValues = {
  name: "VW Passat",
  kind: "kfz",
  method: "linear",
  acquisitionDate: "2026-03-15",
  cost: 3_000_000,
  usefulLifeMonths: 72,
  degressiveRate: null,
  linearFromYear: null,
  memoValue: false,
  openingDate: "",
  openingBookValue: 0,
  kost1Id: "1ba4a840-cc02-49a4-90be-c13c2fb4c389",
  kost2Id: null,
  disposalDate: null,
  disposalWithdrawal: null,
  privateUse: { listPrice: 4_000_000, drive: "verbrenner", rate: 100, vat: true },
  note: "",
};

/** Wie chooseKind in AssetForm: je gewählter Art set(kindPatch(kind, v.kind)) */
function waehle(start: AssetState, arten: AssetKind[]): AssetState {
  const v = { ...start };
  for (const kind of arten) Object.assign(v, kindPatch(kind, v.kind));
  return v;
}

describe("Wahl der Art im Anlageformular (#312)", () => {
  it("Fahrzeug schlägt sechs Jahre vor, Sonstige Transportmittel lässt sie nicht stehen", () => {
    expect(kindPatch("kfz")).toMatchObject({ kind: "kfz", method: "linear", years: "6" });
    expect(kindPatch("transport")).toEqual({ kind: "transport", method: "linear", years: "" });
  });

  it("nimmt das Häkchen „privat genutzt“ bei jedem Wechsel der Art zurück (#530)", () => {
    // Sonst würde aus „Auch privat genutzt“ eines Pkw unbemerkt „Fahrrad oder E-Bike, auch privat genutzt“
    expect(kindPatch("transport", "kfz")).toMatchObject({ privateUsed: false });
    expect(kindPatch("kfz", "transport")).toMatchObject({ privateUsed: false });
    expect(kindPatch("kfz", "kfz")).not.toHaveProperty("privateUsed");
  });

  it("auch wenn die Wahl über andere Arten führt, etwa nach einem Fehlgriff (Review in PR #3127)", () => {
    const umweg = waehle(assetState(pkw), ["edv", "buero", "sonstiges", "transport"]);
    expect(umweg.kind).toBe("transport");
    // Nutzungsdauer neu eintragen, wie nach jedem Wechsel der Art (#312); dann darf keine Fahrrad-Privatnutzung entstehen
    expect(readAsset({ ...umweg, years: "7" }, false).values?.privateUse).toBeNull();
    expect(waehle(assetState(pkw), ["sonstiges", "transport"]).privateUsed).toBe(false);
  });

  it("Elektro-AfA (§ 7 Abs. 2a EStG) nur bei Fahrzeugen, nicht bei sonstigen Transportmitteln", () => {
    expect(methodChoices("kfz", false, true)).toContain("elektro");
    expect(methodChoices("transport", false, true)).not.toContain("elektro");
    expect(methodChoices("kfz", false, false)).not.toContain("elektro");
  });
});

describe("Satz je Monat der Privatnutzung (#3148)", () => {
  it("unterscheidet für 2019 die Preise erst ab dem Jahreswechsel", () => {
    const options = rateOptions(50, "2019-01-01");
    expect(options[1]).toMatchObject({
      label: "0,5 % (Vorschlag)",
      description: "Begünstigter Plug-in-Hybrid oder Elektroauto (2019 alle, ab 2020 über 60.000\u00a0€ Listenpreis)",
    });
    expect(options[2]!.description).toBe("Ab 2020: Elektroauto bis 60.000\u00a0€ Listenpreis");
  });

  it("nennt je Satz, wofür er gilt, und markiert den Vorschlag in der Bezeichnung", () => {
    const options = rateOptions(25, "2025-03-01");
    expect(options.map((o) => [o.value, o.label])).toEqual([
      ["100", "1 %"],
      ["50", "0,5 %"],
      ["25", "0,25 % (Vorschlag)"],
    ]);
    expect(options.map((o) => o.description)).toEqual([
      "Verbrenner, Hybride ohne Begünstigung und jedes Auto, das vor 2019 angeschafft wurde",
      "Ab 2019 angeschafft: begünstigter Plug-in-Hybrid oder Elektroauto über 70.000\u00a0€ Listenpreis",
      "Ab 2019 angeschafft: Elektroauto bis 70.000\u00a0€ Listenpreis",
    ]);
  });

  it("Preisgrenze nach dem Anschaffungsdatum wie electricPriceLimit, ohne Datum allgemein", () => {
    expect(rateOptions(100, "2023-12-31")[2]!.description).toBe("Ab 2019 angeschafft: Elektroauto bis 60.000\u00a0€ Listenpreis");
    expect(rateOptions(100, "2025-07-01")[2]!.description).toBe("Ab 2019 angeschafft: Elektroauto bis 100.000\u00a0€ Listenpreis");
    expect(rateOptions(100, "").map((o) => o.description)).toEqual([
      "Verbrenner, Hybride ohne Begünstigung und jedes Auto, das vor 2019 angeschafft wurde",
      "Ab 2019 angeschafft: begünstigter Plug-in-Hybrid oder Elektroauto über der Preisgrenze",
      "Ab 2019 angeschafft: Elektroauto bis zur Preisgrenze",
    ]);
    expect(rateOptions(100, "").map((o) => o.label)).toEqual(["1 % (Vorschlag)", "0,5 %", "0,25 %"]);
  });
});

describe("Sperre von Art und Abschreibung als Select (#3148)", () => {
  const initial: AssetFormValues = {
    name: "Transporter",
    kind: "kfz",
    method: "degressiv",
    acquisitionDate: "2024-04-10",
    cost: 4_000_000,
    usefulLifeMonths: 72,
    degressiveRate: null,
    linearFromYear: null,
    memoValue: false,
    openingDate: "",
    openingBookValue: 0,
    kost1Id: null,
    kost2Id: null,
    disposalDate: null,
    disposalWithdrawal: null,
    privateUse: null,
    note: "",
  };
  const v = assetState(initial);
  const keep = () => undefined;
  const noError = () => undefined;
  /** Die Knöpfe mit role="combobox" im statischen HTML, je mit der Angabe, ob er gesperrt ist */
  const comboboxes = (html: string) => [...html.matchAll(/<button[^>]*role="combobox"[^>]*>/g)].map(([tag]) => /\sdisabled=""/.test(tag));

  it("Art: bei gesperrter Anlage (gebucht oder aus dem Beleg) gesperrt, sonst frei", () => {
    const basics = (locked: boolean) =>
      renderToStaticMarkup(
        createElement(AssetBasics, { v, set: keep, error: noError, chooseKind: keep, locked, costCenters: [], costCenterLocked: false, hadKost2: false }),
      );
    expect(comboboxes(basics(true))).toEqual([true]);
    expect(comboboxes(basics(false))).toEqual([false]);
  });

  it("Abschreibung: gebucht gesperrt, bei der Beleg-Anlage vor der ersten AfA (lifeEditable) frei", () => {
    const depreciation = (locked: boolean, lifeEditable: boolean) =>
      renderToStaticMarkup(
        createElement(AssetDepreciation, {
          v,
          set: keep,
          error: noError,
          locked,
          lifeEditable,
          switchEditable: false,
          elektroOffered: true,
          showOpening: false,
          lifeMonths: 72,
        }),
      );
    expect(comboboxes(depreciation(true, false))).toEqual([true]);
    // Mit gesperrter Nutzungsdauer fehlt die Suche in der AfA-Tabelle (#2162)
    expect(depreciation(true, false)).not.toContain("Eintrag in der AfA-Tabelle");
    expect(depreciation(true, true)).toContain("Eintrag in der AfA-Tabelle");
    expect(comboboxes(depreciation(true, true))).toEqual([false]);
    expect(comboboxes(depreciation(false, true))).toEqual([false]);
  });
});

describe("Abschnitt „Privatnutzung“ im Anlageformular (#3146)", () => {
  const fahrzeug = { kind: "kfz", available: true, locked: false, used: false } as const;

  it("nur bei Fahrzeugen und nicht in GmbH oder UG", () => {
    expect(privateUseShown(fahrzeug)).toBe(true);
    expect(privateUseShown({ ...fahrzeug, kind: "buero" })).toBe(false);
    expect(privateUseShown({ ...fahrzeug, available: false })).toBe(false);
  });

  it("auch bei Sonstigen Transportmitteln für Fahrrad und E-Bike (#530), nicht in GmbH oder UG", () => {
    expect(privateUseShown({ ...fahrzeug, kind: "transport" })).toBe(true);
    expect(privateUseShown({ ...fahrzeug, kind: "transport", available: false })).toBe(false);
    expect(privateUseShown({ ...fahrzeug, kind: "transport", locked: true, used: false })).toBe(false);
  });

  it("nach der ersten Buchung nur, wenn das Fahrzeug privat genutzt wird: kein leeres, gesperrtes Kästchen", () => {
    expect(privateUseShown({ ...fahrzeug, locked: true, used: true })).toBe(true);
    expect(privateUseShown({ ...fahrzeug, locked: true, used: false })).toBe(false);
    expect(privateUseShown({ ...fahrzeug, locked: false, used: true })).toBe(true);
  });
});

describe("Formular einer Anlage wie auf ihrer Seite: Abschnitt „Privatnutzung“ (#3146)", () => {
  const wagen: AssetFormValues = {
    name: "Prüfwagen",
    kind: "kfz",
    method: "linear",
    acquisitionDate: "2024-03-15",
    cost: 3_600_000,
    usefulLifeMonths: 72,
    degressiveRate: null,
    linearFromYear: null,
    memoValue: false,
    openingDate: "2024-03-15",
    openingBookValue: 3_600_000,
    kost1Id: null,
    kost2Id: null,
    disposalDate: null,
    disposalWithdrawal: null,
    privateUse: null,
    note: "",
  };
  const privat: AssetFormValues = { ...wagen, privateUse: { listPrice: 4_800_000, drive: "verbrenner", rate: 100, vat: true } };

  /** Props wie auf der Seite einer Anlage (anlagen/$id.tsx): `locked` ist dort `booked || fromDocument`, `privateUseLocked` nur `booked` */
  function zeichne(initial: AssetFormValues, { booked, fromDocument }: { booked: boolean; fromDocument: boolean }) {
    return renderToStaticMarkup(
      createElement(AssetForm, {
        initial,
        sperren: { locked: booked || fromDocument, lifeEditable: !booked, switchEditable: false, privateUseLocked: booked, costCenterLocked: booked },
        privateUseAvailable: true,
        elektroOffered: true,
        showOpening: !fromDocument,
        costCenters: [],
        submitLabel: "Speichern",
        busy: false,
        onSubmit: () => {},
      }),
    );
  }

  it("gebuchtes Fahrzeug ohne Privatnutzung: kein Abschnitt", () => {
    expect(zeichne(wagen, { booked: true, fromDocument: false })).not.toContain('id="asset-private-use"');
  });

  it("gebuchtes Fahrzeug mit Privatnutzung: Abschnitt bleibt, als Liste statt gesperrter Felder (#3161)", () => {
    expect(zeichne(privat, { booked: true, fromDocument: false })).toMatch(/<h3 id="asset-private-use">Privatnutzung<\/h3><dl class="facts"[^>]*>/);
  });

  it("Fahrrad (#530): Abschnitt mit dem Häkchen fürs Fahrrad, gebucht als Liste, gebucht ohne Privatnutzung keiner", () => {
    const rad: AssetFormValues = { ...wagen, name: "E-Bike", kind: "transport", usefulLifeMonths: 84 };
    const radPrivat: AssetFormValues = { ...rad, privateUse: { vehicle: "fahrrad", listPrice: 408_000, vat: true, withCostDeduction: true } };
    expect(zeichne(rad, { booked: false, fromDocument: false })).toMatch(
      /<h3 id="asset-private-use">Privatnutzung<\/h3><fieldset class="stack fieldset-plain" style="gap:12px;"><label class="checkbox"><input type="checkbox"\/>Fahrrad oder E-Bike, auch privat genutzt/,
    );
    expect(zeichne(radPrivat, { booked: true, fromDocument: false })).toMatch(/<h3 id="asset-private-use">Privatnutzung<\/h3><dl class="facts"[^>]*>/);
    expect(zeichne(rad, { booked: true, fromDocument: false })).not.toContain('id="asset-private-use"');
  });

  it("Fahrzeug aus einem Beleg vor der ersten AfA ohne Privatnutzung: Abschnitt zum Ankreuzen, nicht gesperrt", () => {
    expect(zeichne(wagen, { booked: false, fromDocument: true })).toMatch(
      /<h3 id="asset-private-use">Privatnutzung<\/h3><fieldset class="stack fieldset-plain" style="gap:12px;"><div class="checkbox-hinted"><label class="checkbox"><input type="checkbox" aria-describedby="private-use-hint"\/>/,
    );
  });
});

describe("Gebuchte Privatnutzung als Liste statt gesperrter Felder (#3161)", () => {
  const wagen: AssetFormValues = {
    name: "Firmenwagen",
    kind: "kfz",
    method: "linear",
    acquisitionDate: "2024-03-15",
    cost: 4_000_000,
    usefulLifeMonths: 72,
    degressiveRate: null,
    linearFromYear: null,
    memoValue: false,
    openingDate: "2025-01-01",
    openingBookValue: 3_444_444,
    kost1Id: null,
    kost2Id: null,
    disposalDate: null,
    disposalWithdrawal: null,
    privateUse: null,
    note: "",
  };
  // Listenpreis mit Cent: die Liste nennt ihn wie eingetragen, gerechnet wird mit 48.000 €
  const verbrenner: CarPrivateUse = { listPrice: 4_805_000, drive: "verbrenner", rate: 100, vat: true };
  const elektro: CarPrivateUse = { listPrice: 5_880_000, drive: "elektro", rate: 25, vat: true };
  // Ohne Vorsteuer beim Kauf (oder als Kleinunternehmer) speichert Haben die Privatnutzung ohne Umsatzsteuer
  const hybrid: CarPrivateUse = { listPrice: 4_500_000, drive: "hybrid", rate: 50, vat: false };

  // BMF vom 05.11.2021, Beispiel 1: Elektroauto von 2018, 25,4 kWh, 45.000 € Listenpreis (#3132)
  const zoe: AssetFormValues = { ...wagen, acquisitionDate: "2018-03-15" };
  const mitBatterie: CarPrivateUse = {
    listPrice: 4_500_000,
    drive: "elektro",
    rate: 100,
    vat: true,
    battery: { capacity: 25_400, firstRegistrationYear: 2018 },
  };

  /** Props wie auf der Seite einer Anlage (anlagen/$id.tsx) nach der ersten AfA-Buchung */
  function abschnitt(privateUse: PrivateUse, booked = true, kleinunternehmer = false, anlage = wagen): string {
    const html = renderToStaticMarkup(
      createElement(AssetForm, {
        initial: { ...anlage, ...(privateUse.vehicle === "fahrrad" ? { name: "E-Bike", kind: "transport" as const } : {}), privateUse },
        sperren: { locked: booked, lifeEditable: !booked, switchEditable: false, privateUseLocked: booked, costCenterLocked: booked },
        privateUseAvailable: true,
        elektroOffered: true,
        kleinunternehmer,
        showOpening: true,
        costCenters: [],
        submitLabel: "Speichern",
        busy: false,
        onSubmit: () => {},
      }),
    );
    const treffer = html.match(/<section class="form-section" aria-labelledby="asset-private-use">(.*?)<\/section>/s);
    expect(treffer, "Abschnitt „Privatnutzung“").not.toBeNull();
    return treffer![1]!;
  }
  const text = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("\u00a0", " ");
  const GRUND = "Lässt sich nicht mehr ändern, weil für die Anlage schon gebucht ist; gerechnet nach der Listenpreismethode (ohne Fahrtenbuch).";

  /** Der Grund unter der Liste, als Text */
  const grund = (html: string) => text(html.match(/<p class="small muted"[^>]*>(.*?)<\/p>/s)?.[1] ?? "");

  /** Name und Wert der Liste (`dl.facts`) im Abschnitt, als Text */
  function liste(html: string): [string, string][] {
    const dl = html.match(/<dl class="facts"[^>]*>(.*?)<\/dl>/s)?.[1];
    expect(dl, "Liste aus Name und Wert (dl.facts)").toBeDefined();
    return [...dl!.matchAll(/<dt>(.*?)<\/dt><dd(?: class="amount")?>(.*?)<\/dd>/gs)].map(([, name, wert]) => [text(name!), text(wert!)]);
  }

  it("Verbrenner: feste Eingaben und was Haben daraus je Monat bucht als Liste aus Name und Wert, darunter der Grund, ohne Bedienelemente", () => {
    const html = abschnitt(verbrenner);
    expect(html).not.toMatch(/<(input|select|textarea|button|fieldset)\b/);
    expect(liste(html)).toEqual([
      ["Bruttolistenpreis", "48.050,00 €"],
      ["Antrieb", "Verbrenner"],
      ["Satz je Monat", "1 %"],
      ["Entnahme je Monat", "480,00 €"],
      ["Bemessung je Monat", "384,00 €"],
      ["Umsatzsteuer je Monat", "72,96 €"],
    ]);
    // Unter der Liste der Grund, leise wie ein Hinweis
    expect(html).toMatch(
      new RegExp(
        `^<h3 id="asset-private-use">Privatnutzung</h3><dl class="facts"[^>]*>.*</dl><p class="small muted"[^>]*>${GRUND.replace(/[()]/g, "\\$&")}</p>$`,
        "s",
      ),
    );
    // Beträge mit gleich breiten Ziffern (DESIGN.md, Zahlen), auch der Listenpreis
    expect(html).toContain('<dt>Bruttolistenpreis</dt><dd class="amount">48.050,00\u00a0€</dd>');
    expect(html).toContain('<dt>Entnahme je Monat</dt><dd class="amount">480,00\u00a0€</dd>');
    expect(html).toContain('<dt>Bemessung je Monat</dt><dd class="amount">384,00\u00a0€</dd>');
    expect(html).toContain('<dt>Umsatzsteuer je Monat</dt><dd class="amount">72,96\u00a0€</dd>');
    // Ein Betrag je Zeile: `.amount` bricht nicht um, zwei Beträge in einem Wert ragten bei 320 px aus der Spalte
    expect([...html.matchAll(/<dd class="amount">(.*?)<\/dd>/g)].map(([, wert]) => wert)).toEqual(
      ["48.050,00", "480,00", "384,00", "72,96"].map((betrag) => `${betrag}\u00a0€`),
    );
  });

  it("Elektro mit 0,25 %: Umsatzsteuer vom vollen Listenpreis", () => {
    expect(liste(abschnitt(elektro))).toEqual([
      ["Bruttolistenpreis", "58.800,00 €"],
      ["Antrieb", "Elektro"],
      ["Satz je Monat", "0,25 %"],
      ["Entnahme je Monat", "147,00 €"],
      ["Bemessung je Monat", "470,40 €"],
      ["Umsatzsteuer je Monat", "89,38 €"],
    ]);
  });

  it("Plug-in-Hybrid mit 0,5 % ohne Umsatzsteuer: die Entnahme bleibt, der Grund nennt die Listenpreismethode", () => {
    const html = abschnitt(hybrid);
    expect(liste(html)).toEqual([
      ["Bruttolistenpreis", "45.000,00 €"],
      ["Antrieb", CAR_DRIVES.hybrid],
      ["Satz je Monat", "0,5 %"],
      ["Entnahme je Monat", "225,00 €"],
      ["Umsatzsteuer je Monat", "keine"],
    ]);
    expect(grund(html)).toBe(GRUND);
  });

  it("Elektroauto von 2018 mit Batterieabschlag: Kapazität und Jahr der Erstzulassung als feste Eingaben, der Abschlag vor der Entnahme (#3132)", () => {
    const html = abschnitt(mitBatterie, true, false, zoe);
    expect(liste(html)).toEqual([
      ["Bruttolistenpreis", "45.000,00 €"],
      ["Antrieb", "Elektro"],
      ["Satz je Monat", "1 %"],
      ["Batteriekapazität", "25,4 kWh"],
      ["Jahr der Erstzulassung", "2018"],
      ["Batterieabschlag", "6.350,00 €"],
      ["Entnahme je Monat", "386,00 €"],
      ["Bemessung je Monat", "360,00 €"],
      ["Umsatzsteuer je Monat", "68,40 €"],
    ]);
    expect([...html.matchAll(/<dd class="amount">(.*?)<\/dd>/g)].map(([, wert]) => wert)).toEqual(
      ["45.000,00", "6.350,00", "386,00", "360,00", "68,40"].map((betrag) => `${betrag}\u00a0€`),
    );
  });

  it("ohne gespeicherte Kapazität keine Zeilen zur Batterie, auch wo der Abschlag gälte (#3132)", () => {
    const { battery: _, ...ohne } = mitBatterie;
    expect(liste(abschnitt(ohne, true, false, zoe)).map(([name]) => name)).toEqual([
      "Bruttolistenpreis",
      "Antrieb",
      "Satz je Monat",
      "Entnahme je Monat",
      "Bemessung je Monat",
      "Umsatzsteuer je Monat",
    ]);
  });

  it("nach dem Wechsel zur Kleinunternehmerregelung keine Umsatzsteuer, auch wenn sie eingetragen ist (privateUseForYear); der Grund nennt die Listenpreismethode", () => {
    const html = abschnitt(elektro, true, true);
    expect(liste(html)).toEqual([
      ["Bruttolistenpreis", "58.800,00 €"],
      ["Antrieb", "Elektro"],
      ["Satz je Monat", "0,25 %"],
      ["Entnahme je Monat", "147,00 €"],
      ["Umsatzsteuer je Monat", "keine, als Kleinunternehmer"],
    ]);
    expect(grund(html)).toBe(GRUND);
  });

  it("ohne Umsatzsteuer auf die Privatnutzung kein Zusatz als Kleinunternehmer", () => {
    expect(liste(abschnitt(hybrid, true, true))).toEqual(liste(abschnitt(hybrid)));
    expect(liste(abschnitt(hybrid, true, true)).at(-1)).toEqual(["Umsatzsteuer je Monat", "keine"]);
  });

  it("ungebucht bleiben die Felder wie bisher, ohne die Liste", () => {
    const html = abschnitt(elektro, false);
    expect(html).toMatch(/<input type="checkbox" checked=""[^>]*\/>Auch privat genutzt/);
    expect(html).toContain("Bruttolistenpreis (€)");
    expect(html).not.toContain('<dl class="facts"');
    expect(text(html)).not.toContain(GRUND);
  });

  // Fahrrad (#530): UVP mit Cent wie eingetragen, gerechnet mit 4.000 €: 1 % abzüglich 20 % = 32 € netto, darauf 19 %
  const rad: BikePrivateUse = { vehicle: "fahrrad", listPrice: 408_000, vat: true, withCostDeduction: true };
  // Der Grund nennt nur, was zum Fall passt: ohne Umsatzsteuer keine 1-%-Regelung; dass es keine Entnahme gibt, sagt die Zeile
  const radGrund = "Lässt sich nicht mehr ändern, weil für die Anlage schon gebucht ist; gerechnet nach der 1-%-Regelung.";
  const radGrundOhne = "Lässt sich nicht mehr ändern, weil für die Anlage schon gebucht ist.";

  it("Fahrrad (#530): erst Preisempfehlung und Abschlag, dann keine Entnahme und die Umsatzsteuer je Monat als Liste, darunter der Grund, ohne Bedienelemente", () => {
    const html = abschnitt(rad);
    expect(html).not.toMatch(/<(input|select|textarea|button|fieldset)\b/);
    expect(liste(html)).toEqual([
      ["Unverbindliche Preisempfehlung", "4.080,00 €"],
      ["Abschlag für Kosten ohne Vorsteuer", "20 %"],
      ["Entnahme je Monat", "keine"],
      ["Bemessung je Monat", "32,00 €"],
      ["Umsatzsteuer je Monat", "6,08 €"],
    ]);
    expect([...html.matchAll(/<dd class="amount">(.*?)<\/dd>/g)].map(([, wert]) => wert)).toEqual(
      ["4.080,00", "32,00", "6,08"].map((betrag) => `${betrag}\u00a0€`),
    );
    expect(grund(html)).toBe(radGrund);
  });

  it("Fahrrad ohne Abschlag: 1 % der Preisempfehlung", () => {
    expect(liste(abschnitt({ ...rad, withCostDeduction: false })).slice(1)).toEqual([
      ["Abschlag für Kosten ohne Vorsteuer", "keiner"],
      ["Entnahme je Monat", "keine"],
      ["Bemessung je Monat", "40,00 €"],
      ["Umsatzsteuer je Monat", "7,60 €"],
    ]);
  });

  it("Fahrrad ohne Umsatzsteuer oder als Kleinunternehmer: nichts je Monat, ohne Abschlag, der Grund ohne 1-%-Regelung", () => {
    const ohne = abschnitt({ ...rad, vat: false });
    expect(liste(ohne)).toEqual([
      ["Unverbindliche Preisempfehlung", "4.080,00 €"],
      ["Entnahme je Monat", "keine"],
      ["Umsatzsteuer je Monat", "keine"],
    ]);
    expect(grund(ohne)).toBe(radGrundOhne);
    // Eingetragen ist die Umsatzsteuer samt Abschlag; als Kleinunternehmer zählt beides nicht
    const klein = abschnitt(rad, true, true);
    expect(liste(klein)).toEqual([
      ["Unverbindliche Preisempfehlung", "4.080,00 €"],
      ["Entnahme je Monat", "keine"],
      ["Umsatzsteuer je Monat", "keine, als Kleinunternehmer"],
    ]);
    expect(grund(klein)).toBe(radGrundOhne);
  });

  it("Fahrrad ungebucht: Felder wie bisher, ohne die Liste", () => {
    const html = abschnitt(rad, false);
    expect(html).toMatch(/<input type="checkbox" checked=""\/>Fahrrad oder E-Bike, auch privat genutzt/);
    expect(html).not.toContain('<dl class="facts"');
  });

  it("Speichern einer gebuchten Anlage schickt dieselbe Privatnutzung mit, wie sie gespeichert ist (samePrivateUse am Server)", () => {
    for (const [anlage, privateUse] of [
      [wagen, verbrenner],
      [wagen, elektro],
      [wagen, hybrid],
      [zoe, mitBatterie],
      [{ ...wagen, kind: "transport" }, rad],
    ] as const) {
      const stand = { ...assetState({ ...anlage, privateUse }), name: "Firmenwagen neu", note: "Winterreifen" };
      expect(readAsset(stand, true, true).values?.privateUse).toEqual(privateUse);
    }
  });
});
