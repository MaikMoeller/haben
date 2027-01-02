---
title: "REST-API: Lieferscheine"
description: >-
  Lieferscheinentwürfe über die REST-API anlegen: zur Auftragsbestätigung, zur Rechnung mit Festschreiben oder
  ohne beides.
---

# Lieferscheine

Adresse, Fehler und Grenzen: [Grundlagen](api-grundlagen.md). Rechte: [Einrichten](api.md#einrichten). `HABEN`, `TOKEN` sowie Ändern und Löschen: [Beispiele](api-beispiele.md#beispiele).

Eine Integration, die die Auslieferung führt, legt je Paket einen [Lieferschein](lieferscheine.md#lieferscheine) an, zu einer festgeschriebenen Auftragsbestätigung oder [zur Rechnung](#lieferschein-zur-rechnung). `POST /lieferscheine` legt einen Entwurf an; festgeschrieben wird er in Haben, zur Rechnung auch über die API.

- `orderConfirmationId`: die Auftragsbestätigung (ohne sie siehe [Zur Rechnung](#lieferschein-zur-rechnung) und [Ohne Auftragsbestätigung](#ohne-auftragsbestätigung)).
- `lines`: je Position `position` (wie `lines[].position` aus `GET /auftragsbestaetigungen/{id}`), `quantity` in Tausendsteln und optional `detail`, ein Text, den Haben in einer neuen Zeile an den Positionstext der Bestätigung hängt, etwa Seriennummern. Nicht genannte Positionen stehen nicht auf dem Lieferschein. Ohne `lines` nimmt der Entwurf jede Position mit ihrer offenen Menge.
- `deliveryDate`, `issueDate`, `intro` (der Kopftext über den Positionen, höchstens 2000 Zeichen) und `note` (der Fußtext); ohne Angabe wie beim Anlegen in Haben.
- `deliveryAddress` wie bei [Rechnungsentwürfen](api-rechnungen.md#referenznummern); fehlt das Feld, gilt die der Bestätigung, `null` heißt wie Rechnungsanschrift.
- `externalSource` und `externalId`: Ein zweiter Aufruf mit derselben Kombination liefert den vorhandenen Lieferschein mit `200`, auch festgeschrieben.

Mehr als offen ist erlaubt: Die Antwort kommt mit `201` und nennt die Position unter `warnings` mit der Restmenge. Eine unbekannte oder stornierte Auftragsbestätigung, eine unbekannte oder doppelte Position und ein `detail`, mit dem der Text der Position länger als 2000 Zeichen würde, ergeben `422`; `issues` nennt das Feld.

`PATCH` ändert nur die genannten Felder eines Entwurfs, `lines` ersetzt alle Positionen; `DELETE` löscht ihn. Auch wenn gleichzeitig jemand denselben Entwurf ändert, gilt dasselbe wie bei [Rechnungen](api-beispiele.md#beispiele). Ein festgeschriebener Lieferschein bleibt, wie er ist: `PATCH` und `DELETE` geben `409`. `GET /lieferscheine` filtert nach `orderConfirmationId`, `status` (`draft`, `final`) und externer Referenz. Jeder Lieferschein nennt unter `url` seine Seite in Haben.

## Storno und Korrektur erkennen

[Storniert](lieferscheine.md#stornieren-und-korrigieren) wird nur in Haben, auch eine Korrektur legst du nur dort an und schreibst sie dort fest. Der alte Lieferschein bleibt dabei `final`. Er gilt nur, solange `cancelledOn` und `replacedById` beide `null` sind:

- `cancelledOn`: Datum des Stornos.
- `replacedById`: der festgeschriebene Lieferschein, der diesen ersetzt.
- `replacesId`: umgekehrt an der Korrektur der ersetzte Lieferschein, schon im Entwurf. Bis die Korrektur festgeschrieben ist, gilt der alte weiter.

Die externe Referenz bleibt am alten Lieferschein, die Korrektur hat keine. `POST` mit derselben Referenz liefert also weiter den stornierten oder ersetzten; für eine neue Lieferung nimmst du eine neue `externalId`.

## Lieferschein zur Rechnung

`POST /lieferscheine` mit `invoiceId` legt einen Entwurf zu einer festgeschriebenen Rechnung an, wie **Lieferschein anlegen** an der Rechnung. Kunde, Lieferanschrift und Positionen kommen von ihr, `deliveryDate` ist das Ende ihres Leistungszeitraums.

Eigene `lines` ersetzen die Positionen, aufgebaut wie [ohne Auftragsbestätigung](#ohne-auftragsbestätigung); `issueDate`, `deliveryDate`, `intro`, `note`, `deliveryAddress` und die externe Referenz gehen wie oben. Mehrere Lieferscheine je Rechnung sind erlaubt. Eine unbekannte oder nicht festgeschriebene Rechnung, die ID eines Stornos oder einer Korrektur und `orderConfirmationId`, `contactId` oder `recipient` daneben ergeben `422`.

`POST /lieferscheine/{id}/festschreiben` mit dem Body `{}` vergibt die Nummer und erzeugt das PDF, gebucht wird nichts. Das Token braucht `lieferscheine:festschreiben` mit der [Quelle des Dienstes](api.md#einrichten). Festgeschrieben wird nur ein Entwurf, der

- die `externalSource` des Tokens trägt, sonst `403`; ohne externe Referenz `422`,
- zu einer Rechnung gehört, die nicht storniert ist, sonst `422` (bei stornierter schreibst du ihn in Haben fest),
- mindestens eine Position hat und auch sonst in Haben festschreibbar wäre, sonst `422`.

Die Antwort `200` ist der Lieferschein, dazu `festgeschrieben` (`false`, wenn er es schon war). Der Aufruf lässt sich gefahrlos wiederholen. Das PDF holst du mit demselben Token über `GET /lieferscheine/{id}/pdf`.

```sh
LS=$(curl -sf "$HABEN/lieferscheine" -H "Authorization: Bearer $ENTWURF_TOKEN" -H 'Content-Type: application/json' \
  -d '{"invoiceId":"5f3e…","externalSource":"wawi","externalId":"paket-7"}' | jq -r .id)
curl -sf "$HABEN/lieferscheine/$LS/festschreiben" -H "Authorization: Bearer $FEST_TOKEN" -H 'Content-Type: application/json' -d '{}'
curl -sf -o lieferschein.pdf "$HABEN/lieferscheine/$LS/pdf" -H "Authorization: Bearer $FEST_TOKEN"
```

## Ohne Auftragsbestätigung

Für ein Leih- oder Vorführgerät legt `POST /lieferscheine` ohne `orderConfirmationId` und `invoiceId` einen [Lieferschein ohne Auftragsbestätigung](lieferscheine.md#lieferscheine) an, mit:

- `contactId` (Kunde aus den Kontakten) oder `recipient` (Empfänger nur für diesen Lieferschein, Felder wie `deliveryAddress`), genau eins davon;
- `lines`, Pflicht: je Position `description`, `quantity` in Tausendsteln (über 0), `unit` (eine Einheit aus Haben, siehe [Beispiele](api-beispiele.md#beispiele)), optional `itemNumber` (etwa aus `GET /artikel`) und `detail` als zweite Zeile, ohne `position`;
- optional `issueDate` (fehlt = heute), `deliveryDate` (fehlt = `issueDate`), `intro` und `note` (fehlen = die Standard-Textbausteine), `deliveryAddress` (fehlt = die des Empfängers) und die externe Referenz wie oben.

Felder der einen Art bei der anderen (`contactId` zur Auftragsbestätigung, `unit` an einer Position mit `position`) ergeben `422`, ebenso eine Menge `0`, eine unbekannte Einheit oder ein unbekannter Kontakt.

Beim `PATCH` ersetzt `contactId` den `recipient` und umgekehrt. Ohne `lines` bleiben die Positionen samt Überschriften und Textzeilen. Mit `lines` fallen diese weg, die API kennt sie am Lieferschein nicht.

Die Antwort nennt `orderConfirmationId` als `null` und je Position `itemNumber` und `detail`. Im Entwurf steht der Empfänger unter `contactId` oder `recipient`, festgeschrieben ist `recipient` immer `null` und der Name steht unter `customer`. Kommt der Lieferschein aus einer Rechnung, nennen `invoiceId` und `invoiceNumber` sie, sonst sind beide `null`.
