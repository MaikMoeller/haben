import { describe, expect, it, vi } from "vitest";
import type { Freigabe } from "./freigabe.ts";
import { alleUmschalten, freigeben, nachsenden, neuLaden, type Steuerung } from "./freigabe-ablauf.ts";

/* Ablauf der gemeinsamen Freigabe im Browser (#2638): was an den Server geht und was danach dasteht */

const LAUF = { quelle: "abo", datum: "2026-09-01" };
const auswahl = (anzahl: number) => Array.from({ length: anzahl }, (_, i) => ({ id: `r${i}`, version: `v${i}`, kunde: `Kunde ${i}`, kennung: `A-${i}` }));
const fertig = (id: string, weitere: Partial<Freigabe> = {}): Freigabe => ({ id, nummer: `2026-${id}`, fehler: null, versand: null, ...weitere });
const steuerung = (weiter: () => boolean = () => true): Steuerung & { stand: number[] } => {
  const stand: number[] = [];
  return { stand, weiter, fortschritt: (n) => void stand.push(n) };
};
type Paket = Parameters<Parameters<typeof freigeben>[0]["aufruf"]>[0];

describe("Festschreiben in Paketen", () => {
  it("schickt höchstens fünf Rechnungen je Aufruf, mit Lauf, geprüftem Stand und der Wahl zum Versand", async () => {
    const aufruf = vi.fn(async ({ entwuerfe }: Paket) => entwuerfe.map((e) => fertig(e.id)));
    const s = steuerung();
    const ergebnis = await freigeben({ lauf: LAUF, auswahl: auswahl(12), senden: false, aufruf, steuerung: s });
    expect(aufruf.mock.calls.map(([paket]) => paket.entwuerfe.length)).toEqual([5, 5, 2]);
    expect(aufruf.mock.calls[0]![0]).toMatchObject({ ...LAUF, senden: false });
    expect(aufruf.mock.calls[0]![0].entwuerfe[1]).toEqual({ id: "r1", version: "v1" });
    expect(s.stand).toEqual([5, 10, 12]);
    expect(ergebnis).toMatchObject({ meldung: "12 Rechnungen festgeschrieben.", gelungen: true });
    expect(ergebnis.ergebnis[11]).toMatchObject({ id: "r11", kunde: "Kunde 11", kennung: "A-11" });
  });

  it("gibt die Wahl zum Versand weiter und merkt sich, warum eine E-Mail nicht ging", async () => {
    const aufruf = vi.fn(async ({ entwuerfe }: Paket) =>
      entwuerfe.map((e, i) =>
        fertig(e.id, { versand: i === 0 ? { status: "gesendet" } : { status: "fehlgeschlagen", fehler: "Postfach voll" } } as Partial<Freigabe>),
      ),
    );
    const ergebnis = await freigeben({ lauf: LAUF, auswahl: auswahl(2), senden: true, aufruf, steuerung: steuerung() });
    expect(aufruf.mock.calls[0]![0].senden).toBe(true);
    expect([...ergebnis.mailFehler]).toEqual([["r1", "Postfach voll"]]);
    expect(ergebnis).toMatchObject({ meldung: "2 Rechnungen festgeschrieben. 1 per E-Mail gesendet, 1 E-Mail gescheitert.", gelungen: false });
  });

  it("hält nach dem laufenden Paket an", async () => {
    const aufruf = vi.fn(async ({ entwuerfe }: Paket) => entwuerfe.map((e) => fertig(e.id)));
    const ergebnis = await freigeben({ lauf: LAUF, auswahl: auswahl(12), senden: false, aufruf, steuerung: steuerung(() => false) });
    expect(aufruf).toHaveBeenCalledTimes(1);
    expect(ergebnis).toMatchObject({ meldung: "5 Rechnungen festgeschrieben. Angehalten.", gelungen: true });
  });

  it("behält beim Abbruch, was bestätigt ist, und behauptet über das letzte Paket nichts", async () => {
    const reisst = (nach: number) =>
      vi.fn(async ({ entwuerfe }: Paket) => {
        if (entwuerfe[0]!.id === `r${nach}`) throw new Error("Failed to fetch");
        return entwuerfe.map((e) => fertig(e.id));
      });
    const sofort = await freigeben({ lauf: LAUF, auswahl: auswahl(7), senden: false, aufruf: reisst(0), steuerung: steuerung() });
    expect(sofort).toMatchObject({ ergebnis: [], gelungen: false });
    expect(sofort.meldung).toMatch(/^Abgebrochen: Failed to fetch\. Bestätigt .*können trotzdem fertig sein/);
    const spaeter = await freigeben({ lauf: LAUF, auswahl: auswahl(7), senden: false, aufruf: reisst(5), steuerung: steuerung() });
    expect(spaeter.ergebnis).toHaveLength(5);
    expect(spaeter.meldung).toContain("Bestätigt ist bis dahin: 5 Rechnungen festgeschrieben.");
  });

  it("ein Entwurf, der liegen bleibt, ist kein voller Erfolg", async () => {
    const aufruf = async () => [fertig("r0", { nummer: null, fehler: "Grund" })];
    expect((await freigeben({ lauf: LAUF, auswahl: auswahl(1), senden: false, aufruf, steuerung: steuerung() })).gelungen).toBe(false);
  });
});

