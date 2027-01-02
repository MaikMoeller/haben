---
title: "REST-API: Rabatt, Abschläge, Zahlungen, Anhänge"
description: >-
  Gesamtrabatt, Abschlags- und Schlussrechnungen, Zahlungen einer Rechnung und PDF-Anhänge an
  Rechnungsentwürfen über die REST-API.
---

# Rabatt, Abschläge, Anhänge

Adresse, Fehler und Grenzen: [Grundlagen](api-grundlagen.md). Rechte: [Einrichten](api.md#einrichten). `HABEN`, `TOKEN` sowie Ändern und Löschen: [Beispiele](api-beispiele.md#beispiele).

## Gesamtrabatt

`discount` an `POST /rechnungen` und `PATCH /rechnungen/{id}` ist der [Gesamtrabatt](rechnungen-gliederung.md#rabatte) auf die Summe der Positionen, gerechnet wie im Editor:

- `{ "kind": "prozent", "value": 1000 }`: Prozent in Basispunkten, hier 10 %.
- `{ "kind": "betrag", "value": 5000 }`: Betrag in Cent, hier 50,00 €, netto oder brutto je nach `priceMode`.

Bei `PATCH` bleibt er ohne das Feld stehen, `null` entfernt ihn. Liegt er über der Summe der Positionen, kommt `422` mit `discount` in `issues`, auch wenn nur neue `lines` weniger ergeben. Dasselbe gilt bei Summe 0 und wenn die Summen je Steuersatz verschiedene Vorzeichen haben.

In der Antwort sind `net`, `tax` und `gross` nach dem Rabatt gerechnet, `net` der einzelnen Positionen davor. An Storno und Korrektur hat ein Betrag das umgekehrte Vorzeichen des Belegs, auf den sie sich beziehen. Positionsrabatte setzt nur Haben.

## Abschlags- und Schlussrechnung

Mit `variant` legst du [Abschlags- und Schlussrechnungen](rechnungen-abschlaege.md#abschlags--und-schlussrechnung) als Entwurf an. Festgeschrieben und versendet werden sie nur in Haben, auch mit dem Recht `rechnungen:festschreiben`.

1. **Abschlagsrechnung:** `"variant": "abschlag"`, der Teilbetrag steht als Position in `lines`. Sie gilt als Anzahlung vor Leistung; eine schon erbrachte Teilleistung wählst du in Haben.
2. **Schlussrechnung:** `"variant": "schluss"`, in `lines` steht die gesamte Leistung, in `deducts` stehen die IDs der festgeschriebenen Abschlagsrechnungen. Die Abzüge je Steuersatz setzt Haben:

```sh
curl -s -X POST "$HABEN/rechnungen" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "contactId": "8b0c…",
  "variant": "schluss",
  "deducts": ["5f3e…"],
  "lines": [{ "description": "Website", "quantity": 1000, "unit": "Psch.", "unitPrice": 300000, "taxRate": 1900 }]
}'
```

Mit [externer Referenz](api-rechnungen.md#externe-referenz-eine-rechnung-je-bestellung) braucht jede Rechnung eines Auftrags eine eigene `externalId`, etwa `A-17-abschlag-1` und `A-17-schluss`. Mit derselben kommt `200` mit der ersten Rechnung, solange sie nicht storniert ist, und es entsteht keine neue. `replacesInvoiceId` gibt es für beide Arten nicht (`422`).

Es gelten die Regeln des Editors. Passt ein Abschlag nicht, kommt `422` mit `deducts` in `issues`, ebenso, wenn die Abschläge die Gesamtleistung übersteigen.

Fehlt `deducts` und hat der Kunde offene Abschläge, kommt `422`, die Meldung nennt ihre Nummern und IDs; ebenso, wenn erst ein `PATCH` den Entwurf zur Schlussrechnung macht. `[]` heißt: noch keinen abziehen; zum Festschreiben braucht eine Schlussrechnung mindestens einen Abschlag.

Bei `PATCH` bleiben die Abzüge ohne `deducts` stehen. Sie entfallen, wenn der Entwurf mit `variant` keine Schlussrechnung mehr ist; `null` macht ihn zur normalen Rechnung.

Den Bezug zu einem Angebot setzt nur Haben. Zieht eine Schlussrechnung aus der API dessen Abschläge ab, wähle das Angebot vor dem Festschreiben im Editor, sonst gilt es weiter als nicht abgerechnet.

In der Antwort stehen die Abzüge als eigene Zeilen in `lines`, mit der ID der Abschlagsrechnung in `deductionOf`. Schick bei `PATCH` nur die Zeilen, in denen `deductionOf` `null` ist, und ohne die Felder `position`, `net` und `deductionOf`.

## Zahlungen einer Rechnung

`GET /rechnungen/{id}` nennt unter `payments` jede Zahlung auf die Rechnung, nach Datum. Beim Rechnungsaustausch (`replacesInvoiceId`) nennt die Ersatzrechnung auch die Zahlungen auf die Rechnungen, die sie ersetzt, wie die Zahlungen in der Oberfläche. Bei einer Schlussrechnung in der Bilanz nennt jede Rechnung der Kette die Zahlungen auf alle:

| Feld | Inhalt |
| --- | --- |
| `id` | Kennung der Zahlung; daran erkennt dein Werkzeug, welche es schon kennt |
| `date` | Tag, an dem die Zahlung wirkt (`JJJJ-MM-TT`); bei der Bank der Buchungstag des Umsatzes, wenn die Zuordnung keinen eigenen Tag nennt |
| `amount` | Betrag in Cent. Eine Gegenzeile hat das umgekehrte Vorzeichen der aufgehobenen Zahlung. Eine Rücklastschrift ist negativ. |
| `kind` | `bank` (Bankabgleich), `kasse` (Kassenbuch), `verrechnung` (mit einer Korrektur) oder `ausbuchung` (Skonto, Forderungsausfall, Kursdifferenz) |
| `reverses` | bei einer Gegenzeile die `id` der aufgehobenen Zahlung, sonst `null` |

Die Summe der Beträge ist `paid`. Zahlungen auf einen Abschlag stehen an der Abschlagsrechnung, nicht an der Schlussrechnung.

Eine Verrechnung steht an der Rechnung und an ihrer Korrektur. Jede neue Zeile meldet der Webhook [`rechnung.zahlung`](webhooks.md) an jede Rechnung, die sie nennt.

Vereinbarst du in Haben eine [Ratenzahlung](rechnungen-raten.md#ratenzahlung), nennt `installments` den Tag der Vereinbarung, die Zahl der Raten und unter `next` die nächste offene; `dueDate` ist dann deren Termin, die Fälligkeit der Rechnung steht in `installments.invoiceDueDate`.

## Anhänge an Rechnungsentwürfen

Ein Werkzeug, das Entwürfe anlegt, kann ihnen PDF-Dateien mitgeben, etwa einen Leistungsnachweis oder einen unterschriebenen Prüfbericht. Es sind dieselben [zusätzlichen Anhänge](rechnungen-versenden.md#zusätzliche-anhänge) wie im Editor: Sie stehen dort unter **Anhänge**, und beim Versand per E-Mail wählst du in Haben, welche mitgehen.

[`POST /rechnungen/{id}/festschreiben`](api-festschreiben.md#festschreiben-und-versenden) mit `senden` schickt die Anhänge nur mit `anhaenge` als eigene Dateien mit; mit `attachmentsInEInvoice` stecken sie unabhängig davon im XML ([Anhänge in der E-Rechnung](rechnungen-versenden.md#anhänge-in-der-e-rechnung)).

```sh
curl -s -X POST "$HABEN/rechnungen/5f3e…/anhaenge" -H "Authorization: Bearer $TOKEN" -F "datei=@Pruefbericht-2026-09.pdf"
```

- **Nur am Entwurf:** Ist die Rechnung festgeschrieben, antwortet die API mit `409`.
- **Datei:** eine PDF je Anfrage im Feld `datei`, höchstens 20 MB, höchstens zehn je Rechnung (der elfte `422`). Haben erkennt den Typ am Inhalt: Ein anderes Format ergibt `415`, eine leere Datei `400`, eine zu große `413`. Der Dateiname aus dem Upload steht in der E-Mail und im Archiv.
- **Antwort:** `201` mit `id`, `filename`, `size`, `sha256` und `createdAt`. Hängt dieselbe Datei schon an der Rechnung, kommt `200` mit dem vorhandenen Anhang; ein wiederholter Aufruf verdoppelt also nichts.
- **Lesen und entfernen:** `GET /rechnungen/{id}/anhaenge` listet alle Anhänge, auch die in Haben angehängten und auch nach dem Festschreiben. `DELETE /rechnungen/{id}/anhaenge/{anhangId}` entfernt einen am Entwurf (`204`); gehört der Anhang nicht zu dieser Rechnung, kommt `404`.
