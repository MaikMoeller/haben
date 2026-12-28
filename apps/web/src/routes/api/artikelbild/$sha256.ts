import { createFileRoute } from "@tanstack/react-router";
import { fileResponse } from "../../../server/file-response.ts";
import { loadArticleImage } from "../../../server/modules/stammdaten/index.ts";
import { requireUser } from "../../../server/rollen.ts";

/** Bild eines Artikels oder einer Angebotsposition (#3342) für Formular und Editor */
export const Route = createFileRoute("/api/artikelbild/$sha256")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const user = await requireUser(request, "verkauf");
        if (user instanceof Response) return user;
        const image = await loadArticleImage(params.sha256);
        return image ? fileResponse(image.bytes, image, false) : new Response("Kein Bild", { status: 404 });
      },
    },
  },
});
