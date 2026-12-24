import { describe, expect, it } from "vitest";
import {
  customFooter,
  customFooterRows,
  customFooterRuns,
  DEFAULT_FOOTER_COLUMNS,
  fillFooterColumn,
  footerIssues,
  footerValues,
  lacksNameAddition,
  MAX_FOOTER_LINES,
} from "./footer-template.ts";

const seller = {
  name: "Testfirma",
  strasse: "Musterstraße 1",
  plz: "93047",
  ort: "Regensburg",
  email: "rechnung@example.com",
  iban: "DE89370400440532013000",
  steuernummer: "198/113/10010",
};
const values = footerValues(seller);

describe("Eigene Fußzeile", () => {
  it("setzt Werte ein und lässt Text stehen", () => {
    expect(fillFooterColumn("{firma}\n{plz} {ort}\nGeprüft", values)).toEqual(["Testfirma", "93047 Regensburg", "Geprüft"]);
  });

  it("lässt eine Zeile weg, wenn ihr Wert fehlt", () => {
    expect(fillFooterColumn("Telefon {telefon}\nBIC {bic}\n{email}", values)).toEqual(["rechnung@example.com"]);
  });

  it("setzt den Adresszusatz der Firma ein; ohne ihn fällt seine Zeile weg (#923)", () => {
    const [vorgabe] = DEFAULT_FOOTER_COLUMNS;
    expect(fillFooterColumn(vorgabe!, footerValues({ ...seller, adresszusatz: "c/o Musterbüro#12" }))).toEqual([
      "Testfirma",
      "c/o Musterbüro#12",
      "Musterstraße 1",
      "93047 Regensburg",
      "rechnung@example.com",
    ]);
    expect(fillFooterColumn(vorgabe!, values)).toEqual(["Testfirma", "Musterstraße 1", "93047 Regensburg", "rechnung@example.com"]);
  });

  it("setzt den Namenszusatz unter den Namen; ohne ihn fällt seine Zeile weg (#1361)", () => {
    const [vorgabe] = DEFAULT_FOOTER_COLUMNS;
    expect(fillFooterColumn(vorgabe!, footerValues({ ...seller, namenszusatz: "Inh. Max Mustermann", adresszusatz: "c/o Musterbüro#12" }))).toEqual([
      "Testfirma",
      "Inh. Max Mustermann",
      "c/o Musterbüro#12",
      "Musterstraße 1",
      "93047 Regensburg",
      "rechnung@example.com",
    ]);
    expect(fillFooterColumn("{firma}\n{namenszusatz}", values)).toEqual(["Testfirma"]);
    // Der Kontoinhaber bleibt der Name: So heißt das Konto bei der Bank
    expect(footerValues({ ...seller, namenszusatz: "Inh. Max Mustermann" }).kontoinhaber).toBe("Testfirma");
  });

  it("merkt, wenn der Namenszusatz in eigenen Spalten fehlt; von Hand eingetragen steht er da (#1361)", () => {
    const mitZusatz = footerValues({ ...seller, namenszusatz: "Inh. Max Mustermann" });
    expect(lacksNameAddition(["{firma}\n{strasse}", "{ustid}"], mitZusatz)).toBe(true);
    expect(lacksNameAddition(["{ustid}", "{firma}\n{namenszusatz}"], mitZusatz)).toBe(false);
    expect(lacksNameAddition(["{firma}\nInh. Max Mustermann", "{ustid}"], mitZusatz)).toBe(false);
    expect(lacksNameAddition(["{firma}", "{ustid}"], values)).toBe(false);
  });

  it("der Kontoinhaber ist ohne eigene Angabe die Firma", () => {
    expect(values.kontoinhaber).toBe("Testfirma");
  });

  it("die Vorgabe hat nur bekannte Platzhalter", () => {
    expect(footerIssues(DEFAULT_FOOTER_COLUMNS)).toEqual([]);
  });

  it("meldet unbekannte Platzhalter und zu viele Zeilen", () => {
    expect(footerIssues(["{fax}", "{firma}"]).join(" ")).toContain("{fax}");
    expect(footerIssues(["x\n".repeat(MAX_FOOTER_LINES).concat("y"), "{ustid}"])).toHaveLength(1);
  });

  it("verlangt Steuernummer oder USt-IdNr. in den Spalten (§ 14 Abs. 4 Nr. 2 UStG)", () => {
    expect(footerIssues(["{firma}", "{iban}"]).join(" ")).toContain("Steuernummer oder USt-IdNr.");
    expect(footerIssues(["{firma}", "{steuernummer}"])).toEqual([]);
    expect(footerIssues(["{firma}", "{ustid}"])).toEqual([]);
  });

  it("setzt die Spalten ein, ohne etwas zu ergänzen", () => {
    expect(customFooter(["{firma}", "{iban}"], values)).toEqual([["Testfirma"], ["DE89370400440532013000"]]);
  });
});

