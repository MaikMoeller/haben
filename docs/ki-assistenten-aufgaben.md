---
title: "Entwürfe und Bankabgleich im Gespräch"
description: >-
  Mit einem KI-Assistenten Entwürfe für Rechnungen und Angebote anlegen, Bankumsätze abrufen und
  Voranmeldungen aus Lexware Office vergleichen.
---

# Entwürfe und Bankabgleich

## Entwürfe für Rechnungen und Angebote

Mit dem Recht `haben:entwuerfe` kommen vier Werkzeuge dazu, für Aufträge wie „Schreib der Nordwerk GmbH eine Rechnung über drei Stunden Wartung im Dezember zu 95 Euro“:

| Werkzeug | Macht |
| --- | --- |
| `rechnung_entwurf_anlegen` | Rechnungsentwurf mit Kunde, Datum, Leistungszeitraum, Positionen, Kopf- und Fußtext |
| `rechnung_entwurf_aendern` | ändert die genannten Felder eines Entwurfs, den dieser Zugang angelegt hat |
| `angebot_entwurf_anlegen` | Angebotsentwurf, dazu mit Gültigkeit, optionalen und alternativen Positionen |
| `angebot_entwurf_aendern` | ändert die genannten Felder eines Angebotsentwurfs, den dieser Zugang angelegt hat |

Der Entwurf ist derselbe wie aus der [REST-API](api.md): Besteuerung, Zahlungsziel, Skonto und Format kommen vom Kunden oder aus den Firmendaten. [Bestell- und Vertragsnummer](kontakte-rechnungen.md#bestellung-und-vertrag) nimmt er vom Kunden mit.

Die Antwort nennt die Summen, was bis zum Festschreiben noch fehlt, und den Link auf den Entwurf. Was die Werkzeuge nicht kennen, etwa Rabatt, Währung oder Zahlungsart, stellst du im Editor ein.

- **Nichts doppelt:** Der Assistent gibt jedem Entwurf eine Kennung. Wiederholt er den Aufruf, etwa nach einem Verbindungsabbruch, bekommt er den vorhandenen Entwurf zurück.
- **Nur eigene Entwürfe:** Ein Zugang ändert nur, was er selbst angelegt hat, auch wenn du den Entwurf danach überarbeitet hast. Nach einem neuen Token oder einer neuen Verbindung änderst du ältere Entwürfe in Haben.
- **Leistungszeitraum:** Nennt der Assistent beim Ändern nur den Beginn, gilt er als einzelner Leistungstag, und ein bisheriges Ende entfällt.
- **Fremde Währung:** Der Assistent nennt Preise in Euro. Stellst du einen Entwurf auf eine andere Währung um, änderst du die Positionen nur noch in Haben. Texte, Daten und Kunden ändert er weiter.
- **Kundenwechsel:** Setzt der Assistent beim Ändern einen anderen Kunden, bleiben Besteuerung, Zahlungsziel und Format wie vorher. Mit einem neuen Entwurf gelten die Vorgaben des neuen Kunden.

## Bankabgleich im Gespräch

„Welche Umsätze sind noch offen, und was schlägst du vor?“ `bankumsaetze_ohne_zuordnung` nennt zu jedem Umsatz denselben Status und [Vorschlag](bank-vorschlaege.md) wie die Liste unter **Bank**: die passende Rechnung, den Beleg oder die Buchungsart, und ob in Haben ein Klick auf **Bestätigen** genügt.

Zuordnen und bestätigen machst du in Haben, der Link führt direkt zum Umsatz.

Mit dem Recht `haben:bankabruf` kommt `bankumsaetze_abrufen` dazu. Es holt neue Umsätze wie **Jetzt abrufen** unter [Bank](bank.md), für die Verbindung eines Kontos oder nacheinander für alle Banken, PayPal, Stripe und eBay; Etsy, Amazon, Google Play und App Store nicht.

Danach laufen wie nach jedem Abruf die automatische Zuordnung von [Zahlungseingängen](bank-automatik.md#eindeutige-zahlungseingänge-automatisch-zuordnen) und [Rücklastschriften](bank-lastschriften.md#rücklastschrift-automatisch-zuordnen) und das [Buchen der PayPal-Gebühren](bank-paypal.md#paypal-gebühren-automatisch-buchen), wenn du sie eingeschaltet hast.

- **TAN und Anmeldung bleiben in Haben:** Verlangt die Bank eine TAN, ist die Zustimmung abgelaufen oder der Zugang abgelehnt, sagt der Assistent das und nennt den Link.

    Bis du es in Haben erledigt hast, fragt er diese Bank nicht noch einmal.

    Läuft in Haben über FinTS gerade ein Abruf, eine Einrichtung oder eine TAN-Abfrage, ruft er dort nichts ab, nach einer abgebrochenen TAN-Abfrage bis zu zehn Minuten lang.
- **Abstand:** Je Verbindung liegen mindestens zehn Minuten zwischen zwei Abrufen, auch nach einem gescheiterten.

    Über Enable Banking ruft er nach drei Abrufen in 24 Stunden nicht mehr ab: Ohne dich sind nur vier erlaubt ([Art. 36 Abs. 5 Buchst. b der Delegierten Verordnung (EU) 2018/389](https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:02018R0389-20230725)), und einen braucht der tägliche Abruf.

    **Jetzt abrufen** begrenzt Haben nicht, die Bank kann es aber ablehnen.

## Voranmeldungen aus Lexware Office vergleichen

Die `lexoffice_`-Werkzeuge helfen beim [Umzug aus Lexware Office](lexoffice.md). Was der Assistent damit prüfen kann:

- **Vollständigkeit:** `lexoffice_abgleich` zeigt je Jahr, welche Prüfungen offen sind (fehlender DATEV-Stapel, ELSTER-Protokolle, Kontoauszüge, Belege ohne Datei), welche Dateien abgelegt sind und welche Belege der Abruf nicht lesen konnte.
- **Voranmeldungen:** Gib dem Assistenten die Zahlen einer in Lexware Office abgegebenen Voranmeldung, etwa „Vergleich die Voranmeldung März 2025 aus Lexware Office mit dem Altbestand in Haben: Kz 81 12.345, Kz 66 1.234“.

    Er nimmt die nachgerechneten Monatswerte aus `lexoffice_abgleich` und geht bei einer Abweichung mit `lexoffice_belege` und `lexoffice_beleg` bis auf den einzelnen Beleg zurück. Was weder Einnahme noch Ausgabe ist ([Einordnung](lexoffice-abgleich.md#einordnung-bei-gmbh-und-ug)), steht summiert unter `nichtEinnahmeOderAusgabe`.
- **Konten und EÜR:** Die Lexware-API liefert keine Buchungen. Die stehen im DATEV-Buchungsstapel, den du im Archiv ablegst. `lexoffice_konten` rechnet daraus Salden je Konto und Monat oder Jahr, `lexoffice_buchungen` zeigt die einzelnen Buchungen eines Kontos.

    Leg Saldenliste oder EÜR aus Lexware Office daneben (Zahlen ins Gespräch kopieren), dann vergleicht der Assistent Konto für Konto.

Den Abruf selbst und das Hochladen der Exporte machst du in Haben. PDFs im Archiv kann der Assistent nicht lesen.
