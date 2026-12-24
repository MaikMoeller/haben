import { describe, expect, it, vi } from "vitest";

// Die beiden Arten brauchen nichts aus den Modulen mit Datenbank, die fristen-arten.ts für die anderen Arten lädt
vi.mock("../stammdaten/index.ts", () => ({}));
vi.mock("../ausschuettung/index.ts", () => ({}));
vi.mock("../lohn/index.ts", () => ({}));
vi.mock("../umsatzsteuer/index.ts", () => ({}));
vi.mock("../sv-meldungen/index.ts", () => ({}));

import { erklaerungFristen, vorauszahlungFristen, type Kontext } from "./fristen-arten.ts";

/*
 * Erklärungen und Vorauszahlungen je Rechtsform, ohne Datenbank: Die GbR gibt eine Anlage EÜR ab, aber keine
 * Einkommensteuererklärung und zahlt keine Einkommensteuer-Vorauszahlungen; ihr Gewinn wird gesondert und einheitlich
 * festgestellt (§ 180 Abs. 1 Satz 1 Nr. 2 Buchst. a AO). Persönliche Angaben einer Ansprechperson ändern daran nichts.
 */

const PERSON = { a: { vorname: "Max", name: "Muster" } };

function kontext(rechtsform: "einzelunternehmen" | "ek" | "gbr" | "gmbh"): Kontext {
  return {
    today: "2026-03-01",
    bis: "2027-03-01",
    start: "2025-01",
    bundesland: "BY",
    company: { rechtsform, taxpayer: PERSON, wirtschaftsjahrBeginn: 1, ersteVoranmeldung: null, ersteJahreserklaerung: null } as unknown as Kontext["company"],
    relevant: () => true,
    kleinunternehmerAm: () => false,
  };
}

const arten = (fristen: { id: string }[]) => [...new Set(fristen.map((f) => f.id.replace(/-\d{4}$/, "")))];

describe("Fristen der Erklärungen je Rechtsform", () => {
  it("GbR: Umsatzsteuer und Anlage EÜR, keine Einkommensteuer", () => {
    expect(arten(erklaerungFristen(kontext("gbr"), []))).toEqual(["ust", "euer"]);
  });

  it("gewerbliche GbR mit GewSt-Vermerk und noch offener EÜR", () => {
    const c = kontext("gbr");
    const fristen = erklaerungFristen({ ...c, company: { ...c.company, einkunftsart: "gewerbe" } }, [{ form: "gewst", year: 2025 }]);
    expect(fristen.find((f) => f.id === "gewst-2025")?.status).toBe("erledigt");
    expect(fristen.find((f) => f.id === "euer-2025")?.status).toBe("offen");
  });

  // Die Einkommensteuererklärung gibt man in Mein ELSTER ab; ohne Vermerk in Haben bliebe ihre Frist offen (#2739)
  it("Einzelunternehmen mit persönlichen Angaben: EÜR, ohne Einkommensteuer", () => {
    expect(arten(erklaerungFristen(kontext("einzelunternehmen"), []))).toEqual(["ust", "euer"]);
  });
  it("e.K. behält die EÜR ohne Körperschaftsteuer", () => {
    expect(arten(erklaerungFristen(kontext("ek"), []))).toEqual(["ust", "euer"]);
  });

  it("GmbH: Körperschaft- und Gewerbesteuer und E-Bilanz", () => {
    expect(arten(erklaerungFristen(kontext("gmbh"), []))).toEqual(["ust", "kst", "gewst", "ebilanz"]);
  });

  it("GmbH mit Wirtschaftsjahr ab Oktober, erste Buchung im Oktober 2024: Erklärungen zum Gewinn erst für 2025 (#2880)", () => {
    const c = kontext("gmbh");
    const ids = (wirtschaftsjahrBeginn: number) =>
      erklaerungFristen({ ...c, start: "2024-10", company: { ...c.company, wirtschaftsjahrBeginn } }, []).map((f) => f.id);
    expect(ids(10).filter((id) => id.endsWith("2024"))).toEqual(["ust-2024"]);
    expect(ids(10).filter((id) => id.endsWith("2025"))).toEqual(["ust-2025", "kst-2025", "gewst-2025", "ebilanz-2025"]);
    expect(ids(1).filter((id) => id.endsWith("2024"))).toEqual(["ust-2024", "kst-2024", "gewst-2024", "ebilanz-2024"]);
  });

  it("GmbH mit Wirtschaftsjahr ab Oktober: Ob das Jahr der ersten Erklärung aus Haben schon ein Wirtschaftsjahr hat, sagt das Gründungsdatum (#3662)", () => {
    const c = kontext("gmbh");
    const ids = (ersteJahreserklaerung: number, foundedOn: string | null) =>
      erklaerungFristen({ ...c, start: "2024-10", company: { ...c.company, wirtschaftsjahrBeginn: 10, ersteJahreserklaerung, foundedOn } }, []).map(
        (f) => f.id,
      );
    const alle = (jahr: number) => [`ust-${jahr}`, `kst-${jahr}`, `gewst-${jahr}`, `ebilanz-${jahr}`];
    // Mit der ersten Buchung gegründet: Das erste Wirtschaftsjahr endet 2025
    expect(ids(2024, "2024-10-01").filter((id) => id.endsWith("2024"))).toEqual(["ust-2024"]);
    expect(ids(2024, "2024-10-01").filter((id) => id.endsWith("2025"))).toEqual(alle(2025));
    // Umzug ohne Vorjahre: Das Wirtschaftsjahr bis September 2024 gab es, seine Erklärungen sind ausdrücklich gewollt
    expect(ids(2024, "2010-05-01").filter((id) => id.endsWith("2024"))).toEqual(alle(2024));
    expect(ids(2024, null).filter((id) => id.endsWith("2024"))).toEqual(alle(2024));
    expect(ids(2023, null).filter((id) => id.endsWith("2023"))).toEqual(alle(2023));
    expect(ids(2025, null)[0]).toBe("ust-2025");
  });

  it.each(["einzelunternehmen", "gbr", "gmbh"] as const)(
    "Kosten vor dem Gründungsdatum (%s): die Angabe 2024 zeigt 2024 wie ohne Angabe (#3662)",
    (rechtsform) => {
      const c = kontext(rechtsform);
      const ids = (ersteJahreserklaerung: number | null) =>
        erklaerungFristen({ ...c, start: "2024-11", company: { ...c.company, ersteJahreserklaerung, foundedOn: "2025-01-15" } }, [])
          .map((f) => f.id)
          .filter((id) => id.endsWith("2024"));
      expect(ids(null).length).toBeGreaterThan(1);
      expect(ids(2024)).toEqual(ids(null));
    },
  );
});

describe("Einkommensteuer-Vorauszahlungen je Rechtsform", () => {
  it("GbR: keine, auch mit persönlichen Angaben", () => {
    expect(vorauszahlungFristen(kontext("gbr"))).toEqual([]);
  });

  it("Einzelunternehmen: die Termine im Fenster", () => {
    expect(vorauszahlungFristen(kontext("einzelunternehmen")).map((f) => f.datum)).toEqual(["2026-03-10", "2026-06-10", "2026-09-10", "2026-12-10"]);
  });
  it("e.K. hat dieselben Einkommensteuer-Vorauszahlungstermine", () => {
    expect(vorauszahlungFristen(kontext("ek"))).toEqual(vorauszahlungFristen(kontext("einzelunternehmen")));
  });
});
