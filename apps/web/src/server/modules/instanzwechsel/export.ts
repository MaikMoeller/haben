import { asc, ne } from "drizzle-orm";
import { ausblendungLesen } from "../../../lib/bereiche.ts";
import { readAppVersion } from "../../db/app-version.ts";
import { db, schema } from "../../db/index.ts";
import { loadFile } from "../../storage.ts";
import { today } from "../../today.ts";
import { tagsOfContacts } from "../tags/index.ts";
import { auswahl, FELDER } from "./felder.ts";
import { SETTINGS_EXPORT_FORMAT, SETTINGS_EXPORT_VERSION } from "./format.ts";
import { fileRef, withChecksum } from "./integritaet.ts";
import { settingsZip } from "./zip.ts";

/*
 * Einstellungen und Stammdaten als ZIP für eine neue Instanz (#488): etwa nach dem Testen, um im neuen Geschäftsjahr
 * mit frischer Datenbank, aber ohne neue Einrichtung zu beginnen. Was mitgeht und was nicht, steht in felder.ts. Die
 * Daten stehen in `einstellungen.json`, Logo, Briefpapier und Standardanhänge als Dateien daneben, je mit SHA-256 in der
 * JSON, die selbst eine Prüfsumme trägt (integritaet.ts, zip.ts). Das ZIP enthält persönliche Angaben, Steuernummer
 * und Bankverbindung, aber keine Geheimnisse.
 */

export function settingsExportFilename(now = new Date()): string {
  return `Haben-Einstellungen-${today(now)}.zip`;
}

/** Dateiname eines Standardanhangs im ZIP: Nummer vorn, damit gleiche Namen nicht zusammenfallen */
const anhangPfad = (nummer: number, filename: string) => `standardanhaenge/${nummer}-${filename.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80)}`;

/** Dateiname einer eigenen Schrift im ZIP, wie bei den Standardanhängen mit Nummer vorn */
const schriftPfad = (nummer: number, filename: string) => `schriften/${nummer}-${filename.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80)}`;

export async function exportSettingsZip(now = new Date()): Promise<Uint8Array> {
  const { datei, dateien } = await exportSettings(now);
  return settingsZip(datei, dateien, now);
}

/**
 * Die JSON und die Dateien für daneben. Liest alles aus einem Stand, damit etwa ein Textbaustein nicht auf einen
 * Kontakt zeigt, der in der Datei fehlt
 */
