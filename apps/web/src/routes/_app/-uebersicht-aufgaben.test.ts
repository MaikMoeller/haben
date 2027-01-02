import { germanDay } from "@haben/core";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatDate, formatDateTime, formatDayMonth, formatLongDate } from "../../lib/format.ts";
import { KARTEN_AB_WERK } from "../../lib/uebersicht-karten.ts";
import type { UmsaetzeMitNeuemPreis } from "../../server/modules/bank/index.ts";

// Die Aufgaben der Übersicht im Einzelnen: Text, Ziel samt Bereich der Einstellungen und Reihenfolge der Seite
const state = vi.hoisted(() => ({ data: {} as Record<string, unknown>, ausgeblendet: [] as string[] }));
/** Suchangaben der Links zur Bank, in der Reihenfolge der Seite; die Adresse allein zeigt das Konto nicht (#3755) */
const bankSuchen = vi.hoisted(() => [] as unknown[]);
vi.mock("../../server/functions/backup.ts", () => ({}));
vi.mock("../../server/functions/bank-dauerbelege.ts", () => ({}));
vi.mock("../../server/functions/invoices.ts", () => ({}));
vi.mock("../../server/functions/vat.ts", () => ({}));
vi.mock("../../server/functions/zahlungserinnerung.ts", () => ({}));
vi.mock("../../server/functions/liquiditaet.ts", () => ({}));
vi.mock("../../server/functions/quotes.ts", () => ({}));
vi.mock("../../server/functions/sepa.ts", () => ({}));
vi.mock("../../server/functions/uebersicht.ts", () => ({}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../../server/functions/finanzamt.ts", () => ({ markPostfachDocument: () => undefined }));
vi.mock("@tanstack/react-router", () => ({
  useRouteContext: () => ({ ausgeblendet: state.ausgeblendet }),
  createFileRoute: () => (options: unknown) => ({
    options,
    useLoaderData: () => state.data,
    useRouteContext: () => ({ einrichtung: null, user: { name: "Max Mustermann", role: "inhaber" } }),
  }),
  // Die Seite nutzt den Router nur zum Neuladen nach dem Abhaken eines Bescheids
  useRouter: () => ({ invalidate: async () => undefined }),
  // Der Bereich der Einstellungen hängt am Ziel, damit ein Test ihn sieht
  Link: ({
    children,
    to,
    params,
    search,
    hash,
    className,
  }: {
    children: ReactNode;
    to: string;
    params?: { id?: string };
    search?: { bereich?: string };
    hash?: string;
    className?: string;
  }) => {
    if (to === "/bank") bankSuchen.push(search);
    const pfad = to.replace("$id", params?.id ?? "$id") + (hash ? `#${hash}` : "");
    return createElement("a", { href: search?.bereich ? `${pfad}?bereich=${search.bereich}` : pfad, className }, children);
  },
}));
import { Route } from "./index.tsx";

const inTagen = (n: number) => {
  const tag = new Date(`${germanDay()}T12:00:00Z`);
  tag.setUTCDate(tag.getUTCDate() + n);
  return tag.toISOString().slice(0, 10);
};

/** Frist der Voranmeldung in den Tests zum ersten Buchungsmonat: bewusst in der Zukunft, sie prüfen den Start, nicht „überfällig“ */
const frist = inTagen(10);

const konto = (felder: Record<string, unknown>) => ({
  id: "k",
  name: "Konto",
  purpose: "geschaeft",
  balance: null,
  balanceDate: null,
  openCount: 0,
  staleOpenCount: 0,
  ...felder,
});

function fixture() {
  return {
    period: { year: 2026, month: 10 },
    previousMonth: { year: 2026, month: 10 },
    computedKz83: 0,
    transit: 0,
    vatPaid: 0,
    vatOpen: [] as unknown[],
    dueDate: inTagen(30),
    /** Erster Buchungsmonat (JJJJ-MM); ohne Buchung der heutige Monat */
    voranmeldungenAb: "2026-01",
    exempt: false,
    /** Kleinunternehmer mit selbst geschuldeter Steuer im Zeitraum (§ 18 Abs. 4a UStG) */
    schuldetSelbst: false,
    kleinunternehmer: false,
    afaPending: [] as unknown[],
    appeals: [] as unknown[],
    current: null,
    recent: [],
    certificate: { filename: "elster.pfx", validUntil: inTagen(365) } as { filename: string; validUntil: string | null } | null,
    companyIssues: [] as string[],
    companyName: "Musterfirma",
    mode: "echt",
    ustIdUngueltig: [] as unknown[],
    /** Überfällige Fristen aus listFristen ohne die Voranmeldung des Zeitraums, das Zertifikat und Einsprüche (getOverview) */
    fristenUeberfaellig: [] as { id: string; titel: string; datum: string; link: string; grund?: string }[],
    /** Vorbereitete Zahlungserinnerungen, die auf die Freigabe warten (#4064) */
    erinnerungen: { bereit: 0, nichtGesendet: 0, angehalten: 0 },
    zahlungen: [],
    /** Offene Kündigungstage der nächsten 30 Tage (getOverview, #4050) */
    vertragsfristen: [] as { titel: string; datum: string; detail: string; link: string }[],
    mindestbestand: null as { datum: string; stand: number; mindestbestand: number; fehlt: number } | null,
    /** Offene Angebote vor dem Ablauf, das früheste zuerst (getExpiringQuotes) */
    angebote: [] as { id: string; number: string; validUntil: string; customer: string }[],
    /** Abbuchungen mit anderem Betrag als im Dauerbeleg: die älteste und wie viele es sind (getDauerbelegPreise) */
    dauerbelegPreise: null as UmsaetzeMitNeuemPreis | null,
    /** Offene Belege für die Aufgabe „N Belege zu prüfen“ (getOverview) */
    belegeOffen: 0,
    invoices: {
      openTotal: 0,
      openCount: 0,
      overdueCount: 0,
      drafts: 0,
      recent: [],
      bank: [] as unknown[],
      payables: { total: 0, count: 0, overdueCount: 0, nextDue: null },
      revenuePreviousMonth: 0,
      failedMails: [] as { kind: "rechnung" | "angebot"; id: string; number: string; customer: string; label: string; note: string; unresolved: boolean }[],
      undelivered: [] as {
        kind: "rechnung" | "angebot" | "auftragsbestaetigung";
        id: string;
        number: string;
        mail: "rechnung" | "mahnung" | "ratenzahlung" | "angebot" | "auftragsbestaetigung";
        recipients: string[];
        reportedAt: Date;
      }[],
    },
    backup: { failed: [] as unknown[], overdue: false, state: "ok", lastBackup: null as { at: string } | null },
    karten: KARTEN_AB_WERK,
  };
}

let data = fixture();
const render = () => renderToStaticMarkup(createElement(Route.options.component as ComponentType));
const titel = (html: string) => [...html.matchAll(/<span class="todo-title">([^<]*)<\/span>/g)].map((m) => m[1]);
/** Ziel und Text einer Aufgabe, gefunden über ihren Titel */
const aufgabe = (html: string, title: string) => {
  const m = html.match(
    new RegExp(`<a href="([^"]*)" class="todo">(?:(?!</a>).)*?<span class="todo-title">${title}</span><span class="small muted">([^<]*)</span>`),
  );
  return m ? { href: m[1], detail: m[2] } : null;
};

beforeEach(() => {
  data = fixture();
  state.data = data;
  state.ausgeblendet = [];
});

describe("Übersicht: Angebote vor dem Ablauf (#4052)", () => {
  const angebot = (n: number, tage: number) => ({ id: `q${n}`, number: `AN-2026-00${n}`, validUntil: inTagen(tage), customer: "Nordwerk GmbH" });

  it("eines steht mit Nummer, Kunde und Datum da und führt mit „Nachfassen“ zum Angebot; der Tag zählt wie eine Frist", () => {
    data.invoices.overdueCount = 2;
    data.angebote = [angebot(2, 7)];
    const html = render();
    expect(titel(html)[0]).toBe("Angebot AN-2026-002 läuft in 7 Tagen ab");
    expect(aufgabe(html, "Angebot AN-2026-002 läuft in 7 Tagen ab")).toEqual({
      href: "/angebote/q2#mail-heading",
      detail: `Nordwerk GmbH · gültig bis ${formatDate(inTagen(7))}`,
    });
    expect(html).toContain('<span class="todo-action">Nachfassen</span>');
  });

  it.each([
    [0, "heute"],
    [1, "morgen"],
  ])("nennt %i Tage vorher „%s“", (tage, wort) => {
    data.angebote = [angebot(1, tage)];
    expect(titel(render())).toContain(`Angebot AN-2026-001 läuft ${wort} ab`);
  });

  it("mehrere sind ein Eintrag mit dem frühesten, der zur Liste führt", () => {
    data.angebote = [angebot(3, 2), angebot(1, 5), angebot(2, 7)];
    const html = render();
    expect(titel(html).filter((t) => t?.includes("Angebot"))).toEqual(["3 Angebote laufen bald ab"]);
    expect(aufgabe(html, "3 Angebote laufen bald ab")).toEqual({
      href: "/angebote",
      detail: `Zuerst AN-2026-003 am ${formatDate(inTagen(2))} (Nordwerk GmbH)`,
    });
  });

  it("ohne Angebote oder mit ausgeblendetem Bereich keine Aufgabe", () => {
    expect(render()).not.toContain("Angebot");
    data.angebote = [angebot(1, 3)];
    state.ausgeblendet = ["/angebote"];
    expect(render()).not.toContain("Angebot");
  });
});

describe("Übersicht: vorbereitete Zahlungserinnerungen (#4064)", () => {
  it("nennt ihre Zahl und führt zur Freigabe, neben den überfälligen Rechnungen", () => {
    data.invoices.overdueCount = 4;
    data.erinnerungen = { bereit: 3, nichtGesendet: 0, angehalten: 2 };
    const html = render();
    expect(titel(html)).toEqual(["4 Rechnungen überfällig", expect.stringContaining("Voranmeldung"), "3 Zahlungserinnerungen freigeben"]);
    expect(aufgabe(html, "3 Zahlungserinnerungen freigeben")).toEqual({ href: "/rechnungen/mahnwesen/freigeben", detail: "Vorbereitet, noch nicht gesendet" });
    data.erinnerungen = { bereit: 1, nichtGesendet: 0, angehalten: 0 };
    expect(titel(render())).toContain("1 Zahlungserinnerung freigeben");
  });

  it("nennt gescheiterte eigens", () => {
    data.erinnerungen = { bereit: 2, nichtGesendet: 1, angehalten: 0 };
    expect(aufgabe(render(), "2 Zahlungserinnerungen freigeben")?.detail).toBe("1 nicht gesendet, der Versand ist gescheitert");
    data.erinnerungen = { bereit: 0, nichtGesendet: 1, angehalten: 0 };
    expect(aufgabe(render(), "1 Zahlungserinnerung nicht gesendet")?.detail).toBe("Der Versand ist gescheitert");
  });

  it("ohne vorbereitete und mit ausgeblendetem Mahnwesen steht nichts da", () => {
    expect(render()).not.toContain("Zahlungserinnerung");
    data.erinnerungen = { bereit: 2, nichtGesendet: 0, angehalten: 0 };
    state.ausgeblendet = ["mahnwesen"];
    expect(render()).not.toContain("Zahlungserinnerung");
  });
});

describe("Übersicht: anders abgebucht als im Dauerbeleg (#4053)", () => {
  const preis = (name: string, bisher: number, neu: number) => ({ name, bisher, neu });
  const abbuchungen = (anzahl: number, ...preise: ReturnType<typeof preis>[]) => ({ anzahl, umsatzId: "u1", bookingDate: "2026-06-12", preise });

  it("nennt beide Beträge und führt zum Umsatz, auch wenn er auf einem anderen Konto liegt", () => {
    data.dauerbelegPreise = abbuchungen(1, preis("Software", 49_00, 59_00));
    const html = render();
    const text = "Dauerbeleg Software: 59,00\u00a0€ statt 49,00\u00a0€";
    expect(titel(html)).toContain(text);
    expect(aufgabe(html, text)).toEqual({ href: "/bank?konto=alle&amp;umsatz=u1", detail: "Abgebucht am 12.06.2026, Beleg noch nicht gebucht" });
  });

  it("zwei Dauerbelege desselben Lieferanten: beide genannt, keiner gewählt", () => {
    data.dauerbelegPreise = abbuchungen(1, preis("Software", 49_00, 59_00), preis("Hosting", 45_00, 59_00));
    expect(titel(render())).toContain("59,00\u00a0€ abgebucht, Dauerbelege: Software (49,00\u00a0€), Hosting (45,00\u00a0€)");
  });

  it("mehrere Abbuchungen sind ein Eintrag mit der ältesten", () => {
    data.dauerbelegPreise = abbuchungen(2, preis("Software", 49_00, 59_00));
    const html = render();
    expect(titel(html).filter((t) => t?.includes("Dauerbeleg"))).toEqual(["2 Abbuchungen anders als im Dauerbeleg"]);
    expect(aufgabe(html, "2 Abbuchungen anders als im Dauerbeleg")).toEqual({
      href: "/bank?konto=alle&amp;umsatz=u1",
      detail: "Zuerst am 12.06.2026: Dauerbeleg Software: 59,00\u00a0€ statt 49,00\u00a0€",
    });
  });

  it("ohne solche Abbuchung keine Aufgabe", () => {
    expect(render()).not.toContain("Dauerbeleg");
  });
});

describe("Übersicht: Mindestbestand (#1381)", () => {
  it("steht mit Tag, Stand und Fehlbetrag als Warnung, der Tag zählt wie eine Frist, und führt mit „Ansehen“ zur Liquiditätsvorschau", () => {
    data.invoices.drafts = 1;
    data.invoices.overdueCount = 2;
    data.mindestbestand = { datum: inTagen(10), stand: 400_000, mindestbestand: 500_000, fehlt: 100_000 };
    const html = render();
    const titelMb = `Kontostand unterschreitet Mindestbestand am ${formatDate(inTagen(10))}`;
    expect(titel(html)[0]).toBe(titelMb);
    expect(aufgabe(html, titelMb)).toEqual({
      href: "/auswertungen/liquiditaet",
      detail: "Erwartet 4.000,00\u00a0€, 1.000,00\u00a0€ unter dem Mindestbestand von 5.000,00\u00a0€",
    });
    // Wie die übrigen Aufgaben, die man nur ansieht
    expect(html).toMatch(new RegExp(`${titelMb}</span>(?:(?!</a>).)*?<span class="todo-action">Ansehen</span>`));
  });

  it("ohne Unterschreitung keine Aufgabe", () => {
    expect(render()).not.toContain("Mindestbestand");
  });
});

describe("Übersicht: Reihenfolge der Aufgaben", () => {
  // Bei gleicher Dringlichkeit bleibt die Reihenfolge der Seite (ordneAufgaben); sie hält dieser Test fest
  it("alle Arten zugleich: nahe Frist, dann Warnungen, Hinweise und Anstehendes je in der Reihenfolge der Seite", () => {
    data.vatOpen = [{ vatReturnId: "v9", year: 2026, month: 9, offen: 1900, faellig: inTagen(-5), berichtigt: false }];
    data.computedKz83 = 100000;
    data.ustIdUngueltig = [{ contactId: "c1", kontakt: "Donaublick GmbH", nummer: "ATU12345678", meldung: "Nicht gültig" }];
    data.invoices.bank = [
      konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 20000 }),
      konto({ id: "p1", name: "Stripe", purpose: "zahlungsdienst", openCount: 1, staleOpenCount: 1 }),
      konto({ id: "g1", name: "Girokonto", balance: 100, openCount: 2 }),
    ];
    data.transit = 50000;
    data.invoices.overdueCount = 2;
    data.appeals = [{ id: "b1", veranlagungszeitraum: 2025, datenart: "DivaBescheidESt", fristende: inTagen(30) }];
    data.afaPending = [{ year: 2025, count: 1 }];
    data.invoices.drafts = 1;
    data.companyIssues = ["In den Firmendaten fehlt Steuernummer."];
    data.certificate = null;
    data.backup = {
      failed: [
        { kind: "backup", run: { at: "2026-11-20T03:00:00Z", message: "" } },
        { kind: "check", run: { at: "2026-11-21T03:00:00Z", message: "" } },
      ],
      overdue: true,
      state: "fehler",
      lastBackup: null,
    };
    expect(titel(render())).toEqual([
      "Umsatzsteuer September 2026 nicht bezahlt",
      "USt-IdNr. von Donaublick GmbH laut BZSt nicht gültig",
      "Steuerkonto Rücklage deckt die Zahllast nicht",
      "Geldtransit nicht ausgeglichen",
      "2 Rechnungen überfällig",
      "Firmendaten vervollständigen",
      "Backup fehlgeschlagen",
      "Test-Restore fehlgeschlagen",
      "Backup überfällig",
      "Voranmeldung Oktober 2026 senden",
      "Stripe: 1 Umsatz seit über zwei Wochen offen",
      "3 Bankumsätze ohne Zuordnung",
      "Bescheid 2025 prüfen",
      "Abschreibung (AfA) 2025 buchen",
      "1 Rechnungsentwurf",
      "ELSTER-Zertifikat hinterlegen",
    ]);
  });

  it("ohne Anlass: „Alles erledigt.“", () => {
    data.exempt = true;
    expect(titel(render())).toEqual([]);
    expect(render()).toContain("Alles erledigt.");
  });

  it("der Satz unter dem Gruß sagt „Alles erledigt“ nur ohne offene Aufgabe", () => {
    data.exempt = true;
    expect(render()).toContain("Alles erledigt. Genieß den Moment!");
    data.invoices.drafts = 2;
    const html = render();
    expect(titel(html)).toEqual(["2 Rechnungsentwürfe"]);
    expect(html).not.toContain("Genieß den Moment");
  });
});