describe("Auszeichnungen in eigenen Spalten", () => {
  const plain = { bold: false, italic: false, underline: false };

  it("liest fett, kursiv und unterstrichen, auch um Platzhalter", () => {
    expect(customFooterRuns(["*{firma}*\n_Hinweis_\n__Wichtig__"], values)).toEqual([
      [[{ text: "Testfirma", ...plain, bold: true }], [{ text: "Hinweis", ...plain, italic: true }], [{ text: "Wichtig", ...plain, underline: true }]],
    ]);
  });

  it("wertet Zeichen aus den Firmendaten nicht als Auszeichnung", () => {
    const eigen = { ...values, email: "_info_@beispiel.de", firma: "*Stern* GmbH" };
    expect(customFooterRuns(["{email}\n{firma}"], eigen)).toEqual([[[{ text: "_info_@beispiel.de", ...plain }], [{ text: "*Stern* GmbH", ...plain }]]]);
  });

  it("nennt als Text nur den Inhalt, ohne die Zeichen", () => {
    expect(customFooter(["*{firma}*", "_Hinweis_"], values)).toEqual([["Testfirma"], ["Hinweis"]]);
  });

  it("lässt eine Zeile weg, wenn der Platzhalter darin leer ist, auch ausgezeichnet", () => {
    expect(customFooterRuns(["*{telefon}*"], { ...values, telefon: "" })).toEqual([[]]);
  });

  it("ergänzt die fehlende Steuerkennung als normalen Text", () => {
    const runs = customFooterRuns(["{firma}", "*{steuernummer}*"], { ...values, steuernummer: "", ustid: "DE123456789" });
    expect(runs[1]).toEqual([[{ text: "USt-IdNr. DE123456789", ...plain }]]);
  });
});

describe("Leerzeilen in eigenen Spalten (#2046)", () => {
  const leer = [{ text: "", bold: false, italic: false, underline: false }];

  it("behält eine leere Zeile zwischen zwei Zeilen", () => {
    expect(fillFooterColumn("{firma}\n\n{email}", values)).toEqual(["Testfirma", "", "rechnung@example.com"]);
  });

  it("behält leere Zeilen am Anfang der Spalte", () => {
    expect(fillFooterColumn("\n\n{firma}", values)).toEqual(["", "", "Testfirma"]);
  });

  it("eine Zeile nur aus Leerzeichen zählt als leere Zeile", () => {
    expect(fillFooterColumn("{firma}\n   \n{email}", values)).toEqual(["Testfirma", "", "rechnung@example.com"]);
  });

  it("lässt eine Zeile, deren Platzhalter alle leer sind, weiter weg; die leere Zeile daneben bleibt", () => {
    expect(fillFooterColumn("{firma}\nTelefon {telefon}\n\n{email}", values)).toEqual(["Testfirma", "", "rechnung@example.com"]);
  });

  it("lässt leere Zeilen am Ende der Spalte weg, auch hinter einer weggefallenen Zeile", () => {
    expect(fillFooterColumn("{firma}\n\n", values)).toEqual(["Testfirma"]);
    expect(fillFooterColumn("{firma}\n\nTelefon {telefon}", values)).toEqual(["Testfirma"]);
    expect(fillFooterColumn("\n\n", values)).toEqual([]);
  });

  it("gibt die leere Zeile als einen leeren Abschnitt ohne Auszeichnung weiter, auch innerhalb einer Auszeichnung", () => {
    expect(customFooterRuns(["*Sprechzeiten\n\nnach Vereinbarung*\n{steuernummer}"], values)[0]![1]).toEqual(leer);
    expect(customFooterRuns(["\n{steuernummer}"], values)).toEqual([[leer, [{ ...leer[0]!, text: "198/113/10010" }]]]);
  });

  it("setzt die fehlende Steuerkennung trotz leerer Zeilen ans Ende der letzten Spalte (§ 14 Abs. 4 Nr. 2 UStG)", () => {
    const ohne = { ...values, steuernummer: "", ustid: "DE123456789" };
    expect(customFooter(["{firma}\n\n{email}", "Steuernummer {steuernummer}\n\n"], ohne)).toEqual([
      ["Testfirma", "", "rechnung@example.com"],
      ["USt-IdNr. DE123456789"],
    ]);
  });

  it("eine leere Zeile täuscht keine genannte Steuernummer vor", () => {
    const ohne = { ...values, steuernummer: "", ustid: "DE123456789" };
    expect(customFooter(["\n{firma}", "\n{steuernummer}"], ohne, { needsVatId: true })).toEqual([["", "Testfirma"], ["USt-IdNr. DE123456789"]]);
    expect(customFooter(["\n{firma}", "\n{steuernummer}"], values)).toEqual([
      ["", "Testfirma"],
      ["", "198/113/10010"],
    ]);
  });
});

