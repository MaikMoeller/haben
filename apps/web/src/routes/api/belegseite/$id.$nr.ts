import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ARCHIV_SEITENQUELLEN, BILDBREITEN, SEITEN_HOECHSTENS } from "../../../lib/belegseiten.ts";
import { lesend } from "../../../server/lese-route.ts";
import { belegSeitenbild } from "../../../server/modules/belege/index.ts";

const eingabe = z.object({
  id: z.uuid(),
  archiv: z.enum(ARCHIV_SEITENQUELLEN).optional(),
  nr: z.coerce.number().int().min(1).max(SEITEN_HOECHSTENS),
  breite: z.coerce
    .number()
    .int()
    .min(1)
    .max(BILDBREITEN[BILDBREITEN.length - 1]!),
});

const nichtGefunden = () => new Response("Nicht gefunden", { status: 404 });

/** Eine Seite eines PDF-Belegs als Bild für die Vorschau (#2155): /api/belegseite/<id>/<nr>?breite=<px> */
export const Route = createFileRoute("/api/belegseite/$id/$nr")({
  server: {
    handlers: {
      GET: lesend<"id" | "nr">(async ({ request, params }, user) => {
        const suche = new URL(request.url).searchParams;
        const angaben = eingabe.safeParse({ ...params, breite: suche.get("breite") ?? BILDBREITEN[0], archiv: suche.get("archiv") ?? undefined });
        if (!angaben.success) return nichtGefunden();
        const { id, nr, breite, archiv } = angaben.data;
        const bild = await belegSeitenbild(user.id, id, nr, breite, archiv ? { quelle: archiv, rolle: user.role } : undefined);
        if (bild === "ausgelastet") return new Response("Vorschau ausgelastet", { status: 429, headers: { "Cache-Control": "no-store" } });
        if (!bild) return nichtGefunden();
        return new Response(new Uint8Array(bild.bytes), {
          headers: {
            "Content-Type": bild.typ,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox; default-src 'none'",
          },
        });
      }),
    },
  },
});
