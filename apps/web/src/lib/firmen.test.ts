import { describe, expect, it } from "vitest";
import { andereFirmen, firmenAusGruppen, parseFirmen } from "./firmen.ts";

const LISTE = "Studio Nord|https://nord.example.de; Werkstatt Süd|https://sued.example.de/ ;";
/** Mit Inhaber-Gruppen (#3918): Studio Nord ist die eigene Instanz, Lager steht ohne Gruppe da */
const MIT_GRUPPEN =
  "Studio Nord|https://nord.example.de|haben-nord-inhaber;Werkstatt Süd|https://sued.example.de|haben-sued-inhaber|#b45309;Atelier West|https://west.example.de|haben-west-inhaber;Lager|https://lager.example.de";

describe("parseFirmen", () => {
  it("liest Name und Origin je Firma", () => {
    expect(parseFirmen(LISTE)).toEqual({
      firmen: [
        { name: "Studio Nord", url: "https://nord.example.de" },
        { name: "Werkstatt Süd", url: "https://sued.example.de" },
      ],
    });
  });

  it("nimmt eine leere Angabe als keine Firmen", () => {
    expect(parseFirmen("")).toEqual({ firmen: [] });
    expect(parseFirmen(" ; ")).toEqual({ firmen: [] });
  });

  it("erlaubt HTTP nur für localhost", () => {
    expect(parseFirmen("Lokal|http://localhost:3201")).toEqual({ firmen: [{ name: "Lokal", url: "http://localhost:3201" }] });
    expect(parseFirmen("A|http://nord.example.de")).toHaveProperty("fehler");
  });

  it.each([
    ["ohne Trenner", "Studio Nord https://nord.example.de"],
    ["fünf Teile", "A|https://nord.example.de|haben-nord|#1D4ED8|nord.png"],
    ["zwei Trenner", "A|B|https://nord.example.de"],
    ["leerer Name", "|https://nord.example.de"],
    ["Steuerzeichen im Namen", "Nord\u0007|https://nord.example.de"],
    ["zu langer Name", `${"x".repeat(61)}|https://nord.example.de`],
    ["Pfad", "A|https://example.de/haben"],
    ["Query", "A|https://nord.example.de/?x=1"],
    ["leere Query", "A|https://nord.example.de?"],
    ["Fragment", "A|https://nord.example.de#a"],
    ["Zugangsdaten", "A|https://ich:geheim@nord.example.de"],
    ["anderes Schema", "A|javascript:alert(1)"],
    ["keine Adresse", "A|nord.example.de"],
    ["doppelte Adresse", "A|https://nord.example.de;B|https://nord.example.de/"],
    ["doppelter Name", "A|https://nord.example.de;A|https://sued.example.de"],
  ])("lehnt %s ab", (_, text) => {
    expect(parseFirmen(text)).toHaveProperty("fehler");
  });

  // Review: Wo keine Shell und kein Compose die Anführungszeichen entfernt (haben.env der Quadlets, Felder einer
  // Oberfläche, „- NAME='…'“ in einer Compose-Liste), landen sie aus dem Beispiel der Doku im Wert; das schließende
  // hängt dann an der letzten Adresse und ergäbe einen Link auf einen Host, den es nicht gibt
  it.each([
    ["einfache Anführungszeichen um die ganze Liste", "'Studio Nord|https://nord.example.de;Werkstatt Süd|https://werkstatt.example.de'"],
    ["doppelte Anführungszeichen um die ganze Liste", '"Studio Nord|https://nord.example.de;Werkstatt Süd|https://werkstatt.example.de"'],
    // Mit Gruppe am Ende hinge das Zeichen an ihr statt an der Adresse, und niemand sähe die Firma (#3918)
    ["einfache Anführungszeichen um eine Liste mit Gruppen", "'Studio Nord|https://nord.example.de|nord;Werkstatt Süd|https://werkstatt.example.de|sued'"],
    ["doppelte Anführungszeichen um eine Liste mit Gruppen", '"Studio Nord|https://nord.example.de|nord;Werkstatt Süd|https://werkstatt.example.de|sued"'],
    ["Zeichen im Host, die es in keiner Domain gibt", "A|https://nord.example.de!"],
  ])("lehnt %s ab", (_, text) => {
    expect(parseFirmen(text)).toHaveProperty("fehler");
  });

  it("nimmt Domains mit Umlaut, Port und Unterstrich sowie die Loopback-Adressen", () => {
    expect(parseFirmen("A|https://münchen.example.de:8443;B|https://haben_nord.intern;C|http://[::1]:3201;D|http://127.0.0.1:3202")).toEqual({
      firmen: [
        { name: "A", url: "https://xn--mnchen-3ya.example.de:8443" },
        { name: "B", url: "https://haben_nord.intern" },
        { name: "C", url: "http://[::1]:3201" },
        { name: "D", url: "http://127.0.0.1:3202" },
      ],
    });
  });

  it("liest Gruppe und Farbe dahinter (#3918), die Farbe in Großbuchstaben", () => {
    expect(parseFirmen(MIT_GRUPPEN)).toEqual({
      firmen: [
        { name: "Studio Nord", url: "https://nord.example.de", gruppe: "haben-nord-inhaber" },
        { name: "Werkstatt Süd", url: "https://sued.example.de", gruppe: "haben-sued-inhaber", farbe: "#B45309" },
        { name: "Atelier West", url: "https://west.example.de", gruppe: "haben-west-inhaber" },
        { name: "Lager", url: "https://lager.example.de" },
      ],
    });
  });

  // Eine leere Gruppe wäre sonst ein Eintrag für alle: Ein Tippfehler zeigte die Firma jedem Inhaber
  it.each([
    ["leere Gruppe", "A|https://nord.example.de|", "Gruppe mit 1 bis 100 Zeichen"],
    ["leere Gruppe vor der Farbe", "A|https://nord.example.de| |#1D4ED8", "Gruppe mit 1 bis 100 Zeichen"],
    ["Gruppe mit Leerzeichen", "A|https://nord.example.de|haben nord", "ohne Leerzeichen"],
    ["zu lange Gruppe", `A|https://nord.example.de|${"g".repeat(101)}`, "Gruppe mit 1 bis 100 Zeichen"],
    ["eine Gruppe für zwei Firmen", "A|https://a.example.de|haben-a;B|https://b.example.de|haben-a", "Gruppe „haben-a“ steht mehrfach"],
    ["Farbname statt #RRGGBB", "A|https://nord.example.de|haben-nord|blau", "Farbe als #RRGGBB"],
  ])("lehnt %s ab", (_, text, fehler) => {
    expect(parseFirmen(text)).toEqual({ fehler: expect.stringContaining(fehler) });
  });

  it("begrenzt die Zahl der Firmen", () => {
    const viele = Array.from({ length: 51 }, (_, i) => `F${i}|https://f${i}.example.de`).join(";");
    expect(parseFirmen(viele)).toHaveProperty("fehler");
  });
});

