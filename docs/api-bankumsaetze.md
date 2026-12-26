---
title: "REST-API: Bankumsätze lesen"
description: >-
  Bankumsätze mit ihrem Zuordnungsstand aus einem eigenen Programm lesen: was offen ist und welcher Beleg, welche Rechnung oder
  Direktbuchung zugeordnet ist.
---

# Bankumsätze lesen

Ein eigenes Programm prüft damit etwa vor der Umsatzsteuer-Voranmeldung, ob zu jeder Abbuchung ein Beleg da ist. Das [Token](api.md#einrichten) braucht dafür das Recht `bank:lesen`: die Zeile **Bankumsätze** auf *Lesen*. Adresse und Token stehen wie in den [Beispielen der REST-API](api.md#beispiele) in `HABEN` und `TOKEN`.

```sh
curl -s "$HABEN/bankumsaetze?from=2026-09-01&to=2026-09-30&status=offen" -H "Authorization: Bearer $TOKEN"
curl -s "$HABEN/bankumsaetze/7b1e…" -H "Authorization: Bearer $TOKEN"
```

`GET /bankumsaetze` liefert die Umsätze aller Konten, der neueste zuerst, mit `limit` und `offset` wie jede [Liste](api.md#grundlagen). Umsätze [ausgeschlossener Konten](bank.md#fremdes-konto-ausschließen) fehlen.

| Filter | Wirkung |
| --- | --- |
| `accountId` | nur dieses Konto; die ID steht an jedem Umsatz |
| `from`, `to` | Buchungstag, beide Tage eingeschlossen |
| `status` | `offen`: noch nicht ganz zugeordnet; `zugeordnet`: nichts mehr offen; `alle` (Vorgabe) |

Ein Umsatz über 150,00 €, von dem 119,00 € einem Beleg zugeordnet sind (erfundene Daten):

```json
{
  "id": "7b1e…", "accountId": "c04d…", "accountName": "Girokonto", "bookingDate": "2026-09-15", "amount": -15000,
  "counterpartyName": "Beispiel Hosting GmbH", "purpose": "Rechnung R-1", "open": -3100, "privateMarked": false,
  "allocations": [
    { "kind": "document", "amount": -11900, "invoiceId": null, "documentId": "0c9a…", "vatReturnId": null, "category": null }
  ],
  "provider": null, "externalAccountId": null, "sourceEventId": null, "component": null
}
```

- **Offen:** `open` ist der noch nicht zugeordnete Teil mit dem Vorzeichen des Umsatzes. Er ist auch `0`, ohne `allocations`, wenn du den Umsatz in Haben als [Dublette](bank.md#dubletten) bestätigt oder mit einem gegenläufigen [verrechnet](bank.md#gegenläufige-umsätze-verrechnen) hast.
- **Privat gekennzeichnet:** Ein Umsatz mit `privateMarked: true` ([Privates Konto](bank.md#privates-konto-umsätze-ohne-buchungsart)) zählt weder als offen noch als zugeordnet, auch wenn `open` seinen Betrag nennt, und kommt nur mit `status=alle`.
- **Zugeordnet:** `allocations` nennt die geltenden Zuordnungen, auch mehrere und die Teile einer [Aufteilung](bank.md#aufteilen-splitbuchung); aufgehobene fehlen. Vorschläge für offene Umsätze stehen nicht darin, die siehst du im Bankabgleich.
- **Externe Quelle:** Umsätze aus `POST /bankimporte` ([Bankumsätze liefern](api.md#bankumsätze)) tragen `provider`, `externalAccountId`, `sourceEventId` und `component` der Lieferung, alle anderen `null`. So erkennt ein Dienst seine Bewegungen wieder, auch zwei gleiche am selben Tag. Hast du nach einem [Konflikt](bank.md#konflikt-klären) einen weiteren Umsatz übernommen, tragen beide dieselben Kennungen.

| `kind` | Zugeordnet ist |
| --- | --- |
| `invoice` | eine Rechnung (`invoiceId`) |
| `document` | ein Beleg (`documentId`) |
| `kategorie`, `aufladung` | eine Direktbuchung auf eine Kategorie oder die Aufladung eines Guthabens (`category`) |
| `ustVorauszahlung` | Zahlung oder Erstattung einer Umsatzsteuer-Voranmeldung; `vatReturnId`, wenn sie einer Voranmeldung in Haben zugeordnet ist |
| `sondervorauszahlung` | die Sondervorauszahlung bei Dauerfristverlängerung |
| `steuer` | eine andere Steuerzahlung oder Erstattung, auch Umsatzsteuer früherer Jahre und von der Bank einbehaltene Kapitalertragsteuer |
| `kapest` | Kapitalertragsteuer an das Finanzamt bei einer Ausschüttung |
| `privat`, `spende` | Entnahme, Einlage oder private Spende; bei GmbH und UG das Verrechnungskonto des Gesellschafters |
| `geldtransit` | eine Umbuchung zwischen eigenen Konten |
| `gebuehren`, `zinsertrag`, `darlehen` | Bankgebühren, Zinserträge oder ein Darlehen |
| `mahnerloes`, `mahngebuehrGezahlt`, `verzugszinsGezahlt` | erhaltene oder an Lieferanten gezahlte Mahngebühren und Zinsen |
| `lohn`, `lohnsteuer`, `sozialversicherung` | Zahlungen aus der Lohnabrechnung |
| `kursdifferenz`, `ueberzahlung` | eine Kursdifferenz, die Überzahlung eines Kunden oder ihre Rückzahlung |

Weitere Arten können dazukommen.
