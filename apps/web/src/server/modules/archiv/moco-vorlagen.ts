import { isMocoRecurringEnded, type MocoClient, type MocoCompany, type MocoProject, mapMocoRecurring, type MocoRecurringExpense } from "@haben/import";
import { eq, inArray, isNull } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { UserError } from "../../errors.ts";
import { importRecurringPaused } from "../rechnungen/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { today } from "../../today.ts";
import { progressMessage } from "./umzug-gemeinsam.ts";

/*
 * Wiederkehrende Zusatzleistungen aus MOCO (#2655) als pausierte wiederkehrende Rechnungen, wie die Vorlagen aus FastBill
 * (fastbill-vorlagen.ts). Die Zuordnung steht in @haben/import (moco/vorlagen.ts): je Projekt, Intervall,
 * Leistungszeitraum und Termin eine Vorlage. Je Zusatzleistung eine Zeile in moco_recurring_templates; eine schon
 * übernommene überspringt ein neuer Abruf, auch wenn die Vorlage in Haben gelöscht wurde.
 */

class TemplateError extends UserError {}

const unique = (values: (string | null)[]) => [...new Set(values.filter((v): v is string => Boolean(v)))];

export async function importMocoRecurring(
  actor: string,
  importId: string,
  client: MocoClient,
  progress: LexofficeImportProgress,
  stopsRun: (error: unknown) => boolean,
): Promise<void> {
  const result = { imported: 0, known: 0, ended: 0 };
  progress.mocoRecurring = result;
  try {
    const known = new Set((await db.select({ id: schema.mocoRecurringTemplates.mocoId }).from(schema.mocoRecurringTemplates)).map((r) => r.id));
    const expenses: MocoRecurringExpense[] = [];
    const day = today();
    for await (const raw of client.recurringExpenses()) {
      if (known.has(String(raw.id))) result.known += 1;
      else if (isMocoRecurringEnded(raw, day)) result.ended += 1;
      else expenses.push(raw);
    }
    if (expenses.length === 0) return;
    const projects = new Map<string, MocoProject>();
    for await (const p of client.projects(unique(expenses.map((e) => (e.project?.id == null ? null : String(e.project.id)))))) projects.set(String(p.id), p);
    const companies = new Map<string, MocoCompany>();
    const customerIds = unique([...projects.values()].map((p) => (p.customer?.id == null ? null : String(p.customer.id))));
    for await (const c of client.companies(customerIds)) companies.set(String(c.id), c);

    const companyTermDays = (await loadCompany())?.paymentTermDays ?? 14;
    // Eigene Einheiten (#748) bleiben erhalten, wie beim CSV-Import
    const units = (await db.select({ label: schema.units.label }).from(schema.units).where(isNull(schema.units.archivedAt))).map((u) => u.label);
    const byId = new Map(expenses.map((e) => [String(e.id), e]));
    for (const group of mapMocoRecurring(expenses, projects, companies, units, day)) {
      try {
        if (!group.ok) throw new TemplateError(group.reason);
        const raws = group.mocoIds.map((id) => byId.get(id)!);
        if (await importGroup(actor, importId, group, raws, companyTermDays)) result.imported += 1;
        else result.known += group.mocoIds.length;
      } catch (error) {
        if (stopsRun(error)) throw error;
        progress.failed.push({
          lexofficeId: `moco/recurring_expense/${group.mocoIds.join(",")}`,
          number: group.label,
          message: `Wiederkehrende Zusatzleistung nicht übernommen: ${progressMessage(error)}`,
        });
      }
    }
  } catch (error) {
    if (stopsRun(error)) throw error;
    progress.failed.push({ lexofficeId: "moco/recurring_expenses", number: "Wiederkehrende Zusatzleistungen", message: progressMessage(error) });
  }
}

type Group = Extract<ReturnType<typeof mapMocoRecurring>[number], { ok: true }>;

async function importGroup(actor: string, importId: string, group: Group, raws: MocoRecurringExpense[], companyTermDays: number): Promise<boolean> {
  return withActor(actor, async (tx) => {
    const [contact] = await tx
      .select({ id: schema.contacts.id, paymentTermDays: schema.contacts.paymentTermDays })
      .from(schema.contacts)
      .where(eq(schema.contacts.mocoId, group.customerId));
    if (!contact) throw new TemplateError("Der Kunde des Projekts ist nicht übernommen.");
    // Zuerst der Nachweis: ein gleichzeitiger Lauf mit denselben Zusatzleistungen scheitert an der eindeutigen moco_id
    const links = await tx
      .insert(schema.mocoRecurringTemplates)
      .values(raws.map((raw) => ({ mocoId: String(raw.id), importId, hints: group.hints, raw })))
      .onConflictDoNothing({ target: schema.mocoRecurringTemplates.mocoId })
      .returning({ id: schema.mocoRecurringTemplates.id });
    if (links.length === 0) return false;
    // Nur ein Teil schon da: ein gleichzeitiger Lauf; der Fehler rollt die Transaktion zurück, der nächste Abruf holt den Rest
    if (links.length < raws.length) throw new TemplateError("Ein Teil der Zusatzleistungen wurde gerade übernommen. Bitte erneut abrufen.");
    const recurringId = await importRecurringPaused(tx, {
      ...group.template,
      paymentTermDays: contact.paymentTermDays ?? companyTermDays,
      contactId: contact.id,
    });
    await tx
      .update(schema.mocoRecurringTemplates)
      .set({ recurringId })
      .where(
        inArray(
          schema.mocoRecurringTemplates.id,
          links.map((l) => l.id),
        ),
      );
    return true;
  });
}

/** Herkunft einer wiederkehrenden Rechnung aus MOCO für ihre Seite; null, wenn sie nicht aus MOCO kommt */
export async function mocoRecurringOrigin(recurringId: string) {
  const [row] = await db
    .select({ hints: schema.mocoRecurringTemplates.hints })
    .from(schema.mocoRecurringTemplates)
    .where(eq(schema.mocoRecurringTemplates.recurringId, recurringId))
    .limit(1);
  return row ?? null;
}