describe("Übersicht: geplanter Versand (#4062)", () => {
  const mail = {
    kind: "rechnung" as "rechnung" | "angebot",
    id: "r1",
    number: "2026-004",
    customer: "Nordwerk Software GmbH",
    label: "12.05., 8 Uhr",
    note: "Postfach voll",
    unresolved: false,
  };

  it("eine nicht gesendete E-Mail steht als Warnung mit Termin, Kunde und Grund", () => {
    data.invoices.failedMails = [mail, { ...mail, kind: "angebot", id: "a1", number: "AN-2026-002" }];
    const html = render();
    expect(titel(html).slice(0, 2)).toEqual(["Rechnung 2026-004 nicht gesendet", "Angebot AN-2026-002 nicht gesendet"]);
    expect(aufgabe(html, "Rechnung 2026-004 nicht gesendet")).toEqual({
      href: "/rechnungen/r1#mail-heading",
      detail: "Geplant für 12.05., 8 Uhr an Nordwerk Software GmbH: Postfach voll",
    });
    expect(aufgabe(html, "Angebot AN-2026-002 nicht gesendet")!.href).toBe("/angebote/a1#mail-heading");
  });

  it("ging die E-Mail vielleicht doch hinaus, sagt der Titel das und nicht „nicht gesendet“", () => {
    data.invoices.failedMails = [
      { ...mail, unresolved: true },
      { ...mail, unresolved: true, kind: "angebot", id: "a1", number: "AN-2026-002" },
    ];
    expect(titel(render()).slice(0, 2)).toEqual(["Versand der Rechnung 2026-004 ungeklärt", "Versand des Angebots AN-2026-002 ungeklärt"]);
  });
});

