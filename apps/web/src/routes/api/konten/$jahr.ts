import { addDays, kontenblattToCsv, saldenlisteToCsv, wirtschaftsjahrZu, zeitraumImDateinamen } from "@haben/core";
import { companyFilename } from "@haben/dokumente";
import { createFileRoute } from "@tanstack/react-router";
import { lesend } from "../../../server/lese-route.ts";
import { csvResponse } from "../../../server/file-response.ts";
import { yearSchema } from "../../../server/functions/schemas.ts";
import {
  kontenblatt,
  type LedgerRange,
  ledgerPeriodSchema,
  ledgerRange,
  ledgerRangeVonBis,
  ledgerVonBisSchema,
  saldenliste,
} from "../../../server/modules/buchhaltung/index.ts";
import { loadCompany, wirtschaftsjahrEinstellung } from "../../../server/modules/stammdaten/index.ts";

/** „Saldenliste-2026-Q1-Muster-GmbH.csv“, „Kontenblatt-1200-2026-03-Muster-GmbH.csv“: der Zeitraum wie bei der BWA (#2535) */
const dateiname = (stamm: string, { from, to }: LedgerRange, firma: string) =>
  companyFilename(`${stamm}-${zeitraumImDateinamen({ von: from, bis: addDays(to, -1) })}`, firma, "csv");

/** Saldenliste bzw. mit ?konto= das Kontenblatt eines Zeitraums als CSV; das Kontenblatt auch mit ?von=&bis= im Jahr */
export const Route = createFileRoute("/api/konten/$jahr")({
  server: {
    handlers: {
      GET: lesend<"jahr">(async ({ request, params }) => {
        const url = new URL(request.url);
        const year = yearSchema.safeParse(Number(params.jahr));
        const period = ledgerPeriodSchema.safeParse(url.searchParams.get("zeitraum") ?? undefined);
        const konto = url.searchParams.get("konto");
        const von = url.searchParams.get("von");
        const vonBis = von === null ? null : ledgerVonBisSchema.safeParse({ von, bis: url.searchParams.get("bis") });
        const company = await loadCompany();
        const einstellung = wirtschaftsjahrEinstellung(company);
        // Von und bis liegen im Wirtschaftsjahr des Pfads
        const imJahr = (tag: string) => year.success && wirtschaftsjahrZu(tag, einstellung).jahr === year.data;
        if (
          !year.success ||
          !period.success ||
          (konto !== null && !/^\d{4,8}$/.test(konto)) ||
          (vonBis && (!vonBis.success || konto === null || !imJahr(vonBis.data.von) || !imJahr(vonBis.data.bis)))
        ) {
          return new Response("Nicht gefunden", { status: 404 });
        }
        const range = vonBis?.success ? ledgerRangeVonBis(einstellung, vonBis.data) : ledgerRange(einstellung, year.data, period.data);
        if (!konto) return csvResponse(saldenlisteToCsv(await saldenliste(range)), dateiname("Saldenliste", range, company.name));
        const blatt = await kontenblatt(konto, range);
        return csvResponse(kontenblattToCsv(blatt.eroeffnung, blatt.zeilen), dateiname(`Kontenblatt-${konto}`, range, company.name));
      }),
    },
  },
});
