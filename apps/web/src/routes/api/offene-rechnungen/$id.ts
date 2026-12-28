import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { UserError } from "../../../server/errors.ts";
import { fileResponse } from "../../../server/file-response.ts";
import { offeneRechnungenPdf } from "../../../server/modules/rechnungen/index.ts";
import { requireUser } from "../../../server/rollen.ts";

/** Übersicht offener Rechnungen eines Kunden (#4060) mit dem Stand von jetzt: /api/offene-rechnungen/<kontakt>, mit ?download als Datei */
export const Route = createFileRoute("/api/offene-rechnungen/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        const id = z.uuid().safeParse(params.id);
        try {
          const datei = id.success ? await offeneRechnungenPdf(id.data) : null;
          if (!datei) return new Response("Nicht gefunden", { status: 404 });
          const download = new URL(request.url).searchParams.has("download");
          return fileResponse(datei.pdf, { mimeType: "application/pdf", filename: datei.filename }, download);
        } catch (error) {
          // Inzwischen alles bezahlt
          if (error instanceof UserError) return new Response(error.message, { status: 404 });
          throw error;
        }
      },
    },
  },
});
