import { createFileRoute } from "@tanstack/react-router";
import { kundenSucheAusAbfrage, kundenWahl } from "../../../lib/kunden-auswahl.ts";
import { lesend } from "../../../server/lese-route.ts";
import { csvResponse } from "../../../server/file-response.ts";
import { zeitraumSchema } from "../../../server/functions/schemas.ts";
import { kundenDatei } from "../../../server/modules/auswertungen/index.ts";
import { loadCompany } from "../../../server/modules/stammdaten/index.ts";
import { today } from "../../../server/today.ts";

/**
 * Auswertungen › Kunden als Datei (#3181): /api/auswertungen/kunden/csv mit derselben Abfrage wie die Seite
 * (lib/kunden-auswahl.ts). Auch für die Steuerberatung.
 */
export const Route = createFileRoute("/api/auswertungen/kunden/$format")({
  server: {
    handlers: {
      GET: lesend<"format">(async ({ request, params }) => {
        const suche = kundenSucheAusAbfrage(new URL(request.url).searchParams);
        if (params.format !== "csv" || !suche) return new Response("Nicht gefunden", { status: 404 });
        const wahl = kundenWahl(suche, (await loadCompany()).wirtschaftsjahrBeginn);
        if (!zeitraumSchema.safeParse(wahl.zeitraum).success) return new Response("Zeitraum nicht möglich", { status: 400 });
        const { csv, filename } = await kundenDatei(wahl, suche, today());
        return csvResponse(csv, filename);
      }),
    },
  },
});
