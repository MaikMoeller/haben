---
title: "REST-API: Fremdsystem, Nummernkreise, Vorlagen"
description: >-
  Rechnungen aus einem Fremdsystem einliefern, Nummernkreise lesen und Vorlagen für wiederkehrende Rechnungen
  über die REST-API pflegen.
---

# Fremdsystem, Nummern, Vorlagen

Adresse, Fehler und Grenzen: [Grundlagen](api-grundlagen.md). Rechte: [Einrichten](api.md#einrichten). `HABEN`, `TOKEN` sowie Ändern und Löschen: [Beispiele](api-beispiele.md#beispiele).

## Ausgangsrechnungen aus einem Fremdsystem

Schreibt ein anderes Programm deine Rechnungen mit eigener Nummer, etwa ein Shop oder eine Praxissoftware, liefert es das PDF oder die reine E-Rechnung als XML mit `POST /rechnungen/extern` ein. Die Datei wartet dann in Haben auf der Seite **Rechnungen** unter **Zu übernehmen**, mit dem Namen des Tokens als Quelle; übernommen und gebucht wird dort mit demselben Formular wie beim Hochladen oder, für eindeutige E-Rechnungen, mit einer Bestätigung für alle ([Rechnungen aus einem Fremdsystem](rechnungen-fremdsystem.md#rechnungen-aus-einem-fremdsystem)).

```sh
curl -s -X POST "$HABEN/rechnungen/extern" -H "Authorization: Bearer $TOKEN" -F "datei=@Rechnung-SHOP-1042.pdf" \
  -F 'angaben={"number":"SHOP-1042","issueDate":"2026-11-30","dueDate":"2026-12-14","contactId":"7d1e…","taxes":[{"rate":1900,"net":10000,"tax":1900}]}'
```

- **Datei:** ein PDF oder eine E-Rechnung in XML (CII oder UBL) je Anfrage im Feld `datei` oder `file`, höchstens 20 MB; alles andere ergibt `415`, auch XML, das keine E-Rechnung ist. Ist oder enthält die Datei eine E-Rechnung, liest Haben die Angaben daraus.
- **Angaben** (optional, JSON im Feld `angaben`) füllen das Formular für ein PDF ohne E-Rechnung vor:

    - `number`, `issueDate`, `dueDate`, `serviceFrom`, `serviceTo`, `contactId`, `taxTreatment`; `contactId` darf auch ein [Sammelkontakt](rechnungen-fremdsystem-kunden.md#sammelkontakt-für-privatkunden) sein (`isSammelkontakt` bei `/kontakte`, nur für Kunden);
    - `art: "gutschrift"`, wenn der Kunde die Rechnung als [Gutschrift](rechnungen-fremdsystem-kunden.md#erhaltene-gutschrift) ausgestellt hat; eine E-Rechnung vom Typ 389 erkennt Haben auch ohne die Angabe, bei anderen Rechnungstypen zählt sie;
    - `buyerContact` mit `name`, `ustId`, `strasse`, `plz`, `ort`, `land`, `email`: Anschrift des Kunden für „Neuen Kunden anlegen“, bei einer Gutschrift die des Ausstellers; bei einem Sammelkontakt der [Empfänger](rechnungen-fremdsystem-kunden.md#empfänger), wenn die Datei keine E-Rechnung enthält;
    - `taxes` mit `rate` in Basispunkten (0, 700 oder 1900), `net` und `tax` in Cent, jeden Satz einmal;
    - für den Bankabgleich `buyerOrderReference` (Bestellnummer, BT-13) und `sellerOrderReference` (Auftragsnummer, BT-14) mit höchstens 100 Zeichen und `paymentReference` (Verwendungszweck, BT-83) mit höchstens 140;
    - `assetDisposal: true` für einen [Verkauf aus dem Anlagevermögen](rechnungen-steuerhinweise.md#verkauf-aus-dem-anlagevermögen);
    - `sentOn` und `sentChannel`, wenn die Rechnung schon beim Kunden ist ([Versand melden](api-festschreiben.md#versand-melden));
    - `euConsumer` bei einem Kunden in einem anderen EU-Land, wie in [`taxDetails` eines Entwurfs](api-rechnungen.md#umsatzsteuer-und-gesamtumsatz);
    - `kost1` und `kost2`: Kennung einer [Kostenstelle](buchhaltung-kostenstellen.md) für die ganze Rechnung, etwa `PV_1`. Groß- und Kleinschreibung zählt, ein leeres Feld gilt wie keins. Unbekannt oder archiviert ergibt `422` mit `angaben.kost1` bzw. `angaben.kost2` in `issues`, es wird nichts abgelegt.

    Unbekannte Felder oder ungültige Werte ergeben `400`, auch ein [nicht druckbares Zeichen](rechnungen-fremdsystem.md#zeichen-die-haben-nicht-drucken-kann) in `number`, `buyerOrderReference` oder `sellerOrderReference`, solange du keine eigenen Schriften hochgeladen hast; ein unbekannter Kunde `422` wie bei Entwürfen.

    Bei einer E-Rechnung gilt die Datei; was sie nicht nennt (Fälligkeit, Leistungszeitraum, ein Kunde, der zu einem Kontakt passt, Bestell- und Auftragsnummer, Verwendungszweck, Verkauf aus dem Anlagevermögen, Privatkunde im EU-Ausland, Kostenstellen), kommt aus den Angaben. Die übrigen [Referenznummern](api-rechnungen.md#referenznummern) kommen nur aus der Datei. Was die Angaben anders nennen, steht in `hinweise`, ebenso aus der Nummer entfernte unsichtbare Zeichen und nicht druckbare Zeichen in der E-Rechnung oder im Kundennamen.

- **Storno und Korrektur:** Ein Storno oder eine Rechnungskorrektur zu einer übernommenen Rechnung kommt auf demselben Weg, als E-Rechnung mit Bezug auf die Rechnung (BT-25) und ohne `angaben` (sonst `422`).

  `art` ist `korrektur` mit der Rechnung in `korrigiert` (`id`, `number`), wenn die Datei eine in Haben übernommene Rechnung teilweise mindert, sonst `storno`, mit der Rechnung in `storniert`, sobald Haben sie kennt.

    Was schon beim Einliefern gegen die Übernahme spricht, steht in `hinweise`; ob die Rechnung inzwischen storniert oder ausgebucht ist, prüft erst die Übernahme.
- **Vor dem Start:** Ebenso kommt ein Storno oder eine Rechnungskorrektur zu einer [Rechnung vor dem Start](rechnungen-fremdsystem-storno.md#storno-oder-korrektur-zu-einer-rechnung-vor-dem-start); `art` ist `storno`, `storniert` und `korrigiert` bleiben leer, und ob Haben sie übernimmt, entscheidet erst das Formular unter **Zu übernehmen**. Nach der Übernahme meldet `GET /rechnungen/extern/{id}` sie mit `art: rechnung` und `invoiceId`.
- **Antwort:** `201` mit `id`, `status` (`offen`), `art` (`rechnung`, `storno`, `korrektur` oder ohne E-Rechnung `unbekannt`), `storniert`, `korrigiert`, `hinweise` und `url`. Dieselbe Datei ein zweites Mal ergibt `200` mit dem vorhandenen Eintrag, auch wenn er schon übernommen oder verworfen ist; dessen `angaben` bleiben, wie sie sind.
- **Stand:** `GET /rechnungen/extern/{id}` sagt, ob die Datei noch wartet (`offen`), übernommen ist (`uebernommen`, mit `invoiceId`; die Rechnung selbst liest `GET /rechnungen/{id}` mit `rechnungen:lesen`) oder verworfen (`verworfen`). `herkunft` ist `email`, `api`, `beleg` (aus einer im Beleg-Upload übernommenen Gutschrift) oder `upload` (in Haben [zu mehreren hochgeladen](rechnungen-fremdsystem.md#mehrere-auf-einmal)). Nach einer [zurückgenommenen Übernahme](rechnungen-fremdsystem.md#falsch-übernommen) steht die Datei wieder auf `offen`, und die Rechnung trägt den `listStatus` `storniert`.
- **Liste:** `GET /rechnungen/extern` liefert alle Einträge mit `id`, `status`, `filename`, `herkunft`, `invoiceId`, `createdAt` und `url`, die neuesten zuerst. `status` und `herkunft` grenzen ein; mit `status=offen` nennt `total`, wie viele noch warten. `art`, `storniert`, `korrigiert` und `hinweise` hat nur der einzelne Stand. Ein Token mit `rechnungen:extern` sieht damit auch die Dateinamen aus Postfach, Belegen und dem Hochladen in Haben.
- **Versand:** Verschickt dein Programm die Mail erst nach dem Einliefern, [meldest du sie nach](api-festschreiben.md#versand-melden).
- **Belegart:** `documentType` ist bei `GET /rechnungen` und `GET /rechnungen/{id}` `gutschrift` für eine übernommene [Gutschrift](rechnungen-fremdsystem-kunden.md#erhaltene-gutschrift) des Kunden, sonst `null`; `kind` bleibt `rechnung`.
- **Verwendungszweck:** `GET /rechnungen` und `GET /rechnungen/{id}` nennen ihn als `paymentReference`. Bei eigenen Rechnungen ist er leer, und `POST /rechnungen` nimmt ihn nicht an: Deren E-Rechnung nennt als Verwendungszweck die Rechnungsnummer.

## Nummernkreise

Vergibt ein anderes Programm Nummern im selben Format wie Haben, fragt es vorher den Stand ab. Beide Endpunkte zeigen nur eine **Vorschau**: Sie reservieren nichts, und die nächste Nummer kann sich noch ändern.

```sh
curl -s "$HABEN/rechnungen/nummernkreis?date=2027-03-01" -H "Authorization: Bearer $TOKEN"
```

```json
{
  "date": "2027-03-01",
  "format": "RE-{JJJJ}-{NNNN}",
  "running": false,
  "monthly": false,
  "perCustomer": false,
  "circle": 2027,
  "last": 41,
  "next": "RE-2027-0042",
  "lastInvoice": { "number": "RE-2027-0041", "issueDate": "2027-02-26" }
}
```

- **Rechnungen:** `date` ist das Rechnungsdatum (Vorgabe heute), `monthly` zeigt den monatlichen Neustart an, `circle` ist `0` bei `running: true`, das Kalenderjahr bei einem jährlichen Zähler oder Kalenderjahr × 12 + Monat bei `monthly: true`. `last` ist der Stand des [Zählers](einrichtung-nummern.md#zähler) und `lastInvoice` die zuletzt in Haben festgeschriebene Rechnung des Kreises.

    Eine von Hand gesetzte nächste Nummer oder eine übernommene Fremdrechnung mit höherer Nummer im eigenen Format hebt `last` darüber.
- **Selbst mitzählen:** Eine eingelieferte Rechnung ändert `next` erst beim Übernehmen. Schreibt Haben vorher eine eigene Rechnung fest, bekommt sie dieselbe Nummer, und das Übernehmen scheitert. Dein Programm zählt hinter seinen vergebenen Nummern weiter, solange `next` nicht höher ist, und du übernimmst vor dem Festschreiben. Serienvorlagen, die selbst festschreiben, warten nicht. Ganz vermeidet das nur ein eigenes Format, etwa `SHOP-1042`.
- **Schon vergeben:** Nach einem Wechsel von Format oder Zähler kann es `next` schon geben. Das Festschreiben lehnt die Nummer dann ab; setze eine höhere: in den Einstellungen, beim Zähler je Kunde auf der Seite des Kontakts.
- **Zähler je Kunde:** Ist `perCustomer` `true`, liefert `contactId` den Kreis des Kunden. Ohne sie bleibt `{KUNDENNR}` in `next` stehen, und `last` und `lastInvoice` gehören zum früheren gemeinsamen Kreis. Ist `perCustomer` `false`, setzt dein Programm `{KUNDENNR}` selbst ein; `contactId` ergibt dann `422`, ebenso ein unbekannter Kontakt.
- **Kundennummern:** `GET /kontakte/nummernkreis` liefert `format`, `next` (den Zähler), `preview` (die Nummer, die `POST /kontakte` ohne `kundennummer` jetzt vergäbe) und `highest` (die höchste im Format, auch von Hand vergeben oder archiviert).

## Wiederkehrende Rechnungen

`GET /rechnungen/wiederkehrend` listet alle Vorlagen, aktive zuerst, dann nach dem nächsten Termin, bei gleichem Termin nach dem Namen der Vorlage; `contactId` und `status` grenzen die Liste ein. `GET /rechnungen/wiederkehrend/{id}` liefert eine Vorlage. Beide nennen Kunde, Positionen, Intervall, nächsten Termin (`nextDate`), Enddatum, letzte Ausführung (`lastRunAt`) und `status`: `aktiv`, `pausiert` oder `beendet` (Enddatum erreicht).

Für Vorlagen gelten auch [Referenznummern](api-rechnungen.md#referenznummern) und [Umsatzsteuer](api-rechnungen.md#umsatzsteuer-und-gesamtumsatz) der Rechnungsentwürfe.

Jede Rechnung aus einer Vorlage trägt `recurringId` und den Termin `recurringDate`; `GET /rechnungen?recurringId=…` listet alle Rechnungen einer Vorlage. Bei [zusammengefassten Vorlagen](rechnungen-wiederkehrend.md#vorlagen-mit-demselben-termin) nennt `recurringId` die erste; die Liste findet die Rechnung auch unter den anderen.

`POST /rechnungen/wiederkehrend` legt eine [Vorlage](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen) für einen vorhandenen Kunden an. Beispiel für einen Termin alle vier Monate:

```json
{
  "name": "Wartungsvertrag",
  "contactId": "00000000-0000-4000-8000-000000000000",
  "nextDate": "2027-01-31",
  "recurrence": "P4M",
  "lines": [
    { "description": "Servicepauschale", "quantity": 1000, "unit": "Stk.", "unitPrice": 5000, "taxRate": 1900 }
  ]
}
```

`recurrence` ist die Dauer nach ISO 8601. Für Wochen gelten `P1W`, `P2W` und `P4W`. Für Monate und Jahre gilt `PnM` bzw. `PnY` mit einer positiven ganzen Zahl ohne führende Null, etwa `P4M` oder `P3Y`.

Ein ungültiges Intervall lehnt Haben mit `400` ab. Ohne `paymentTermDays` gilt das [Zahlungsziel des Kunden](api-kontakte.md#zahlungsziel-am-kontakt).

`servicePeriod` wählt den [Leistungszeitraum](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen): `laufend` (Vorgabe), `ab`, `folgend`, `vorher`, `vortag`, `bis` oder `keiner`.

Die Antwort `201 Created` enthält die ID und unter `url` den Link zur Vorlage. Öffne die pausierte Vorlage in Haben, prüfe die Daten und aktiviere sie dort. Nach der Aktivierung legt Haben zu jedem Termin einen Rechnungsentwurf an.

`PATCH /rechnungen/wiederkehrend/{id}` ändert eine pausierte Vorlage. Sende die Felder, die du ändern willst, etwa `{"name":"Neuer Name"}`. `lines` ersetzt alle Positionen und nimmt wie beim Anlegen `customFields` zu [Pflichtfeldern](rechnungen-artikel.md#pflichtfelder), `"endDate": null` entfernt das Enddatum.

Je nach Steuerbehandlung leitet Haben die Preisart und den Befreiungshinweis ab. Ablaufmodus, E-Mail-Versand und [Ansprechpartner](kontakte-ansprechpartner.md#ansprechpartner) stellst du in Haben ein; mit einem anderen Kunden (`contactId`) hat die Vorlage keinen Ansprechpartner mehr. Die Antwort `200 OK` enthält `id`, `active: false` und `url`.

Für eine aktive Vorlage meldet Haben `409 Conflict`. Beim Ersetzen der `lines` einer pausierten Vorlage mit eigenen Kostenstellen oder **Ohne Kostenstelle** meldet Haben `422 Unprocessable Content`. Die Kostenstellen bearbeitest du in Haben. Andere Felder dieser pausierten Vorlage kannst du weiterhin über `PATCH` ändern.

`DELETE /rechnungen/wiederkehrend/{id}` löscht eine Vorlage und antwortet mit `204 No Content`. Solange eine daraus erzeugte Rechnung oder ein Entwurf vorhanden ist, meldet Haben `409 Conflict`. Die [Anhänge der Vorlage](rechnungen-wiederkehrend.md#anhänge-an-der-vorlage) zeigt die API nicht; sie gehen beim Löschen mit. Fehlt die Vorlage, antworten alle Endpunkte mit `{id}` mit `404 Not Found`.
