import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { kasseWahlAusAbfrage } from "../../../lib/kasse-auswahl.ts";
import { csvResponse, fileResponse } from "../../../server/file-response.ts";
import { cashBookFile } from "../../../server/modules/bank/index.ts";
import { loadCompany } from "../../../server/modules/stammdaten/index.ts";
import { requireUser } from "../../../server/rollen.ts";
import { today } from "../../../server/today.ts";

/** Kassenbuch als Datei: /api/kasse/csv oder /pdf (A4 quer, #3363) mit Jahr und Zeitraum wie die Seite (lib/kasse-auswahl.ts) */
export const Route = createFileRoute("/api/kasse/$format")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        const format = z.enum(["csv", "pdf"]).safeParse(params.format);
        const wahl = kasseWahlAusAbfrage(new URL(request.url).searchParams, (await loadCompany()).wirtschaftsjahrBeginn);
        if (!format.success || !wahl) return new Response("Nicht gefunden", { status: 404 });
        const file = await cashBookFile(wahl.zeitraum, format.data, today());
        if (file.format === "csv") return csvResponse(file.csv, file.filename);
        return fileResponse(file.pdf, { mimeType: "application/pdf", filename: file.filename }, true);
      },
    },
  },
});
