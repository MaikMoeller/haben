/**
 * Meldungen, mit denen deploy/backup/aeltere-staende und pruefen einen Test-Restore scheitern lassen (#858): Die Kette
 * weicht von einem älteren Stand ab, oder ein Prüfwert bzw. die Prüfung im Dump fehlt, obwohl ältere Stände ihn haben.
 * Das Backup-Image meldet die letzten drei Zeilen von stderr, davor und dahinter kann also anderes stehen.
 */
const VERGLEICH = /Die laufende Hash-Kette passt nicht zu |Ohne Prüfwert, obwohl ältere Stände einen haben: |Dem Dump fehlt die Prüfung der Hash-Kette, /;

export function vergleichWeichtAb(lauf: { message: string }): boolean {
  return VERGLEICH.test(lauf.message);
}
