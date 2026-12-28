import { DUNNING_LEVELS, inBasisPoints, inCents, type DunningLevel } from "@haben/core";
import { z } from "zod";
import { dunExternalInvoice, dunningsFor, dunningStatus, getInvoice, loadDunningPdf, type Dunning } from "../rechnungen/index.ts";
import { eingangZurRechnungOffen } from "../bank/index.ts";
import { fail, fileResult, notFound, ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import { INVOICE_NOT_FOUND } from "./invoices.ts";
import { versandSchema } from "./invoice-finalize.ts";
import type { ApiRoute } from "./routes.ts";
import { isoDate, requestSchemas, responseSchemas, timestamp } from "./schemas.ts";

/*
 * Mahnungen über die REST-API (#3562): den Mahnstand einer Rechnung lesen und, mit dem Recht rechnungen:mahnen, eine
 * überfällige Rechnung der Quelle des Tokens mahnen und die Mahnung auf Wunsch per E-Mail versenden. Stufe, Frist,
 * Gebühr und Texte wie im Formular unter Mahnwesen (rechnungen/external-dunning.ts).
 */

const LEVEL = z.union([z.literal(1), z.literal(2), z.literal(3)]);

const dunningRequestSchema = z
  .object({
    level: LEVEL.describe("Stufe: 1 Zahlungserinnerung, 2 Mahnung, 3 letzte Mahnung; eine frühere als die nächste geht nicht"),
    senden: z.boolean().default(false).describe("Danach mit der Vorlage der Stufe an die E-Mail-Adresse des Kunden senden, mit dem PDF im Anhang"),
    flatFee: z.boolean().default(false).describe("Verzugspauschale 40 € nach § 288 Abs. 5 BGB, nur gegenüber Geschäftskunden"),
    interest: z
      .enum(["geschaeftskunde", "verbraucher"])
      .nullable()
      .default(null)
      .describe("Verzugszinsen: Basiszinssatz aus den Einstellungen plus 9 (Geschäftskunde) oder 5 Prozentpunkte (Verbraucher); null = keine"),
  })
  .strict()
  .register(requestSchemas, { id: "DunningCreate" });

const dunningShape = {
  id: z.uuid(),
  invoiceId: z.uuid(),
  level: LEVEL,
  levelLabel: z.string().describe("Stufe in Worten, wie in Haben"),
  date: isoDate,
  dueDate: isoDate.describe("Neue Zahlungsfrist"),
  open: inCents(z.number().int()).describe("Gemahnter offener Betrag in Cent"),
  fee: inCents(z.number().int()).describe("Mahngebühr in Cent"),
  flatFee: inCents(z.number().int()).describe("Verzugspauschale in Cent"),
  interest: inCents(z.number().int()).describe("Verzugszinsen in Cent"),
  interestRate: inBasisPoints(z.number().int()).describe("Zinssatz in Basispunkten"),
  total: inCents(z.number().int()).describe("Gesamtbetrag der Mahnung in Cent"),
  pdfUrl: z.url().describe("PDF der Mahnung, mit dem Recht rechnungen:lesen"),
  createdAt: timestamp,
};

const dunningSchema = z.object(dunningShape).register(responseSchemas, { id: "Dunning" });

const createdSchema = z
  .object({
    ...dunningShape,
    gemahnt: z.boolean().describe("true: mit diesem Aufruf erstellt; false: diese Stufe gab es schon, die vorhandene Mahnung"),
    versand: versandSchema,
  })
  .register(responseSchemas, { id: "DunningCreated" });

const statusSchema = z
  .object({
    invoiceId: z.uuid(),
    overdue: z.boolean().describe("Überfällig wie unter Mahnwesen: festgeschrieben, nicht storniert, offener Betrag, Fälligkeit vorbei"),
    open: inCents(z.number().int()).describe("Offen abzüglich offener Korrekturen; Cent"),
    overdueAmount: inCents(z.number().int()).describe("Davon heute überfällig, so viel wird gemahnt; bei einer Ratenzahlung nur die fehlenden Raten; Cent"),
    dueDate: isoDate.describe("Fälligkeit der Rechnung, bei einer Ratenzahlung die der ersten offenen Rate"),
    holdUntil: isoDate
      .nullable()
      .describe("Vom Mahnen ausgenommen bis einschließlich dieses Datums, bis dahin lehnt eine Mahnung mit 422 ab; null = nicht ausgenommen"),
    nextLevel: LEVEL.nullable().describe("Nächste Stufe; null, solange die Rechnung nicht überfällig oder vom Mahnen ausgenommen ist"),
    waiting: z.boolean().describe("Die Frist der letzten Mahnung läuft noch"),
    data: z.array(dunningSchema).describe("Mahnungen aus Haben, neueste zuerst"),
  })
  .register(responseSchemas, { id: "DunningStatus" });

function dunningOut(dunning: Dunning, baseUrl: string): z.output<typeof dunningSchema> {
  const level = dunning.level as DunningLevel;
  return {
    id: dunning.id,
    invoiceId: dunning.invoiceId,
    level,
    levelLabel: DUNNING_LEVELS[level].label,
    date: dunning.date,
    dueDate: dunning.dueDate,
    open: dunning.open,
    fee: dunning.fee,
    flatFee: dunning.flatFee,
    interest: dunning.interest,
    interestRate: dunning.interestRate,
    total: dunning.total,
    pdfUrl: `${baseUrl}/api/v1/rechnungen/${dunning.invoiceId}/mahnungen/${dunning.id}/pdf`,
    createdAt: dunning.createdAt.toISOString(),
  };
}

async function statusHandler(request: ApiRequest): Promise<ApiResult> {
  const status = await dunningStatus(request.params.id!, request.today);
  if (!status) return notFound("Rechnung nicht gefunden oder ein Entwurf.");
  return ok({
    invoiceId: status.invoice.id,
    overdue: status.overdue,
    open: status.invoice.open,
    overdueAmount: status.faellig,
    dueDate: status.invoice.dueDate,
    holdUntil: status.holdUntil,
    nextLevel: status.nextLevel,
    waiting: status.waiting,
    data: status.dunnings.map((d) => dunningOut(d, request.baseUrl)),
  } satisfies z.output<typeof statusSchema>);
}

async function createHandler(request: ApiRequest): Promise<ApiResult> {
  const parsed = validate(dunningRequestSchema, request.body ?? {});
  if ("failure" in parsed) return parsed.failure;
  // Ein Token mit dem Recht hat immer eine Quelle (mcpTokenInputSchema); ohne sie mahnt es nichts
  if (!request.finalizeSource) return fail("forbidden", "Diesem Token ist keine Quelle zugeordnet.");
  const result = await dunExternalInvoice(request.actor, request.params.id!, {
    ...parsed.data,
    source: request.finalizeSource,
    today: request.today,
    eingangOffen: eingangZurRechnungOffen,
  });
  if (!result.ok) return fail(result.code, result.message);
  return ok({ ...dunningOut(result.dunning, request.baseUrl), gemahnt: result.created, versand: result.versand } satisfies z.output<typeof createdSchema>);
}

async function pdfHandler(request: ApiRequest): Promise<ApiResult> {
  if (!(await getInvoice(request.params.id!))) return notFound(INVOICE_NOT_FOUND);
  // Nur eine Mahnung dieser Rechnung, keine über den Pfad einer anderen
  const own = (await dunningsFor([request.params.id!])).some((d) => d.id === request.params.mahnungId);
  const file = own ? await loadDunningPdf(request.params.mahnungId!) : null;
  if (!file) return notFound("Mahnung zu dieser Rechnung nicht gefunden.");
  return fileResult(new Uint8Array(file.pdf), "application/pdf", file.filename);
}

export const INVOICE_DUNNING_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/rechnungen/{id}/mahnungen",
    scope: "rechnungen:lesen",
    tag: "Rechnungen",
    summary: "Mahnstand einer Rechnung",
    description: "Überfällig, offener Betrag, nächste Stufe und alle Mahnungen aus Haben, wie unter Rechnungen › Mahnwesen.",
    responses: { 200: { schema: "DunningStatus", description: "Der Mahnstand" } },
    handler: statusHandler,
  },
  {
    method: "POST",
    path: "/rechnungen/{id}/mahnungen",
    scope: "rechnungen:mahnen",
    tag: "Rechnungen",
    summary: "Rechnung mahnen",
    description:
      "Nur überfällige, festgeschriebene Rechnungen aus der Quelle, für die das Token in Haben freigegeben ist. Haben erstellt die Mahnung " +
      "der gewählten Stufe wie unter Mahnwesen: Frist heute plus die Frist aus den Einstellungen, Mahngebühr der Stufe, Einleitung und Schluss " +
      "aus der Vorlage der Stufe, PDF im Briefbogen; mit senden geht sie per E-Mail an den Kunden. Idempotent: Gibt es die Stufe schon, " +
      "kommt diese Mahnung zurück; eine Mail geht nur, solange zu ihr noch keine erfolgreich gegangen ist, die Rechnung offen ist, " +
      "ihre Frist noch läuft und es keine höhere Stufe gibt. Liegt im Bankabgleich ein nicht zugeordneter Eingang, der zur Rechnung passt (Rechnungsnummer im " +
      "Verwendungszweck oder genau der offene Betrag), mahnt Haben nicht. Bei einer Ratenzahlung fordert die Mahnung nur die fehlenden Raten; " +
      "sind alle gemahnten Raten bezahlt, beginnt die nächste verpasste wieder bei Stufe 1. Gebühren und Zinsen bucht Haben nicht.",
    requestBody: "DunningCreate",
    responses: {
      200: { schema: "DunningCreated", description: "Die Mahnung, mit diesem Aufruf erstellt oder schon vorhanden, mit dem Ergebnis des Versands" },
    },
    errors: {
      403: "Dem Token fehlt das Recht rechnungen:mahnen, oder die Rechnung kommt aus einer anderen Quelle",
      422: "Rückfrage wie in Haben: eine in Haben angelegte Rechnung, vom Mahnen ausgenommen, nicht fällig, nichts offen, eine frühere Stufe als die nächste, Fremdwährung, Zinsen ohne Basiszinssatz, senden ohne E-Mail-Zugang oder Adresse, senden einer vorhandenen Stufe nach ihrer Frist oder neben einer höheren, oder ein passender Eingang im Bankabgleich ist noch nicht zugeordnet; nichts wird erstellt oder gesendet",
    },
    handler: createHandler,
  },
  {
    method: "GET",
    path: "/rechnungen/{id}/mahnungen/{mahnungId}/pdf",
    scope: "rechnungen:lesen",
    tag: "Rechnungen",
    summary: "PDF einer Mahnung",
    description: "Das beim Erstellen gespeicherte PDF der Mahnung als Download, etwa Zahlungserinnerung-<Nummer>.pdf.",
    responses: { 200: { schema: null, mediaType: "application/pdf", description: "Das PDF" } },
    handler: pdfHandler,
  },
];
