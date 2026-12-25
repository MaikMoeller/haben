import type { LexofficeImportProgress } from "../../db/schema.ts";
import { catchUpSevdeskStep } from "./sevdesk-nachholen.ts";
import { legacyTagsByObject } from "./sevdesk-zusatzdaten.ts";
import { importLegacyContactTags, recordTags, writeLegacyContactTags } from "./umzug-tags.ts";

/*
 * Tags aus sevDesk an die Kontakte (#2377), gelesen aus dem Archiv (sevdesk_list_snapshots), nicht über die API. So bekommen
 * auch Umzüge ihre Tags, die fertig waren, bevor Haben Tags hatte, selbst wenn das Konto in sevDesk gekündigt ist.
 */

const CONTACT = "Contact/";
const ACTOR = "system:sevdesk-tags";

/** Tag-Namen je Kennung des Kontakts in sevDesk */
async function legacyContactTags(): Promise<Map<string, string[]>> {
  const byObject = await legacyTagsByObject();
  return new Map([...byObject].flatMap(([key, names]) => (key.startsWith(CONTACT) ? [[key.slice(CONTACT.length), names] as const] : [])));
}

/** Schritt des Umzugs, nach dem Abruf der Listen ins Archiv */
export const importSevdeskContactTags = (actor: string, progress: LexofficeImportProgress) =>
  importLegacyContactTags(actor, "sevdesk", legacyContactTags, progress);

/** Einmal nach dem Start, für einen Umzug, der den Schritt noch nicht kannte oder davor abbrach (sevdesk-nachholen.ts) */
export const catchUpSevdeskContactTags = (): Promise<void> =>
  catchUpSevdeskStep(
    ACTOR,
    "contactTags",
    async () => {
      const tags = await legacyContactTags();
      return tags.size > 0 ? tags : null;
    },
    async (tx, progress, tags) => recordTags(progress, "sevdesk", await writeLegacyContactTags(tx, "sevdesk", tags)),
  );
