import { describe, expect, it } from "vitest";
import { antwort, nachgestellt, netzwerkfehler } from "./nachgestellt.ts";
import { pruefeSozialversicherung, svUrl } from "./sozialversicherung.ts";

// Kopf des Inhaltsverzeichnisses auf gesetze-im-internet.de: bis 2026 mit der Abkürzung im Titel, 2027 mit dem ganzen Namen
const AUSGESCHRIEBEN = "Sozialversicherungsrechengrößen-Verordnung";
const verzeichnis = (jahr: number, name = "SVBezGrV") =>
  `<html><head><meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1" />\n<title>${name} ${jahr} - nichtamtliches Inhaltsverzeichnis</title></head><body></body></html>`;
// Die Seite kommt in ISO-8859-1, der Content-Type nennt den Zeichensatz nicht
const html = (s: string) => ({ status: 200, bytes: Uint8Array.from(s, (z) => z.charCodeAt(0)), headers: { "content-type": "text/html" } });
const stand = { heute: new Date(2026, 10, 5), hinterlegt: [2026] };

describe("Sozialversicherungsrechengrößen", () => {
  it("meldet nichts, solange die Verordnung des nächsten Jahres fehlt (404)", async () => {
    const holen = nachgestellt({ [svUrl(2027)]: antwort(404, "Not Found") });
    expect(await pruefeSozialversicherung(stand, holen)).toEqual({ befunde: [], warnungen: [] });
    // 2026 ist hinterlegt und wird nicht abgefragt
    expect(holen.aufrufe.map((a) => a.url)).toEqual([svUrl(2027)]);
  });

  it.each(["SVBezGrV", AUSGESCHRIEBEN])("meldet die Verordnung des nächsten Jahres, sobald sie erscheint (Titel „%s 2027“)", async (name) => {
    const e = await pruefeSozialversicherung(stand, nachgestellt({ [svUrl(2027)]: html(verzeichnis(2027, name)) }));
    expect(e.warnungen).toEqual([]);
    expect(e.befunde).toHaveLength(1);
    expect(e.befunde[0]?.schluessel).toBe("sv-2027");
    expect(e.befunde[0]?.text).toContain("https://www.gesetze-im-internet.de/svbezgrv_2027/");
    expect(e.befunde[0]?.text).toContain("SV_2027");
    expect(e.befunde[0]?.text).toContain("Minijob-Zentrale");
    expect(e.befunde[0]?.text).not.toMatch(/Faktor F|Beitragsbemessungsgrenze/);
  });

  it("meldet nichts mehr, wenn das Jahr hinterlegt ist", async () => {
    const holen = nachgestellt({ [svUrl(2027)]: html(verzeichnis(2027)) });
    expect(await pruefeSozialversicherung({ ...stand, hinterlegt: [2026, 2027] }, holen)).toEqual({ befunde: [], warnungen: [] });
    expect(holen.aufrufe).toEqual([]);
  });

  it.each(["SVBezGrV", AUSGESCHRIEBEN])("nimmt die Verordnung eines anderen Jahres unter der Adresse nicht (Titel „%s 2026“)", async (name) => {
    const e = await pruefeSozialversicherung(stand, nachgestellt({ [svUrl(2027)]: html(verzeichnis(2026, name)) }));
    expect(e.befunde).toEqual([]);
    expect(e.warnungen).toEqual([`Sozialversicherung 2027: ${svUrl(2027)} ist nicht die erwartete Verordnung`]);
  });

  it("macht aus einer Quelle, die nicht antwortet, eine Warnung", async () => {
    const e503 = await pruefeSozialversicherung(stand, nachgestellt({ [svUrl(2027)]: antwort(503) }));
    expect(e503).toEqual({ befunde: [], warnungen: [`Sozialversicherung 2027: ${svUrl(2027)} nicht erreichbar (HTTP 503)`] });
    const reset = await pruefeSozialversicherung(stand, nachgestellt({ [svUrl(2027)]: netzwerkfehler }));
    expect(reset.warnungen).toEqual([`Sozialversicherung 2027: ${svUrl(2027)} nicht erreichbar (Connection reset by peer)`]);
  });
});