describe("Übersicht: unzustellbare Mails (#4222)", () => {
  it("nennt Beleg, Empfänger und Tag und führt zur Karte mit dem Versand", () => {
    const mail = {
      kind: "rechnung" as const,
      id: "r1",
      number: "2026-004",
      mail: "rechnung" as const,
      recipients: ["a@kunde.example", "b@kunde.example"],
      reportedAt: new Date("2026-12-28T09:12:03Z"),
    };
    data.invoices.undelivered = [
      mail,
      { ...mail, mail: "mahnung" },
      { ...mail, mail: "ratenzahlung" },
      { ...mail, mail: "angebot", kind: "angebot", id: "a1", number: "AN-2026-002" },
      { ...mail, mail: "auftragsbestaetigung", kind: "auftragsbestaetigung", id: "b1", number: "AB-2026-003" },
      // Auf Abruf (#4386) steht sie am Angebot
      { ...mail, mail: "auftragsbestaetigung", kind: "angebot", id: "a2", number: "AN-2026-004" },
    ];
    const html = render();
    expect(titel(html).slice(0, 6)).toEqual([
      "Rechnung 2026-004 nicht zugestellt",
      "Mahnung zu 2026-004 nicht zugestellt",
      "Ratenzahlung zu 2026-004 nicht zugestellt",
      "Angebot AN-2026-002 nicht zugestellt",
      "Auftragsbestätigung AB-2026-003 nicht zugestellt",
      "Auftragsbestätigung AN-2026-004 nicht zugestellt",
    ]);
    expect(aufgabe(html, "Rechnung 2026-004 nicht zugestellt")).toEqual({
      href: "/rechnungen/r1#mail-heading",
      detail: "Nicht erreicht: a@kunde.example, b@kunde.example, Zustellbericht vom 28.12.2026",
    });
    expect(aufgabe(html, "Angebot AN-2026-002 nicht zugestellt")!.href).toBe("/angebote/a1#mail-heading");
    expect(aufgabe(html, "Auftragsbestätigung AB-2026-003 nicht zugestellt")!.href).toBe("/auftragsbestaetigungen/b1#mail-heading");
    expect(aufgabe(html, "Auftragsbestätigung AN-2026-004 nicht zugestellt")!.href).toBe("/angebote/a2#mail-heading");
  });
});

