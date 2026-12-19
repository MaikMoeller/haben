import { addDays, kalenderjahrZeitraum, kalenderjahr } from "@haben/core";
import type { BankConnectionAccount } from "../../db/schema.ts";

/*
 * Erster Tag eines Vivid-Abrufs (#1393), ohne Datenbank und Umgebung, damit die Tests auch ohne Postgres laufen (#2522).
 */

/** Vivid: „from 00:00 UTC 90 days before the day of the request“; ein Tag Abstand für die Zeitzone */
const HISTORY_DAYS = 89;

/**
 * Erster Tag des Abrufs: nicht vor den 90 Tagen, die Vivid herausgibt, nicht in Tage, die eine Datei oder ein anderer
 * Abrufweg schon abdeckt und die an den Abrufstand anschließen (`abgedecktBis`; sonst stünde dieselbe Zahlung mit anderem
 * Verwendungszweck zweimal da), nicht vor „Umsätze abrufen ab“. Beim ersten Abruf ohne gewählten Tag ab Jahresbeginn. `gekappt`: Der gewünschte Beginn lag vor den 90 Tagen.
 */
export function vividStart(
  account: Pick<BankConnectionAccount, "syncedTo" | "fetchFrom">,
  lastOther: string | null,
  today: string,
): { from: string; gekappt: string | null } {
  const frueheste = addDays(today, -HISTORY_DAYS);
  // Kalenderjahr: Abruf der Bank ab Jahresbeginn, technische Vorgabe
  const gewuenscht = [account.fetchFrom ?? (account.syncedTo ? null : kalenderjahrZeitraum(kalenderjahr(today)).von), lastOther ? addDays(lastOther, 1) : null]
    .filter((d): d is string => d !== null)
    .sort()
    .at(-1);
  if (gewuenscht && gewuenscht > today) return { from: today, gekappt: null };
  if (gewuenscht && gewuenscht >= frueheste) return { from: gewuenscht, gekappt: null };
  return { from: frueheste, gekappt: !account.syncedTo && gewuenscht ? gewuenscht : null };
}
