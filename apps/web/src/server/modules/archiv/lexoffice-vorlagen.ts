import { isLexRecurringEnded, LexofficeApiError, type LexofficeSource, type LexRecurringListItem, mapLexRecurring } from "@haben/import";
import { eq, isNull } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { today } from "../../today.ts";
import { importRecurringPaused } from "../rechnungen/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { LexofficeError, progressMessage, storableText } from "./umzug-gemeinsam.ts";

/*
 * Serienvorlagen aus Lexware Office, wie die Vorlagen aus sevDesk, FastBill und MOCO: Jede kommt pausiert als
 * wiederkehrende Rechnung an, die Antwort der API und die Hinweise stehen daneben in lexoffice_recurring_templates. Schon
 * übernommene überspringt ein neuer Abruf, auch wenn sie in Haben gelöscht wurden. Was Haben nicht abbilden kann, steht
 * je Vorlage in progress.failed.
 */

/** Abgebrochen oder Schlüssel ungültig: Der Lauf endet. 403 betrifft nur die Serienvorlagen, wie bei den Auftragsdokumenten */
const endsRun = (error: unknown, signal: AbortSignal) =>
  signal.aborted || (error instanceof Error && error.name === "AbortError") || (error instanceof LexofficeApiError && error.status === 401);

const forbidden = (error: unknown) => error instanceof LexofficeApiError && error.status === 403;
const NO_ACCESS =
  "Der API-Schlüssel darf Serienvorlagen nicht lesen. Vielleicht hilft ein neuer: Lege in Lexware Office einen neuen Schlüssel an und starte den Abruf erneut.";

type RecurringSource = Required<Pick<LexofficeSource, "recurringTemplates" | "recurringTemplate">>;
type Defaults = { paymentTermDays: number; smallBusiness: boolean; units: string[] };

export async function importLexofficeRecurring(
  actor: string,
  importId: string,
  client: LexofficeSource,
  progress: LexofficeImportProgress,
  signal: AbortSignal,
): Promise<void> {
  const result: NonNullable<LexofficeImportProgress["lexofficeRecurring"]> = { imported: 0, known: 0, ended: 0 };
  progress.lexofficeRecurring = result;
  const known = new Set((await db.select({ id: schema.lexofficeRecurringTemplates.lexofficeId }).from(schema.lexofficeRecurringTemplates)).map((r) => r.id));
  if (!hasRecurring(client)) {
    // Kam schon etwas über die API, riete der Hinweis zum doppelten Anlegen
    if (known.size === 0) result.unavailable = true;
    return;
  }
  const defaults = await loadDefaults();
  try {
    for await (const listed of client.recurringTemplates()) {
      signal.throwIfAborted();
      if (known.has(listed.id)) {
        result.known += 1;
        continue;
      }
      if (isLexRecurringEnded(listed.recurringTemplateSettings)) {
        result.ended += 1;
        continue;
      }
      try {
        if (await importOne(actor, importId, client, listed, defaults)) result.imported += 1;
        else result.known += 1;
      } catch (error) {
        // 403 gilt für jede weitere Vorlage: ein offener Punkt statt einer je Vorlage
        if (endsRun(error, signal) || forbidden(error)) throw error;
        progress.failed.push(
          storableText({
            lexofficeId: `lexoffice/serienvorlage/${listed.id}`,
            // Der Titel ist die Überschrift der Rechnung und oft bei allen gleich
            number: [listed.title?.trim() || "Serienvorlage", listed.address?.name?.trim()].filter(Boolean).join(", "),
            message: `Serienvorlage nicht übernommen: ${progressMessage(error)}`,
          }),
        );
      }
    }
  } catch (error) {
    if (endsRun(error, signal)) throw error;
    progress.failed.push(
      storableText({ lexofficeId: "lexoffice/serienvorlagen", number: "Serienvorlagen", message: forbidden(error) ? NO_ACCESS : progressMessage(error) }),
    );
  }
}

const hasRecurring = (client: LexofficeSource): client is LexofficeSource & RecurringSource =>
  client.recurringTemplates !== undefined && client.recurringTemplate !== undefined;

async function loadDefaults(): Promise<Defaults> {
  const company = await loadCompany();
  const units = await db.select({ label: schema.units.label }).from(schema.units).where(isNull(schema.units.archivedAt));
  return { paymentTermDays: company?.paymentTermDays ?? 14, smallBusiness: company?.kleinunternehmer ?? false, units: units.map((u) => u.label) };
}

async function importOne(actor: string, importId: string, client: RecurringSource, listed: LexRecurringListItem, defaults: Defaults): Promise<boolean> {
  const raw = storableText(await client.recurringTemplate(listed));
  const mapped = mapLexRecurring(raw, { ...defaults, today: today() });
  if (!mapped.ok) throw new LexofficeError(mapped.reason);
  return withActor(actor, async (tx) => {
    const [contact] = mapped.contactLexofficeId
      ? await tx
          .select({ id: schema.contacts.id, paymentTermDays: schema.contacts.paymentTermDays })
          .from(schema.contacts)
          .where(eq(schema.contacts.lexofficeId, mapped.contactLexofficeId))
      : [];
    if (!contact) throw new LexofficeError("Der Kunde der Vorlage ist nicht übernommen.");
    // Zuerst der Nachweis: ein gleichzeitiger Lauf mit derselben Vorlage scheitert an der eindeutigen lexoffice_id
    const [link] = await tx
      .insert(schema.lexofficeRecurringTemplates)
      .values({ lexofficeId: listed.id, importId, hints: mapped.hints, raw })
      .onConflictDoNothing({ target: schema.lexofficeRecurringTemplates.lexofficeId })
      .returning({ id: schema.lexofficeRecurringTemplates.id });
    if (!link) return false;
    const paymentTermDays = mapped.paymentTermDays ?? contact.paymentTermDays ?? defaults.paymentTermDays;
    const recurringId = await importRecurringPaused(tx, { ...mapped.template, paymentTermDays, contactId: contact.id });
    await tx.update(schema.lexofficeRecurringTemplates).set({ recurringId }).where(eq(schema.lexofficeRecurringTemplates.id, link.id));
    return true;
  });
}

/** Hinweise einer wiederkehrenden Rechnung aus Lexware Office für ihre Seite; null, wenn sie nicht von dort kommt */
export async function lexofficeRecurringOrigin(recurringId: string) {
  const [row] = await db
    .select({ hints: schema.lexofficeRecurringTemplates.hints })
    .from(schema.lexofficeRecurringTemplates)
    .where(eq(schema.lexofficeRecurringTemplates.recurringId, recurringId));
  return row ?? null;
}
