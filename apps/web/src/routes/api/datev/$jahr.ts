import { createFileRoute } from "@tanstack/react-router";
import { datevZeitraumZuArt } from "../../../lib/datev-zeitraum.ts";
import { EXPORT_HEADER, HINWEIS_HEADER, hinweisHeader } from "../../../lib/download.ts";
import { lesend } from "../../../server/lese-route.ts";
import { DatevExportError, datevExport } from "../../../server/modules/auswertungen/index.ts";

/** DATEV-Buchungsstapel eines Wirtschaftsjahres oder Zeitraums darin: /api/datev/2026 oder /api/datev/2026?zeitraum=03 */
export const Route = createFileRoute("/api/datev/$jahr")({
  server: {
    handlers: {
      GET: lesend<"jahr">(async ({ params, request }, user) => {
        const year = Number(params.jahr);
        if (!Number.isInteger(year) || year < 2000 || year > 2100) return new Response("Ungültiges Jahr", { status: 400 });
        const { searchParams } = new URL(request.url);
        const art = datevZeitraumZuArt(searchParams.get("zeitraum") ?? "");
        if (!art) return new Response("Ungültiger Zeitraum", { status: 400 });
        const zeitraum = art === "jahr" ? undefined : art;
        const steuerStand = searchParams.get("steuerStand") ?? undefined;
        if (steuerStand !== undefined && !/^[a-f0-9]{64}$/.test(steuerStand)) return new Response("Ungültige Steuervorschau", { status: 400 });
        try {
          // Mit Personenkonten hält der Export die geschriebenen Nummern fest, im Namen des Benutzers; neue nur der Inhaber
          const exporteur = { id: user.id, role: user.role, festhalten: request.headers.has(EXPORT_HEADER) };
          const { bytes, filename, warnings } = await datevExport(year, new Date(), exporteur, zeitraum, steuerStand);
          return new Response(new Uint8Array(bytes), {
            headers: {
              "Content-Type": "text/csv; charset=windows-1252",
              "Content-Disposition": `attachment; filename="${filename}"`,
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
              // Nummern, die im Belegfeld 1 zusammenfallen (#675); die Seite zeigt sie nach dem Herunterladen
              ...(warnings.length > 0 ? { [HINWEIS_HEADER]: hinweisHeader(warnings) } : {}),
            },
          });
        } catch (error) {
          if (error instanceof DatevExportError) return new Response(error.message, { status: 409 });
          throw error;
        }
      }),
    },
  },
});
