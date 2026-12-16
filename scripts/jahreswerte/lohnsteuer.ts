/*
 * Lohnsteuer-PAP. Quelle ist das amtliche PAP-XML des BMF-Steuerrechners
 * (https://www.bmf-steuerrechner.de/jakarta.faces.resource/daten/xmls/Lohnsteuer<Jahr>.xml.xhtml). Gibt es das Jahr,
 * antwortet der Server mit 200 und `<PAP name="Lohnsteuer<Jahr>" …>`; gibt es es nicht, mit 303 auf
 * /error_path/404.html (2027 am 05.11.2026) oder 302 auf eine Fehlerseite mit „notfound“ (2024).
 * Der Pfad hieß bis 2026 `javax.faces.resource`; am 15.12.2026 antwortet er auch für 2026 mit 303 auf 404,
 * `jakarta.faces.resource` mit 200 (gleicher SHA-256 wie in `pap-2026.ts`).
 */
import { type Abruf, abrufen, befund, beschreibe, type Ergebnis, type Holen, LEER, SKILL_JAHRESWERTE, sha256, text, warnung, zusammen } from "./abruf.ts";

export const papUrl = (jahr: number) => `https://www.bmf-steuerrechner.de/jakarta.faces.resource/daten/xmls/Lohnsteuer${jahr}.xml.xhtml`;

const DOKU_PAP = `${SKILL_JAHRESWERTE}#lohnsteuer-pap`;

export interface LohnsteuerStand {
  heute: Date;
  /** SHA-256 des hinterlegten PAP-XML je Jahr (`lohnsteuerPapQuelle`), null für ein Jahr ohne PAP */
  papSha256: (jahr: number) => string | null;
}

type PapAntwort = { art: "vorhanden"; sha256: string; stand: string | null } | { art: "fehlt" } | { art: "unklar"; grund: string };

/** Wertet die Antwort des BMF-Steuerrechners für ein Jahr aus */
export async function papAntwort(jahr: number, a: Abruf): Promise<PapAntwort> {
  if (a.art === "fehler") return { art: "unklar", grund: a.meldung };
  if (a.status === 404 || (a.status >= 300 && a.status < 400 && /404|notfound/i.test(a.ort ?? ""))) return { art: "fehlt" };
  if (a.status !== 200) return { art: "unklar", grund: beschreibe(a) };
  const xml = text(a);
  if (!new RegExp(`<PAP\\s+name="Lohnsteuer${jahr}"`).test(xml)) return { art: "unklar", grund: "Antwort ist kein PAP-XML" };
  return { art: "vorhanden", sha256: await sha256(a.inhalt), stand: /<!--\s*Stand:\s*(.+?)\s*-->/.exec(xml)?.[1] ?? null };
}

/** Laufendes und nächstes Jahr: neuer oder geänderter PAP */
export async function pruefeLohnsteuer(stand: LohnsteuerStand, holen: Holen): Promise<Ergebnis> {
  const jahr = stand.heute.getFullYear();
  return zusammen(await Promise.all([jahr, jahr + 1].map(async (j) => bewerte(j, stand, await papAntwort(j, await abrufen(holen, papUrl(j)))))));
}

function bewerte(jahr: number, stand: LohnsteuerStand, antwort: PapAntwort): Ergebnis {
  if (antwort.art === "unklar") return warnung(`PAP ${jahr}: ${papUrl(jahr)} nicht auswertbar (${antwort.grund})`);
  const hinterlegt = stand.papSha256(jahr);
  if (antwort.art === "fehlt") {
    // Ein Jahr ohne PAP in Haben darf fehlen; ein hinterlegtes nicht: dann stimmt vermutlich die Adresse nicht mehr
    return hinterlegt === null
      ? LEER
      : warnung(
          `PAP ${jahr}: in Haben hinterlegt, aber ${papUrl(jahr)} meldet „nicht gefunden“; vermutlich hat sich die Adresse des BMF-Steuerrechners geändert`,
        );
  }
  return hinterlegt === null ? neuerPap(jahr, antwort) : hinterlegt === antwort.sha256 ? LEER : geaenderterPap(jahr, hinterlegt, antwort);
}

const standZeile = (a: { sha256: string; stand: string | null }) => `Stand laut XML: ${a.stand ?? "nicht angegeben"}, SHA-256 \`${a.sha256}\`.`;

const neuerPap = (jahr: number, a: { sha256: string; stand: string | null }) =>
  befund({
    schluessel: `pap-${jahr}`,
    titel: `Lohnsteuer-PAP ${jahr} ist erschienen`,
    text: [
      `Der BMF-Steuerrechner hat den Programmablaufplan für die maschinelle Berechnung der Lohnsteuer ${jahr} veröffentlicht: ${papUrl(jahr)}`,
      "",
      standZeile(a),
      "",
      `Haben hat für ${jahr} noch keinen PAP (\`PAP_JAHRE\` in \`packages/core/src/lohnsteuer/index.ts\`) und rechnet die Lohnsteuer ${jahr} deshalb nicht.`,
      "",
      `Zu tun: das XML als \`Lohnsteuer${jahr}.xml\` ablegen, \`pap-${jahr}.ts\` mit Test anlegen, Prüffälle des BMF abrufen – Schritte in [Skill jahreswerte, „Lohnsteuer: PAP“](${DOKU_PAP}).`,
    ].join("\n"),
  });

const geaenderterPap = (jahr: number, hinterlegt: string, a: { sha256: string; stand: string | null }) =>
  befund({
    schluessel: `pap-${jahr}-geaendert`,
    titel: `Lohnsteuer-PAP ${jahr} wurde geändert`,
    text: [
      `Das PAP-XML ${jahr} beim BMF-Steuerrechner weicht von dem in Haben hinterlegten ab: ${papUrl(jahr)}`,
      "",
      `${standZeile(a)} In \`packages/core/src/lohnsteuer/pap-${jahr}.ts\` steht SHA-256 \`${hinterlegt}\`.`,
      "",
      `Zu tun: das neue XML neben das alte legen und vergleichen (\`diff\`), Werte und Ablauf in \`pap-${jahr}.ts\` bzw. \`pap.ts\` nachziehen, Quelle und SHA-256 aktualisieren, Prüffälle neu abrufen – siehe [Skill jahreswerte](${DOKU_PAP}). Gilt die Änderung erst ab einem Monat, braucht Haben beide Fassungen.`,
    ].join("\n"),
  });
