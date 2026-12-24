import { schreibsperre } from "../../../server/nur-lesen.ts";
import { createFileRoute } from "@tanstack/react-router";
import { requireUser } from "../../../server/rollen.ts";
import { beendeOAuth } from "../../../server/modules/zahlungsdienstleister/index.ts";
import { UserError } from "../../../server/errors.ts";

/** OAuth-Rückleitung ist ausschließlich in einer angemeldeten Inhaber-Sitzung erreichbar. */
export const Route = createFileRoute("/api/zahlungsdienstleister/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        const sperre = schreibsperre();
        if (sperre) return sperre;
        const params = new URL(request.url).searchParams;
        if (params.get("error")) return new Response("Die Anmeldung wurde beim Anbieter abgebrochen. Bitte in Haben erneut verbinden.", { status: 400 });
        const state = params.get("state") ?? "";
        const code = params.get("code") ?? "";
        if (!/^[a-f0-9]{64}$/.test(state) || !code) return new Response("Unvollständige Rückleitung.", { status: 400 });
        try {
          const result = await beendeOAuth(user.id, state, code);
          return new Response(null, {
            status: 303,
            headers: {
              location: "/bank/verbinden/" + encodeURIComponent(result.provider) + "?ticket=" + result.ticket,
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          });
        } catch (error) {
          if (!(error instanceof UserError)) throw error;
          return new Response(error.message, { status: 400, headers: { "cache-control": "no-store" } });
        }
      },
    },
  },
});
