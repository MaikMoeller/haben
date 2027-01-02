---
title: "REST-API: Kontakte und Lastschriftmandate"
description: >-
  Kontakte per REST-API pflegen, über die externe Referenz finden und Zahlungen je Kunde lesen.
  Bankverbindungen, Zahlungsziel, Tags und Lastschriftmandate.
---

# Kontakte und Mandate

Adresse, Fehler und Grenzen: [Grundlagen](api-grundlagen.md). Rechte: [Einrichten](api.md#einrichten). `HABEN`, `TOKEN` sowie Ändern und Löschen: [Beispiele](api-beispiele.md#beispiele).

## Lastschriftmandate

Mandate pflegt ein eigenes System, etwa eine Abo-Plattform oder ein CRM, mit denselben Feldern und Prüfungen wie die [Mandate am Kontakt](kontakte-bankdaten.md#sepa-lastschriftmandate). Die Rechte sind eigene, weil Mandate den Einzug steuern und Kontoinhaber und IBAN enthalten: `mandate:lesen` und `mandate:schreiben`.

- **Lesen:** `GET /kontakte/{id}/mandate` liefert die Mandate eines Kontakts, das jüngste zuerst, `GET /mandate/{id}` eines. Mit `?am=JJJJ-MM-TT` steht unter `status` der Stand an diesem Tag, sonst heute: `valid`, bis wann es ohne weiteren Einzug gilt (`validUntil`), oder warum nicht (`reason`: `noch_nicht_gueltig`, `widerrufen`, `abgelaufen`) und seit wann, bei `noch_nicht_gueltig` ab wann es gilt (`since`).
- **Anlegen:** `POST /kontakte/{id}/mandate` mit `reference`, `signedOn`, `scheme` (`CORE` oder `B2B`), `firstSequence`, `debtorName`, `debtorIban` und freiwillig `debtorBic`. Für ein Mandat, auf das schon vor Haben eingezogen wurde, `firstSequence: "RCUR"` und `lastCollectionBefore`. Was Haben in der Oberfläche ablehnt, lehnt die API mit `422` und dem Grund ab, etwa eine IBAN außerhalb des EWR oder einen Kontakt, der kein Kunde ist.
- **Widerrufen:** `POST /mandate/{id}/widerruf` mit `revokedOn` und `reason`. Ab diesem Tag zieht Haben auf das Mandat nicht mehr ein, und `POST /rechnungen` wählt es nicht mehr.

Ändern oder löschen lässt sich ein Mandat nicht. Wechselt ein Kunde die Bank, widerrufst du das alte und legst ein neues mit eigener Referenz an. Das unterschriebene PDF hinterlegst du in Haben; die API sagt nur mit `hasFile`, ob es da ist.

Wiederholen ist sicher: Dieselbe Referenz beim selben Kontakt mit denselben Angaben liefert das vorhandene Mandat mit `200` und `angelegt: false` (neu: `201`, `angelegt: true`).

Mit anderen Angaben antwortet die API mit `409` und nennt das Mandat in `existingId`; gehört die Referenz einem anderen Kontakt, kommt `409` ohne Angaben zu ihm. Derselbe Widerruf noch einmal liefert `200` mit `widerrufen: false`, ein anderer `422`.

## Externe Referenz am Kontakt

Auch ein Kontakt kann eine externe Referenz tragen, damit ein Dienst, etwa eine eigene Abo-Plattform, seine Kunden in Haben wiederfindet: `externalSource` ist das System (Format wie bei [Rechnungen](api-rechnungen.md#externe-referenz-eine-rechnung-je-bestellung): Kleinbuchstaben, Ziffern, `.`, `-`, `_`; etwa `abo`), `externalId` die Kennung des Kunden dort (bis 100 Zeichen). Beide gibt es nur zusammen, und zusammen sind sie in der Instanz eindeutig. Die Quelle `fremdsystem` ist reserviert für übernommene Daten.

- **Kein Duplikat:** `POST /kontakte` mit einer Referenz, die schon ein Kontakt trägt, legt nichts an und antwortet mit `200` und diesem Kontakt, unverändert, auch wenn er archiviert ist. Neu angelegt heißt `201`, auch bei gleichzeitigen Anfragen.
- **Kontakt finden:** `GET /kontakte?externalSource=abo&externalId=K-4711`; einen archivierten nur mit `archived=true`.
- **Ändern:** Anders als bei Rechnungen lässt sich die Referenz ändern: `PATCH /kontakte/{id}` mit beiden Feldern setzt oder ersetzt sie, beide `null` entfernen sie, ohne die Felder bleibt sie. Trägt ein anderer Kontakt sie schon, kommt `409` mit dessen `existingId`; ohne `existingId` hat sich der Kontakt [während des Aufrufs mehrmals geändert](api-beispiele.md#beispiele).
- Die Referenz gehört zum Kontakt, nicht zu einer Version; jede [Version](kontakte-felder.md#versionen) hält fest, welche Referenz damals galt. Die Webhooks `kontakt.angelegt` und `kontakt.geaendert` nennen wie alle Ereignisse nur den Kontakt; die Referenz liest der Empfänger mit `GET /kontakte/{id}`. Beim [Umzug in eine neue Instanz](einrichtung-echtbetrieb.md) geht sie mit.

## Zahlungen je Kontakt

Ein Backoffice findet den Kunden über die [externe Referenz](#externe-referenz-am-kontakt) mit `kontakte:lesen`. Mit seiner `id` aus Haben fragt es Rechnungen, Zahlungen und [offene Posten](api-uebersicht.md) getrennt ab.

| Abfrage | Recht |
| --- | --- |
| `GET /rechnungen?contactId={id}` | `rechnungen:lesen` |
| `GET /kontakte/{id}/zahlungen` | `rechnungen:lesen` |
| `GET /offene-posten?contactId={id}` | `uebersicht:lesen` |

Die [Liste](api-grundlagen.md) der Zahlungen enthält die Felder von [`payments`](api-abschlaege.md#zahlungen-einer-rechnung) und dazu `invoiceId`, die ID der Rechnung, der die Zahlung ursprünglich zugeordnet wurde. Die älteste Zahlung kommt zuerst. Ohne Treffer bleibt die Liste leer, auch bei unbekannter Kontakt-ID.

- Beim Rechnungsaustausch erscheint die Zahlung nur einmal, auch wenn sie an Original und Ersatz steht.
- Eine Verrechnung hat zwei Zeilen mit entgegengesetzten Vorzeichen, eine für die Rechnung und eine für die Korrektur.
- `bank` und `kasse` enthalten auch Aufhebungen (`reverses`). Eine aufgehobene Bankzuordnung bedeutet für sich allein keine Rückzahlung.

## Bankverbindungen am Kontakt

`iban` am Kontakt ist die bevorzugte [Bankverbindung](kontakte-bankdaten.md#bankverbindungen), `bankverbindungen` die ganze Liste mit `iban`, `bic`, `kontoinhaber`, `bezeichnung`, `bevorzugt`, `aktiv` und, nur solange sie nicht geprüft ist, `ausZahlung: true`.

- **Nur `iban` senden** geht wie bisher: Eine neue ersetzt die bevorzugte, eine schon hinterlegte wird die bevorzugte. Weitere bleiben. Eine deaktivierte lehnt die API mit `422` ab: Aktivieren geht nur über die Liste.
- **`bankverbindungen` senden** ersetzt die ganze Liste. Genau eine der aktiven ist bevorzugt, keine IBAN steht doppelt. Schickst du `iban` mit, muss sie die bevorzugte sein. Eine IBAN, an die schon eine Überweisung ging, darf nicht fehlen, nur `aktiv: false` tragen; sonst `422`.
- **`ausZahlung: true`** heißt: aus einem Zahlungseingang übernommen und noch nicht geprüft, Haben überweist nicht dorthin. Fehlt das Feld in der gesendeten Liste, bleibt der Stand; `false` bestätigt die IBAN als geprüft.

## Zahlungsziel am Kontakt

`paymentTermDays` am Kontakt ist das [Zahlungsziel des Kunden](rechnungen-zahlung.md#zahlungsziel-vom-kunden) in ganzen Tagen von 0 bis 120, `null` heißt „wie in den Firmendaten“. `POST /rechnungen` und `POST /rechnungen/wiederkehrend` nehmen es, wenn sie kein eigenes `paymentTermDays` nennen; ein gesendeter Wert geht vor. Das Skonto richtet sich nach dem Ziel, das dann gilt. `PATCH /kontakte/{id}` ohne das Feld lässt es stehen.

Ist eine Skontostufe des Kunden länger als sein Zahlungsziel, antwortet die API mit `422` und nennt die Stufe, auch wenn du nur eins von beiden änderst.

## Vermerk zur E-Rechnung am Kontakt

`eInvoiceExemption` hält fest, warum ein Lieferant [Rechnungen ohne E-Rechnung](belege-e-rechnung.md#rechnungen-ohne-e-rechnung-ab-2027) schicken darf: `uebergang_2027`, `kleinunternehmer` oder `null` für „nichts vermerkt“. `PATCH /kontakte/{id}` ohne das Feld lässt ihn stehen.

## Kundenart am Kontakt

`kundenart` ist `privatperson`, eine Rechtsform wie `gmbh` oder `ungeklaert`; alle Werte nennt die OpenAPI-Beschreibung. `POST /kontakte` ohne das Feld legt den Kontakt als `ungeklaert` an, `PATCH /kontakte/{id}` lässt es dann stehen, auch wenn der Kontakt kein Kunde mehr ist.

`GET /angebote/{id}` nennt unter `kundenart` den Stand beim [Festschreiben](angebote.md#kundenart-und-summe), im Entwurf und bei Angeboten von vor diesem Feld `null`. Setzen lässt sie sich am Angebot nicht.

## Zahlungserinnerungen am Kontakt

`paymentReminders` schaltet ein, dass Haben zu überfälligen Rechnungen des Kunden [Zahlungserinnerungen vorbereitet](rechnungen-mahnen.md#zahlungserinnerungen-vorbereiten-lassen); ab Werk `false`. Vorbereitet und freigegeben werden sie nur in Haben, nicht über die API. `PATCH /kontakte/{id}` ohne das Feld lässt den Schalter stehen.

## Tags am Kontakt

`tags` nennt die [Tags](kontakte.md#tags) eines Kontakts als Namen, alphabetisch, etwa `["Messe 2026", "Stammkunde"]`.

- **Setzen:** `POST /kontakte` und `PATCH /kontakte/{id}` mit `tags`. Die Liste ersetzt die bisherige, `[]` nimmt alle ab, ohne das Feld bleiben sie. Einen Namen, den es noch nicht gibt, legt Haben als Tag an. Einen vorhandenen findet es ohne Groß- und Kleinschreibung. Ein Name mit Komma oder über 40 Zeichen bekommt `422`.
- **Lesen:** `GET /tags` liefert alle Tags mit `id`, `name` und `uses`, der Zahl ihrer Kontakte. Umbenannt, zusammengeführt und gelöscht wird in Haben.
