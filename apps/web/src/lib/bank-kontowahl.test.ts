import { describe, expect, it } from "vitest";
import { kontowahl } from "./bank-kontowahl.ts";

/* Welche Konten die Bankseite zeigt (#3755) */

const konto = (id: string, openByDefault = false) => ({ id, openByDefault });
const zeigt = (...args: Parameters<typeof kontowahl<ReturnType<typeof konto>>>) => {
  const wahl = kontowahl(...args);
  return { konten: wahl.shown.map((a) => a.id), alle: wahl.allAccounts, adresseAlle: wahl.adresseAlle };
};
const nur = (id: string) => ({ konten: [id], alle: false, adresseAlle: false });
const alle = { konten: ["depot", "giro"], alle: true, adresseAlle: false };

describe("kontowahl", () => {
  const ohne = [konto("depot"), konto("giro")];
  const mit = [konto("depot"), konto("giro", true)];

  it("zeigt ohne Konto in der Adresse und ohne Standardkonto alle", () => {
    expect(zeigt(ohne, undefined)).toEqual(alle);
  });

  it("zeigt mit nur einem Konto dieses, auch bei „alle“, und ohne Konten nichts", () => {
    expect(zeigt([konto("giro")], undefined)).toEqual(nur("giro"));
    expect(zeigt([konto("giro")], "alle")).toEqual(nur("giro"));
    expect(zeigt([], undefined)).toEqual({ konten: [], alle: false, adresseAlle: false });
  });

  it("zeigt ohne Konto in der Adresse das Standardkonto", () => {
    expect(zeigt(mit, undefined)).toEqual(nur("giro"));
  });

  it("lässt das Konto und „alle“ aus der Adresse vorgehen", () => {
    expect(zeigt(mit, "depot")).toEqual(nur("depot"));
    expect(zeigt(mit, "alle")).toEqual(alle);
  });

  it("behandelt ein unbekanntes Konto wie keines", () => {
    expect(zeigt(mit, "weg")).toEqual(nur("giro"));
    expect(zeigt(ohne, "weg")).toEqual(alle);
  });

  it("zeigt alle, wenn der verlinkte Umsatz nicht zum Standardkonto gehört, und schreibt das in die Adresse", () => {
    expect(zeigt(mit, undefined, "depot")).toEqual({ ...alle, adresseAlle: true });
    expect(zeigt(mit, undefined, "giro")).toEqual(nur("giro"));
  });

  it("ändert die Adresse nicht, wenn sie schon ein Konto nennt", () => {
    expect(zeigt(mit, "depot", "giro")).toEqual(nur("depot"));
    expect(zeigt(mit, "weg", "depot")).toEqual(alle);
  });
});
