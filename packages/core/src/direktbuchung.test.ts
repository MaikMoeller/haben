import { describe, expect, it } from "vitest";
import { DARLEHEN_KONTEN } from "./darlehen.ts";
import {
  DIRECT_BOOKING_TEXT,
  DIRECT_BOOKINGS,
  directBookingLabel,
  directBookingsFor,
  directBookingText,
  directPosting,
  istDirektbuchung,
} from "./direktbuchung.ts";
import { ACCOUNTS, EXPENSE_CATEGORIES } from "./kontenplan.ts";

describe("Buchungstext einer Buchung ohne Beleg", () => {
  it("Gegenseite · Kurzform der Art; ohne Gegenseite „Bankumsatz“", () => {
    expect(directBookingText("ustVorauszahlung", "einzelunternehmen", "Finanzamt Regensburg")).toBe("Finanzamt Regensburg · USt-Vorauszahlung");
    expect(directBookingText("gebuehren", "einzelunternehmen", "")).toBe("Bankumsatz · Bankgebühren");
  });

  it("„privat“ ist in GmbH und UG das Gesellschafter-Verrechnungskonto", () => {
    expect(directBookingText("privat", "einzelunternehmen", "Mia Muster")).toBe("Mia Muster · Privat");
    expect(directBookingText("privat", "gmbh", "Max Muster")).toBe("Max Muster · Gesellschafter (Verrechnungskonto)");
    expect(directBookingText("privat", "ug", "")).toBe("Bankumsatz · Gesellschafter (Verrechnungskonto)");
    expect(directBookingText("geldtransit", "ug", "Steuerkonto")).toBe("Steuerkonto · Geldtransit");
  });
});

describe("Steuer-Optionen im Bankabgleich nennen Zahlung und Erstattung (#3029)", () => {
  // Wörtlich, nicht aus der Konstante: Die Bezeichnung ist, was Nutzer in „Buchen als“ lesen
  const BEZEICHNUNGEN = {
    ustVorauszahlung: "Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung)",
    sondervorauszahlung: "Sondervorauszahlung bei Dauerfristverlängerung (Zahlung oder Erstattung)",
    lohnsteuer: "Lohnsteuer-Anmeldung (Zahlung oder Erstattung)",
  } as const;

  it.each(Object.entries(BEZEICHNUNGEN))("%s heißt „%s“", (kind, text) => {
    const art = kind as keyof typeof BEZEICHNUNGEN;
    expect(DIRECT_BOOKINGS[art]).toBe(text);
    expect(directBookingLabel(art, "einzelunternehmen")).toBe(text);
    expect(directBookingLabel(art, "gmbh")).toBe(text);
  });

  it("nennt Zahlung und Erstattung und gibt keine Richtung „an das Finanzamt“ vor", () => {
    for (const art of Object.keys(BEZEICHNUNGEN) as (keyof typeof BEZEICHNUNGEN)[]) {
      expect(DIRECT_BOOKINGS[art]).toContain("Zahlung");
      expect(DIRECT_BOOKINGS[art]).toContain("Erstattung");
      expect(DIRECT_BOOKINGS[art]).not.toContain("an das Finanzamt");
    }
  });

  it("der Buchungstext im Journal bleibt kurz und ohne Richtung", () => {
    expect(directBookingText("ustVorauszahlung", "einzelunternehmen", "Finanzamt")).toBe("Finanzamt · USt-Vorauszahlung");
    expect(directBookingText("sondervorauszahlung", "gmbh", "Finanzamt")).toBe("Finanzamt · USt-Sondervorauszahlung");
    expect(directBookingText("lohnsteuer", "einzelunternehmen", "Finanzamt")).toBe("Finanzamt · Lohnsteuer");
  });

  it.each([
    ["SKR03", "ustVorauszahlung", "1780"],
    ["SKR04", "ustVorauszahlung", "3820"],
    ["SKR03", "sondervorauszahlung", "1781"],
    ["SKR04", "sondervorauszahlung", "3830"],
  ] as const)("%s, %s: Zahlung und Erstattung buchen weiter auf Konto %s", (kontenrahmen, kind, konto) => {
    const bank = ACCOUNTS[kontenrahmen].bank;
    expect(directPosting(kind, -500, kontenrahmen, "einzelunternehmen")).toEqual([
      { account: bank, debit: 0, credit: 500, taxCode: null },
      { account: konto, debit: 500, credit: 0, taxCode: null },
    ]);
    expect(directPosting(kind, 500, kontenrahmen, "einzelunternehmen")).toEqual([
      { account: bank, debit: 500, credit: 0, taxCode: null },
      { account: konto, debit: 0, credit: 500, taxCode: null },
    ]);
  });
});