describe("andereFirmen", () => {
  it("gibt dem Inhaber die übrigen Firmen zum Wechseln, ohne die eigene", () => {
    expect(andereFirmen(LISTE, "https://nord.example.de", "inhaber")).toEqual([{ name: "Werkstatt Süd", url: "https://sued.example.de" }]);
  });

  it("gibt nichts, wenn nur die eigene Firma in der Liste steht", () => {
    expect(andereFirmen("Studio Nord|https://nord.example.de", "https://nord.example.de/", "inhaber")).toEqual([]);
  });

  it("gibt den übrigen Rollen nichts", () => {
    expect(andereFirmen(LISTE, "https://nord.example.de", "steuerberatung")).toEqual([]);
    expect(andereFirmen(LISTE, "https://nord.example.de", "vertrieb")).toEqual([]);
  });

  it("listet alle zum Wechseln, wenn die eigene Adresse fehlt", () => {
    expect(andereFirmen(LISTE, "https://dritte.example.de", "inhaber")).toEqual([
      { name: "Studio Nord", url: "https://nord.example.de" },
      { name: "Werkstatt Süd", url: "https://sued.example.de" },
    ]);
  });

  it("gibt ohne oder mit ungültiger Angabe nichts", () => {
    expect(andereFirmen(undefined, "https://nord.example.de", "inhaber")).toEqual([]);
    expect(andereFirmen("kaputt", "https://nord.example.de", "inhaber")).toEqual([]);
  });

  it("zeigt von den Firmen mit Gruppe nur die freigegebenen, ohne die Gruppe zu nennen (#3918)", () => {
    const firmen = andereFirmen(MIT_GRUPPEN, "https://nord.example.de", "inhaber", ["https://nord.example.de", "https://sued.example.de"]);
    expect(firmen).toEqual([
      { name: "Werkstatt Süd", url: "https://sued.example.de/login?anmelden=sso", farbe: "#B45309" },
      { name: "Lager", url: "https://lager.example.de" },
    ]);
    expect(JSON.stringify(firmen)).not.toMatch(/haben-|west/i);
  });

  it("zeigt ohne Freigabe nur Firmen ohne Gruppe, auch bei einer Freigabe, die nicht mehr in der Liste steht", () => {
    const ohne = [{ name: "Lager", url: "https://lager.example.de" }];
    expect(andereFirmen(MIT_GRUPPEN, "https://nord.example.de", "inhaber")).toEqual(ohne);
    expect(andereFirmen(MIT_GRUPPEN, "https://nord.example.de", "inhaber", ["https://frueher.example.de"])).toEqual(ohne);
  });

  it("gibt den übrigen Rollen auch mit Freigabe nichts", () => {
    expect(andereFirmen(MIT_GRUPPEN, "https://nord.example.de", "steuerberatung", ["https://sued.example.de"])).toEqual([]);
    expect(andereFirmen(MIT_GRUPPEN, "https://nord.example.de", "vertrieb", ["https://sued.example.de"])).toEqual([]);
  });
});

describe("firmenAusGruppen", () => {
  it("gibt nur die Adressen der Firmen, in deren Gruppe die Person ist, exakt verglichen", () => {
    expect(firmenAusGruppen(MIT_GRUPPEN, ["familie", "haben-west-inhaber", "HABEN-SUED-INHABER"])).toEqual(["https://west.example.de"]);
  });

  it("gibt ohne Gruppen, ohne Liste und mit ungültiger Liste nichts", () => {
    expect(firmenAusGruppen(MIT_GRUPPEN, [])).toEqual([]);
    expect(firmenAusGruppen(undefined, ["haben-west-inhaber"])).toEqual([]);
    expect(firmenAusGruppen("kaputt", ["haben-west-inhaber"])).toEqual([]);
  });
});
