import { zeilenHinweise } from "@haben/dokumente";
import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { mailsForContact, offeneRechnungen } from "../modules/rechnungen/index.ts";
import { authMiddleware } from "../middleware.ts";
import { today } from "../today.ts";
import { detailId } from "./schemas.ts";

/** Seite „Offene Rechnungen“ eines Kunden (#4060): Zeilen und Summen des Blatts, dazu, wann es schon verschickt wurde */
export const getOffeneRechnungen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(async ({ data }) => {
    const [uebersicht, mails] = await Promise.all([offeneRechnungen(data, today()), mailsForContact(data)]);
    if (!uebersicht) throw notFound();
    const { contact, rechnungen, summen } = uebersicht;
    return {
      contact: { id: contact.id, name: contact.name },
      rechnungen: rechnungen.map((r) => {
        const { factoring: _factoring, datei: _datei, konto: _konto, ...zeile } = r;
        return { ...zeile, hinweise: zeilenHinweise(r, "de") };
      }),
      summen,
      mails,
    };
  });
