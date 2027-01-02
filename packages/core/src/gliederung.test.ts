import { describe, expect, it } from "vitest";
import { chosenWithLayout, keepLayout, type LineLayout, lineSubtotals, priceBundles } from "./gliederung.ts";
import { positionNumbers } from "./positionsgruppen.ts";

const zeile = (betrag: number, subtotalAfter = false, optional = false) => ({ betrag, subtotalAfter, optional });

describe("Zwischensummen (#2084)", () => {
  it("summiert seit der ersten Position und nach einer Zwischensumme von vorn", () => {
    const lines = [zeile(80_000), zeile(108_000), zeile(100_000, true), zeile(45_000, true), zeile(1_000)];
    expect(lineSubtotals(lines, (l) => l.betrag)).toEqual([null, null, 288_000, 45_000, null]);
  });

  it("lässt Positionen aus, die nicht zählen", () => {
    const lines = [zeile(80_000), zeile(108_000, false, true), zeile(100_000, true, true)];
    expect(
      lineSubtotals(
        lines,
        (l) => l.betrag,
        (l) => !l.optional,
      ),
    ).toEqual([null, null, 80_000]);
  });

  it("rechnet mit negativen Beträgen (Storno, Korrektur)", () => {
    expect(lineSubtotals([zeile(-80_000), zeile(-20_000, true)], (l) => l.betrag)).toEqual([null, -100_000]);
  });

  it("gibt ohne Zwischensumme nur null", () => {
    expect(lineSubtotals([zeile(1), zeile(2)], (l) => l.betrag)).toEqual([null, null]);
  });
});

describe("Gliederung nach einer Auswahl (#2084)", () => {
  const pos = (name: string, layout: { heading?: string; subtotalAfter?: boolean } = {}, kept = true) => ({
    name,
    kept,
    heading: "",
    subtotalAfter: false,
    ...layout,
  });
  const nachAuswahl = (lines: ReturnType<typeof pos>[]) =>
    keepLayout(lines, (l) => l.kept, false).map(({ name, heading, subtotalAfter }) => ({ name, heading, subtotalAfter }));

  it("gibt die Überschrift einer weggefallenen Position an die nächste ihres Abschnitts weiter", () => {
    expect(nachAuswahl([pos("Haupt", { heading: "Paket" }, false), pos("Alternative"), pos("Teil")])).toEqual([
      { name: "Alternative", heading: "Paket", subtotalAfter: false },
      { name: "Teil", heading: "", subtotalAfter: false },
    ]);
  });

  it("lässt die Überschrift fallen, wenn ihr Abschnitt leer bleibt", () => {
    expect(nachAuswahl([pos("A"), pos("Option", { heading: "Optional" }, false), pos("B", { heading: "Material" })])).toEqual([
      { name: "A", heading: "", subtotalAfter: false },
      { name: "B", heading: "Material", subtotalAfter: false },
    ]);
  });

  it("gibt die Zwischensumme einer weggefallenen Position an die vorige ihres Blocks weiter", () => {
    expect(nachAuswahl([pos("A"), pos("B"), pos("Option", { subtotalAfter: true }, false), pos("C")])).toEqual([
      { name: "A", heading: "", subtotalAfter: false },
      { name: "B", heading: "", subtotalAfter: true },
      { name: "C", heading: "", subtotalAfter: false },
    ]);
  });

  it("lässt die Zwischensumme fallen, wenn ihr Block leer bleibt", () => {
    expect(nachAuswahl([pos("A", { subtotalAfter: true }), pos("Option", { subtotalAfter: true }, false), pos("C")])).toEqual([
      { name: "A", heading: "", subtotalAfter: true },
      { name: "C", heading: "", subtotalAfter: false },
    ]);
  });

  it("ändert ohne weggefallene Position nichts", () => {
    const lines = [pos("A", { heading: "Paket" }), pos("B", { subtotalAfter: true })];
    expect(keepLayout(lines, () => true, false)).toEqual(lines);
  });

  it("gibt die Überschrift über mehrere weggefallene Positionen weiter, ohne Leerraum am Rand", () => {
    expect(nachAuswahl([pos("Haupt", { heading: " Paket " }, false), pos("Option", {}, false), pos("B", { heading: "  " }), pos("C")])).toEqual([
      { name: "B", heading: "Paket", subtotalAfter: false },
      { name: "C", heading: "", subtotalAfter: false },
    ]);
  });

  it("gibt die Zwischensumme über mehrere weggefallene Positionen an die letzte bleibende ihres Blocks", () => {
    expect(nachAuswahl([pos("A"), pos("B"), pos("X", {}, false), pos("Y", { subtotalAfter: true }, false), pos("C")])).toEqual([
      { name: "A", heading: "", subtotalAfter: false },
      { name: "B", heading: "", subtotalAfter: true },
      { name: "C", heading: "", subtotalAfter: false },
    ]);
  });

  it("eine weggefallene Position gibt ihre Überschrift nach vorn und ihre Zwischensumme nach hinten weiter", () => {
    expect(nachAuswahl([pos("A"), pos("Option", { heading: "Paket", subtotalAfter: true }, false), pos("B")])).toEqual([
      { name: "A", heading: "", subtotalAfter: true },
      { name: "B", heading: "Paket", subtotalAfter: false },
    ]);
    expect(nachAuswahl([pos("Haupt", { heading: "Paket" }, false), pos("B"), pos("Option", { subtotalAfter: true }, false)])).toEqual([
      { name: "B", heading: "Paket", subtotalAfter: true },
    ]);
  });

  it("nimmt Positionen ohne Feld für Überschrift oder Zwischensumme wie solche mit leerem", () => {
    const lines = [
      { name: "Haupt", heading: "Paket", kept: false },
      { name: "Option", kept: false },
      { name: "B", kept: true },
      { name: "C", kept: true },
    ];
    expect(keepLayout(lines, (l) => l.kept, false)).toEqual([
      { name: "B", heading: "Paket", kept: true },
      { name: "C", kept: true },
    ]);
  });
});

