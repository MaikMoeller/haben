import { inCents } from "@haben/core";
import { z } from "zod";
import { openPositions, type OpenPosition } from "../auswertungen/index.ts";
import { ladeStand } from "../mcp/index.ts";
import { ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import type { ApiRoute } from "./routes.ts";
import { CENTS, isoDate, pageQuery, responseSchemas } from "./schemas.ts";

/*
 * Stand auf einen Blick und offene Posten über die REST-API (#297): dieselben Zahlen wie die MCP-Werkzeuge uebersicht
 * und offene_posten (mcp/stand.ts, auswertungen), als festes JSON mit Beträgen in Cent. Eine Praxis- oder
 * Auftragssoftware zeigt damit in ihrer eigenen Oberfläche, was in Haben offen ist. Nur lesen; einzelne Bankumsätze
 * liefert der Endpunkt nicht.
 */

const cents = inCents(z.number().int()).describe(CENTS);
const monthRevenue = z.object({ month: z.string().describe("Monat, JJJJ-MM"), amount: cents });

export const overviewSchema = z
  .object({
    today: isoDate.describe("Heutiges Datum in Deutschland; darauf beziehen sich Fälligkeiten und Monate"),
    company: z.string().describe("Name der Firma in Haben"),
    companyIssues: z.array(z.string()).describe("Sätze zu fehlenden Firmendaten; leer, wenn alles da ist"),
    vatPeriod: z.string().describe("Zeitraum der aktuellen Umsatzsteuer-Voranmeldung, etwa 2026-11 oder 2026-Q4"),
    vatReturn: z
      .object({
        label: z.string().describe("Zeitraum in Worten, etwa November 2026"),
        dueDate: isoDate.describe("Fälligkeit beim Finanzamt"),
        status: z.enum(["sent", "draft", "missing"]).describe("sent: gesendet; draft: Entwurf; missing: noch nicht angelegt"),
        payable: cents.describe("Zahllast in Cent, negativ bei Erstattung"),
        url: z.url().describe("Seite der Voranmeldung in Haben"),
      })
      .nullable()
      .describe("null bei Kleinunternehmern: keine Voranmeldung"),
    invoices: z.object({
      openSum: cents.describe("Summe aller offenen Beträge festgeschriebener Rechnungen in Cent"),
      openCount: z.number().int().describe("Rechnungen mit offenem Betrag"),
      overdueCount: z.number().int().describe("Davon überfällig"),
      drafts: z.number().int().describe("Entwürfe"),
      netRevenueMonth: monthRevenue.describe("Umsatz netto im laufenden Monat (Erlöskonten nach Buchungsdatum)"),
      netRevenuePreviousMonth: monthRevenue.describe("Umsatz netto im Vormonat"),
    }),
    documentsToReview: z.number().int().describe("Belege mit dem Stand „Zu prüfen“"),
    unmatchedBankTransactions: z
      .array(z.object({ account: z.string(), count: z.number().int() }))
      .describe("Bankumsätze ohne Zuordnung je Konto, nur die Anzahl"),
    pendingDepreciation: z
      .array(
        z.object({
          year: z.number().int(),
          assets: z.number().int().describe("Anlagen mit noch nicht gebuchter AfA"),
          vehicles: z.number().int().describe("Gemietete oder geleaste Fahrzeuge mit noch nicht gebuchter Privatnutzung"),
        }),
      )
      .describe("Jahre mit noch nicht gebuchter AfA oder Privatnutzung"),
    appealDeadlines: z
      .array(z.object({ notice: z.string().describe("Bescheid"), period: z.string().describe("Veranlagungszeitraum"), deadline: isoDate }))
      .describe("Laufende Einspruchsfristen aus Bescheiden"),
    elsterCertificateValidUntil: isoDate.nullable().describe("Ablauf des ELSTER-Zertifikats; null ohne Zertifikat"),
    nextDeadlines: z
      .array(z.object({ date: isoDate, title: z.string(), url: z.url() }))
      .describe("Die nächsten fünf offenen Fristen ohne Kündigungstage von Verträgen"),
  })
  .register(responseSchemas, { id: "Overview" });

const openItemSchema = z.object({
  id: z.string().describe("Kennung des Postens in Haben: bei einer Forderung die ID der Rechnung, bei einer Verbindlichkeit die ID des Belegs"),
  number: z.string().describe("Rechnungs- oder Belegnummer"),
  party: z.string().describe("Kunde oder Lieferant"),
  date: isoDate,
  dueDate: isoDate,
  gross: cents.describe("Bruttobetrag in Cent"),
  open: cents.describe("Davon noch offen, in Cent; negativ bei einer Erstattung, etwa aus dem Storno einer bezahlten Rechnung"),
  daysOverdue: z.number().int().describe("Tage über Fälligkeit; 0, solange der Posten nicht überfällig ist"),
  installment: z
    .object({ number: z.number().int().describe("Die wievielte Rate"), count: z.number().int().describe("Anzahl der Raten") })
    .nullable()
    .describe("Bei einer Ratenzahlung steht je offene Rate ein Posten mit gleicher id, gross und open sind dann die Beträge der Rate; null = keine Rate"),
});

const openSideSchema = z.object({
  sum: cents.describe("Summe aller offenen Beträge in Cent, unabhängig von limit und offset"),
  overdueSum: cents.describe("Davon überfällig, in Cent"),
  total: z.number().int().describe("Anzahl aller Posten, unabhängig von limit und offset"),
  data: z.array(openItemSchema).describe("Eine Seite Posten, nach Fälligkeit"),
});

export const openItemsQuerySchema = z.object({ ...pageQuery }).strict();

export const openItemsSchema = z
  .object({
    receivables: openSideSchema.describe(
      "Forderungen: festgeschriebene Rechnungen, die noch nicht bezahlt sind, und bei Bilanzierern mit Anzahlungen die noch nicht abgerechneten Leistungen",
    ),
    payables: openSideSchema.describe("Verbindlichkeiten: gebuchte Belege, die per Bank zu zahlen sind"),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .register(responseSchemas, { id: "OpenItems" });

async function overviewHandler(request: ApiRequest): Promise<ApiResult> {
  const s = await ladeStand(request.today);
  const url = (pfad: string) => `${request.baseUrl}${pfad}`;
  const status = { gesendet: "sent", entwurf: "draft", "nicht angelegt": "missing" } as const;
  return ok({
    today: s.heute,
    company: s.firma,
    companyIssues: s.firmendatenUnvollstaendig,
    vatPeriod: s.zeitraum,
    vatReturn: s.voranmeldung
      ? {
          label: s.voranmeldung.bezeichnung,
          dueDate: s.voranmeldung.faellig,
          status: status[s.voranmeldung.status],
          payable: s.voranmeldung.zahllast,
          url: url(s.voranmeldung.pfad),
        }
      : null,
    invoices: {
      openSum: s.rechnungen.offenSumme,
      openCount: s.rechnungen.offenAnzahl,
      overdueCount: s.rechnungen.ueberfaelligAnzahl,
      drafts: s.rechnungen.entwuerfe,
      netRevenueMonth: { month: s.rechnungen.umsatzNettoMonat.monat, amount: s.rechnungen.umsatzNettoMonat.betrag },
      netRevenuePreviousMonth: { month: s.rechnungen.umsatzNettoVormonat.monat, amount: s.rechnungen.umsatzNettoVormonat.betrag },
    },
    documentsToReview: s.belegeZuPruefen,
    unmatchedBankTransactions: s.bankumsaetzeOhneZuordnung.map((k) => ({ account: k.konto, count: k.anzahl })),
    pendingDepreciation: s.afaNochNichtGebucht.map((a) => ({ year: a.jahr, assets: a.anlagen, vehicles: a.fahrzeuge })),
    appealDeadlines: s.einspruchsfristen.map((e) => ({ notice: e.bescheid, period: e.zeitraum, deadline: e.fristende })),
    elsterCertificateValidUntil: s.elsterZertifikatGueltigBis,
    nextDeadlines: s.naechsteFristen.map((f) => ({ date: f.datum, title: f.titel, url: url(f.pfad) })),
  } satisfies z.input<typeof overviewSchema>);
}

/** Wie openPositions sortiert; zuletzt die ID, damit Seiten auch bei Gleichstand fest bleiben */
const byDue = (a: OpenPosition, b: OpenPosition) =>
  a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id) || (a.rate?.nr ?? 0) - (b.rate?.nr ?? 0);

async function openItemsHandler(request: ApiRequest): Promise<ApiResult> {
  const query = validate(openItemsQuerySchema, request.query);
  if ("failure" in query) return query.failure;
  const { limit, offset } = query.data;
  const open = await openPositions(request.today);
  const side = (items: OpenPosition[], sum: number, overdueSum: number) => ({
    sum,
    overdueSum,
    total: items.length,
    data: items.slice(offset, offset + limit).map((i) => ({
      id: i.id,
      number: i.number,
      party: i.party,
      date: i.date,
      dueDate: i.dueDate,
      gross: i.gross,
      open: i.open,
      daysOverdue: Math.max(0, i.daysOverdue),
      installment: i.rate ? { number: i.rate.nr, count: i.rate.von } : null,
    })),
  });
  return ok({
    // Wie die Liste in den Auswertungen: mit den noch nicht abgerechneten Leistungen, die in den Summen schon stecken
    receivables: side([...open.receivables, ...open.unbilledReceivables].sort(byDue), open.receivablesTotal, open.receivablesOverdue),
    payables: side(open.payables, open.payablesTotal, open.payablesOverdue),
    limit,
    offset,
  } satisfies z.input<typeof openItemsSchema>);
}

export const OVERVIEW_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/uebersicht",
    scope: "uebersicht:lesen",
    tag: "Übersicht",
    summary: "Stand auf einen Blick",
    description:
      "Offene und überfällige Rechnungen, Umsatz netto im Monat und im Vormonat, Belege zu prüfen, Bankumsätze ohne Zuordnung als Anzahl je Konto, " +
      "aktuelle Umsatzsteuer-Voranmeldung, ausstehende AfA, Einspruchsfristen, ELSTER-Zertifikat und die nächsten offenen Fristen. " +
      "Dieselben Zahlen wie die Übersicht in Haben; Beträge in Cent.",
    responses: { 200: { schema: "Overview", description: "Der Stand von heute" } },
    handler: overviewHandler,
  },
  {
    method: "GET",
    path: "/offene-posten",
    scope: "uebersicht:lesen",
    tag: "Übersicht",
    summary: "Offene Posten auflisten",
    description:
      "Offene Forderungen und Verbindlichkeiten nach Fälligkeit, mit Summen und Tagen über Fälligkeit. limit und offset gelten für beide Listen; " +
      "die Summen zählen immer alle Posten. Anzahlungsanforderungen, Erstattungen von Anzahlungen und offene Posten beim Finanzamt stehen nicht darin. " +
      "Den Zahlungsstand einer einzelnen Rechnung liest GET /rechnungen/{id}.",
    query: openItemsQuerySchema,
    responses: { 200: { schema: "OpenItems", description: "Eine Seite je Liste, mit den Summen" } },
    handler: openItemsHandler,
  },
];