describe("E-Mails nachsenden", () => {
  it("zählt nur, was hinausging, und nennt die Gründe", async () => {
    const aufruf = vi.fn(async ({ ids }: { ids: string[] }) =>
      ids.map((id, i) =>
        i === 0
          ? fertig(id, { versand: { status: "schon_gesendet" } as Freigabe["versand"] })
          : i === 1
            ? fertig(id, { versand: { status: "fehlgeschlagen", fehler: "Der Kunde hat keine E-Mail-Adresse." } })
            : fertig(id, { nummer: null, fehler: "Gehört nicht mehr zu diesem Lauf." }),
      ),
    );
    const ergebnis = await nachsenden({ lauf: LAUF, ids: ["a", "b", "c"], aufruf, steuerung: steuerung() });
    expect(aufruf).toHaveBeenCalledWith({ ...LAUF, ids: ["a", "b", "c"] });
    expect(ergebnis).toMatchObject({ meldung: "1 von 3 per E-Mail gesendet.", gelungen: false });
    expect([...ergebnis.mailFehler]).toEqual([
      ["b", "Der Kunde hat keine E-Mail-Adresse."],
      ["c", "Gehört nicht mehr zu diesem Lauf."],
    ]);
  });
});

describe("Abbruch beim Nachsenden", () => {
  it("ist kein Erfolg, auch wenn bis dahin jede E-Mail hinausging", async () => {
    const aufruf = async ({ ids }: { ids: string[] }) => {
      if (ids[0] === "5") throw new Error("Failed to fetch");
      return ids.map((id) => fertig(id, { versand: { status: "schon_gesendet" } as Freigabe["versand"] }));
    };
    const ergebnis = await nachsenden({ lauf: LAUF, ids: ["0", "1", "2", "3", "4", "5"], aufruf, steuerung: steuerung() });
    expect(ergebnis.gelungen).toBe(false);
    expect(ergebnis.meldung).toContain("Bestätigt ist bis dahin: 5 von 6 per E-Mail gesendet.");
  });
});

describe("Neu laden nach einem Ablauf", () => {
  it("lädt neu und lässt die Meldung, wie sie ist", async () => {
    const laden = vi.fn(async () => {});
    expect(await neuLaden("3 Rechnungen festgeschrieben.", async () => ({}), laden)).toEqual({ geladen: true, meldung: "3 Rechnungen festgeschrieben." });
    expect(laden).toHaveBeenCalledTimes(1);
  });

  it("lässt die Seite ohne Verbindung stehen: Die Fehlerseite ersetzte sonst die Meldung, was schon festgeschrieben ist", async () => {
    const laden = vi.fn(async () => {});
    const abgerissen = async () => Promise.reject(new Error("Failed to fetch"));
    expect(await neuLaden("Abgebrochen: Grund.", abgerissen, laden)).toEqual({
      geladen: false,
      meldung: "Abgebrochen: Grund. Die Angaben unten ließen sich nicht neu laden. Lade die Seite neu, sobald die Verbindung wieder steht.",
    });
    expect(laden).not.toHaveBeenCalled();
  });
});

describe("Alle auswählen", () => {
  const alle = [{ id: "1" }, { id: "2" }, { id: "ohne-adresse" }];

  it("wählt alle Entwürfe ab, auch gerade nicht wählbare: Ohne Versand kämen sie sonst ungefragt dazu", () => {
    expect(alleUmschalten({ entwuerfe: alle, waehlbar: alle.slice(0, 2), auswahl: alle.slice(0, 2) })).toEqual(new Set(["1", "2", "ohne-adresse"]));
  });

  it("wählt bei einer Teilauswahl alle aus", () => {
    expect(alleUmschalten({ entwuerfe: alle, waehlbar: alle, auswahl: alle.slice(0, 1) })).toEqual(new Set());
  });
});
