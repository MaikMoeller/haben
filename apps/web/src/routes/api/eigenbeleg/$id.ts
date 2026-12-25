import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { fileResponse } from "../../../server/file-response.ts";
import { cashVoucherFile } from "../../../server/modules/bank/index.ts";
import { requireUser } from "../../../server/rollen.ts";
import { today } from "../../../server/today.ts";

/** Eigenbeleg zu einer Einlage, Entnahme, Abhebung oder Einzahlung der Kasse als PDF zum Unterschreiben (#3377) */
export const Route = createFileRoute("/api/eigenbeleg/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        const id = z.uuid().safeParse(params.id);
        const file = id.success && (await cashVoucherFile(id.data, today()));
        if (!file) return new Response("Nicht gefunden", { status: 404 });
        return fileResponse(file.pdf, { mimeType: "application/pdf", filename: file.filename }, true);
      },
    },
  },
});