describe("Gliederung nach einer Auswahl, gegliedert nummeriert", () => {
  const pos = (name: string, layout: LineLayout & { deductionOf?: string } = {}, kept = true) => ({ name, kept, heading: "", subtotalAfter: false, ...layout });
  const weg = (name: string, layout: LineLayout = {}) => pos(name, layout, false);
  /** Je bleibender Position: Name, Überschrift davor in Klammern, „=“ für die Zwischensumme danach */
  const nachAuswahl = (lines: ReturnType<typeof pos>[], grouped = true) =>
    keepLayout(lines, (l) => l.kept, grouped).map((l) => `${l.heading ? `(${l.heading}) ` : ""}${l.name}${l.subtotalAfter ? " =" : ""}`);

  it("lässt die Zwischensumme mit ihrem Abschnitt fallen, statt sie dem vorigen zu geben", () => {
    const lines = [pos("A", { heading: "Keller" }), weg("B", { heading: "Bad" }), weg("C", { subtotalAfter: true }), pos("D", { heading: "Dach" })];
    expect(nachAuswahl(lines)).toEqual(["(Keller) A", "(Dach) D"]);
    expect(nachAuswahl(lines, false)).toEqual(["(Keller) A =", "(Dach) D"]);
  });

  it("lässt sie auch am Ende des Belegs fallen", () => {
    expect(nachAuswahl([pos("A", { heading: "Keller" }), weg("B", { heading: "Bad", subtotalAfter: true })])).toEqual(["(Keller) A"]);
  });

  it("gibt sie innerhalb ihres Abschnitts weiter an die vorige Position", () => {
    expect(nachAuswahl([pos("A", { heading: "Keller" }), pos("B", { heading: "Bad" }), weg("C", { subtotalAfter: true })])).toEqual([
      "(Keller) A",
      "(Bad) B =",
    ]);
    expect(nachAuswahl([pos("A"), weg("B", { heading: "Bad" }), pos("C"), weg("D", { subtotalAfter: true })])).toEqual(["A", "(Bad) C ="]);
  });

  it("schließt mit ihr den vorigen Abschnitt, wenn danach eine Position ohne Überschrift folgt", () => {
    const lines = [pos("A", { heading: "Keller" }), weg("B", { heading: "Bad", subtotalAfter: true }), pos("C"), pos("D", { subtotalAfter: true })];
    // Sonst stünde C als 1.2 unter „Keller“, und die Zwischensumme nach D zählte A mit
    const bleibt = keepLayout(lines, (l) => l.kept, true);
    expect(nachAuswahl(lines)).toEqual(["(Keller) A =", "C", "D ="]);
    expect(positionNumbers(bleibt, true)).toEqual(["1.1", "2", "3"]);
    expect(lineSubtotals(bleibt, () => 1_000, undefined, true)).toEqual([1_000, null, 2_000]);
  });

  it("braucht das hinter einer Position der obersten Ebene nicht", () => {
    const lines = [pos("Anfahrt"), weg("Konzept", { heading: "Website", subtotalAfter: true }), pos("Reisekosten")];
    expect(nachAuswahl(lines)).toEqual(["Anfahrt", "Reisekosten"]);
  });

  it("hält auch oben die nächste Zwischensumme von dem frei, was vor dem Abschnitt stand", () => {
    const lines = [pos("Anfahrt"), weg("Konzept", { heading: "Website", subtotalAfter: true }), pos("Reise"), pos("Hotel", { subtotalAfter: true })];
    expect(nachAuswahl(lines)).toEqual(["Anfahrt =", "Reise", "Hotel ="]);
    const bleibt = keepLayout(lines, (l) => l.kept, true);
    expect(lineSubtotals(bleibt, () => 1_000, undefined, true)).toEqual([1_000, null, 2_000]);
  });

  it("braucht das vor einem Abzug der Schlussrechnung nicht, der steht immer oben", () => {
    const lines = [pos("A", { heading: "Keller" }), weg("B", { heading: "Bad", subtotalAfter: true }), pos("Abschlag", { deductionOf: "abschlag-1" })];
    expect(nachAuswahl(lines)).toEqual(["(Keller) A", "Abschlag"]);
  });

  it("schließt nichts hinter einer Alternative mit eigener Überschrift, sie steht bei ihrer Hauptposition", () => {
    const alternative = pos("A, groß", { kind: "alternative", heading: "Variante" });
    expect(nachAuswahl([pos("A"), alternative, weg("B", { heading: "Bad", subtotalAfter: true }), pos("C")])).toEqual(["A", "(Variante) A, groß", "C"]);
  });

  it("schließt nichts vor einer Alternative, die die Überschrift ihrer unvollständigen Hauptposition übernimmt", () => {
    const lines = [pos("A", { heading: "Keller" }), weg("B", { heading: "Bad" }), pos("B, groß", { kind: "alternative" })];
    expect(nachAuswahl(lines)).toEqual(["(Keller) A", "(Bad) B, groß"]);
  });

  it("gibt einer Alternative Überschrift und Zwischensumme ihrer unvollständigen Hauptposition", () => {
    const lines = [pos("A", { heading: "Keller" }), weg("B", { heading: "Bad", subtotalAfter: true }), pos("B, groß", { kind: "alternative" })];
    expect(nachAuswahl(lines)).toEqual(["(Keller) A", "(Bad) B, groß ="]);
    expect(nachAuswahl([...lines, pos("C")])).toEqual(["(Keller) A", "(Bad) B, groß =", "C"]);
  });

  it("schließt den Abschnitt einer Alternative, die ohne Hauptposition allein steht", () => {
    // Die Alternative heißt dann 1.1, C stünde ohne Zwischensumme als 1.2 darunter
    const lines = [weg("A", { heading: "Keller" }), pos("A, groß", { kind: "alternative" }), weg("B", { heading: "Bad", subtotalAfter: true }), pos("C")];
    expect(nachAuswahl(lines)).toEqual(["(Keller) A, groß =", "C"]);
  });

  it("lässt die Zwischensumme einer bleibenden Hauptposition bei ihr", () => {
    expect(nachAuswahl([pos("A", { heading: "Bad", subtotalAfter: true }), pos("A, groß", { kind: "alternative" })])).toEqual(["(Bad) A =", "A, groß"]);
  });

  it("gibt die Zwischensumme über eine weggefallene Alternative hinweg an die nächste bleibende", () => {
    const lines = [weg("A", { heading: "Bad", subtotalAfter: true }), weg("A, mittel", { kind: "alternative" }), pos("A, groß", { kind: "alternative" })];
    expect(nachAuswahl(lines)).toEqual(["(Bad) A, groß ="]);
  });

  it("hält die Zwischensumme angehängter Zeilen von dem frei, was vor dem weggefallenen Abschnitt stand", () => {
    const lines = [pos("Anfahrt"), weg("Konzept", { heading: "Website", subtotalAfter: true })];
    const schliesst = (following: LineLayout[], danach: typeof lines = []) =>
      keepLayout([...lines, ...danach], (l) => l.kept, true, following).map((l) => l.subtotalAfter);
    expect(schliesst([{}, { subtotalAfter: true }])).toEqual([true]);
    expect(schliesst([{}, { heading: "Geräte", subtotalAfter: true }])).toEqual([false]);
    // Auch wenn nach dem Abschnitt noch eine Position bleibt, die die angehängten Zeilen fortsetzen
    expect(schliesst([{ subtotalAfter: true }], [pos("Reise")])).toEqual([true, false]);
    expect(schliesst([{ heading: "Geräte", subtotalAfter: true }], [pos("Reise")])).toEqual([false, false]);
    expect(schliesst([{}], [pos("Reise")])).toEqual([false, false]);
  });

  it("zählt die Überschrift einer Alternative nicht als Abschnitt", () => {
    const lines = [pos("A", { heading: "Keller" }), weg("A, groß", { kind: "alternative", heading: "Variante", subtotalAfter: true })];
    expect(nachAuswahl(lines)).toEqual(["(Keller) A ="]);
  });
});