describe("Übersicht: offene Belege (#3401)", () => {
  it("N > 0: „N Belege zu prüfen“ steht als neutrale Aufgabe und führt zur Liste unter „Zu prüfen“", () => {
    data.belegeOffen = 3;
    const html = render();
    expect(aufgabe(html, "3 Belege zu prüfen")).toEqual({ href: "/belege?status=pruefen", detail: "Noch nicht gebucht" });
    expect(html).toContain(
      '<span class="todo-dot" style="background:var(--text-subtle);"></span><span class="todo-body"><span class="todo-title">3 Belege zu prüfen</span>',
    );
    expect(html).toMatch(/3 Belege zu prüfen<\/span>(?:(?!<\/a>).)*?<span class="todo-action">Öffnen<\/span>/);
  });

  it("ein einzelner Beleg heißt „1 Beleg zu prüfen“", () => {
    data.belegeOffen = 1;
    const html = render();
    expect(aufgabe(html, "1 Beleg zu prüfen")).toEqual({ href: "/belege?status=pruefen", detail: "Noch nicht gebucht" });
  });

  it("ohne offene Belege fehlt die Aufgabe", () => {
    data.belegeOffen = 0;
    expect(render()).not.toContain("Belege zu prüfen");
  });
});

describe("Übersicht: überfällige Fristen wie auf der Seite Fristen (#2103)", () => {
  const euer = { id: "erklaerung-euer-2025", titel: "Anlage EÜR 2025", datum: inTagen(-121), link: "/jahreserklaerung/2025" };
  const september = { id: "ustva-2026-09", titel: "Umsatzsteuer-Voranmeldung September 2026", datum: inTagen(-48), link: "/umsatzsteuer/2026-09" };
  const dezember = { id: "ustva-2025-12", titel: "Umsatzsteuer-Voranmeldung Dezember 2025", datum: inTagen(-321), link: "/umsatzsteuer/2025-12" };

  it("eine einzige überfällige Frist steht mit „Überfällig seit …“ vorn und führt direkt zu ihrer Seite (Thomas)", () => {
    data.fristenUeberfaellig = [euer];
    data.invoices.drafts = 1;
    const html = render();
    expect(titel(html)[0]).toBe("Anlage EÜR 2025");
    expect(aufgabe(html, "Anlage EÜR 2025")).toEqual({
      href: "/jahreserklaerung/2025",
      detail: `Überfällig seit 121 Tagen (${formatLongDate(inTagen(-121))})`,
    });
    expect(html).toMatch(/Anlage EÜR 2025<\/span>(?:(?!<\/a>).)*?<span class="todo-action">Öffnen<\/span>/);
  });

  it("mehrere sind ein Eintrag mit Zahl und der ältesten Frist, vor der Voranmeldung des Zeitraums", () => {
    data.fristenUeberfaellig = [dezember, euer, september];
    data.dueDate = inTagen(5);
    const html = render();
    expect(titel(html).slice(0, 2)).toEqual(["3 Fristen überfällig", "Voranmeldung Oktober 2026 senden"]);
    expect(aufgabe(html, "3 Fristen überfällig")).toEqual({
      href: "/fristen",
      detail: `Die älteste seit ${formatLongDate(inTagen(-321))}: Umsatzsteuer-Voranmeldung Dezember 2025`,
    });
    expect(html).not.toContain(">Anlage EÜR 2025<");
  });

  it("ist auch die Voranmeldung des Zeitraums überfällig, heißen die übrigen „weitere“", () => {
    data.fristenUeberfaellig = [dezember, september];
    data.dueDate = inTagen(-19);
    expect(titel(render()).slice(0, 2)).toEqual(["2 weitere Fristen überfällig", "Voranmeldung Oktober 2026 senden"]);
  });

  it("ohne überfällige Frist kein Eintrag", () => {
    expect(render()).not.toMatch(/Fristen überfällig|href="\/fristen"/);
  });
});

