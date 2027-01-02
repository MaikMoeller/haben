---
title: "Jahresarchiv: Dokumente, Anlagen, Kasse"
description: >-
  Welche Ordner und Dateien zu Rechnungen, Belegen, Anlagen, Fahrzeugen und Kasse im Jahresarchiv liegen und
  wie die CSV-Dateien aufgebaut sind.
---

# Inhalt des Jahresarchivs

Diese Seite nennt die Dateien zu Dokumenten, Anlagen und Kasse. Journal, Bank, Steuer, Stammdaten und Protokoll stehen unter [Buchungen, Bank und Protokoll](exporte-inhalt-buchungen.md).

## Dokumente, Anlagen, Kasse

| Pfad | Inhalt |
| --- | --- |
| `LIESMICH.txt` | Firma, Steuernummer, Zeitraum, Erstellungszeitpunkt, Haben-Version, Erklärung aller Ordner, Prüfanleitung und Hinweise zur Aufbewahrung |
| `angebote/` | Nur wenn vorhanden: festgeschriebene Angebote als PDF, `angebote.csv` mit Antwort des Kunden, Rechnung, Beträgen in der Währung des Angebots (ohne laufende Positionen), Währung, SHA-256 und Intervall laufender Positionen; ihre [Anhänge](angebote-positionen.md#anhänge) unter `angebote/anhaenge/` (Name: Nummer_Dateiname) mit `anhaenge.csv` (Angebot, ursprünglicher Dateiname, Größe, SHA-256, ID, Angehängt am) |
| `auftragsbestaetigungen/` | Nur wenn vorhanden: festgeschriebene Auftragsbestätigungen als gespeichertes PDF, `auftragsbestaetigungen.csv` mit Nummer, Belegdatum, Kunde, Angebot (falls aus einem Angebot), Beträgen in der Währung der Bestätigung, Währung, Storno (Datum und Grund) und SHA-256 |
| `lieferscheine/` | Nur wenn vorhanden: festgeschriebene [Lieferscheine](lieferscheine.md#lieferscheine) als PDF und `lieferscheine.csv` mit Nummer, Datum, Lieferdatum, Kunde, Auftragsbestätigung, Rechnung, Storno, Ersatz und SHA-256 |
| `rechnungen/` | Festgeschriebene Rechnungen, Stornos und Korrekturen als PDF und E-Rechnungs-XML (bei ZUGFeRD steckt das XML zusätzlich im PDF, ohne PDF übernommene nur als XML); `rechnungen.csv` mit Beträgen (in Euro; bei Fremdwährung mit Währung und Kurs), Format, Zeitpunkt der Festschreibung und SHA-256. Entwürfe fehlen. Nur wenn vorhanden: [zusätzliche und nachgereichte Anhänge](rechnungen-versenden.md#zusätzliche-anhänge) unter `rechnungen/anhaenge/` (Name: Nummer_Dateiname) mit `anhaenge.csv` (Rechnung, ursprünglicher Dateiname, Größe, SHA-256, ID, Angehängt am). |
| `rechnungen/verrechnungen.csv` | Nur wenn vorhanden: [Verrechnungen einer Rechnung mit ihrer Korrektur](rechnungen-verrechnen.md#verrechnen-ohne-zahlung) ohne Zahlung, je Verrechnung eine Zeile für jede Seite: Datum, Rechnung, Gegenbeleg, Betrag, Notiz, „Hebt auf“, „Paar“ (verbindet beide Zeilen; die Gegenzeilen einer Aufhebung haben ein eigenes), „Angelegt“ und die IDs von Rechnung und Gegenbeleg; aufgehobene als Gegenzeile, nur dort ist „Hebt auf“ gefüllt |
| `belege/` | Alle Belege des Jahres als Originaldatei, Name `Datum_Lieferant_Kurz-ID`; `belege.csv` mit Beträgen je Steuersatz, Kategorie und Konto (je Position), Privatanteil, Zahlung, Status, Storno, SHA-256 und ursprünglichem Dateinamen. „Privatanteil %“ ist leer, wenn neben betrieblichen Positionen ein Privatanteil als Betrag in `positionen.csv` steht, und 100, wenn der ganze Beleg privat ist |
| `belege/positionen.csv` | Je Position eines Belegs Kategorie, eigenes Konto, Beschreibung, Steuersatz, Netto, Steuer, Währung, Netto in Währung und Kostenstellen, über die Beleg-ID mit `belege.csv` verbunden. Ein Privatanteil hat die Kategorie `privatentnahme` und nennt die Position, von der er abgeteilt ist. „Gehört zu Position“ bleibt leer bei einer eigenen privaten Position und wo ein älterer Beleg den Bezug nicht speichert. Belege, die Haben noch ohne Positionen gespeichert hat, haben eine Zeile je Steuersatz mit dem ganzen Betrag. Ihr Privatanteil steht als Prozentsatz in `belege.csv`. Steht „Abrechnung“ auf ja, sind die Positionen die Kosten einer [Abrechnung über einen Zeitraum](belege-abrechnung.md), und gebucht ist nur die Differenz aus `belege.csv`. Ein Privatanteil gilt dort im selben Verhältnis für die Differenz. Fehlt die Aufstellung am Beleg, steht als Position nur die Differenz. „Netto in Währung“ ist leer, wenn ein älterer Beleg es nur für mehrere Positionen zusammen nennt |
| `belege/bewirtung/`, `belege/bewirtung.csv` | Nur wenn vorhanden: [Bewirtungsbelege](belege-bewirtung.md#bewirtungsbeleg-als-pdf) als PDF, Angaben und Rechnung zusammen; in der CSV alle Fassungen der Angaben mit Zeitpunkt, Person und ob bestätigt |
| `belege/verrechnungen.csv` | Nur wenn vorhanden: [Verrechnungen von Belegen](belege-verrechnen.md) mit einer Gutschrift oder Aufladung. Die Gegenzeile trägt das Datum der Aufhebung. „Hebt auf“ verweist auf die ursprüngliche Verrechnungs-ID. Für die KOST1 suche die Beleg-ID als „Quell-ID“ im Journal des Jahres, in dem Haben den Beleg gebucht hat. |
| `anlagen/anlagenverzeichnis.csv` | Anlagenverzeichnis des Jahres je Anlage: Anschaffung (Kosten mit den nachträglichen bis zum Jahresende), Abschreibung mit Nutzungsdauer, degressivem Satz, Jahr des Wechsels zur linearen AfA und Erinnerungswert (Verzeichnis nach § 7a Abs. 8 EStG), Buchwert am Jahresanfang, Zugang, AfA, Sonder-AfA, Abgang, Buchwert am Jahresende, ob die AfA gebucht ist, bei privat genutzten Fahrzeugen Satz, Bruttolistenpreis, Entnahme und Umsatzsteuer der Privatnutzung, dazu die KOST1 der Anlage und die Belege nachträglicher Anschaffungskosten |
| `anlagen/fahrzeuge.csv` | Nur wenn vorhanden: [gemietete und geleaste Fahrzeuge](anlagen-leasing.md#gemietete-und-geleaste-fahrzeuge) mit Privatnutzung im Jahr: Antrieb, Satz, Listenpreis, Wahl „Umsatzsteuer auf die Privatnutzung“ (ja oder nein), Zeitraum, „In Haben ab“, Monate, Entnahme, Umsatzsteuer im Jahr, ob gebucht |
| `pauschalen/pauschalen.csv` | Nur wenn vorhanden: Pauschalen ohne Beleg mit ihren Angaben als Eigenbeleg und ihrer KOST1; Stornos als Gegenzeile |
| `fahrtenbuch/<Fahrzeug>.csv` und `.pdf` | Nur wenn vorhanden: das [Fahrtenbuch](fahrtenbuch.md) je Fahrzeug mit Einträgen im Jahr, mit Tag der Erfassung, Stornos und Lücken; das PDF nennt auch den betrieblichen Anteil |
| `fahrtenbuch/privatanteil.csv` | Nur wenn vorhanden: der gebuchte [Privatanteil](fahrtenbuch.md#privatanteil-buchen) je Fahrzeug und Zeitraum mit Kilometern, Kosten, AfA, Entnahme, Umsatzsteuer, Notiz und Buchungs-ID; Stornos als Gegenzeile |
| `kasse/kassenbuch.csv` | Nur wenn vorhanden: Kassenbuch mit fortlaufender Nummer, Anfangsbestand und Bestand nach jeder Zeile, bei Bareinnahmen die Rechnungsnummer, bei Belegen die Belegnummer, die enthaltene Umsatzsteuer, das Gegenkonto, der Tag der Erfassung und ob in Haben ein Beleg liegt, bei einer GbR Beteiligtennummer und Name des Gesellschafters einer Einlage oder Entnahme |
| `kasse/kassenbuch.pdf` | Nur wenn vorhanden: dasselbe [Kassenbuch](kasse-auswertungen.md#auswertungen) als Bericht mit Summen und Endbestand |
| `kasse/zaehlprotokolle.pdf` | Nur wenn vorhanden: die [Zählprotokolle](kasse-zaehlen.md#kasse-zählen) des Jahres, je Zählung eine Seite |
| `kasse/belege/<Nr.>/` | Nur wenn vorhanden: [Belege zu Einlagen, Entnahmen und Geldtransit](kasse-belege.md#belege-zu-einlage-entnahme-und-geldtransit), je Nummer im Kassenbuch ein Ordner |

## CSV-Format

Alle CSV-Dateien im Archiv, die EÜR, die [Kostenstellenauswertung](buchhaltung-kostenstellen.md#kostenstellen-auswerten), die [Kunden](auswertungen-kunden.md) und die [Liquidität](liquiditaet.md#als-csv-und-pdf-herunterladen) als CSV sind gleich aufgebaut:

- UTF-8 mit BOM, Trennzeichen Semikolon, Zeilenende CRLF
- Beträge mit Dezimalkomma und ohne Tausenderpunkt (`1234,56`), negative mit Minus; in Euro, außer `angebote.csv` und `auftragsbestaetigungen.csv`, die den Betrag in der Währung des Belegs nennen
- Datumsangaben als `JJJJ-MM-TT`, Zeitpunkte in UTC nach ISO 8601; bei der Liquidität gilt das für die Datumsspalten, in Kopf und Texten steht `TT.MM.JJJJ`
- Felder mit Semikolon, Anführungszeichen oder Zeilenumbruch in Anführungszeichen, Anführungszeichen verdoppelt (RFC 4180)
- Wahrheitswerte als `ja` bzw. `nein`