describe("Auswahl des Kunden im Angebot (#2084)", () => {
  type Zeile = { position: number; kind: "optional" | "alternative" | null; heading: string; subtotalAfter: boolean };
  const z = (position: number, kind: Zeile["kind"], layout: Partial<Zeile> = {}): Zeile => ({ position, kind, heading: "", subtotalAfter: false, ...layout });
  const auftrag = (lines: Zeile[], choices: number[], grouped = false) =>
    chosenWithLayout(lines, choices, grouped).map(({ position, heading, subtotalAfter }) => ({ position, heading, subtotalAfter }));

  it("die gewählte Alternative übernimmt Überschrift und Zwischensumme ihrer Hauptposition", () => {
    const lines = [z(1, null), z(2, null, { heading: "Paket", subtotalAfter: true }), z(3, "alternative"), z(4, null)];
    expect(auftrag(lines, [3])).toEqual([
      { position: 1, heading: "", subtotalAfter: false },
      { position: 3, heading: "Paket", subtotalAfter: true },
      { position: 4, heading: "", subtotalAfter: false },
    ]);
  });

  it("eine nicht gewählte optionale Position gibt ihre Zwischensumme an die vorige ihres Blocks", () => {
    const lines = [z(1, null), z(2, "optional", { subtotalAfter: true }), z(3, null)];
    expect(auftrag(lines, [])).toEqual([
      { position: 1, heading: "", subtotalAfter: true },
      { position: 3, heading: "", subtotalAfter: false },
    ]);
  });

  it("ohne Wahl bleibt die Hauptposition mit ihrer Gliederung, die Alternative fällt weg", () => {
    const lines = [z(1, null, { heading: "Paket", subtotalAfter: true }), z(2, "alternative"), z(3, null)];
    expect(auftrag(lines, [])).toEqual([
      { position: 1, heading: "Paket", subtotalAfter: true },
      { position: 3, heading: "", subtotalAfter: false },
    ]);
  });

  it("gegliedert: der Abschnitt beginnt auch dann an der Hauptposition, wenn eine Alternative sie ersetzt", () => {
    // Die Zwischensumme der nicht gewählten Alternative gehört zu „Bad“, nicht zu „Keller“
    const lines = [z(1, null, { heading: "Keller" }), z(2, null, { heading: "Bad" }), z(3, "alternative", { subtotalAfter: true }), z(4, "alternative")];
    expect(auftrag(lines, [4], true)).toEqual([
      { position: 1, heading: "Keller", subtotalAfter: false },
      { position: 4, heading: "Bad", subtotalAfter: true },
    ]);
  });

  it("gegliedert: die gewählte Alternative bleibt in ihrem Abschnitt, auch hinter der Zwischensumme einer anderen", () => {
    // Im Angebot 1.1, 1.2, 1.2a und 1.2b unter „Bad“, danach 2 auf der obersten Ebene
    const lines = [z(1, "optional", { heading: "Bad" }), z(2, null), z(3, "alternative", { subtotalAfter: true }), z(4, "alternative"), z(5, null)];
    expect(auftrag(lines, [4], true)).toEqual([
      { position: 4, heading: "Bad", subtotalAfter: true },
      { position: 5, heading: "", subtotalAfter: false },
    ]);
    expect(auftrag(lines, [1, 4], true)).toEqual([
      { position: 1, heading: "Bad", subtotalAfter: false },
      { position: 4, heading: "", subtotalAfter: true },
      { position: 5, heading: "", subtotalAfter: false },
    ]);
  });

  it.each([true, false])("die gewählte Alternative behält ihre eigene Zwischensumme (gegliedert: %s)", (grouped) => {
    const lines = [z(1, null, { heading: "Bad" }), z(2, "alternative", { subtotalAfter: true }), z(3, null)];
    expect(auftrag(lines, [2], grouped)).toEqual([
      { position: 2, heading: "Bad", subtotalAfter: true },
      { position: 3, heading: "", subtotalAfter: false },
    ]);
  });

  it("ohne gegliederte Nummerierung geht die Zwischensumme einer Alternative davor an die vorige Position", () => {
    const lines = [z(1, null), z(2, null), z(3, "alternative", { subtotalAfter: true }), z(4, "alternative")];
    expect(auftrag(lines, [4])).toEqual([
      { position: 1, heading: "", subtotalAfter: true },
      { position: 4, heading: "", subtotalAfter: false },
    ]);
  });

  it("gegliedert: die Überschrift der gewählten Alternative beginnt einen Abschnitt, den die nächste Position nicht fortsetzt", () => {
    const lines = [z(1, null), z(2, "alternative", { heading: "Variante" }), z(3, "optional", { heading: "Bad", subtotalAfter: true }), z(4, null)];
    expect(auftrag(lines, [2], true)).toEqual([
      { position: 2, heading: "Variante", subtotalAfter: true },
      { position: 4, heading: "", subtotalAfter: false },
    ]);
  });

  it("gegliedert: was nach der Auswahl noch wegfällt, hinterlässt keine Zwischensumme", () => {
    // Nur Position 3 rutschte ohne „Bad“ in den Keller; fällt auch sie weg, braucht der Keller keinen Abschluss
    const lines = [z(1, null, { heading: "Keller" }), z(2, "optional", { heading: "Bad", subtotalAfter: true }), z(3, null), z(4, null, { heading: "Dach" })];
    expect(auftrag(lines, [], true).map((l) => l.subtotalAfter)).toEqual([true, false, false]);
    expect(chosenWithLayout(lines, [], true, (line) => line.position !== 3).map((l) => l.subtotalAfter)).toEqual([false, false]);
  });

  it("gegliedert: die gewählte Alternative mit der Überschrift ihrer Hauptposition beginnt einen Abschnitt", () => {
    const lines = [
      z(1, null, { heading: "Keller" }),
      z(2, "optional", { heading: "Bad", subtotalAfter: true }),
      z(3, null, { heading: "Dach" }),
      z(4, "alternative"),
    ];
    expect(auftrag(lines, [4], true)).toEqual([
      { position: 1, heading: "Keller", subtotalAfter: false },
      { position: 4, heading: "Dach", subtotalAfter: false },
    ]);
  });
});

