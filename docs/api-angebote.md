---
title: "REST-API: Angebote und Auftragsbestätigungen"
description: >-
  Angebotsentwürfe, Rechnungen aus Angeboten, Auftragsbestätigungen und die Rechnung dazu über die REST-API
  anlegen und lesen.
---

# Angebote und Aufträge

Adresse, Fehler und Grenzen: [Grundlagen](api-grundlagen.md). Rechte: [Einrichten](api.md#einrichten). `HABEN`, `TOKEN` sowie Ändern und Löschen: [Beispiele](api-beispiele.md#beispiele).

## Angebote

`GET /angebote` listet alle Angebote, Entwürfe zuerst, dann nach Nummer absteigend; `status` (`draft` oder `final`), `contactId` und `number` grenzen die Liste ein. Mit `number` prüft etwa eine Auftragsverwaltung die Angebotsnummer an einem Auftrag.

Das PDF liefert `GET /angebote/{id}/pdf` ([PDF](api-festschreiben.md#pdf-festgeschriebener-rechnungen-und-angebote)).

Eine Revision hat ihre eigene Nummer (`AN-2026-004 Rev. 2`); `number` vergleicht genau und findet mit der Nummer der ersten Fassung nur diese. `GET /angebote/{id}` liefert das Angebot mit Positionen; `lines[].confirmed` nennt die Menge, die Auftragsbestätigungen schon bestätigen.

`listStatus` ist der Stand wie in der Angebotsliste: `entwurf`, `offen`, `abgelaufen` (nach `validUntil`), `angenommen`, `abgelehnt`, `ersetzt`, sobald eine [neue Revision](angebote-versenden.md#neue-revision) festgeschrieben ist, oder `abgerechnet`, sobald es eine nicht stornierte Rechnung über das ganze Angebot gibt, also die Rechnung aus dem Angebot oder die Schlussrechnung (`invoiceId`, `invoiceNumber`, auch als Entwurf).

Abschlagsrechnungen zählen dabei nicht: Nach einem Abschlag bleibt das Angebot `angenommen` und `invoiceId` leer.

Optionale Positionen und Alternativen tragen `kind` (`optional` oder `alternative`) und zählen nicht zu `net`, `tax` und `gross`; welche davon der Kunde gewählt hat, steht in `choices` (Positionsnummern). Rabatte sind in den Beträgen enthalten, aber nicht einzeln ausgewiesen.

Die Antwort des Kunden sowie Abschlags- und Schlussrechnungen mit Bezug zum Angebot bleiben ein Klick in [Angebote](angebote.md); die Rechnung über alles legt auch die API an ([Rechnung aus einem Angebot](#rechnung-aus-einem-angebot)). `url` führt zur Seite des Angebots.

### Angebotsentwürfe

Mit `angebote:entwuerfe` legt `POST /angebote` einen Entwurf an, etwa aus einer Kalkulation oder einer Notiz, die ein KI-Assistent ausgelesen hat. Pflicht sind nur die Positionen (`lines`), aufgebaut wie bei der Rechnung, aber ohne `customFields`. `kind` (`optional` oder `alternative`) macht eine Position zur [Wahlmöglichkeit](angebote-positionen.md#optionale-und-alternative-positionen); ohne `kind` und `recurring` zählt sie zur Summe.

Was fehlt, nimmt die Vorgaben eines neuen Angebots in Haben: `issueDate` heute, `validUntil` 30 Tage nach dem Angebotsdatum, Einleitung und Hinweis aus den [Standard-Textbausteinen](rechnungen-texte.md#standard-je-belegart) für Angebote, die Steuer des Kunden oder aus den Firmendaten, die Sprache des Kunden und die [Standardanhänge](angebote-positionen.md#anhänge). `contactId` muss ein Kunde sein.

`currency` ist die [Währung des Angebots](angebote-positionen.md#angebote-in-fremdwährung), Vorgabe `EUR`; `net`, `tax` und `gross` stehen darin, nicht in Euro. Ein Angebot trägt keinen Kurs; in Fremdwährung nimmt es einen Zahlungsplan mit Abschlägen nur ohne deutsche Umsatzsteuer an.

Mit `externalSource` (z. B. `desk`) und `externalId` (stabile Vorgangs-ID) legst du je Referenz ein Angebot an. Beide Felder gehören zusammen. Beim Anlegen antwortet Haben mit `201`.

Wiederholungen liefern mit `200` dasselbe Angebot in seinem aktuellen Stand zurück, auch nach dem Festschreiben. Beide Antworten haben einen `Location`-Header. Eine Wiederholung ändert das Angebot nicht. Wurde der Entwurf bewusst gelöscht, kann die Referenz erneut verwendet werden. Ohne Referenz legt jeder Aufruf einen eigenen Entwurf an.

`PATCH /angebote/{id}` ändert nur die genannten Felder, `lines` ersetzt alle Positionen; ein neues `contactId` wirkt auf Markenprofil und Texte wie bei [Rechnungen](api-beispiele.md#beispiele). Auch wenn gleichzeitig jemand denselben Entwurf ändert, gilt dasselbe wie dort.

Rabatte, Zahlungsplan, Ansprechpartner, Zahlungskonto und Markenprofil setzt nur Haben; passen sie nicht mehr zu den neuen Positionen, antwortet die API mit `409`. Auch [Artikelbilder](angebote-positionen.md#artikelbilder) setzt nur Haben, mit `lines` fallen sie weg. `DELETE /angebote/{id}` löscht den Entwurf mit seinen Anhängen. Ein festgeschriebenes Angebot lässt sich über die API weder ändern noch löschen (`409`).

[Referenznummern und weitere Felder](api-rechnungen.md#referenznummern), darunter laufende Positionen (`recurring`), und die [Umsatzsteuer](api-rechnungen.md#umsatzsteuer-und-gesamtumsatz) gelten auch für Angebotsentwürfe.

### Rechnung aus einem Angebot

`POST /angebote/{id}/rechnung` legt aus einem festgeschriebenen Angebot einen Rechnungsentwurf an, wie **Rechnung erstellen** am Angebot in Haben; was er übernimmt, steht unter [Antwort und Rechnung](angebote-abrechnen.md#antwort-und-rechnung). Das Datum ist heute, und das Angebot gilt danach als angenommen. Die Antwort `201` ist die Rechnung wie bei `GET /rechnungen/{id}`, mit `quoteId`. Der Body ist ein JSON-Objekt, `{}` genügt; alle Felder sind freiwillig:

- `choices`: die gewählten optionalen und alternativen Positionen, als Nummern der Positionen im Angebot; ohne sie gilt die in Haben gespeicherte Auswahl.
- `lines`: Zusatzzeilen nach den Positionen des Angebots, aufgebaut wie bei der Rechnung. Ein Gesamtrabatt des Angebots gilt auch für sie.
- `lineDetails`: Text je Position, etwa Seriennummern, die erst beim Ausliefern feststehen: `[{"position": 1, "detail": "Seriennummer: A123, A124"}]`. Als Angabe zu einem [Pflichtfeld](rechnungen-artikel.md#pflichtfelder) zählt die Zeile nur, wenn sie mit dessen Namen und Doppelpunkt beginnt. `position` ist das Feld aus `GET /angebote/{id}`, nicht die Nummer im PDF.
- `deliveryAddress`: die [Lieferanschrift](rechnungen-angaben.md#lieferanschrift) dieser Rechnung; fehlt das Feld, gilt die des Angebots.
- `externalSource` und `externalId`: wie bei `POST /rechnungen`. Gibt es die Referenz schon, kommt diese Rechnung mit `200` unverändert zurück; ist sie [storniert](api-rechnungen.md#externe-referenz-eine-rechnung-je-bestellung), entsteht eine neue.

Ist das Angebot Entwurf, abgelehnt, durch eine neue Revision ersetzt oder schon abgerechnet, gibt es zu einer seiner Auftragsbestätigungen schon eine Rechnung oder hat es festgeschriebene Abschlagsrechnungen, antwortet Haben mit `409`; die Schlussrechnung legst du dann in Haben an. Passen Auswahl, Zusatzzeilen oder `lineDetails` nicht, kommt `422` mit dem Feld in `issues`.

Den Entwurf änderst du in Haben. Festgeschrieben und versendet wird er wie jeder Entwurf aus der API: in Haben, mit externer Referenz auch über [Festschreiben und versenden](api-festschreiben.md#festschreiben-und-versenden).

## Auftragsbestätigungen

`POST /auftragsbestaetigungen` legt eine festgeschriebene Auftragsbestätigung mit eigener Nummer und PDF an. Pflicht sind `externalSource` und `externalId` im Format der [externen Referenz](api-rechnungen.md#externe-referenz-eine-rechnung-je-bestellung): die Plattform in Kleinbuchstaben, Ziffern, `.`, `-` und `_` (höchstens 40 Zeichen), die Bestellnummer bis 100 Zeichen.

Für einen Auftrag ohne Angebot sende die ID eines vorhandenen Kunden als `contactId` und die Positionen als `lines`. Rabatte gehen als `lines[].discount` und `discount`, je `{ "kind": "prozent", "value": 1000 }` (Basispunkte) oder `{ "kind": "betrag", "value": 5000 }` (Cent), gerechnet wie im [Editor](rechnungen-gliederung.md#rabatte). Die [Referenznummern](api-rechnungen.md#referenznummern), etwa `buyerOrderReference`, `contractReference` und `projectReference`, kommen zusätzlich auf das PDF; was fehlt, bleibt leer, auch mit einer Vorgabe am Kontakt.

Wenn Haben die bestätigte Auswahl eines angenommenen Angebots übernehmen soll, sende `quoteId` statt `contactId`; Lieferanschrift und Rabatte kommen dann aus dem Angebot, Kopf- und Fußtext aus dem [Standard für Auftragsbestätigungen](rechnungen-texte.md#standard-je-belegart), ohne ihn aus dem Angebot. Das optionale `issueDate` ist ohne Angabe das heutige Datum. Für [einzelne Positionen oder Teilmengen](auftragsbestaetigungen.md#positionen-und-teilmengen-bestätigen) sende dazu:

- `lines`: je Position `{ "position": 1, "quantity": 5000 }`, `position` wie bei `GET /angebote/{id}`, `quantity` in Tausendsteln. Fehlende Positionen kommen nicht auf die Bestätigung; ohne `lines` alle gewählten in voller Menge.
- die Referenznummern dieser Bestätigung, etwa `buyerOrderReference`; eine ohne Angabe kommt aus dem Angebot, ein leerer Text lässt sie weg.

Ein unbekanntes Feld, etwa `deliveryAddress` oder eine Kostenstelle an einer Position, lehnt Haben mit `400` ab. Mit `422` antwortet es, wenn das Angebot nicht angenommen ist, `issueDate` vor dem Tag der Annahme liegt, `lines` eine unbekannte, nicht gewählte oder doppelte Position nennt, ein fester Rabatt nicht zur Teilmenge passt oder in den Firmendaten eine Angabe für den Beleg fehlt.

Beim ersten Aufruf kommt `201 Created`, bei späteren und parallelen Aufrufen für dieselbe Referenz `200 OK` mit der vorhandenen, unveränderten Bestätigung. Beide Antworten liefern `Location`, die Bestätigungsnummer, `pdfUrl` und `url`, die Seite der Bestätigung in Haben.

Mit `GET /auftragsbestaetigungen?externalSource=testshop&externalId=TEST-001` findest du die Bestätigung zur Bestellung. `net` und `gross` stehen in der Währung der Bestätigung, `currency` nennt sie (Vorgabe `EUR`). `GET /auftragsbestaetigungen/{id}` liest ihre Angaben mit Einleitung (`intro`), Schlusstext (`note`), allen Referenznummern (`buyerOrderReference`, `contractReference` und so weiter) und Leistungszeitraum, dazu:

- je Position unter `lines` die Position im Angebot (`quotePosition`, `null` ohne Angebot und bei älteren Bestätigungen), Artikelnummer (`itemNumber`), Netto (`net`) und die Mengen: bestätigt (`confirmed`), geliefert (`delivered`), in Lieferschein-Entwürfen (`inDrafts`), offen (`open`), berechnet (`invoiced`, festgeschriebene, nicht stornierte Rechnungen zur Bestätigung oder aus ihren Lieferscheinen, abzüglich der [zurückgenommenen Mengen](auftragsbestaetigungen.md#rechnungen-zur-auftragsbestätigung)) und in Rechnungsentwürfen (`invoicedInDrafts`);
- der Tag des [Stornos](auftragsbestaetigungen.md#stornieren) (`cancelledOn`, sonst `null`): Danach ist `open` überall 0, und einen neuen Lieferschein lehnt Haben mit `422` ab. Stornieren geht nur in Haben;
- unter `references` das Angebot, alle nicht stornierten Rechnungen zur Bestätigung, aus ihren Lieferscheinen und zum Angebot (`invoices`, auch Abschläge und Entwürfe) und alle Lieferscheine, auch stornierte und ersetzte; welcher noch gilt, steht [am Lieferschein selbst](api-lieferscheine.md#storno-und-korrektur-erkennen).

Als geliefert zählen nur festgeschriebene Lieferscheine, die weder storniert noch ersetzt sind; ein Korrekturentwurf zählt nicht zusätzlich als Entwurf. Rufe das gespeicherte PDF unter `pdfUrl` mit demselben oder einem Token mit Leserecht ab. Der Download hat den Medientyp `application/pdf`.

### Rechnung zur Auftragsbestätigung

`POST /auftragsbestaetigungen/{id}/rechnung` legt einen Rechnungsentwurf zur Bestätigung an, wie **Rechnung erstellen** an der Bestätigung in Haben; was er übernimmt, steht unter [Rechnungen zur Auftragsbestätigung](auftragsbestaetigungen.md#rechnungen-zur-auftragsbestätigung). Je Bestätigung sind mehrere Rechnungen möglich, etwa je Teillieferung. Die Antwort `201` ist die Rechnung wie bei `GET /rechnungen/{id}`. Der Body ist ein JSON-Objekt, `{}` genügt; alle Felder sind freiwillig:

- `quantities`: je Position `position` (wie `lines[].position` aus `GET /auftragsbestaetigungen/{id}`) und `quantity` in Tausendsteln, `0` = nicht berechnen. Nicht genannte Positionen stehen nicht auf der Rechnung. Ohne `quantities` nimmt der Entwurf je Position, was noch auf keiner Rechnung zur Bestätigung oder aus ihren Lieferscheinen steht, auch auf keinem Entwurf.
- `lineDetails`: Text je Position dieser Rechnung, etwa Seriennummern, wie bei der [Rechnung aus einem Angebot](#rechnung-aus-einem-angebot).
- `deliveryAddress`: die [Lieferanschrift](rechnungen-angaben.md#lieferanschrift) dieser Rechnung; fehlt das Feld, gilt die der Bestätigung, `null` heißt wie Rechnungsanschrift.
- `paymentMethod`: `ueberweisung` (Vorgabe) oder `bereits_bezahlt`, dann mit `paidVia` und `paidOn` wie bei [bereits bezahlten Rechnungen](api-rechnungen.md#bereits-bezahlte-rechnungen); fehlt eins davon oder liegt `paidOn` in der Zukunft, kommt `400`. Eine Lastschrift wählst du in Haben.
- `note`: der Fußtext unter den Summen; fehlt das Feld, verweist er auf die Auftragsbestätigung, darunter steht der [Standard-Fußtext für Rechnungen](rechnungen-texte.md#standard-je-belegart).
- `externalSource` und `externalId`: je Rechnung eine eigene Referenz. Gibt es sie schon, kommt diese Rechnung mit `200` unverändert zurück; ist sie [storniert](api-rechnungen.md#externe-referenz-eine-rechnung-je-bestellung), entsteht eine neue.

Ist nichts mehr zu berechnen oder wird das Angebot der Bestätigung schon am Angebot oder über eine [sich überschneidende Auftragsbestätigung](auftragsbestaetigungen.md#rechnungen-zur-auftragsbestätigung) abgerechnet oder lässt sich ein [fester Gesamtrabatt](auftragsbestaetigungen.md#korrektur-rabatt-und-angebot) nicht aufteilen, antwortet Haben mit `409`.

Eine Position, die nicht zur Bestätigung gehört (in `lineDetails`: nicht auf dieser Rechnung steht), eine doppelte Position in `quantities` und ein zu langer Text ergeben `422` mit dem Feld in `issues`. Mehr als bestätigt ist erlaubt, nach dem [Storno der Bestätigung](auftragsbestaetigungen.md#stornieren) aber nur, was geliefert und noch nicht berechnet ist (sonst `422`).

Den Entwurf änderst du nur in Haben; `PATCH /rechnungen/{id}` antwortet darauf mit `409`. Festgeschrieben und versendet wird er wie jeder Entwurf aus der API: in Haben, mit externer Referenz auch über [Festschreiben und versenden](api-festschreiben.md#festschreiben-und-versenden).
