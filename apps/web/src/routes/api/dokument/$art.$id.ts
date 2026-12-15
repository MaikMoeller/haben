import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireUser } from "../../../server/rollen.ts";
import { fileResponse } from "../../../server/file-response.ts";
import { confirmationPdf, DeliveryNoteError, deliveryNoteFile, OrderDocumentError } from "../../../server/modules/rechnungen/index.ts";

/**
 * Begleitdokumente als PDF: /api/dokument/auftragsbestaetigung/<angebot>, /api/dokument/lieferschein/<lieferschein>
 * (festgeschrieben gespeichert, als Entwurf frisch gesetzt)
 */
export const Route = createFileRoute("/api/dokument/$art/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        const id = z.uuid().safeParse(params.id);
        if (!id.success) return new Response("Nicht gefunden", { status: 404 });
        try {
          const file =
            params.art === "auftragsbestaetigung" ? await confirmationPdf(id.data) : params.art === "lieferschein" ? await deliveryNoteFile(id.data) : null;
          if (!file) return new Response("Nicht gefunden", { status: 404 });
          const download = new URL(request.url).searchParams.has("download");
          return fileResponse(file.pdf, { mimeType: "application/pdf", filename: file.filename }, download);
        } catch (error) {
          if (error instanceof OrderDocumentError || error instanceof DeliveryNoteError) return new Response(error.message, { status: 409 });
          throw error;
        }
      },
    },
  },
});
