import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { BILDBREITEN, SEITEN_HOECHSTENS } from "../../../lib/belegseiten.ts";
import { dateiSeiten, seitenbildAntwort } from "../../../server/modules/belege/index.ts";
import { vorschauDatei } from "../../../server/modules/rechnungen/index.ts";
import { requireUser } from "../../../server/rollen.ts";

const eingabe = z.object({
  datei: z.string().regex(/^[0-9a-f]{64}$/),
  nr: z.coerce.number().int().min(1).max(SEITEN_HOECHSTENS),
  breite: z.coerce
    .number()
    .int()
    .min(1)
    .max(BILDBREITEN[BILDBREITEN.length - 1]!),
});

/**
 * Eine Seite der Datei beim Übernehmen als Bild (#3753): /api/uebernahmeseite/<kennung>/<nr>?breite=<px>. Die Datei steht nur
 * im Arbeitsspeicher (vorschau-datei.ts); hochladen und übernehmen darf nur der Inhaber.
 */
export const Route = createFileRoute("/api/uebernahmeseite/$datei/$nr")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const user = await requireUser(request, "inhaber");
        if (user instanceof Response) return user;
        const angaben = eingabe.safeParse({ ...params, breite: new URL(request.url).searchParams.get("breite") ?? BILDBREITEN[0] });
        const file = angaben.success ? vorschauDatei(angaben.data.datei) : undefined;
        if (!angaben.success || !file) return seitenbildAntwort(null);
        const { datei, nr, breite } = angaben.data;
        return seitenbildAntwort(await dateiSeiten(user.id).bild(datei, async () => file.bytes, nr, breite));
      },
    },
  },
});
