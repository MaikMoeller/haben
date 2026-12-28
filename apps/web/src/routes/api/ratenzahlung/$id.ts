import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { fileResponse } from "../../../server/file-response.ts";
import { lesend } from "../../../server/lese-route.ts";
import { loadRatenzahlungPdf } from "../../../server/modules/rechnungen/index.ts";

/** Schreiben zu einer Ratenzahlung (#4065): /api/ratenzahlung/<id>, mit ?download als Datei */
export const Route = createFileRoute("/api/ratenzahlung/$id")({
  server: {
    handlers: {
      GET: lesend<"id">(async ({ request, params }) => {
        const id = z.uuid().safeParse(params.id);
        const row = id.success ? await loadRatenzahlungPdf(id.data) : null;
        if (!row) return new Response("Nicht gefunden", { status: 404 });
        const download = new URL(request.url).searchParams.has("download");
        return fileResponse(new Uint8Array(row.pdf), { mimeType: "application/pdf", filename: row.filename }, download);
      }),
    },
  },
});