export async function exportSettings(now = new Date()) {
  const dateien: Record<string, Uint8Array> = {};
  const ablegen = (pfad: string, bytes: Uint8Array) => {
    dateien[pfad] = bytes;
    return fileRef(pfad, bytes);
  };
  const datei = await db.transaction(
    async (tx) => {
      const f = FELDER;
      const [firma] = await tx.select(auswahl(f.company)).from(schema.company);
      const [einrichtung] = await tx.select(auswahl(f.einrichtung)).from(schema.einrichtung);
      const profile = await tx.select(auswahl(f.letterheadProfiles)).from(schema.letterheadProfiles).orderBy(asc(schema.letterheadProfiles.name));
      const schriften = await tx.select(auswahl(f.customFonts)).from(schema.customFonts).orderBy(asc(schema.customFonts.filename), asc(schema.customFonts.id));
      const layouts = await tx.select(auswahl(f.belegLayouts)).from(schema.belegLayouts).orderBy(asc(schema.belegLayouts.name));
      const units = await tx.select(auswahl(f.units)).from(schema.units).orderBy(asc(schema.units.label));
      const articles = await tx.select(auswahl(f.articles)).from(schema.articles).orderBy(asc(schema.articles.description), asc(schema.articles.id));
      const bankverbindungen = await tx
        .select(auswahl(f.bankverbindungen))
        .from(schema.bankverbindungen)
        .orderBy(asc(schema.bankverbindungen.bezeichnung), asc(schema.bankverbindungen.id));
      const contacts = await tx.select(auswahl(f.contacts)).from(schema.contacts).orderBy(asc(schema.contacts.name), asc(schema.contacts.id));
      // Tags je Kontakt als Namen (#2377); der Import legt sie über das Kontaktformular wieder an
      const tagsJeKontakt = await tagsOfContacts(
        contacts.map((contact) => contact.id),
        tx,
      );
      const contactPersons = await tx
        .select(auswahl(f.contactPersons))
        .from(schema.contactPersons)
        .orderBy(asc(schema.contactPersons.contactId), asc(schema.contactPersons.name), asc(schema.contactPersons.id));
      const contactNotes = await tx
        .select(auswahl(f.contactNotes))
        .from(schema.contactNotes)
        .orderBy(asc(schema.contactNotes.contactId), asc(schema.contactNotes.createdAt), asc(schema.contactNotes.id));
      const textBlocks = await tx.select(auswahl(f.textBlocks)).from(schema.textBlocks).orderBy(asc(schema.textBlocks.name), asc(schema.textBlocks.id));
      const ownAccounts = await tx.select(auswahl(f.ownAccounts)).from(schema.ownAccounts).orderBy(asc(schema.ownAccounts.account));
      // Das Austauschformat setzt einen eigenen Absender voraus. Die Absenderadresse der Instanz wird nie exportiert.
      const [mail] = await tx.select(auswahl(f.mailSettings)).from(schema.mailSettings).where(ne(schema.mailSettings.transport, "instance"));
      const anhaenge = await tx
        .select(auswahl(f.quoteDefaultAttachments))
        .from(schema.quoteDefaultAttachments)
        .orderBy(asc(schema.quoteDefaultAttachments.createdAt), asc(schema.quoteDefaultAttachments.id));
      const customPages = await tx.select(auswahl(f.customPages)).from(schema.customPages).orderBy(asc(schema.customPages.name));
      const [verfahrensdoku] = await tx.select(auswahl(f.procedureDetails)).from(schema.procedureDetails);
      const vatFrequencies = await tx
        .select(auswahl(f.vatFrequencies))
        .from(schema.vatFrequencies)
        .orderBy(asc(schema.vatFrequencies.year), asc(schema.vatFrequencies.fromMonth));
      return withChecksum({
        format: SETTINGS_EXPORT_FORMAT,
        version: SETTINGS_EXPORT_VERSION,
        exportedAt: now.toISOString(),
        appVersion: readAppVersion(),
        company: firma ?? null,
        // Wie es gilt, auch wenn die Zeile noch die Namen eines älteren Stands trägt (lib/bereiche.ts)
        einrichtung: einrichtung ? { ...einrichtung, ausgeblendeteBereiche: ausblendungLesen(einrichtung.ausgeblendeteBereiche) } : null,
        // Logo und Briefpapier je Profil als Datei daneben (#245); logo und background nennen ältere Dateien
        letterheadProfiles: profile.map(({ logo, logoFormat, background, backgroundFormat, ...profil }, i) => ({
          ...profil,
          logo: logo && logoFormat ? { format: logoFormat, ...ablegen(`profil-${i + 1}-logo.${logoFormat}`, logo) } : null,
          background:
            background && backgroundFormat ? { format: backgroundFormat, ...ablegen(`profil-${i + 1}-briefpapier.${backgroundFormat}`, background) } : null,
        })),
        logo: null,
        background: null,
        fonts: schriften.map(({ filename, font }, i) => ({ filename, ...ablegen(schriftPfad(i + 1, filename), font) })),
        layouts,
        units,
        articles,
        bankverbindungen,
        contacts: contacts.map((contact) => ({ ...contact, tags: (tagsJeKontakt.get(contact.id) ?? []).map((tag) => tag.name) })),
        contactPersons,
        contactNotes,
        textBlocks,
        ownAccounts,
        mail: mail ?? null,
        quoteDefaultAttachments: await Promise.all(
          anhaenge.map(async ({ sha256, ...anhang }, i) => ({ ...anhang, ...ablegen(anhangPfad(i + 1, anhang.filename), await loadFile(sha256)) })),
        ),
        customPages,
        procedureDetails: verfahrensdoku ?? null,
        vatFrequencies,
      });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  return { datei, dateien };
}
