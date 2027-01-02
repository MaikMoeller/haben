import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { liquiditaetSucheAusAbfrage } from "../../../lib/liquiditaet-export.ts";
import { csvResponse, fileResponse } from "../../../server/file-response.ts";
import { lesend } from "../../../server/lese-route.ts";
import { liquiditaetExportDatei } from "../../../server/modules/liquiditaet/index.ts";
import { today } from "../../../server/today.ts";

/**
 * Liquiditätsvorschau als Datei (#2539): /api/auswertungen/liquiditaet/csv oder /pdf (A4 quer) mit genau der Ansicht, die
 * die Adresse beschreibt (lib/liquiditaet-export.ts). Auch für die Steuerberatung.
 */
export const Route = createFileRoute("/api/auswertungen/liquiditaet/$format")({
  server: {
    handlers: {
      GET: lesend<"format">(async ({ request, params }) => {
        const format = z.enum(["csv", "pdf"]).safeParse(params.format);
        const suche = liquiditaetSucheAusAbfrage(new URL(request.url).searchParams);
        if (!format.success || !suche) return new Response("Nicht gefunden", { status: 404 });
        const datei = await liquiditaetExportDatei(suche, format.data, today());
        if (datei.format === "csv") return csvResponse(datei.csv, datei.filename);
        return fileResponse(datei.pdf, { mimeType: "application/pdf", filename: datei.filename }, true);
      }),
    },
  },
});
