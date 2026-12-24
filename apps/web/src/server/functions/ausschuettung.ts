import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  ausschuettungSchema,
  ausschuettungVorschlag,
  createAusschuettung,
  dividendsOfYear,
  kapestSubmissions,
  reverseAusschuettung,
  steuerbescheinigungenDesJahres,
  submitKapESt,
} from "../modules/ausschuettung/index.ts";
import { elsterClient, elsterMode, loadActiveCertificate, SPERRE, starteAuftrag, unklareUebermittlungen } from "../modules/elster/index.ts";
import { loadCompany } from "../modules/stammdaten/index.ts";
import { env } from "../env.ts";
import { authMiddleware } from "../middleware.ts";
import { today } from "../today.ts";
import { yearSchema } from "./schemas.ts";

/** Ausschüttungen eines Jahres (nach Zufluss) mit Steuerabzug und Verlauf der Anmeldungen */
export const getAusschuettungen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(yearSchema)
  .handler(async ({ data: year }) => {
    const [company, list, certificate, bescheinigungen] = await Promise.all([
      loadCompany(),
      dividendsOfYear(year),
      loadActiveCertificate(),
      steuerbescheinigungenDesJahres(year, today()),
    ]);
    const history = Object.fromEntries(await Promise.all(list.map(async (d) => [d.id, await kapestSubmissions(d.id)] as const)));
    const unklar = await unklareUebermittlungen(Object.fromEntries(list.map((d) => [d.id, SPERRE.kapest(d.id)])));
    return {
      year,
      rechtsform: company.rechtsform,
      ausschuettungen: list.map((d) => ({ ...d, unklar: unklar[d.id] ?? null, history: history[d.id] ?? [], bescheinigungen: bescheinigungen[d.id] ?? [] })),
      today: today(),
      mode: elsterMode(),
      certificate: certificate ? { filename: certificate.filename, validUntil: certificate.validUntil } : null,
      herstellerIdConfigured: Boolean(env().ELSTER_HERSTELLER_ID) && elsterMode() === "eric",
    };
  });

export const previewAusschuettung = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(ausschuettungSchema)
  .handler(async ({ data }) => {
    const v = await ausschuettungVorschlag(data);
    return {
      zufluss: v.zufluss,
      ausschuettbarerGewinn: v.ausschuettbarerGewinn,
      ausEinlagekonto: v.ausEinlagekonto,
      empfaenger: v.empfaenger,
      issues: v.issues,
      hinweise: v.hinweise,
    };
  });

export const createAusschuettungFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(ausschuettungSchema)
  .handler(({ data, context }) => createAusschuettung(context.user.id, data, today()));

export const reverseAusschuettungFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid() }))
  .handler(({ data, context }) => reverseAusschuettung(context.user.id, data.id));

export const submitKapEStFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), kind: z.enum(["validate", "test", "send"]), pin: z.string().max(64).optional() }))
  .handler(({ data, context }) =>
    starteAuftrag({
      schluessel: `kapest.${data.id}`,
      vorgang: data.kind,
      actor: context.user.id,
      arbeit: async () => {
        const result = await submitKapESt(context.user.id, data.id, elsterClient(), {
          kind: data.kind,
          pin: data.pin,
          herstellerId: env().ELSTER_HERSTELLER_ID,
        });
        return { ok: result.ok, code: result.code, message: result.message, transferTicket: result.transferTicket ?? null };
      },
    }),
  );