describe("Zeichen ohne Schrift", () => {
  it("meldet Schriftzeichen, die keine Belegschrift enthält", () => {
    expect(footerIssues(["電話 {telefon}", "{steuernummer}"]).join()).toContain("電");
  });

  it("meldet Emojis außerhalb der Grundebene", () => {
    expect(footerIssues(["📞 {telefon}", "{steuernummer}"]).join()).toContain("📞");
  });

  it("lässt Latein mit Umlauten, Griechisch, Kyrillisch und gängige Zeichen zu", () => {
    expect(footerIssues(["Größe Ωmega Привет → € – „Zitat“ № ™", "{steuernummer}"])).toEqual([]);
  });

  it.each(["☏", "☎", "✅", "Ａ", "、", "㎏"])("meldet %s, das nicht jede Installation darstellen kann", (zeichen) => {
    expect(footerIssues([`${zeichen} {telefon}`, "{steuernummer}"]).join()).toContain(zeichen);
  });
});

describe("Auszeichnung über mehrere Zeilen einer Spalte", () => {
  it("Fett über zwei Zeilen: beide Zeilen fett, ohne lose Sternchen", () => {
    const [spalte] = customFooterRuns(["*Sprechzeiten\nnach Vereinbarung*\n{steuernummer}", ""], values);
    expect(spalte!.slice(0, 2)).toEqual([
      [{ text: "Sprechzeiten", bold: true, italic: false, underline: false }],
      [{ text: "nach Vereinbarung", bold: true, italic: false, underline: false }],
    ]);
  });

  it("Eine Zeile ohne Wert fällt auch innerhalb der Auszeichnung weg", () => {
    const [spalte] = customFooterRuns(["*{telefon}\nHinweis*\n{steuernummer}", ""], values);
    expect(spalte![0]).toEqual([{ text: "Hinweis", bold: true, italic: false, underline: false }]);
  });
});

describe("Ausgerichtete Werte in der eigenen Fußzeile (#2047)", () => {
  const alignment = { alignValues: true };

  it("setzt Beschriftungen und Werte ohne Trennzeichen für Vorlagen, die nur Text lesen", () => {
    expect(customFooter(["Tel.: | 030 000000\n*E-Mail:* | _{email}_", "Steuernummer: | {steuernummer}"], values, alignment)).toEqual([
      ["Tel.: 030 000000", "E-Mail: rechnung@example.com"],
      ["Steuernummer: 198/113/10010"],
    ]);
  });

  it("interpretiert das Trennzeichen erst nach Einschalten der Ausrichtung", () => {
    const column = "Hinweis | Büro\n{steuernummer}";
    expect(customFooter([column], values)).toEqual([["Hinweis | Büro", "198/113/10010"]]);
    expect(customFooter([column], values, alignment)).toEqual([["Hinweis Büro", "198/113/10010"]]);
  });

  it("trennt am ersten Strich, mit oder ohne Leerzeichen und ohne Doppelpunkt", () => {
    const text = (runs: readonly { text: string }[] | undefined) => runs?.map((run) => run.text).join("");
    const rows = customFooterRows(["IBAN | {iban}\nTel.:|030 000000\nName: | {firma} | Zentrale"], values, alignment)[0]!;
    expect(rows.map((row) => [text(row.label), text(row.runs)])).toEqual([
      ["IBAN", values.iban],
      ["Tel.:", "030 000000"],
      ["Name:", "Testfirma | Zentrale"],
    ]);
  });

  it("zeichnet eine URL auch ohne Leerzeichen am Trenner aus", () => {
    const [row] = customFooterRows(["Web:|*https://example.de*"], values, alignment)[0]!;
    expect(row!.runs).toEqual([{ text: "https://example.de", bold: true, italic: false, underline: false }]);
  });

  it("schließt eine Auszeichnung über mehrere Zeilen direkt am Trenner", () => {
    const rows = customFooterRows(["*Kontakt\nE-Mail:|* {email}"], values, alignment)[0]!;
    expect(rows[0]!.runs).toEqual([{ text: "Kontakt", bold: true, italic: false, underline: false }]);
    expect(rows[1]!.label).toEqual([{ text: "E-Mail:", bold: true, italic: false, underline: false }]);
    expect(rows[1]!.runs).toEqual([{ text: values.email, bold: false, italic: false, underline: false }]);
  });

  it("schreibt mit \\| den Strich als Text, wie \\* den Stern; Striche aus Platzhaltern bleiben Text", () => {
    const company = { ...values, firma: "Studio | Nord" };
    const column = "Büro \\| Werkstatt\nName: | {firma}\n{firma}\nPfad \\\\| Text";
    expect(customFooter([column], company, alignment)).toEqual([["Büro | Werkstatt", "Name: Studio | Nord", "Studio | Nord", "Pfad \\| Text"]]);
  });

  it("liest einen Strich in Backticks als Text, nicht als Trenner (#2102)", () => {
    const rows = customFooterRows(["`a|b` | {email}\nCode: | `x|y`"], values, alignment)[0]!;
    expect(rows[0]!.label).toEqual([{ text: "a|b", bold: false, italic: false, underline: false }]);
    expect(rows[1]!.runs).toEqual([{ text: "x|y", bold: false, italic: false, underline: false }]);
    expect(customFooter(["`\\|` | {email}"], values, alignment)).toEqual([[`\\| ${values.email}`]]);
  });

  it("lässt fehlende Werte weg, behält Leerzeilen und ergänzt die fehlende Steuernummer", () => {
    const company = { ...values, ustid: "" };
    const columns = ["Firma: | {firma}\nTelefon: | {telefon}\n\nE-Mail: | {email}", "USt-IdNr.: | {ustid}"];
    expect(customFooter(columns, company, alignment)).toEqual([["Firma: Testfirma", "", "E-Mail: rechnung@example.com"], ["Steuernummer 198/113/10010"]]);
  });

  it("behält Angaben in einer Beschriftung, wenn der Wert rechts fehlt", () => {
    expect(customFooter(["Steuer {steuernummer}: | {telefon}", "Fax {telefon}: | Termine"], values, alignment)).toEqual([["Steuer 198/113/10010:"], []]);
  });

  it("entfernt Leerraum um entfallene ausgezeichnete Werte an beiden Rändern der Zelle", () => {
    expect(customFooter(["Kontakt: | *{telefon}* {email} __{bic}__"], values, alignment)).toEqual([["Kontakt: rechnung@example.com"]]);
  });

  it("hält den Wert bündig, wenn die Beschriftung nur aus einem leeren Platzhalter besteht", () => {
    const rows = customFooterRows(["{bank} | {iban}\nE-Mail: | {email}", "{steuernummer}"], values, alignment)[0]!;
    // Ein leerer Abschnitt wie bei einer leeren Zeile: Vorlagen, die jeden Abschnitt setzen, bekommen kein leeres Array
    expect(rows[0]!.label).toEqual([{ text: "", bold: false, italic: false, underline: false }]);
    expect(customFooter(["{bank} | {iban}", "{steuernummer}"], values, alignment)).toEqual([[values.iban], ["198/113/10010"]]);
  });
});