describe("Übersicht: Freigaben zum Kontoabruf, die bald ablaufen (#4221)", () => {
  const freigabe = (bank: string, tage: number) => ({
    id: `zugang-${bank}`,
    titel: `Freigabe für ${bank} erneuern`,
    datum: inTagen(tage),
    link: "/einstellungen?bereich=bank",
  });

  it("eine führt mit dem Tag des Ablaufs zur Verbindung und heißt nicht überfällig", () => {
    data.fristenUeberfaellig = [freigabe("Testbank", 7)];
    const html = render();
    expect(aufgabe(html, "Freigabe für Testbank erneuern")).toEqual({
      href: "/einstellungen?bereich=bank",
      detail: `Läuft in 7 Tagen (${formatDate(inTagen(7))}) ab`,
    });
    expect(html).not.toMatch(/überfällig/i);
  });

  it("zählt nicht zu den überfälligen Fristen, erst nach dem Ablauf", () => {
    data.fristenUeberfaellig = [
      { id: "euer-2025", titel: "Anlage EÜR 2025", datum: inTagen(-121), link: "/jahreserklaerung/2025" },
      freigabe("Testbank", 0),
      freigabe("Beispielbank", 9),
    ];
    const html = render();
    expect(titel(html)).toEqual(expect.arrayContaining(["Anlage EÜR 2025", "2 Freigaben bald zu erneuern"]));
    expect(aufgabe(html, "2 Freigaben bald zu erneuern")).toEqual({
      href: "/fristen",
      detail: `Zuerst heute (${formatDate(inTagen(0))}): Freigabe für Testbank erneuern`,
    });
    data.fristenUeberfaellig = [freigabe("Testbank", -1)];
    expect(aufgabe(render(), "Freigabe für Testbank erneuern")?.detail).toBe(`Überfällig seit 1 Tag (${formatLongDate(inTagen(-1))})`);
  });
});

describe("Übersicht: Verträge bald zu kündigen (#4050)", () => {
  const software = {
    titel: "Letzter Kündigungstag für Buchhaltungssoftware",
    datum: inTagen(9),
    detail: "Cloudwerk GmbH, Vertragsende 30.04.2027, sonst Verlängerung um 12 Monate",
    link: "/dauerbelege/software",
  };

  it("einer führt mit Tag, Vertragsende und Verlängerung zu seiner Vorlage, nach der überfälligen Steuerfrist", () => {
    data.vertragsfristen = [software];
    data.fristenUeberfaellig = [{ id: "euer-2025", titel: "Anlage EÜR 2025", datum: inTagen(-121), link: "/jahreserklaerung/2025" }];
    const html = render();
    expect(titel(html).slice(0, 2)).toEqual(["Anlage EÜR 2025", software.titel]);
    expect(aufgabe(html, software.titel)).toEqual({ href: software.link, detail: `in 9 Tagen (${formatDate(inTagen(9))}) · ${software.detail}` });
  });

  it("mehrere sind ein Eintrag mit dem frühesten Tag und führen zu den Fristen", () => {
    data.vertragsfristen = [{ ...software, datum: inTagen(0) }, software];
    const html = render();
    expect(aufgabe(html, "2 Verträge bald zu kündigen")).toEqual({
      href: "/fristen",
      detail: `Zuerst heute (${formatDate(inTagen(0))}): ${software.titel}`,
    });
    expect(titel(html)).not.toContain(software.titel);
  });

  it.each([
    [8, "info"],
    [7, "warn"],
  ])("%i Tage vorher in der Farbe von %s", (tage, ton) => {
    data.vertragsfristen = [{ ...software, datum: inTagen(tage) }];
    expect(render()).toMatch(new RegExp(`class="todo-dot" style="background:var\\(--${ton}[^"]*"></span>(?:(?!</a>).)*?${software.titel}`));
  });

  it("ohne Kündigungstag kein Eintrag", () => {
    expect(render()).not.toMatch(/Kündigungstag|zu kündigen/);
  });
});

