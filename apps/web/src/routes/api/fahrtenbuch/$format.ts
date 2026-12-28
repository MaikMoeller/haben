import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { fahrtenbuchSucheAusAbfrage, fahrtenbuchWahl } from "../../../lib/fahrtenbuch.ts";
import { csvResponse, fileResponse } from "../../../server/file-response.ts";
import { zeitraumSchema } from "../../../server/functions/schemas.ts";
import { tripLogFile } from "../../../server/modules/fahrtenbuch/index.ts";
import { loadCompany } from "../../../server/modules/stammdaten/index.ts";
import { requireUser } from "../../../server/rollen.ts";
import { today } from "../../../server/today.ts";

/** Fahrtenbuch eines Fahrzeugs als Datei (#1092): /api/fahrtenbuch/csv oder /pdf mit derselben Abfrage wie die Seite (lib/fahrtenbuch.ts) */
export const Route = createFileRoute("/api/fahrtenbuch/$format")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        const format = z.enum(["csv", "pdf"]).safeParse(params.format);
        const suche = fahrtenbuchSucheAusAbfrage(new URL(request.url).searchParams);
        if (!format.success || !suche) return new Response("Nicht gefunden", { status: 404 });
        const { zeitraum } = fahrtenbuchWahl(suche, (await loadCompany()).wirtschaftsjahrBeginn);
        if (!zeitraumSchema.safeParse(zeitraum).success) return new Response("Zeitraum nicht möglich", { status: 400 });
        const file = await tripLogFile(suche.fahrzeug, zeitraum, format.data, today());
        if (!file) return new Response("Nicht gefunden", { status: 404 });
        if (file.format === "csv") return csvResponse(file.csv, file.filename);
        return fileResponse(file.pdf, { mimeType: "application/pdf", filename: file.filename }, true);
      },
    },
  },
});
