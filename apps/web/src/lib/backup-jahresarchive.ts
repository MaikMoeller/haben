/** Der Satz, den deploy/backup/melden an die Meldung eines gelungenen Backups hängt, wenn ein Jahresarchiv fehlt (#1093) */
const HINWEIS = "Jahresarchive fehlen oder sind unvollständig.";

export function jahresarchiveFehlen(backup: { message: string } | null): boolean {
  return backup?.message.endsWith(HINWEIS) ?? false;
}
