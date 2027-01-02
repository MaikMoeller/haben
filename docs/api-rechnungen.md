---
title: "REST-API: Rechnungsentwürfe anlegen"
description: >-
  Rechnungsentwürfe über die REST-API: bereits bezahlt, Lastschrift, Referenznummern,
  Umsatzsteuer, Rechnungsaustausch und externe Referenz.
---

# Rechnungsentwürfe

Adresse, Fehler und Grenzen: [Grundlagen](api-grundlagen.md). Rechte: [Einrichten](api.md#einrichten). `HABEN`, `TOKEN` sowie Ändern und Löschen: [Beispiele](api-beispiele.md#beispiele).

Anlegen, Felder je Position, Ändern und Löschen: [Beispiele](api-beispiele.md#beispiele). Dazu [Gesamtrabatt, Abschlags- und Schlussrechnung und Anhänge](api-abschlaege.md).

## Bereits bezahlte Rechnungen

Für `POST /rechnungen`, `PATCH /rechnungen/{id}` und [`POST /auftragsbestaetigungen/{id}/rechnung`](api-angebote.md#rechnung-zur-auftragsbestätigung) setzt du `paymentMethod` auf `bereits_bezahlt` und gibst `paidVia` (Zahlungsdienstleister oder `bar`) und `paidOn` (Datum als `JJJJ-MM-TT`) an. Das Zahlungsdatum darf vor dem Rechnungsdatum liegen. Bei `PATCH` bleiben ausgelassene Zahlungsangaben erhalten. Mit `paymentMethod: "ueberweisung"` entfernst du den Vermerk. Ohne Angabe gilt bei neuen Entwürfen Überweisung.

Die Antwort enthält die drei Felder. `paid`, `open` und `listStatus` folgen weiter der tatsächlichen Zahlungszuordnung. Siehe [Bereits bezahlt](rechnungen-zahlungswege.md#bereits-bezahlt).

## Rechnungen mit Lastschrift

Mit `paymentMethod: "lastschrift"` legen `POST /rechnungen` und `PATCH /rechnungen/{id}` einen Entwurf an, den du am Fälligkeitstag per Lastschrift einziehst; Haben erzeugt dafür die Sammeldatei für deine Bank ([Lastschrift](rechnungen-lastschrift.md#lastschrift)).

Das Mandat gibst du in `sepaMandateId` an. Ohne Angabe nimmt Haben das einzige Mandat des Kunden, das am Fälligkeitstag der Rechnung gilt; hat der Kunde keins oder mehrere, antwortet die API mit `422` und nennt den Grund, bei mehreren auch ihre IDs.

Ein genanntes Mandat muss zum Kunden der Rechnung gehören, sonst `422`. Welche Mandate ein Kunde hat und ob sie am Fälligkeitstag gelten, liest `GET /kontakte/{id}/mandate?am=JJJJ-MM-TT` ([Lastschriftmandate](api-kontakte.md#lastschriftmandate)).

Wie im Editor gehen Lastschrift und Skonto nicht zusammen: Ohne `skonto` bleibt es leer, eine Stufe in `skonto` lehnt die API mit `422` ab. Wechselt bei `PATCH` der Kunde und nennst du kein Mandat, gilt wieder das einzige gültige Mandat des neuen Kunden. Mit `paymentMethod: "ueberweisung"` entfällt das Mandat.

Die Antwort enthält `paymentMethod` und `sepaMandateId`.

## Referenznummern

Rechnungs- und Angebotsentwürfe, [Auftragsbestätigungen](api-angebote.md#auftragsbestätigungen) und Vorlagen nehmen die [Referenznummern](rechnungen-angaben.md#referenznummern) nach EN 16931 an, je höchstens 100 Zeichen, leer heißt keine:

| Feld | EN 16931 |
| --- | --- |
| `buyerOrderReference` | BT-13, Bestellung des Käufers |
| `contractReference` | BT-12, Vertrag |
| `projectReference` | BT-11, Projekt |
| `sellerOrderReference` | BT-14, eigener Auftrag |
| `despatchAdviceReference` | BT-16, Lieferschein |
| `receivingAdviceReference` | BT-15, Wareneingang |
| `tenderReference` | BT-17, Ausschreibung oder Los |
| `invoicedObjectIdentifier` | BT-18, Abrechnungsobjekt; dazu `invoicedObjectScheme` (BT-18-1), ein Code aus UNTDID 1153 wie `AVE` |
| `buyerAccountingReference` | BT-19, Buchungsreferenz des Käufers |

- `PATCH` ändert nur, was du nennst.
- `buyerOrderReference` und `contractReference` gibt es auch am Kontakt, als [Vorgabe](kontakte-rechnungen.md#bestellung-und-vertrag). Ein neuer Entwurf und eine neue Vorlage nehmen sie, wenn du das Feld weglässt; ein leerer Text lässt die Nummer weg.
- Mit einem anderen Kunden im `PATCH` bekommt eine leere Nummer und eine, die der Vorgabe des bisherigen gleicht, die des neuen.

Die externe Referenz (unten) bleibt davon getrennt; soll die Bestellnummer der Plattform auf der Rechnung stehen, schick sie zusätzlich als `buyerOrderReference` oder `sellerOrderReference`.

Weitere Felder an Rechnungs- und Angebotsentwürfen, beschrieben in der OpenAPI: `deliveryAddress` ([Lieferanschrift](rechnungen-angaben.md#lieferanschrift); die gespeicherten [Lieferanschriften](kontakte-ansprechpartner.md#lieferanschriften) am Kontakt nimmt ein Entwurf aus der API nicht von selbst), `propertyRetention` ([Aufbewahrungshinweis](rechnungen-steuerhinweise.md#aufbewahrungshinweis-bei-grundstücksleistungen)) und `attachmentsInEInvoice` ([Anhänge in der E-Rechnung](rechnungen-versenden.md#anhänge-in-der-e-rechnung)). Für alle gilt: `PATCH` ohne das Feld behält den Wert.

Angebote nehmen außerdem [laufende Positionen](angebote-positionen.md#laufende-leistungen) an: `recurring: true` an der Position, dazu `recurrence` (ISO 8601, etwa `P1M`) und freiwillig `minTermMonths` und `noticePeriod`. `net` und `gross` enthalten sie nicht.

## Umsatzsteuer und Gesamtumsatz

`taxTreatment` bestimmt die [Umsatzsteuer-Behandlung](rechnungen-umsatzsteuer.md#umsatzsteuer-auf-der-rechnung), `taxDetails` die ausdrücklich geprüfte Zuordnung für den ganzen Beleg: Befreiungsvorschrift, Hilfsumsatz für den [Gesamtumsatz nach § 19 UStG](auswertungen-gesamtumsatz.md#gesamtumsatz-nach--19-ustg), Leistungsort, Verkauf von Anlagevermögen und Privatkunde in einem anderen EU-Land. Beispiel für Unterricht nach § 4 Nr. 21 UStG:

```json
{
  "taxTreatment": "steuerfrei",
  "taxDetails": {
    "exemption": { "number": "21" },
    "ancillary": null,
    "foreignPlace": null,
    "assetDisposal": false
  }
}
```

Ohne `taxTreatment` beginnt ein neuer Entwurf (`POST /rechnungen`, `POST /angebote`, `POST /rechnungen/wiederkehrend`) mit der [Umsatzsteuer des Kunden](rechnungen-umsatzsteuer.md#umsatzsteuer-vom-kunden), sonst mit der aus den Firmendaten. Mit der des Kunden setzt Haben alle Positionen auf den festen Satz der Behandlung, bei § 13b also auf 0 %. Am Kontakt:

- `taxTreatment` ist die Vorgabe (`null`: wie in den Firmendaten), bei `steuerfrei` steht die Vorschrift in `taxExemption`, etwa `{"number": "21"}`.
- Ein `PATCH` mit nur einem der beiden Felder lässt das andere, wie es ist; eine Vorschrift zu einer anderen Behandlung speichert Haben nicht.
- `nicht_steuerbar` (Schadensersatz oder Mahnkosten) betrifft einen einzelnen Vorgang und ist als Vorgabe gesperrt wie in der Oberfläche: `POST` und `PATCH /kontakte` lehnen es mit `400` ab, im Beleg bleibt es wählbar. War es an einem Kontakt schon gespeichert, wirkt es nicht, `GET` zeigt `null`, und beim nächsten Speichern des Kontakts fällt es weg.

Den Leistungsort in `foreignPlace` musst du selbst geprüft haben: Die Kundenanschrift ersetzt diese Prüfung nicht, und änderst du den Ort, bestätigst du die Behandlung neu. Ausländische Steuersätze, One-Stop-Shop und § 19a UStG sind nicht enthalten. Fehlende Angaben bleiben in der Gesamtumsatz-Auswertung ungeklärt; beim Festschreiben gelten dieselben Prüfungen wie im Editor, einschließlich der Kleinunternehmer-Sperren.

Bei Kunden in einem anderen EU-Land sagt `euConsumer` in `taxDetails`, ob ein [Privatkunde](rechnungen-eu-privatkunden.md) die Rechnung bekommt und wofür, etwa `"euConsumer": { "isPrivateCustomer": true, "supplyKind": "electronic_or_distance" }`. `supplyKind` ist `electronic_or_distance` (Digital oder Versand), `virtual_event` (Live online), `other_supply` (Andere Leistung) oder `null` (offen), bei `isPrivateCustomer: false` immer `null`.

Ohne `euConsumer` bleibt die Rechnung ungeklärt. Wechselt `contactId` ohne neue `taxDetails`, entfällt die Antwort, auch an Angeboten und wiederkehrenden Rechnungen.

## Rechnungsaustausch

Ein Rechnungsentwurf kann in `replacesInvoiceId` eine frühere festgeschriebene Rechnung nennen, die er ersetzt; sie muss beim Festschreiben storniert sein, und Kunde, Leistung, Steuer und Beträge müssen übereinstimmen. Eine Rechnung zur Auftragsbestätigung oder [aus Lieferscheinen](lieferscheine.md#rechnung-aus-lieferscheinen) ersetzt du nur in Haben (sonst `409`).

## Externe Referenz: eine Rechnung je Bestellung

Ein Rechnungsentwurf kann eine externe Referenz tragen: `externalSource` ist die Plattform (Kleinbuchstaben, Ziffern, `.`, `-`, `_`, etwa `etsy` oder `ebay`; `fremdsystem` ist reserviert für [übernommene Rechnungen](api-weitere-rechnungen.md#ausgangsrechnungen-aus-einem-fremdsystem), `appstore` und `googleplay` für die Entwürfe aus den Store-Abrechnungen), `externalId` die Bestellnummer dort. Beide gibt es nur zusammen, und zu jeder Referenz gibt es höchstens eine Rechnung, die nicht storniert ist. [Entwürfe eines KI-Assistenten](ki-assistenten-aufgaben.md#entwürfe-für-rechnungen-und-angebote) tragen `_haben-ki-assistent`; diese Plattform lässt sich nicht setzen.

- **Kein Duplikat:** Schickt ein Workflow dieselbe Bestellung ein zweites Mal, legt Haben nichts an, solange die Rechnung nicht storniert ist, sondern antwortet mit `200` und der vorhandenen Rechnung, unverändert. Neu angelegt heißt `201`. Das gilt auch, wenn zwei Anfragen gleichzeitig kommen.
- **Rechnung zur Bestellung finden:** `GET /rechnungen?externalSource=etsy&externalId=3141592653` liefert die jüngste Rechnung mit dieser Referenz, auch wenn sie storniert ist. Filter wie `status` gelten für diese eine: Ist sie ein Entwurf, liefert `status=final` nichts. Ältere, stornierte findest du mit `externalSource` allein; jede Rechnung nennt ihre `externalId`.
- **Die Referenz gehört zum Vorgang:** Sie lässt sich nach dem Anlegen nicht ändern. Wird der Entwurf gelöscht, ist sie wieder frei. Nach dem Festschreiben ist sie Teil der Rechnung, gesperrt und versiegelt wie die übrigen Felder ([Hash-Kette und Siegel](buchhaltung-siegel.md)); dieselbe Bestellung liefert dann weiter diese Rechnung, solange sie nicht storniert ist. Ein Storno trägt keine Referenz.
- **Nach einem Storno:** Ist die Rechnung zur Referenz storniert, legt derselbe Aufruf eine neue Rechnung mit derselben Referenz an (`201`), ab dann kommt diese mit `200`. Schick eine Bestellung also nicht mehr, wenn du sie nach dem Storno nicht neu berechnen willst. Bei einer nur korrigierten Rechnung bleibt es bei `200`.
- **Ersatzrechnung aus Haben:** Hast du sie schon mit **Ersatzrechnung erstellen** angelegt ([Rechnungen korrigieren](rechnungen-korrigieren.md#rechnung-für-dieselbe-leistung-austauschen)), schick die Bestellung nicht mehr. Die Ersatzrechnung trägt die Referenz nicht: `POST /rechnungen` legt eine zweite Rechnung an (`201`), die [Rechnung zur Auftragsbestätigung](api-angebote.md#rechnung-zur-auftragsbestätigung) mit `quantities` ebenso. Ohne `quantities` und bei der [Rechnung aus einem Angebot](api-angebote.md#rechnung-aus-einem-angebot) kommt `409`.
- **Ersatz nennen:** Ersetzt die neue Rechnung die stornierte unverändert (derselbe Kunde, dieselbe Leistung, dieselben Beträge je Steuersatz), nennst du die stornierte zusätzlich in `replacesInvoiceId` ([Rechnungsaustausch](#rechnungsaustausch)).
