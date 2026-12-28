import { createFileRoute } from "@tanstack/react-router";
import { requireUser } from "../../server/rollen.ts";
import { fileResponse } from "../../server/file-response.ts";
import { EroeffnungsbilanzError, eroeffnungsbilanzPdf } from "../../server/modules/jahreserklaerung/index.ts";
import { today } from "../../server/today.ts";

/** Eröffnungsbilanz zum Gründungstag einer GmbH oder UG als PDF (#4172), von der Seite Jahresabschluss */
export const Route = createFileRoute("/api/eroeffnungsbilanz")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        try {
          const { filename, pdf } = await eroeffnungsbilanzPdf(today());
          return fileResponse(pdf, { mimeType: "application/pdf", filename }, true);
        } catch (error) {
          if (error instanceof EroeffnungsbilanzError)
            return new Response(error.message, { status: 409, headers: { "Content-Type": "text/plain; charset=utf-8" } });
          throw error;
        }
      },
    },
  },
});
