import {
  amountError,
  compactIban,
  emailText,
  formatiereUstId,
  type KommunikationEintrag,
  parseEuro,
  parsePersonenkonto,
  type PersonenkontoRolle,
  telefonText,
  vatTerritoriesFor,
} from "@haben/core";
import { gueltigesZahlungsziel, ZAHLUNGSZIEL_FEHLER } from "../lib/invoice.ts";
import { land as installationsland } from "../lib/land.ts";
import type { ContactInput } from "../server/modules/stammdaten/index.ts";
import { feldFehler } from "./ContactWeitereAngaben.tsx";
import { parseSkontoRows, type SkontoRow } from "./SkontoFields.tsx";

// Auswertung des Kontaktformulars (ContactForm) beim Speichern

/**
 * Die Eingaben des Formulars, wie sie gespeichert werden, oder der erste Fehler, den schon der Browser erkennt. `bisher` ist die
 * IBAN beim Öffnen: Unverändert geht sie nicht mit, sonst drehte ein offen gebliebener Dialog einen Wechsel der bevorzugten
 * Bankverbindung zurück (#915).
 */
export function kontaktEingaben(
  form: FormData,
  ownSkonto: boolean,
  skontoRows: SkontoRow[],
  kommunikation: KommunikationEintrag[],
  bisher?: string | null,
): ContactInput | Error {
  const text = (name: keyof ContactInput) => String(form.get(name) ?? "").trim();
  const format = text("defaultFormat");
  const isCustomer = form.get("isCustomer") === "on";
  const isSupplier = form.get("isSupplier") === "on";
  const skonto = parseSkontoRows(skontoRows);
  // Ein ausgeblendetes Feld (Rolle nicht gewählt) und eine Nummer, die erst der Server vergibt, gehen nicht mit (#1439)
  const vergeben = personenkontenZuVergeben(form);
  const debitor = isCustomer && !vergeben.includes("debitor") ? parsePersonenkonto("debitor", text("debitorNr")) : null;
  const kreditor = isSupplier && !vergeben.includes("kreditor") ? parsePersonenkonto("kreditor", text("kreditorNr")) : null;
  const rate = text("hourlyRateCents") === "" ? null : parseEuro(text("hourlyRateCents"));
  const fields = textFields(text);
  const iban = compactIban(text("iban"));
  const ibanGeaendert = bisher === undefined || iban !== compactIban(bisher ?? "");
  if (!isCustomer && !isSupplier) return new Error("Ein Kontakt ist Kunde oder Lieferant oder beides.");
  if (debitor && !debitor.ok) return feldFehler("debitorNr", debitor.error);
  if (kreditor && !kreditor.ok) return feldFehler("kreditorNr", kreditor.error);
  if (text("hourlyRateCents") !== "" && (rate === null || rate < 0)) return feldFehler("hourlyRateCents", amountError("den Stundensatz", 9_500));
  const ziel = text("paymentTermDays");
  if (ziel !== "" && !gueltigesZahlungsziel(ziel)) return feldFehler("paymentTermDays", ZAHLUNGSZIEL_FEHLER);
  if (ownSkonto && !skonto.valid) return feldFehler("skonto", "Skonto: je Stufe einen Satz (z. B. 2) und eine Frist in Tagen angeben.");
  return {
    ...fields,
    kommunikation,
    email: emailText(kommunikation),
    telefon: telefonText(kommunikation),
    vatTerritory: form.get("vatTerritoryConfirmed") === "ja" ? (vatTerritoriesFor(fields.land).find((id) => id === text("vatTerritory")) ?? null) : null,
    defaultFormat: format ? (format as ContactInput["defaultFormat"]) : null,
    language: text("language") === "en" ? "en" : "de",
    paymentTermDays: ziel === "" ? null : Number(ziel),
    skonto: ownSkonto ? skonto.stufen : null,
    isCustomer,
    isSupplier,
    isSammelkontakt: isCustomer && form.get("isSammelkontakt") === "on",
    ...(debitor ? { debitorNr: debitor.value } : {}),
    ...(kreditor ? { kreditorNr: kreditor.value } : {}),
    hourlyRateCents: rate,
    // Auf der Kontaktseite stehen die IBANs in ihrer eigenen Karte (#915); dann lässt das Formular sie unberührt
    ...(form.has("iban") && ibanGeaendert ? { iban } : {}),
    // Ohne weitere Zahlungskonten steht das Feld nicht da; dann bleibt die Vorgabe, wie sie ist
    ...(form.has("bankverbindungId") ? { bankverbindungId: text("bankverbindungId") || null } : {}),
    // Ebenso das Markenprofil (#245), erst ab dem zweiten Profil
    ...(form.has("letterheadProfileId") ? { letterheadProfileId: text("letterheadProfileId") || null } : {}),
    // Ebenso die Umsatzsteuer-Vorgabe (#2512), die nur auf der Kontaktseite steht, und die Tags (#2377)
    ...(form.has("taxTreatment") ? steuerVorgabe(text("taxTreatment"), text("taxExemption")) : {}),
    // Ebenso die Kundenart (#781), die nur bei Kunden steht
    ...(form.has("kundenart") ? { kundenart: text("kundenart") as NonNullable<ContactInput["kundenart"]> } : {}),
    // Und der Vermerk zur E-Rechnung (#4058), der nur bei Lieferanten steht
    ...(form.has("eInvoiceExemption") ? { eInvoiceExemption: (text("eInvoiceExemption") || null) as ContactInput["eInvoiceExemption"] } : {}),
    // Und der Schalter für Zahlungserinnerungen (#4064), der nur bei Kunden steht
    ...(form.has("paymentReminders") ? { paymentReminders: text("paymentReminders") === "ja" } : {}),
    ...(form.has("tags") ? { tags: JSON.parse(text("tags")) as string[] } : {}),
  } satisfies ContactInput;
}

