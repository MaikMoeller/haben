import { describe, expect, it, vi } from "vitest";
import { actor, draftInput, korrektur, umgebung, type Zeile } from "../modules/auswertungen/test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "../modules/auswertungen/test-umsatz-stand.ts";
import { testDatabaseUrl } from "../test-db.ts";
import { saveInvoiceDraft } from "./invoices.ts";

// Der Handler samt Eingabeprüfung, ohne HTTP-Laufzeit
vi.mock("@tanstack/react-start", async (original) => {
  type Schema = { parse: (wert: unknown) => unknown };
  const mit = (schema: Schema) => ({
    middleware: () => mit(schema),
    validator: (neu: Schema) => mit(neu),
    handler: (h: (args: object) => unknown) => async (args: { data: unknown }) => h({ ...args, data: schema.parse(args.data) }),
  });
  return { ...(await original<object>()), createServerFn: () => mit({ parse: (wert) => wert }) };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, readMiddleware: {}, verkaufLesenMiddleware: {}, verkaufMiddleware: {} }));

describe.skipIf(!testDatabaseUrl)("saveInvoiceDraft vor dem Festschreiben (#3861, Postgres)", () => {
  const u = umgebung();
  const zu19 = (netto: number): Zeile => ({ netto, satz: 1900 });

  it.each(["inhaber", "vertrieb"])(
    "%s: lehnt den neuen und den gespeicherten Entwurf ab, wenn der gewählte Abschlag inzwischen berichtigt ist",
    async (role) => {
      const entwurf = await u.invoices.createDraft(actor, { ...draftInput(u, [zu19(100_000)], {}), variant: "abschlag" });
      const abschlag = await u.invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
      const gezeigt = (await u.invoices.openAbschlaege()).flatMap((a) => a.rates);
      const draft = { ...draftInput(u, [zu19(300_000)], { datum: "2026-10-05" }), variant: "schluss" as const, deducts: [abschlag.id] };
      const { id } = await u.invoices.createDraft(actor, { ...draft, variant: null, deducts: [] });
      const speichern = (data: object) =>
        (saveInvoiceDraft as unknown as (args: object) => Promise<{ id: string }>)({ data: { draft, ...data }, context: { user: { id: actor, role } } });
      await korrektur(u, abschlag.id, [zu19(-20_000)], { datum: "2026-09-10" });

      await expect(speichern({ id: null, gezeigt })).rejects.toThrow(/zwischenzeitlich geändert/);
      await expect(speichern({ id, gezeigt })).rejects.toThrow(/zwischenzeitlich geändert/);
      // „Speichern“ allein nennt sie nicht und übernimmt den verbliebenen Betrag
      await speichern({ id });
      expect((await u.invoices.getInvoice(id))!.invoice.net).toBe(220_000);
    },
    60_000,
  );
});
