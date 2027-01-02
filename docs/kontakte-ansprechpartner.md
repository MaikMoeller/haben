---
title: "Ansprechpartner und Lieferanschriften"
description: >-
  Personen beim Kunden und abweichende Lieferanschriften am Kontakt pflegen, mit Anrede, Standard, Versionen und externer Referenz.
---

# Ansprechpartner und Anschriften

Am [Kontakt](kontakte.md) hinterlegst du, an wen ein Beleg geht und wohin du lieferst.

## Ansprechpartner

Auf der Detailseite eines Kontakts steht die Karte **Ansprechpartner**: eine oder mehrere Personen mit Name, Anrede, E-Mail, Telefon, Funktion (etwa „Einkaufsleitung“) und Abteilung (etwa „Einkauf“).

Im Entwurf von Rechnung und Angebot und in der Vorlage einer [wiederkehrenden Rechnung](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen) wählst du unter **Kunde** den **Ansprechpartner**; das Feld erscheint nur, wenn der Kunde Personen hat.

Gleich ausgewählt ist der Standard, ohne Standard der einzige aktive Ansprechpartner; mit **Keiner** wählst du ihn ab.

- **Anrede:** Freitext, etwa „Sehr geehrte Frau Muster“. Der [Platzhalter](rechnungen-platzhalter.md#platzhalter) `{anrede}` setzt sie in Rechnung und Angebot ein.
- **Standard:** Der Haken **Standard für neue Belege** im Formular der Person gilt für höchstens eine je Kontakt; setzt du ihn bei einer anderen, wechselt er dorthin.

    Bestehende Entwürfe und Vorlagen behalten ihre Auswahl. Eine Schlussrechnung, die du aus der Abschlagsrechnung vorbereitest, beginnt mit **Keiner**.
- **PDF:** Unter dem Firmennamen stehen die Abteilung, falls eingetragen, und der Name, englisch **FAO <Name>**, auf Rechnung, Angebot, Auftragsbestätigung, Lieferschein und Mahnung.
- **E-Rechnung:** Der Name steht als Ansprechpartner des Käufers darin.

    Die Abteilung steht nur im PDF; E-Mail, Telefon und Funktion der Person stehen weder in der E-Rechnung noch im PDF, die Anrede nur in den Texten, in die du `{anrede}` setzt.
- **Festschreiben:** Mit der Rechnung oder dem Angebot wird der **Stand der Person** festgehalten.

    Ändert sich später ihr Name oder ihre Abteilung, bleibt der Beleg unverändert; Storno, Korrektur, Mahnung und Lieferschein nennen dieselbe Person wie die Rechnung.
- **Deaktivieren:** nimmt eine Person aus der Auswahl; ein Entwurf, der sie schon gewählt hat, behält sie.

    War sie der Standard, hat der Kontakt danach keinen, auch nicht, wenn du sie wieder aktivierst.

    In der Vorlage einer wiederkehrenden Rechnung bleibt sie stehen, neue Rechnungen daraus entstehen aber ohne Ansprechpartner, bis du eine andere Person wählst oder sie wieder aktivierst.
- **Löschen:** geht nach einer Rückfrage, solange die Person auf keinem Angebot und keiner Rechnung steht, auch nicht im Entwurf, und in keiner Vorlage einer wiederkehrenden Rechnung gewählt ist.

    Sonst fehlt der Knopf, und du deaktivierst sie.

    Im [Änderungsprotokoll](buchhaltung-unveraenderbar.md#änderungsprotokoll) bleibt ihr letzter Stand mit Name, E-Mail und Telefon stehen.
- **Umzug:** Aus [FastBill](fastbill.md), [MOCO](moco.md) und [Papierkram](papierkram.md) kommen Ansprechpartner mit, ohne Standard, aus [Lexware Office](lexoffice.md#kontakte) über die Public API mit dem Hauptansprechpartner als Standard.
- **Nicht dabei:** die REST-API.

## Lieferanschriften

Geht Ware oder Leistung an ein Lager, eine Filiale oder eine Baustelle, legst du dafür eine Lieferanschrift an: auf der Detailseite des Kunden in der Karte **Lieferanschriften**.

- **Felder:** Empfänger, Adresszusatz, Straße, PLZ, Ort und Land. Höchstens 50 Anschriften.
- **Vorgabe für neue Belege** ist höchstens eine. Die erste ist es gleich; den Haken nimmst du bei Bedarf heraus.
- **Im Entwurf** von Rechnung und Angebot wählst du sie unter **Lieferanschrift** › **Gespeicherte Anschrift**; der Beleg speichert eine Kopie, Ändern oder Löschen hier berührt ihn nicht ([Lieferanschrift](rechnungen-angaben.md#lieferanschrift)).
- **Löschen** fragt nach.
- **Umzug und API:** Aus Lexware Office kommen die Lieferadressen eines Kontakts als gespeicherte Lieferanschriften, ohne Vorgabe ([Lexware Office](lexoffice-api.md#schritt-1-und-2-über-die-public-api)). Über die [REST-API](api-kontakte.md) lassen sie sich lesen und setzen.
