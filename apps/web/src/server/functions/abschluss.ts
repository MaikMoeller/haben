import { createServerFn } from "@tanstack/react-start";
import { inCents } from "@haben/core";
import { z } from "zod";
import { closeYear, jahresabschluss } from "../modules/jahresabschluss/index.ts";
import { elsterClient, elsterMode, loadActiveCertificate, SPERRE, starteAuftrag, unklareUebermittlung } from "../modules/elster/index.ts";
import {
  abschlussVermerkSchema,
  beschlussStand,
  bilanzVermerkeFuer,
  ebilanzOverview,
  eroeffnungsbilanzStand,
  hinterlegungStand,
  nimmAbschlussVermerkZurueck,
  restlaufzeitenAnsicht,
  restlaufzeitenSchema,
  saveRestlaufzeiten,
  submitEbilanz,
  vermerkeAbschluss,
} from "../modules/jahreserklaerung/index.ts";
import {
  abschlussAfa,
  bookSteuerrueckstellungen,
  closeYearMitAfa,
  kapgAngabenSchema,
  kapgSteuernJahr,
  saveKapgAngaben,
} from "../modules/koerperschaft/index.ts";
import { env } from "../env.ts";
import { authMiddleware } from "../middleware.ts";
import { today } from "../today.ts";
import { yearSchema } from "./schemas.ts";

/** Bilanz und GuV der Kleinst-GmbH, offene Punkte und Stand des Abschlusses, dazu E-Bilanz und Hinterlegung */
export const getJahresabschluss = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(yearSchema)
  .handler(async ({ data }) => {
    const now = today();
    const [abschluss, ebilanz, steuern, certificate, hinterlegung, restlaufzeiten, eroeffnungsbilanz] = await Promise.all([
      jahresabschluss(data, now),
      ebilanzOverview(data, now),
      kapgSteuernJahr(data),
      loadActiveCertificate(),
      hinterlegungStand(data, now),
      restlaufzeitenAnsicht(data),
      eroeffnungsbilanzStand(data),
    ]);
    const vermerke = abschluss.bilanzierend ? (await bilanzVermerkeFuer(data, abschluss.kontenrahmen)).jahr : [];
    return {
      ...abschluss,
      afaBuchen: abschluss.bilanzierend ? await abschlussAfa(data, now, abschluss.issues) : null,
      beschluss: abschluss.bilanzierend && abschluss.rechtsform === "gmbh" ? await beschlussStand(data) : null,
      vermerke,
      restlaufzeiten,
      eroeffnungsbilanz,
      ebilanz,
      hinterlegung,
      steuern,
      elster: {
        mode: elsterMode(),
        /** Übermittlung der E-Bilanz, deren Ausgang der Nutzer klären muss (#2941) */
        unklar: await unklareUebermittlung(SPERRE.jahreserklaerung("ebilanz", data)),
        certificate: certificate ? { filename: certificate.filename } : null,
        herstellerIdConfigured: Boolean(env().ELSTER_HERSTELLER_ID) && elsterMode() === "eric",
      },
    };
  });

const anzahl = z.number().int().min(0);
/** Die in der Rückfrage bestätigte AfA (#3545), Beträge in Cent */
const bestaetigteAfaSchema = z.object({ anlagen: anzahl, summe: inCents(anzahl), restbuchwert: inCents(anzahl), fahrzeuge: anzahl });

export const closeYearFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ year: yearSchema, afa: bestaetigteAfaSchema.optional() }))
  .handler(({ data: { year, afa }, context }) => (afa ? closeYearMitAfa(context.user.id, year, today(), afa) : closeYear(context.user.id, year, today())));

export const submitEbilanzFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({ year: yearSchema, kind: z.enum(["validate", "test", "send"]), pin: z.string().max(64).optional(), berichtigung: z.boolean().optional() }),
  )
  .handler(({ data, context }) =>
    starteAuftrag({
      schluessel: `jahreserklaerung.ebilanz.${data.year}`,
      vorgang: data.kind,
      actor: context.user.id,
      arbeit: async () => {
        const result = await submitEbilanz(context.user.id, data.year, elsterClient(), {
          kind: data.kind,
          berichtigung: data.berichtigung,
          pin: data.pin,
          herstellerId: env().ELSTER_HERSTELLER_ID,
          today: today(),
        });
        return { ok: result.ok, code: result.code, message: result.message, transferTicket: result.transferTicket ?? null };
      },
    }),
  );

export const saveKapgAngabenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ year: yearSchema, angaben: kapgAngabenSchema }))
  .handler(({ data, context }) => saveKapgAngaben(context.user.id, data.year, data.angaben));

export const bookSteuerrueckstellungenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ year: yearSchema }))
  .handler(({ data, context }) => bookSteuerrueckstellungen(context.user.id, data.year, today()));

export const saveRestlaufzeitenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ year: yearSchema, angaben: restlaufzeitenSchema }))
  .handler(({ data, context }) => saveRestlaufzeiten(context.user.id, data.year, data.angaben));

const abschlussVermerkArt = z.enum(["ebilanz", "hinterlegung"]);

/** E-Bilanz außerhalb von Haben übermittelt bzw. Bilanz hinterlegt vermerken (#2174) */
export const vermerkeAbschlussFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ year: yearSchema, art: abschlussVermerkArt, vermerk: abschlussVermerkSchema }))
  .handler(async ({ data, context }) => {
    await vermerkeAbschluss(context.user.id, data.year, data.art, data.vermerk, today());
  });

export const nimmAbschlussVermerkZurueckFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ year: yearSchema, art: abschlussVermerkArt }))
  .handler(({ data, context }) => nimmAbschlussVermerkZurueck(context.user.id, data.year, data.art));
