import { createFileRoute } from "@tanstack/react-router";
import { kostenstellenSucheAusAbfrage } from "../../../lib/kostenstellen-auswahl.ts";
import { lesend } from "../../../server/lese-route.ts";
import { csvResponse } from "../../../server/file-response.ts";
import { kostenstellenDatei } from "../../../server/modules/auswertungen/index.ts";

/** Kostenstellenauswertung als CSV (#3669) mit derselben Abfrage wie die Seite (lib/kostenstellen-auswahl.ts) */
export const Route = createFileRoute("/api/auswertungen/kostenstellen")({
  server: {
    handlers: {
      GET: lesend(async ({ request }) => {
        const suche = kostenstellenSucheAusAbfrage(new URL(request.url).searchParams);
        if (!suche) return new Response("Nicht gefunden", { status: 404 });
        const { csv, filename } = await kostenstellenDatei(suche);
        return csvResponse(csv, filename);
      }),
    },
  },
});
