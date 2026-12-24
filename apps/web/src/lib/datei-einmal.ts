/*
 * Eine Datei nur einmal hochladen (#3743): Der Server antwortet mit ihrer Kennung, danach reicht diese. Kennt er sie nicht
 * mehr (`dateiFehlt`: Neustart, abgelaufen), geht die Datei noch einmal mit.
 */
export function dateiEinmal<Anfrage, Antwort extends { datei: string }>(
  sende: (datei: File | null, kennung: string | undefined, anfrage: Anfrage) => Promise<Antwort | { dateiFehlt: true }>,
) {
  const geschickt = new WeakMap<File, string>();
  return async (datei: File, anfrage: Anfrage): Promise<Antwort> => {
    const bekannt = geschickt.get(datei);
    const erste = await sende(bekannt ? null : datei, bekannt, anfrage);
    const antwort = bekannt && "dateiFehlt" in erste ? await sende(datei, undefined, anfrage) : erste;
    if ("dateiFehlt" in antwort) throw new Error("Der Server hat die Datei nicht angenommen.");
    geschickt.set(datei, antwort.datei);
    return antwort;
  };
}
