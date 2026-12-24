import { createFileRoute } from "@tanstack/react-router";
import { requireUser } from "../../server/rollen.ts";
import { fileResponse } from "../../server/file-response.ts";
import { loadLogo, markenprofilAusAdresse } from "../../server/modules/stammdaten/index.ts";

/** Firmenlogo für Vorschau und Einstellungen */
export const Route = createFileRoute("/api/logo")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        const logo = await loadLogo(undefined, markenprofilAusAdresse(request));
        if (!logo) return new Response("Kein Logo", { status: 404 });
        return fileResponse(logo.data, { mimeType: logo.format === "png" ? "image/png" : "image/jpeg", filename: `logo.${logo.format}` }, false);
      },
    },
  },
});