describe("Übersicht: überfällige Voranmeldung", () => {
  // Nach der Frist sagt die Übersicht „überfällig“ wie die Seite der Voranmeldung, nicht nur über die Farbe des Punkts (WCAG 1.4.1)
  it("die Aufgabe nennt die Tage seit der Frist", () => {
    data.dueDate = inTagen(-18);
    expect(aufgabe(render(), "Voranmeldung Oktober 2026 senden")?.detail).toBe(`Überfällig seit 18 Tagen (${formatLongDate(inTagen(-18))})`);
  });

  it("die Karte zur Zahllast sagt „überfällig“ in der Farbe der Warnung", () => {
    data.dueDate = inTagen(-1);
    data.invoices.openCount = 1;
    expect(render()).toContain(`<div class="small" style="color:var(--warning-text);">Voranmeldung überfällig seit ${formatDayMonth(inTagen(-1))}</div>`);
  });

  // Eine Berichtigung (§ 153 AO) ist ein neuer Entwurf im schon abgegebenen Zeitraum (vat.ts: berichtigt, correctsId);
  // die Frist des Zeitraums ist eingehalten, die Fristen zählen ihn als abgegeben (abgegebeneZeitraeume)
  it("eine offene Berichtigung nach der Frist steht nicht als überfällig da", () => {
    data.dueDate = inTagen(-18);
    data.invoices.openCount = 1;
    data.current = { status: "draft", kz83: 0, berichtigt: true } as unknown as typeof data.current;
    const html = render();
    expect(aufgabe(html, "Voranmeldung Oktober 2026 senden")?.detail).not.toMatch(/Überfällig/);
    expect(html).not.toMatch(/Voranmeldung überfällig/);
    expect(html).not.toContain("color:var(--warning-text);");
  });

  it("am Tag der Frist und davor bleibt es bei „fällig“", () => {
    data.dueDate = germanDay();
    data.invoices.openCount = 1;
    const html = render();
    expect(aufgabe(html, "Voranmeldung Oktober 2026 senden")?.detail).toBe(`Fällig ${formatLongDate(germanDay())}`);
    expect(html).toContain(`<div class="small" style="color:var(--text-subtle);">Voranmeldung fällig ${formatDate(germanDay())}</div>`);
  });
});

describe("Übersicht: Voranmeldung vor dem ersten Buchungsmonat", () => {
  // Wie die Fristen (finanzamt/fristen.ts): Was vor dem Start in Haben endete, ist nicht in Haben zu melden, sondern lag davor
  const quartal3 = { year: 2026, month: 43 };

  it("ein Zeitraum, der vor dem ersten Buchungsmonat endete, steht nicht als fällig oder überfällig da", () => {
    data.period = quartal3;
    data.dueDate = frist;
    data.voranmeldungenAb = "2026-11";
    expect(titel(render())).toEqual([]);
    expect(render()).not.toContain("Fällig");
  });

  it("ab dem Monat, in dem der Zeitraum endet, bleibt die Aufgabe wie bisher", () => {
    data.period = quartal3;
    data.dueDate = frist;
    data.voranmeldungenAb = "2026-09";
    expect(aufgabe(render(), "Voranmeldung 3. Quartal 2026 senden")).toEqual({
      href: "/umsatzsteuer/$zeitraum",
      detail: `Fällig ${formatLongDate(frist)}`,
    });
    data.voranmeldungenAb = "2026-07";
    expect(titel(render())).toEqual(["Voranmeldung 3. Quartal 2026 senden"]);
  });

  it("eine unbezahlte Voranmeldung eines früheren Zeitraums bleibt davon unberührt", () => {
    data.period = quartal3;
    data.voranmeldungenAb = "2026-11";
    data.vatOpen = [{ vatReturnId: "v2", year: 2026, month: 42, offen: 1900, faellig: inTagen(-5), berichtigt: false }];
    expect(titel(render())).toEqual(["Umsatzsteuer 2. Quartal 2026 nicht bezahlt"]);
  });

  it.each([
    ["Monatszeitraum, Start im Monat danach", { year: 2026, month: 10 }, "2026-11", false],
    ["Monatszeitraum, Start im Monat selbst", { year: 2026, month: 10 }, "2026-10", true],
    ["4. Quartal 2025, Start im Januar 2026", { year: 2025, month: 44 }, "2026-01", false],
    ["4. Quartal 2025, Start im Dezember 2025", { year: 2025, month: 44 }, "2025-12", true],
  ])("%s: Aufgabe da = %s", (_name, period, start, da) => {
    data.period = period;
    data.voranmeldungenAb = start;
    expect(titel(render()).some((t) => t?.startsWith("Voranmeldung "))).toBe(da);
  });
});

