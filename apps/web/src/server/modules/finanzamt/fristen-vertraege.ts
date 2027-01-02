import { addDays, datumDeutsch, kuendigungsfristText, type KuendbareVorlage, kuendigungstermin } from "@haben/core";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import type { Frist } from "./fristen.ts";

type Vertrag = KuendbareVorlage & {
  id: string;
  name: string;
  /** Lieferant oder Kunde */
  partner: string;
  link: string;
};

/** Vorlagen mit Laufzeit; ein pausierter Dauerbeleg zählt mit, denn sein Vertrag läuft weiter */
async function vertraegeMitLaufzeit(): Promise<Vertrag[]> {
  const d = schema.recurringDocuments;
  const r = schema.recurringInvoices;
  const laufzeit = ({ minTermEnd, renewalMonths, noticePeriod, endDate, noticeDoneFor }: typeof d | typeof r) => ({
    minTermEnd,
    renewalMonths,
    noticePeriod,
    endDate,
    noticeDoneFor,
  });
  const [ausgaben, einnahmen] = await Promise.all([
    db
      .select({ id: d.id, name: d.name, partner: d.supplierName, ...laufzeit(d) })
      .from(d)
      .where(and(isNotNull(d.minTermEnd), ne(d.status, "beendet"))),
    db
      .select({
        id: r.id,
        name: r.name,
        partner: schema.contacts.name,
        ...laufzeit(r),
        nextDate: r.nextDate,
        recurrence: r.recurrence,
        anchorDay: r.anchorDay,
        servicePeriod: r.servicePeriod,
      })
      .from(r)
      .innerJoin(schema.contacts, eq(schema.contacts.id, r.contactId))
      .where(and(isNotNull(r.minTermEnd), eq(r.active, true))),
  ]);
  return [...ausgaben.map((v) => ({ ...v, link: `/dauerbelege/${v.id}` })), ...einnahmen.map((v) => ({ ...v, link: `/rechnungen/wiederkehrend/${v.id}` }))];
}

/**
 * Letzte Kündigungstage laufender Verträge bis `bis` (#4050), je Vertrag nur der nächste. Überfällig wird keiner: Ist der Tag vorbei,
 * hat sich der Vertrag verlängert, und die nächste Laufzeit steht da. Anders als Steuerfristen verschieben sie sich nicht auf
 * einen Werktag (`letzterKuendigungstag`).
 */
export async function vertragsFristen(today: string, bis: string): Promise<Frist[]> {
  return (await vertraegeMitLaufzeit()).flatMap((vertrag): Frist[] => {
    const termin = kuendigungstermin(vertrag, today);
    if (termin === null || termin.kuendigenBis > bis) return [];
    const danach = vertrag.renewalMonths === null ? "danach ohne festes Ende" : `sonst Verlängerung um ${kuendigungsfristText(`P${vertrag.renewalMonths}M`)}`;
    return [
      {
        // Mit dem Kündigungstag: Ändert ihn eine berichtigte Kündigungsfrist, erinnert Haben an den neuen Tag wieder in jeder Stufe
        id: `vertrag-${vertrag.id}-${termin.kuendigenBis}`,
        art: "vertrag",
        datum: termin.kuendigenBis,
        titel: `Letzter Kündigungstag für ${vertrag.name}`,
        detail: `${vertrag.partner}, Vertragsende ${datumDeutsch(termin.vertragsende)}, ${danach}`,
        status: termin.erledigt ? "erledigt" : "offen",
        link: vertrag.link,
        vertrag: { name: vertrag.name, ende: termin.vertragsende },
      },
    ];
  });
}

/** Offene Kündigungstage der nächsten 30 Tage, für „Zu erledigen“ auf der Übersicht */
export async function naheVertragsfristen(today: string): Promise<Frist[]> {
  return (await vertragsFristen(today, addDays(today, 30))).filter((f) => f.status === "offen").sort((a, b) => a.datum.localeCompare(b.datum));
}
