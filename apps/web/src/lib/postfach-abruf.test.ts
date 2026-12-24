import { describe, expect, it } from "vitest";
import { abrufText } from "./postfach-abruf.ts";

describe("abrufText: Meldung von „Jetzt abrufen“ beim Postfach für Belege", () => {
  const leer = { messages: 0, documents: 0, duplicates: 0, skipped: 0, rejected: 0 };

  it("meldet einen Lauf ohne neue Mails", () => {
    expect(abrufText(leer)).toBe("Keine neuen Mails.");
  });

  it("nennt die ungelesen gelassenen Mails, getrennt nach nicht freigegebenem Absender und fehlendem Beleg", () => {
    expect(abrufText({ ...leer, rejected: 2, withoutReceipt: 1 })).toBe(
      "Keine neuen Mails. 2 Mails nicht freigegebener Absender ungelesen gelassen. 1 Mail ohne möglichen Beleg ungelesen gelassen.",
    );
  });

  it("hängt die ungelesen gelassenen Mails an das Ergebnis der gelesenen an", () => {
    expect(abrufText({ ...leer, messages: 3, documents: 2, duplicates: 1, outgoing: 1, withoutReceipt: 4 })).toBe(
      "3 Mails abgerufen: 2 neue Belege, 1 Ausgangsrechnungen zum Übernehmen, 1 schon vorhanden. 4 Mails ohne möglichen Beleg ungelesen gelassen.",
    );
  });
});