describe("Übersicht: Kennzahl „USt-Zahllast“ vor dem ersten Buchungsmonat", () => {
  // Die Kennzahlenreihe erscheint erst, wenn es Zahlen gibt (ohneKennzahlen)
  const mitZahlen = (start: string) => {
    data.period = { year: 2026, month: 43 };
    data.dueDate = frist;
    data.voranmeldungenAb = start;
    data.invoices.openCount = 1;
  };

  it("ein Zeitraum vor dem ersten Buchungsmonat zeigt keine fällige Voranmeldung", () => {
    mitZahlen("2026-11");
    const html = render();
    expect(html).toContain("Offene Forderungen");
    expect(html).not.toMatch(/Voranmeldung (über)?fällig/);
    expect(html).not.toContain("USt-Zahllast");
  });

  it("eine Zahllast aus Kz 39 (Sondervorauszahlung) vor dem Start macht den Zeitraum nicht fällig", () => {
    mitZahlen("2026-11");
    data.computedKz83 = -100000;
    expect(render()).not.toMatch(/Voranmeldung (über)?fällig/);
  });

  it("eine Zahllast vor dem Start meldet kein zu knappes Steuerkonto", () => {
    mitZahlen("2026-11");
    data.computedKz83 = 50000;
    data.invoices.bank = [konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 0 })];
    expect(titel(render())).toEqual([]);
  });

  it("die Steuerkonto-Karte schreibt vor dem Start nicht „bezahlt“, sondern „keine Zahllast offen“", () => {
    mitZahlen("2026-11");
    data.computedKz83 = 50000;
    data.invoices.bank = [konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 0 })];
    const html = render();
    expect(html).toContain("keine Zahllast offen");
    expect(html).not.toContain("bezahlt");
  });

  it("ab dem Startmonat nennt die Steuerkonto-Karte, was fehlt", () => {
    mitZahlen("2026-09");
    data.computedKz83 = 50000;
    data.invoices.bank = [konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 0 })];
    expect(render()).toContain("es fehlen 500,00");
  });

  it("die Steuerkonto-Aufgabe nennt vor dem Start weder den Zeitraum noch dessen Frist, sondern die offenen Voranmeldungen", () => {
    mitZahlen("2026-11");
    data.period = { year: 2026, month: 10 };
    data.vatOpen = [{ vatReturnId: "v9", year: 2026, month: 9, offen: 1900, faellig: inTagen(-5), berichtigt: false }];
    data.invoices.bank = [konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 0 })];
    expect(aufgabe(render(), "Steuerkonto Rücklage deckt die Zahllast nicht")?.detail).toBe("Es fehlen 19,00\u00a0€ für offene Voranmeldungen");
  });

  it("bei einer Berichtigung im Entwurf fehlt nur, was zur abgegebenen Voranmeldung dazukommt (#1629)", () => {
    mitZahlen("2026-09");
    data.current = { status: "draft", kz83: 0, berichtigt: true } as unknown as typeof data.current;
    Object.assign(data, { computedKz83: 20_900, vatAngemeldet: 19_000 });
    data.invoices.bank = [konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 0 })];
    expect(aufgabe(render(), "Steuerkonto Rücklage deckt die Zahllast nicht")?.detail).toMatch(/^Es fehlen 19,00\u00a0€/);
  });

  it("allein eine Zahllast vor dem Start hält die Kennzahlenreihe nicht", () => {
    data.period = { year: 2026, month: 43 };
    data.voranmeldungenAb = "2026-11";
    data.computedKz83 = 7600;
    expect(render()).not.toContain("grid-4");
    data.voranmeldungenAb = "2026-09";
    expect(render()).toContain("USt-Zahllast");
  });

  it("ab dem Startmonat bleibt die Karte wie bisher", () => {
    mitZahlen("2026-09");
    expect(render()).toContain(`Voranmeldung fällig ${formatDate(frist)}`);
  });

  it("mit gespeichertem Entwurf bleibt alles wie bisher: Aufgabe und Karte", () => {
    mitZahlen("2026-11");
    data.current = { status: "draft", kz83: 0 } as unknown as typeof data.current;
    const html = render();
    expect(titel(html)).toContain("Voranmeldung 3. Quartal 2026 senden");
    expect(html).toContain(`Voranmeldung fällig ${formatDate(frist)}`);
  });
});

describe("Übersicht: Aufgaben zur Bank", () => {
  it("Steuerkonto, Zahlungsdienstleister und offene Umsätze nennen Konto, Zahl und Betrag", () => {
    data.computedKz83 = 100000;
    data.invoices.bank = [
      konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 20000 }),
      konto({ id: "p1", name: "PayPal", purpose: "zahlungsdienst", openCount: 3, staleOpenCount: 2 }),
    ];
    const html = render();
    expect(aufgabe(html, "Steuerkonto Rücklage deckt die Zahllast nicht")).toEqual({
      href: "/bank",
      detail: `Es fehlen 800,00\u00a0€ für Oktober 2026, fällig ${formatLongDate(data.dueDate)}`,
    });
    expect(aufgabe(html, "PayPal: 2 Umsätze seit über zwei Wochen offen")).toEqual({
      href: "/bank",
      detail: "Zahlungen, Gebühren oder Auszahlungen beim Zahlungsdienstleister noch nicht zugeordnet",
    });
    expect(aufgabe(html, "3 Bankumsätze ohne Zuordnung")).toEqual({ href: "/bank", detail: "PayPal" });
  });

  it("der veraltete Zahlungsdienstleister führt zu seinem Konto, die offenen Umsätze zu allen (#3755)", () => {
    data.invoices.bank = [konto({ id: "p1", name: "PayPal", purpose: "zahlungsdienstleister", openCount: 3, staleOpenCount: 2 })];
    bankSuchen.length = 0;
    render();
    expect(bankSuchen).toEqual([{ konto: "p1" }, { konto: "alle" }]);
  });

  it("ein offener Umsatz in der Einzahl; ein gedecktes Steuerkonto meldet nichts", () => {
    data.computedKz83 = 100000;
    data.invoices.bank = [konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 100000, openCount: 1 })];
    const html = render();
    expect(aufgabe(html, "1 Bankumsatz ohne Zuordnung")).toEqual({ href: "/bank", detail: "Rücklage" });
    expect(html).not.toContain("deckt die Zahllast nicht");
  });

  it("beim Kleinunternehmer meldet das Steuerkonto keine fehlende Zahllast", () => {
    data.kleinunternehmer = true;
    data.computedKz83 = 100000;
    data.invoices.bank = [konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 0 })];
    expect(render()).not.toContain("deckt die Zahllast nicht");
  });

  it("schuldet der Kleinunternehmer die Steuer selbst, meldet das Steuerkonto, was fehlt", () => {
    Object.assign(data, { kleinunternehmer: true, schuldetSelbst: true, computedKz83: 19_000 });
    data.invoices.bank = [konto({ id: "s1", name: "Rücklage", purpose: "steuer", balance: 0 })];
    expect(render()).toContain("Steuerkonto Rücklage deckt die Zahllast nicht");
  });
});

