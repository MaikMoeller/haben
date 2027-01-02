import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { rueckblickSucheAusAbfrage } from "../../../lib/liquiditaet-export.ts";
import { csvResponse, fileResponse } from "../../../server/file-response.ts";
import { lesend } from "../../../server/lese-route.ts";
import { rueckblickExportDatei } from "../../../server/modules/liquiditaet/index.ts";
import { today } from "../../../server/today.ts";

/**
 * Rückblick der Liquiditätsvorschau als Datei (#2539): /api/auswertungen/liquiditaet-rueckblick/csv oder /pdf (A4 quer)
 * mit der Aufnahme und dem Raster aus der Adresse (lib/liquiditaet-export.ts). Auch für die Steuerberatung.
 */
export const Route = createFileRoute("/api/auswertungen/liquiditaet-rueckblick/$format")({
  server: {
    handlers: {
      GET: lesend<"format">(async ({ request, params }) => {
        const format = z.enum(["csv", "pdf"]).safeParse(params.format);
        const suche = rueckblickSucheAusAbfrage(new URL(request.url).searchParams);
        if (!format.success || !suche) return new Response("Nicht gefunden", { status: 404 });
        const datei = await rueckblickExportDatei(suche, format.data, today());
        if (datei.format === "csv") return csvResponse(datei.csv, datei.filename);
        return fileResponse(datei.pdf, { mimeType: "application/pdf", filename: datei.filename }, true);
      }),
    },
  },
});
