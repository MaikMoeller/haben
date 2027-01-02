import { z } from "zod";
import { jeReferenz, type ReferenzWerte } from "../../../lib/referenzen.ts";
import { referenceFieldsSchema } from "../rechnungen/index.ts";

/** Referenzen BT-11 bis BT-19 (#389, #688) in der REST-API: dieselben Felder an Rechnung, Angebot, Auftragsbestätigung und Vorlage */
const BESCHREIBUNG: Record<keyof ReferenzWerte, string> = {
  buyerOrderReference: "Bestellnummer des Kunden, in der E-Rechnung BT-13",
  sellerOrderReference: "Eigene Auftragsnummer, in der E-Rechnung BT-14",
  despatchAdviceReference: "Lieferscheinnummer, in der E-Rechnung BT-16",
  projectReference: "Projektnummer, in der E-Rechnung BT-11",
  contractReference: "Vertragsnummer, in der E-Rechnung BT-12",
  receivingAdviceReference: "Wareneingangsnummer des Kunden, in der E-Rechnung BT-15",
  tenderReference: "Nummer der Ausschreibung oder des Loses, in der E-Rechnung BT-17",
  invoicedObjectIdentifier: "Kennung des Abrechnungsobjekts, etwa eine Zählernummer, in der E-Rechnung BT-18",
  invoicedObjectScheme:
    "Kennungsschema zu invoicedObjectIdentifier als Code aus UNTDID 1153, z. B. MG = Zählernummer, in der E-Rechnung BT-18-1; ohne Kennung entfällt es",
  buyerAccountingReference: "Buchungsreferenz des Kunden, etwa seine Kostenstelle, in der E-Rechnung BT-19",
};

/** Was aus dem Kontakt kommt, wenn der Aufruf es nicht nennt */
const VOM_KONTAKT: readonly string[] = ["buyerOrderReference", "contractReference"];

/** Eingabe ohne Vorgabe: Beim Anlegen setzt der Server eigene, beim Ändern bleibt eine ungenannte Referenz stehen */
export const referenzEingabe = jeReferenz((feld) =>
  referenceFieldsSchema[feld].removeDefault().describe(`${BESCHREIBUNG[feld]}; leer = keine${VOM_KONTAKT.includes(feld) ? ". Vorgabe vom Kontakt" : ""}`),
);

/** Felder einer Auftragsbestätigung mit ihrer Beschreibung; `ohne` sagt, was gilt, wenn der Aufruf eines nicht nennt */
export const referenzenBeschrieben = <T extends z.ZodType>(felder: Record<keyof ReferenzWerte, T>, ohne: string) =>
  jeReferenz((feld) => felder[feld].describe(`${BESCHREIBUNG[feld]}; leer = keine, ${ohne}`));

export const referenzAusgabe = jeReferenz((feld) => z.string().describe(`${BESCHREIBUNG[feld]}; leer = keine`));
