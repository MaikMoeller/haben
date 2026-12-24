import { type KontaktSteuer, zahlungsVorgabe } from "@haben/core";
import { type Dispatch, type SetStateAction, useState } from "react";
import { linesInLanguage } from "../lib/editor-lines.ts";
import { steuerBeiKundenwechsel, vorgewaehlterAnsprechpartner } from "../lib/invoice.ts";
import type { ContactPersonOption } from "./ContactPersonField.tsx";
import { steuerVorgabeHinweis } from "./ContactSteuerVorgabe.tsx";
import type { FormState } from "./RecurringFormParts.tsx";
import type { LineState } from "./RecurringLines.tsx";

/** Was eine Vorlage vom Kunden übernimmt */
export type VorlageVorgaben = Partial<KontaktSteuer> & { paymentTermDays?: number | null; language?: "de" | "en" | undefined };

/**
 * Umsatzsteuer (#2512) und Zahlungsziel (#2585) einer Vorlage beim Kundenwechsel, wie im Rechnungseditor: In einer neuen
 * Vorlage folgen sie der Vorgabe des Kunden; selbst gewählt oder schon an der gespeicherten Vorlage bleiben sie, jedes für
 * sich. `setAbschnitte` ersetzt `set` für die Abschnitte, damit eine Änderung an Umsatzsteuer, Vorschrift, Hinweis oder
 * Zahlungsziel sie festhält. Das Skonto wählt erst jede erzeugte Rechnung (runOne in rechnungen/recurring.ts), ebenso die
 * Sprache: `language` ist die des Kunden, und Positionen aus dem Katalog wechseln mit ihr (#2150, #3826).
 * Der Ansprechpartner gehört zum Kunden und wechselt deshalb immer mit, auch in einer gespeicherten Vorlage (#3465), mit der
 * Vorauswahl wie in Rechnung und Angebot (vorgewaehlterAnsprechpartner)
 */
export function useVorlageSteuer({
  gespeichert,
  contacts,
  contactPersons,
  articles,
  kleinunternehmer,
  firmenZahlungsziel,
  v,
  set,
  setLines,
}: {
  /** Die Vorlage hat schon einen Kunden, ist also gespeichert */
  gespeichert: boolean;
  contacts: readonly ({ id: string } & VorlageVorgaben)[];
  contactPersons: readonly ContactPersonOption[];
  articles: Parameters<typeof linesInLanguage>[1];
  kleinunternehmer: boolean;
  /** Zahlungsziel aus den Firmendaten, für Kunden ohne eigenes */
  firmenZahlungsziel: number;
  v: FormState;
  set: (patch: Partial<FormState>) => void;
  setLines: Dispatch<SetStateAction<LineState[]>>;
}) {
  const [steuerFest, setSteuerFest] = useState(gespeichert);
  const [zielFest, setZielFest] = useState(gespeichert);
  /** Der zuletzt gewählte Kunde: Gerade angelegt steht er erst nach dem Neuladen in `contacts`, danach gilt sein Stand dort */
  const [gewaehlt, setGewaehlt] = useState<VorlageVorgaben | undefined>(undefined);
  const language = (contacts.find((c) => c.id === v.contactId) ?? gewaehlt)?.language ?? "de";

  function setAbschnitte(patch: Partial<FormState>) {
    if ("taxTreatment" in patch || "taxDetails" in patch || "exemptionReason" in patch) setSteuerFest(true);
    if ("paymentTermDays" in patch) setZielFest(true);
    set(patch);
  }

  function chooseContact(contactId: string, chosen: VorlageVorgaben | undefined = contacts.find((c) => c.id === contactId)) {
    if (contactId === v.contactId) return;
    const sprache = chosen?.language ?? "de";
    // Aus der jeweils anderen Sprache: Nach dem Bearbeiten des Kunden können die Texte noch in der alten stehen
    setLines((prev) => linesInLanguage(prev, articles, sprache === "en" ? "de" : "en", sprache));
    setGewaehlt(chosen);
    const firma = { paymentTermDays: firmenZahlungsziel, skonto: [] };
    const ziel = zielFest ? {} : { paymentTermDays: String(zahlungsVorgabe(firma, { ...chosen, skonto: null }).paymentTermDays) };
    const neu = { contactId, contactPersonId: vorgewaehlterAnsprechpartner(contactPersons, contactId), ...ziel };
    if (steuerFest) return set(neu);
    // Die Sätze der Positionen bleiben: 0 % setzt erst das Lesen (parseLine), danach gilt wieder der Satz des Artikels
    const { lines: _lines, ...steuer } = steuerBeiKundenwechsel(chosen, kleinunternehmer, v.taxTreatment, []);
    set({ ...neu, ...steuer });
  }

  /** Unter „Kunde“: Die Vorgabe passt nicht mehr zur Kleinunternehmerregelung (#3502); nicht, wenn die Umsatzsteuer feststeht */
  const vorgabeHinweis = steuerFest ? undefined : steuerVorgabeHinweis(contacts.find((c) => c.id === v.contactId)?.taxTreatment, kleinunternehmer);

  return { setAbschnitte, chooseContact, vorgabeHinweis, language };
}