describe("Pakete der E-Rechnung (#2084)", () => {
  const z = (taxRate: number, hidePrice: boolean, subtotalAfter = false, unitPrice = 1_000) => ({ taxRate, hidePrice, subtotalAfter, unitPrice });
  const ohnePreis = (line: { hidePrice: boolean }) => line.hidePrice;

  it("bündelt die Positionen ohne Preis je Block und Steuersatz, an der Stelle der ersten", () => {
    const lines = [z(700, true), z(1900, true), z(700, true), z(1900, false, true), z(700, true), z(700, true, true), z(1900, true)];
    expect(priceBundles(lines, ohnePreis)).toEqual([
      { lines: [0, 2], sharesBlock: true },
      { lines: [1], sharesBlock: true },
      { lines: [4, 5], sharesBlock: false },
      { lines: [6], sharesBlock: false },
    ]);
  });

  it("beginnt an einer Überschrift ein neues Paket, auch mitten im Block", () => {
    const lines = [{ ...z(1900, true), heading: "Paket A" }, z(1900, true), { ...z(1900, true), heading: "Paket B" }, z(1900, true, true)];
    expect(priceBundles(lines, ohnePreis)).toEqual([
      { lines: [0, 1], sharesBlock: false },
      { lines: [2, 3], sharesBlock: false },
    ]);
  });

  it("trennt Gutschrift und Berechnung, etwa in einer Rechnungskorrektur", () => {
    const lines = [z(1900, true, false, -80_000), z(1900, true, false, 90_000), z(1900, true, true, -5_000)];
    expect(priceBundles(lines, ohnePreis)).toEqual([
      { lines: [0, 2], sharesBlock: false },
      { lines: [1], sharesBlock: false },
    ]);
  });

  it("hat ohne ausgeblendete Preise keine Pakete", () => {
    expect(priceBundles([z(1900, false), z(700, false, true)], ohnePreis)).toEqual([]);
  });
});
