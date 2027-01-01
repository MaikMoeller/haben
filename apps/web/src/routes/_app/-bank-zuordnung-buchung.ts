import { steuerangabe } from "../../components/SteuerFelder.tsx";
import { type Detail, direktKategorie, itemTarget } from "./-bank-daten.ts";
import { direktkontoZumBuchen } from "./-bank-eigenes-konto.tsx";
import { mitKostenstellenWahl } from "./-bank-kostenstellen.tsx";
import type { useZuordnungsAufrufe } from "./-bank-zuordnung-aufrufe.ts";
import type { Wahl } from "./-bank-zuordnung-zustand.ts";

/* Aus der Wahl im Zuordnungsfeld (-bank-zuordnung-zustand.ts) wird der Aufruf, der bucht */

/** Die Buchung für „Zuordnen“ bzw. „Buchen“; undefined, wenn eine Angabe fehlt */
export function zuordnung(
  wahl: Wahl,
  tx: Detail["transaction"],
  amount: number,
  { allocateFn }: ReturnType<typeof useZuordnungsAufrufe>,
  reassignsId?: string | null,
  partnerNumber?: number,
): (() => Promise<unknown>) | undefined {
  const { mode, directKind, darlehen, kategorie, steuer, best, candidate, overpaymentId } = wahl;
  const base = { transactionId: tx.id, offen: tx.open, amount, reassignsId, partnerNumber };
  if (mode === "direct") {
    const direkt = { ...base, note: wahl.note.trim() || undefined };
    const kostenstellen = mitKostenstellenWahl(directKind) ? wahl.kostenZumBuchen : undefined;
    if (directKind === "darlehen") {
      return darlehen.loanId ? () => allocateFn({ data: { ...direkt, kind: "darlehen", darlehen, ...kostenstellen } }) : undefined;
    }
    if (directKind === "ueberzahlung") {
      if (amount > 0) return () => allocateFn({ data: { ...direkt, kind: "ueberzahlung" } });
      return overpaymentId ? () => allocateFn({ data: { ...direkt, kind: "ueberzahlung", overpaymentId } }) : undefined;
    }
    if (directKind === "kategorie" || directKind === "aufladung") {
      const buchung = direktKategorie(directKind, tx.id, amount, kategorie);
      return () =>
        allocateFn({
          data: {
            ...buchung,
            ...(wahl.regelId ? { regelId: wahl.regelId } : {}),
            offen: tx.open,
            reassignsId,
            partnerNumber,
            note: direkt.note,
            ...kostenstellen,
          },
        });
    }
    if (directKind !== "steuer")
      return () => allocateFn({ data: { ...direkt, kind: directKind, ownAccountId: direktkontoZumBuchen(wahl.direktkonto), ...kostenstellen } });
    const angabe = steuerangabe(steuer);
    return angabe ? () => allocateFn({ data: { ...direkt, kind: "steuer", steuer: angabe } }) : undefined;
  }
  const choice = mode === "best" && best ? `${best.item.type}:${best.item.id}` : candidate;
  const [type, id] = choice.split(":");
  return id ? () => allocateFn({ data: { ...base, ...itemTarget(type, id, amount) } }) : undefined;
}