describe("Mahngebühren und Verzugszinsen an Lieferanten (#610)", () => {
  const ARTEN = ["mahngebuehrGezahlt", "verzugszinsGezahlt"] as const;

  it.each([
    ["SKR03", "mahngebuehrGezahlt", "4900"],
    ["SKR04", "mahngebuehrGezahlt", "6300"],
    ["SKR03", "verzugszinsGezahlt", "2110"],
    ["SKR04", "verzugszinsGezahlt", "7310"],
  ] as const)("%s, %s: Aufwand auf %s, keine Vorsteuerzeile", (kontenrahmen, kind, konto) => {
    for (const rechtsform of ["einzelunternehmen", "gmbh"] as const) {
      const bank = ACCOUNTS[kontenrahmen].bank;
      expect(directPosting(kind, -300, kontenrahmen, rechtsform)).toEqual([
        { account: bank, debit: 0, credit: 300, taxCode: null },
        { account: konto, debit: 300, credit: 0, taxCode: null },
      ]);
      // Eine Erstattung (Eingang) mindert den Aufwand
      expect(directPosting(kind, 300, kontenrahmen, rechtsform)).toEqual([
        { account: bank, debit: 300, credit: 0, taxCode: null },
        { account: konto, debit: 0, credit: 300, taxCode: null },
      ]);
    }
  });

  it("die Konten sind die vorhandenen: Verzugszinsen wie Zinsen für kurzfristige Verbindlichkeiten, Mahngebühren wie „Sonstiger Aufwand“", () => {
    for (const kontenrahmen of ["SKR03", "SKR04"] as const) {
      expect(ACCOUNTS[kontenrahmen].verzugszinsGezahlt).toBe(DARLEHEN_KONTEN[kontenrahmen].zinsenKurzfristig);
      expect(ACCOUNTS[kontenrahmen].mahngebuehrGezahlt).toBe(EXPENSE_CATEGORIES.sonstiges[kontenrahmen]);
    }
  });

  it("die Bezeichnungen grenzen sich von „(vom Kunden)“ ab und stehen in jeder Rechtsform zur Wahl", () => {
    expect(DIRECT_BOOKINGS.mahnerloes).toContain("vom Kunden");
    for (const kind of ARTEN) {
      expect(DIRECT_BOOKINGS[kind]).toContain("an Lieferanten");
      expect(DIRECT_BOOKINGS[kind]).not.toContain("vom Kunden");
      expect(directBookingLabel(kind, "einzelunternehmen")).toBe(DIRECT_BOOKINGS[kind]);
      for (const rechtsform of ["einzelunternehmen", "gmbh", "ug"] as const) expect(directBookingsFor(rechtsform)).toContain(kind);
    }
    expect(directBookingText("mahngebuehrGezahlt", "einzelunternehmen", "Codewerk GmbH")).toBe("Codewerk GmbH · Mahngebühren (gezahlt)");
    expect(directBookingText("verzugszinsGezahlt", "gmbh", "")).toBe("Bankumsatz · Verzugszinsen (gezahlt)");
  });

  it("Gegenprobe: „mahnerloes“ bucht unverändert auf das Ertragskonto", () => {
    expect(directPosting("mahnerloes", 500, "SKR03", "einzelunternehmen")).toEqual([
      { account: "1200", debit: 500, credit: 0, taxCode: null },
      { account: "2650", debit: 0, credit: 500, taxCode: null },
    ]);
    expect(directPosting("mahnerloes", 500, "SKR04", "einzelunternehmen").map((l) => l.account)).toEqual(["1800", "7100"]);
    expect(DIRECT_BOOKING_TEXT.mahnerloes).toBe("Mahngebühren und Zinsen");
  });
});

describe("Notiz nur an Direktbuchungen (#2438)", () => {
  it.each([
    ["Rechnung", { kind: "invoice", invoiceId: "r1" }],
    ["Beleg", { kind: "document", documentId: "b1" }],
    ["Voranmeldung", { kind: "ustVorauszahlung", vatReturnId: "v1" }],
    ["Gegenzeile", { kind: "gebuehren", reversesId: "z1" }],
    ["Kursdifferenz", { kind: "kursdifferenz" }],
  ])("keine Notiz an: %s", (_name, zuordnung) => {
    expect(istDirektbuchung(zuordnung)).toBe(false);
  });

  it("aber an der USt-Vorauszahlung ohne Bezug auf eine Voranmeldung", () => {
    expect(istDirektbuchung({ kind: "ustVorauszahlung", vatReturnId: null })).toBe(true);
  });
});
