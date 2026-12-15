import { describe, expect, it } from "vitest";
import { AKTIONEN, sichtbareAktionen } from "./aktionen.ts";
import { buildActionSection } from "./befehlspalette.ts";
import { NAV_GROUPS } from "./navigation.ts";

const inhaber = { inhaber: true, gesellschaft: false, bilanz: false, hatMitarbeiter: false };
const titel = (aktionen: readonly { label: string }[]) => aktionen.map((a) => a.label);
const gefunden = (eingabe: string, aktionen = sichtbareAktionen(inhaber)) => buildActionSection(aktionen, eingabe)?.items.map((i) => i.title) ?? [];

describe("Aktionen der Schnellsuche (#1052)", () => {
  it("zeigt dem Inhaber alle Aktionen, der Steuerberatung keine", () => {
    expect(titel(sichtbareAktionen(inhaber))).toEqual(titel(AKTIONEN));
    expect(sichtbareAktionen({ ...inhaber, inhaber: false })).toEqual([]);
    // Keine Aktion hängt an der Rechtsform; Mitarbeiter anlegen auch ohne Mitarbeiter, wie die Seite Lohn
    expect(titel(sichtbareAktionen({ ...inhaber, gesellschaft: true, bilanz: true }))).toEqual(titel(AKTIONEN));
    expect(titel(sichtbareAktionen({ ...inhaber, hatMitarbeiter: true }))).toEqual(titel(AKTIONEN));
  });

  it("folgt den Bereichen und Bedingungen der Navigation, „Rechnungen schreiben“ eigens", () => {
    const ohne = (ausgeblendet: string[]) => titel(sichtbareAktionen({ ...inhaber, ausgeblendet }));
    expect(ohne(["/angebote"])).not.toContain("Neues Angebot");
    expect(ohne(["/lohn"])).not.toContain("Mitarbeiter anlegen");
    expect(ohne(["/artikel"])).not.toContain("Neuer Artikel");
    expect(ohne(["/textbausteine"])).not.toContain("Neuer Textbaustein");
    expect(ohne(["/leistungen"])).not.toContain("Neuer Zeiteintrag");
    expect(ohne(["/anlagen"])).not.toContain("Anlage übernehmen");
    // Ohne eigenen Menüpunkt: Die Seite Rechnungen bleibt, nur das Schreiben fällt weg
    expect(ohne(["rechnungserstellung"])).not.toContain("Neue Rechnung");
    // Wiederkehrende Rechnungen bleiben ohne „Rechnungen schreiben“ (docs/einrichtung.md)
    expect(ohne(["rechnungserstellung"])).toContain("Neue wiederkehrende Rechnung");
    expect(ohne(["rechnungserstellung"])).toContain("Beleg hochladen");
    // Mahnwesen hat keine Aktion; nichts sonst fällt weg
    expect(ohne(["mahnwesen"])).toEqual(titel(AKTIONEN));
  });

  it("gehört jede zu einer Seite der Navigation und öffnet nur ein Formular", () => {
    const seiten = new Map(NAV_GROUPS.flatMap((g) => g.links.map((l) => [l.to, l.label] as const)));
    for (const aktion of AKTIONEN) {
      expect(seiten.has(aktion.seite), aktion.label).toBe(true);
      // Entweder die Route „neu“ der Seite oder die Seite selbst mit `neu`, das dort das Formular öffnet bzw. den Knopf fokussiert
      if (aktion.search) expect([aktion.to, aktion.search]).toEqual([aktion.seite, { neu: 1 }]);
      else expect(aktion.to, aktion.label).toMatch(/\/neu$/);
    }
    expect(new Set(AKTIONEN.map((a) => a.key)).size).toBe(AKTIONEN.length);
  });

  it("findet Aktionen über Objekt und Verb, auch ohne Umlaut", () => {
    expect(gefunden("kontakt anlegen")).toEqual(["Neuer Kontakt"]);
    expect(gefunden("kontakt erfassen")).toEqual(["Neuer Kontakt"]);
    expect(gefunden("beleg erfassen")).toEqual(["Beleg hochladen", "Neuer Dauerbeleg"]);
    expect(gefunden("leistung erfassen")).toEqual(["Neuer Artikel", "Neuer Zeiteintrag"]);
    expect(gefunden("abo")).toEqual(["Neue wiederkehrende Rechnung", "Neuer Dauerbeleg"]);
    expect(gefunden("neuer kontakt")).toEqual(["Neuer Kontakt"]);
    expect(gefunden("beleg hochladen")).toEqual(["Beleg hochladen"]);
    expect(gefunden("umsatze importieren")).toEqual(["Umsätze importieren"]);
    expect(gefunden("rechnung erstellen")).toEqual(["Neue Rechnung", "Neue wiederkehrende Rechnung"]);
    expect(gefunden("artikel")).toEqual(["Neuer Artikel"]);
    expect(gefunden("buchung")).toEqual(["Buchung erfassen"]);
  });

  it("erscheint erst ab zwei Zeichen und mit höchstens drei Treffern", () => {
    expect(buildActionSection(sichtbareAktionen(inhaber), "")).toBeNull();
    expect(buildActionSection(sichtbareAktionen(inhaber), "n")).toBeNull();
    expect(buildActionSection(sichtbareAktionen(inhaber), " n ")).toBeNull();
    expect(gefunden("ne")).toHaveLength(3);
    expect(buildActionSection(sichtbareAktionen(inhaber), "xyz")).toBeNull();
    expect(gefunden("neu")).toHaveLength(3);
  });

  it("zeigt die Seite des Formulars und öffnet sie mit dem Ziel der Aktion", () => {
    const gruppe = buildActionSection(sichtbareAktionen(inhaber), "beleg hochladen");
    expect(gruppe).toMatchObject({ id: "aktionen", label: "Aktionen" });
    expect(gruppe?.items[0]).toEqual({
      id: "aktion-beleg-hochladen",
      kind: "link",
      title: "Beleg hochladen",
      meta: "Belege",
      icon: "plus",
      to: "/belege",
      search: { neu: 1 },
    });
    expect(buildActionSection(sichtbareAktionen(inhaber), "neuer kontakt")?.items[0]).toMatchObject({
      meta: "Kontakte",
      to: "/kontakte/neu",
      search: undefined,
    });
  });

  it("findet „Tastenkürzel anzeigen“ für jede Rolle, auch die Steuerberatung ohne Aktionen (#2453)", () => {
    const steuerberatung = sichtbareAktionen({ ...inhaber, inhaber: false });
    for (const eingabe of ["tastenkürzel", "tastenkuerzel", "tast", "kürzel", "tastatur", "shortcut", "hilfe tasten"]) {
      expect(gefunden(eingabe), eingabe).toEqual(["Tastenkürzel anzeigen"]);
      expect(gefunden(eingabe, steuerberatung), eingabe).toEqual(["Tastenkürzel anzeigen"]);
    }
    expect(buildActionSection(steuerberatung, "tast")?.items[0]).toEqual({
      id: "befehl-tastenkuerzel",
      kind: "command",
      command: "tastenkuerzel",
      title: "Tastenkürzel anzeigen",
      meta: "Kürzel dieser Seite und globale",
      icon: "info",
    });
    // Formulare bleiben dem Inhaber vorbehalten; die übrigen Treffer ändern sich nicht
    expect(gefunden("kontakt anlegen", steuerberatung)).toEqual([]);
    expect(gefunden("neu")).not.toContain("Tastenkürzel anzeigen");
  });
});