/** Rollen, für die „Nummer vergeben“ gewählt ist (#1439); die Nummer nimmt der Server beim Speichern */
export function personenkontenZuVergeben(form: FormData): PersonenkontoRolle[] {
  const gewaehlt = { debitor: form.get("isCustomer") === "on", kreditor: form.get("isSupplier") === "on" };
  return (["debitor", "kreditor"] as const).filter((rolle) => gewaehlt[rolle] && form.has(`${rolle}NrVergeben`));
}

/** Behandlung und Vorschrift aus den versteckten Feldern von ContactSteuerVorgabe; der Server prüft beide (contactSchema) */
function steuerVorgabe(treatment: string, exemption: string): Pick<ContactInput, "taxTreatment" | "taxExemption"> {
  return {
    taxTreatment: (treatment || null) as ContactInput["taxTreatment"],
    taxExemption: treatment === "steuerfrei" && exemption ? (JSON.parse(exemption) as ContactInput["taxExemption"]) : null,
  };
}

/** Die Textfelder des Formulars, wie sie gespeichert werden: USt-IdNr. ohne Leerzeichen, Land als Code aus der Auswahl */
function textFields(text: (name: keyof ContactInput) => string) {
  return {
    kundennummer: text("kundennummer"),
    name: text("name"),
    adresszusatz: text("adresszusatz"),
    strasse: text("strasse"),
    plz: text("plz"),
    ort: text("ort"),
    land: text("land").toUpperCase() || installationsland.inland,
    ustId: formatiereUstId(text("ustId")),
    leitwegId: text("leitwegId"),
    unsereLieferantennummer: text("unsereLieferantennummer"),
    buyerOrderReference: text("buyerOrderReference"),
    contractReference: text("contractReference"),
    lieferantennummer: text("lieferantennummer"),
    anrede: text("anrede"),
  };
}