describe("WEEE-Reg.-Nr. in der Fußzeile", () => {
  const mitWeee = footerValues({ ...seller, weeeNummer: "DE 12345678" });

  it("setzt {weee} ein; ohne Nummer fällt die Zeile weg", () => {
    expect(fillFooterColumn("WEEE-Reg.-Nr. {weee}", mitWeee)).toEqual(["WEEE-Reg.-Nr. DE 12345678"]);
    expect(fillFooterColumn("WEEE-Reg.-Nr. {weee}", values)).toEqual([]);
  });

  it("hängt die Zeile ans Ende der letzten Spalte, wenn der Platzhalter fehlt", () => {
    expect(customFooter(["{firma}", "Steuernummer {steuernummer}"], mitWeee)).toEqual([
      ["Testfirma"],
      ["Steuernummer 198/113/10010", "WEEE-Reg.-Nr. DE 12345678"],
    ]);
  });

  it("doppelt die Nummer nicht, wenn {weee} in einer Spalte steht", () => {
    expect(customFooter(["{firma}\n{weee}", "{steuernummer}"], mitWeee)).toEqual([["Testfirma", "DE 12345678"], ["198/113/10010"]]);
  });

  it("ohne Nummer bleibt die Fußzeile wie bisher", () => {
    expect(customFooter(["{firma}", "{steuernummer}"], values)).toEqual([["Testfirma"], ["198/113/10010"]]);
  });
});

describe("Marke und Website des Markenprofils in der Fußzeile (#245)", () => {
  const mitMarke = footerValues({ ...seller, marke: "Testfirma Design", website: "www.testfirma-design.example" });

  it("setzt {marke} und {website} ein", () => {
    expect(fillFooterColumn("{marke}\n{firma}\n{website}", mitMarke)).toEqual(["Testfirma Design", "Testfirma", "www.testfirma-design.example"]);
  });

  it("ohne Marke und Website fallen ihre Zeilen weg", () => {
    expect(fillFooterColumn("{marke}\n{firma}\n{website}", values)).toEqual(["Testfirma"]);
  });

  it("kennt beide Platzhalter, ohne Hinweis auf unbekannte", () => {
    expect(footerIssues(["{marke}\n{firma}", "{website}\n{steuernummer}"])).toEqual([]);
  });
});