describe("Übersicht: Aufgaben zu den Einstellungen", () => {
  it("Firmendaten, Zertifikat und Backup führen in ihren Bereich", () => {
    data.companyIssues = ["In den Firmendaten fehlt Anschrift.", "Steuernummer in den Firmendaten: Sie hat zu wenige Ziffern."];
    data.certificate = null;
    data.backup = {
      failed: [{ kind: "backup", run: { at: "2026-11-20T03:00:00Z", message: "Repository nicht erreichbar" } }],
      overdue: false,
      state: "fehler",
      lastBackup: null,
    };
    const html = render();
    expect(aufgabe(html, "Firmendaten vervollständigen")).toEqual({
      href: "/einstellungen?bereich=firma",
      detail: "In den Firmendaten fehlt Anschrift. Steuernummer in den Firmendaten: Sie hat zu wenige Ziffern.",
    });
    expect(aufgabe(html, "ELSTER-Zertifikat hinterlegen")).toEqual({
      href: "/einstellungen?bereich=elster",
      detail: "Die .pfx-Datei aus Mein ELSTER wird zum Senden gebraucht",
    });
    expect(aufgabe(html, "Backup fehlgeschlagen")).toEqual({
      href: "/einstellungen?bereich=betrieb",
      detail: `${formatDateTime("2026-11-20T03:00:00Z")} · Repository nicht erreichbar`,
    });
  });

  it.each([
    [10, "ELSTER-Zertifikat läuft bald ab"],
    [-1, "ELSTER-Zertifikat abgelaufen"],
  ])("Zertifikat gültig bis in %i Tagen: %s", (tage, title) => {
    data.certificate = { filename: "elster.pfx", validUntil: inTagen(tage) };
    expect(aufgabe(render(), title)).toEqual({ href: "/einstellungen?bereich=elster", detail: `Gültig bis ${formatDate(inTagen(tage))}` });
  });

  it("Zertifikat mit mehr als 30 Tagen oder ohne Ablaufdatum meldet nichts", () => {
    data.certificate = { filename: "elster.pfx", validUntil: inTagen(31) };
    expect(render()).not.toContain("ELSTER-Zertifikat läuft");
    data.certificate = { filename: "elster.pfx", validUntil: null };
    expect(titel(render())).toEqual(["Voranmeldung Oktober 2026 senden"]);
  });

  it("Kleinunternehmer: kein Hinweis auf Firmendaten und Zertifikat", () => {
    data.kleinunternehmer = true;
    data.companyIssues = ["In den Firmendaten fehlt Steuernummer."];
    data.certificate = null;
    expect(titel(render())).toEqual([]);
  });

  it("Kleinunternehmer mit selbst geschuldeter Steuer: Firmendaten und Zertifikat fehlen zum Senden", () => {
    Object.assign(data, { kleinunternehmer: true, schuldetSelbst: true, certificate: null });
    data.companyIssues = ["In den Firmendaten fehlt Steuernummer."];
    expect(titel(render())).toEqual(["Firmendaten vervollständigen", "Voranmeldung Oktober 2026 senden", "ELSTER-Zertifikat hinterlegen"]);
  });

  it("Kleinunternehmer mit selbst geschuldeter Steuer: nach dem Termin ist die Voranmeldung überfällig", () => {
    Object.assign(data, { kleinunternehmer: true, schuldetSelbst: true, dueDate: inTagen(-3) });
    expect(aufgabe(render(), "Voranmeldung Oktober 2026 senden")?.detail).toBe(
      `Überfällig seit 3 Tagen (${formatLongDate(inTagen(-3))}), nötig wegen selbst geschuldeter Umsatzsteuer`,
    );
  });

  it("Kleinunternehmer mit überfälliger Voranmeldung nur für einen früheren Zeitraum: mit Grund, Firmendaten und Zertifikat", () => {
    const frist = { id: "ustva-2026-Q2", titel: "Umsatzsteuer-Voranmeldung 2. Quartal 2026", datum: inTagen(-90), link: "/umsatzsteuer/2026-Q2" };
    Object.assign(data, { kleinunternehmer: true, certificate: null, fristenUeberfaellig: [{ ...frist, grund: "nötig, weil …" }] });
    data.companyIssues = ["In den Firmendaten fehlt Steuernummer."];
    const html = render();
    expect(aufgabe(html, frist.titel)?.detail).toBe(`Überfällig seit 90 Tagen (${formatLongDate(inTagen(-90))}), nötig wegen selbst geschuldeter Umsatzsteuer`);
    expect(titel(html)).toEqual(expect.arrayContaining(["Firmendaten vervollständigen", "ELSTER-Zertifikat hinterlegen"]));
  });

  it("Backup überfällig nennt das letzte erfolgreiche, sonst dass es keins gibt", () => {
    data.backup = { failed: [], overdue: true, state: "veraltet", lastBackup: { at: "2026-11-01T03:00:00Z" } };
    expect(aufgabe(render(), "Backup überfällig")).toEqual({
      href: "/einstellungen?bereich=betrieb",
      detail: `Letztes erfolgreiches Backup ${formatDateTime("2026-11-01T03:00:00Z")}`,
    });
    data.backup = { failed: [{ kind: "check", run: { at: "2026-11-21T03:00:00Z", message: "" } }], overdue: true, state: "fehler", lastBackup: null };
    const html = render();
    expect(aufgabe(html, "Test-Restore fehlgeschlagen")?.detail).toBe(formatDateTime("2026-11-21T03:00:00Z"));
    expect(aufgabe(html, "Backup überfällig")?.detail).toBe("Noch kein erfolgreiches Backup");
    expect(html).not.toContain("Backup einrichten");
  });

  it("ohne Backup: „Backup einrichten“", () => {
    data.backup = { failed: [], overdue: false, state: "keins", lastBackup: null };
    expect(aufgabe(render(), "Backup einrichten")).toEqual({ href: "/einstellungen?bereich=betrieb", detail: "Noch kein Backup eingetragen" });
  });
});
