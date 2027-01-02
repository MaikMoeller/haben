import pkg from "../../../../package.json" with { type: "json" };
import type { schema } from "../../db/index.ts";

// LIESMICH.txt des Jahresarchivs und die Haben-Version, die es nennt

export const HABEN_VERSION: string = pkg.version;

/** Für wen das Archiv entsteht; der Steuerberatung fehlen Werte im Änderungsprotokoll (export-audit.ts) */
export type ArchivLeser = "inhaber" | "steuerberatung";

/** Abschnitt der Ordnerliste zu kasse/ */
const KASSE = `kasse/kassenbuch.csv     Nur wenn vorhanden: Kassenbuch des Jahres mit fortlaufender
                         Nummer, Anfangsbestand und Bestand nach jeder Zeile; bei
                         Bareinnahmen auf Rechnungen die Rechnungsnummer, dazu die im
                         Betrag enthaltene Umsatzsteuer, das Gegenkonto, der Tag
                         der Erfassung und ob in Haben ein Beleg liegt
                         („nein“: keine Datei, Papier ist möglich).
kasse/kassenbuch.pdf     Dasselbe Kassenbuch als Bericht mit Summen und Endbestand.
kasse/belege/<Nr.>/      Nur wenn vorhanden: Dateien zu Einlagen, Entnahmen und Geld von
                         oder zur Bank, je Nummer im Kassenbuch ein Ordner.
kasse/zaehlprotokolle.pdf
                         Nur wenn vorhanden: Zählprotokolle der Kasse, je Zählung eine
                         Seite mit Scheinen und Münzen, Bestand laut Kassenbuch
                         und Differenz.`;

/** Abschnitt der Ordnerliste zu fahrtenbuch/ */
const FAHRTENBUCH = `fahrtenbuch/<Fahrzeug>.csv
                         Nur wenn vorhanden: Fahrtenbuch je Fahrzeug mit den Fahrten
                         und Kilometerständen des Jahres, dem Tag der Erfassung,
                         Stornos und Kilometern ohne Aufzeichnung.
fahrtenbuch/<Fahrzeug>.pdf
                         Dasselbe Fahrtenbuch als Bericht mit den Kilometern je Art
                         und dem betrieblichen Anteil.
fahrtenbuch/privatanteil.csv
                         Nur wenn vorhanden: gebuchte Privatanteile laut Fahrtenbuch
                         mit Kilometern, Kosten und Beträgen, auch Stornos.`;

const OHNE_WERTE = `Dieses Archiv ist mit dem Zugang der Steuerberatung geladen: Alte und neue
Werte stehen in audit.csv nur bei Buchhaltung und Stammdaten, also festgeschriebenen
Rechnungen, Belegen, Buchungen, Bank, Kasse, Umsatzsteuer, Anlagen, Kontakten und
Firmendaten. Bei allem anderen steht dort nur, dass sich etwas geändert hat.
Die Spalten Vorgänger-Hash und Hash sind leer, und der Prüfwert fehlt in
protokoll/pruefwert.txt und in der Verfahrensdokumentation.
Für eine Prüfung (Z3) lädt der Inhaber das Archiv.
`;

export function readme(year: number, now: Date, company: typeof schema.company.$inferSelect | undefined, leser: ArchivLeser = "inhaber"): string {
  const created = new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeStyle: "medium", timeZone: "Europe/Berlin" }).format(now);
  return `Haben – Jahresarchiv ${year}
${"=".repeat(21 + String(year).length)}

Firma:          ${company?.name || "–"}${company?.steuernummer ? `, Steuernummer ${company.steuernummer}` : ""}
Zeitraum:       01.01.${year} bis 31.12.${year}
Erstellt:       ${created} (${now.toISOString()})
Haben-Version:  ${HABEN_VERSION}

Dieses Archiv enthält alle Rechnungen, Belege, Buchungen, Bankumsätze und
Umsatzsteuer-Voranmeldungen des Jahres ${year}, wie sie in Haben gespeichert sind.
Zugeordnet wird nach Datum: Rechnungen nach Rechnungsdatum, Belege nach Belegdatum
(ohne Datum nach Tag des Hochladens), Buchungen nach Buchungsdatum, Bankumsätze nach
Buchungstag, Voranmeldungen nach Zeitraum, das Protokoll nach Zeitpunkt der Änderung.


INHALT

rechnungen/              Festgeschriebene Ausgangsrechnungen als PDF und E-Rechnungs-XML, ohne PDF übernommene nur als XML
                         (bei ZUGFeRD steckt das XML zusätzlich im PDF), dazu
                         rechnungen.csv mit Beträgen und SHA-256 aus der Festschreibung.
                         Entwürfe ohne Rechnungsnummer sind nicht enthalten. Nur wenn
                         vorhanden: zusätzliche Anhänge der Rechnungen unter anhaenge/,
                         Name: Nummer_Dateiname, mit anhaenge.csv.
rechnungen/verrechnungen.csv
                         Nur wenn vorhanden: Verrechnungen einer Ausgangsrechnung mit
                         einer Kundenkorrektur ohne Zahlung, je Verrechnung beide Seiten
                         mit Datum, Betrag und Grund; aufgehobene als Gegenzeile.
angebote/                Nur wenn vorhanden: festgeschriebene Angebote des Jahres als PDF,
                         angebote.csv mit Antwort des Kunden und daraus entstandener
                         Rechnung. Netto, USt und Brutto ohne laufende Positionen,
                         deren Beträge im PDF stehen. Nur wenn vorhanden: zusätzliche Anhänge der Angebote
                         unter anhaenge/, Name: Nummer_Dateiname, mit anhaenge.csv.
auftragsbestaetigungen/  Nur wenn vorhanden: festgeschriebene Auftragsbestätigungen als
                         gespeichertes PDF; auftragsbestaetigungen.csv mit Beträgen,
                         der Angebotsnummer, sofern vorhanden, Storno (Datum und
                         Grund) und SHA-256.
lieferscheine/           Nur wenn vorhanden: festgeschriebene Lieferscheine als
                         gespeichertes PDF; lieferscheine.csv mit Datum, Lieferdatum,
                         Kunde, Auftragsbestätigung, Rechnung, Storno, Ersatz und
                         SHA-256.
belege/                  Eingangsrechnungen und Quittungen als Originaldatei,
                         Name: Datum_Lieferant_Kurz-ID; belege.csv mit Beträgen je
                         Steuersatz, Status, Storno (Datum und Grund), SHA-256 und
                         ursprünglichem Dateinamen. „Privatanteil %“ ist leer, wenn
                         neben betrieblichen Positionen ein Privatanteil als Betrag
                         in positionen.csv steht, und 100, wenn der ganze Beleg
                         privat ist.
belege/positionen.csv    Je Position eines Belegs eine Zeile: Kategorie, eigenes
                         Konto, Beschreibung, Steuersatz, Netto, Steuer, Währung,
                         Netto in Währung und Kostenstellen; die Beleg-ID ist die ID
                         in belege.csv. Ein Privatanteil hat die Kategorie
                         „privatentnahme“ und nennt die Position, von der er
                         abgeteilt ist. „Gehört zu Position“ bleibt leer bei einer
                         eigenen privaten Position und wo ein älterer Beleg den
                         Bezug nicht speichert.
                         Belege von vor den Positionen haben eine Zeile je Steuersatz
                         mit dem ganzen Betrag, ihr Privatanteil steht als
                         Prozentsatz in belege.csv. „Abrechnung“ steht auf ja bei
                         einer Abrechnung über einen Zeitraum: Dort sind die
                         Positionen die Aufstellung der Kosten, gebucht ist nur die
                         Differenz zu den Vorauszahlungen aus belege.csv. Ein
                         Privatanteil gilt dort im selben Verhältnis für die
                         Differenz. Fehlt die Aufstellung am Beleg, steht als
                         Position nur die Differenz. „Netto in Währung“ ist leer,
                         wenn ein älterer Beleg es nur für mehrere Positionen
                         zusammen nennt.
belege/bewirtung/        Nur wenn vorhanden: Bewirtungsbelege als PDF, Angaben und
                         Rechnung zusammen, beim Export erzeugt.
belege/bewirtung.csv     Nur wenn vorhanden: jede Fassung der Angaben zur Bewirtung
                         mit Anlass, Teilnehmern, Ort, Tag, Höhe und Trinkgeld,
                         dazu Person, Zeitpunkt und ob sie nach dem Buchen kam.
belege/verrechnungen.csv Nur wenn vorhanden: Verrechnungen zweier Eingangsbelege ohne
                         Zahlung (etwa eine Gutschrift gegen eine Rechnung), je
                         Verrechnung beide Seiten mit Datum, Betrag und Grund;
                         aufgehobene als Gegenzeile. Ein Beleg, der eine Aufladung
                         verbraucht, steht mit einer Zeile und der Zuordnungs-ID der
                         Aufladung aus bank/zuordnungen.csv.
buchungen/journal.csv    Journal, eine Zeile je Buchungszeile (Konto, Soll, Haben,
                         Steuerschlüssel, Bemessungsgrundlage bei Ist-Versteuerung an
                         der Zahlung, KOST1 und KOST2, an Steuerzeilen nur KOST1);
                         Stornos verweisen auf die Ursprungsbuchung.
anlagen/anlagenverzeichnis.csv
                         Anlagenverzeichnis des Jahres: Anschaffung, Buchwert am
                         Jahresanfang, Zugang, AfA, Abgang und Buchwert am Jahresende,
                         dazu die KOST1 der Anlage und die Belege
                         nachträglicher Anschaffungskosten.
anlagen/fahrzeuge.csv    Nur wenn vorhanden: gemietete und geleaste Fahrzeuge mit
                         Privatnutzung nach der 1-%-Regel, je Fahrzeug Listenpreis,
                         Satz, Zeitraum, Monate, Entnahme und Umsatzsteuer im Jahr.
pauschalen/pauschalen.csv
                         Nur wenn vorhanden: Pauschalen ohne Beleg (Homeoffice-Tage,
                         Fahrten, Verpflegungsmehraufwand, Wege zur Betriebsstätte) mit
                         ihren Angaben als Eigenbeleg und ihrer KOST1; Stornos als
                         Gegenzeile.
${FAHRTENBUCH}
${KASSE}
bank/<IBAN>/umsaetze.csv Importierte Kontoumsätze je Konto (Zahlungsdienstleister unter ihrem Namen).
                         Bestätigte Dubletten behalten ihren Betrag und ihre Importdatei,
                         stehen als Dublette in der Liste und haben einen offenen Betrag von 0.
bank/zuordnungen.csv     Zuordnungen zu Rechnungen, Belegen und Direktbuchungen,
                         mit der Notiz einer Direktbuchung. Aufhebungen stehen
                         als Gegenzeile in der Datei.
bank/belege/<Zuordnungs-ID>/ Externe PDFs zu steuerfreien Direktbuchungen im Zahlungsjahr.
                         Die Zuordnungs-ID steht in bank/zuordnungen.csv.
bank/verrechnungen.csv   Nur bei Verrechnungen (etwa Kartenprüfung und Rückbuchung).
                         Mit Notiz, ohne Buchung. Aufhebungen stehen als Gegenzeile.
bank/ausbuchungen.csv    Nur wenn vorhanden: ausgebuchte Reste von Rechnungen und Belegen
                         (Skonto, Forderungsausfall, Nachlass eines Dritten,
                         Kursdifferenz); aufgehobene als Gegenzeile; bei Skonto zu einer Bareinnahme
                         die Nummer im Kassenbuch.
bank/importe.csv         Importierte Kontoauszugsdateien und Kontoabrufe mit SHA-256,
                         Zeitraum, Salden und Hinweisen; abgelehnte Abrufe ohne Zeitraum
                         nach dem Tag des Abrufs; ein Abruf, der einen Umsatz des Jahres
                         verbunden hat (etwa vom 30.12.), auch im Jahr dieses Umsatzes.
                         Die importierten Dateien selbst speichert Haben nicht.
bank/kontoauszuege.csv   Nur wenn vorhanden: als Datei hochgeladene Kontoauszüge,
                         deren Zeitraum das Jahr berührt, mit Salden, Zeitpunkt der
                         Festschreibung und eines Stornos; die Spalte Datei nennt
                         den Pfad unter bank/.
bank/kontoauszug-umsaetze.csv
                         Die Umsätze jedes Kontoauszugs; die Umsatz-ID steht in
                         bank/<IBAN>/umsaetze.csv im Archiv des Jahres, in dem der
                         Umsatz gebucht ist.
bank/quellen.csv         Nur wenn vorhanden: Herkunft der abgerufenen Umsätze: je
                         Ereignis (Bankabruf, Etsy, PayPal, REST-Import) die Quelle
                         mit Stichtag, der Abruf, der Umsatz, den Haben angelegt oder
                         verbunden hat, und die gelieferten Referenzen (Anbieterreferenz,
                         Ereigniscode, EndToEndId, Bezug, Auszahlung, Bestellung).
bank/klaerungen.csv      Nur wenn vorhanden: geklärte Konflikte im Abruf: bisheriger und
                         gelieferter Umsatz, die Entscheidung und ein neu angelegter
                         Umsatz; der abgelehnte Abruf steht in bank/importe.csv.
bank/von-hand.csv        Nur wenn vorhanden: von Hand eingetragene Umsätze mit der
                         letzten Fundstelle auf dem Kontoauszug oder in der
                         Kontoübersicht des Anbieters, wer sie wann eingetragen hat
                         und welchen Umsatz ein Storno aufhebt; jeder hat in
                         bank/importe.csv einen Import im Format „hand“.
umsatzsteuer/<JJJJ-MM>/  Voranmeldung mit den gespeicherten Kennzahlen (anmeldung.json),
                         jede Prüfung und Übermittlung (übermittlungen.csv) mit
                         ERiC-Protokoll (PDF) und gesendetem bzw. empfangenem XML;
                         bei einer Abgabe außerhalb von Haben der Vermerk mit dem
                         Übermittlungsprotokoll aus Mein ELSTER (PDF).
steuer/gewerbesteuer.csv Werteblatt der gewerblichen GbR, nach Übermittlung oder Vermerk
                         in der abgegebenen Fassung.
steuer/gewerbesteuer/    Nach erfolgreicher Übermittlung aus Haben: Erklärung (XML),
                         Nachweis mit Transferticket (JSON) und, soweit vorhanden,
                         Antwort (XML) und Übermittlungsprotokoll (PDF).
steuer/feststellung.csv  Bei einer GbR mit gespeichertem Verteilungsschlüssel: Gewinnanteile,
                         Sonderbetrieb, Gesamtanteil, Einlagen und Entnahmen je Gesellschafter, nach dem
                         Vermerk der Anlage EÜR so, wie sie abgegeben wurden.
stammdaten/              Kontakte (aktueller Stand und alle Versionen), Bankkonten und
                         Firmendaten, bei mehreren Betrieben mit deren Einkunftsart.
                         Das ELSTER-Zertifikat ist absichtlich nicht enthalten.
                         Nur wenn vorhanden: Bestätigungen von USt-IdNrn. beim BZSt im
                         Jahr (ustid-bestaetigungen.csv) mit der Antwort als Nachweis.
stammdaten/kostenstellen.csv
                         Die Kostenstellen zu KOST1 und KOST2, auch archivierte: Feld,
                         Kennung, Name und Betrieb oder Sphäre. Bei mehreren Betrieben
                         nennt die Zeile ohne Kennung den Betrieb für Buchungen ohne
                         KOST1; zu ihm gehören auch Buchungen mit einer KOST1 ohne
                         Betrieb. Die EÜR je Betrieb ordnet diese Zeilen anders zu:
                         - Quelle „Anlage“ (AfA, Privatnutzung, Abgang): dem Betrieb der
                           KOST1 in anlagen/anlagenverzeichnis.csv; die Quell-ID ist dort
                           die ID.
                         - Zahlungen auf Rechnungen und Belege: dem Betrieb der KOST1 an
                           den Erlös- oder Aufwandszeilen der Rechnung oder des Belegs,
                           bei mehreren anteilig. Bei Quelle „Zahlung“ ist die Quell-ID
                           die Zuordnungs-ID in bank/zuordnungen.csv. Die Rechnungs-ID
                           oder Beleg-ID dort ist im Journal die Quell-ID der Rechnung
                           oder des Belegs, gebucht vielleicht im Archiv eines früheren
                           Jahres. Bei Quelle „Zahlung zum Beleg“ ist die Quell-ID die
                           Beleg-ID, bei Bareinnahmen nennt kasse/kassenbuch.csv die
                           Rechnung. Für Entnahmen und Einlagen darin gilt der nächste
                           Punkt.
                         - Entnahmen und Einlagen ohne KOST1, außer bei Quelle „Anlage“:
                           dem Betrieb, auf den die KOST1 der übrigen Zeilen ihrer
                           Buchung zeigt, wenn es einer ist, sonst dem Betrieb für
                           Buchungen ohne KOST1. Zu diesem zählen auch übrige Zeilen
                           ohne KOST1, etwa Gewerbesteuer. Nicht zählen Steuerzeilen
                           und Zeilen wie Bank, Forderungen oder Verbindlichkeiten.
                         - Verrechnungen zweier Eingangsbelege (Quelle „Verrechnung“,
                           die Quell-ID ist die Verrechnungs-ID in
                           belege/verrechnungen.csv, dort stehen Beleg-ID und
                           Gegenbeleg-ID): am Tag der Verrechnung wie eine Zahlung
                           auf beide Belege, dem Betrieb der KOST1 des jeweiligen
                           Belegs, bei mehreren anteilig. Die Beleg-ID ist im Journal
                           die Quell-ID des Belegs. Die KOST1 steht im Journal des
                           Jahres, in dem Haben den Beleg gebucht hat. Das kann vor
                           dem Belegjahr liegen.
                           Die Gegenzeile („Hebt auf“) wirkt mit umgekehrtem Vorzeichen
                           am Tag der Aufhebung.
                           Bucht die Verrechnung Vorsteuer vom Zwischenkonto um,
                           tragen die Steuerzeilen die KOST1 des Belegs. Die Umbuchung
                           zählt nicht noch einmal als Ausgabe.
                           Verbraucht ein Beleg eine Aufladung, zählt er ebenso nach
                           seiner KOST1. Der Aufwand der Aufladung, den die Verrechnung
                           zurückgibt, trägt keine KOST1 und zählt zum Betrieb für
                           Buchungen ohne KOST1.
                         - Verrechnungen einer Rechnung mit ihrer Korrektur
                           (rechnungen/verrechnungen.csv, ebenfalls Quelle
                           „Verrechnung“, aber ohne Spalte für die Quell-ID):
                           Es fließt kein Geld. Bei Skonto oder Forderungsausfall
                           kann die Verrechnung die Zuordnung von Entgelt und
                           Umsatzsteuer je Betrieb berichtigen. Spätere Zahlungen
                           auf die Rechnung verteilt Haben über den Rest, der nach
                           der Korrektur bleibt.
                         - Gewerbesteuer mit Zinsen und Zuschlägen: dem Betrieb mit
                           Einkunftsart „gewerbe“ in stammdaten/firma.json (betriebe),
                           wenn es genau einen gibt.
                         - Gezahlte und erstattete Umsatzsteuer: nicht einem Betrieb;
                           Haben teilt sie nach der Zahllast der Betriebe auf,
                           abziehbare Zinsen und Zuschläge dazu nach den Anteilen an der
                           gezahlten Umsatzsteuer.
lexoffice/               Nur bei übernommenem Altbestand: Rechnungen und Belege aus
                         Lexware Office, sevDesk, FastBill, MOCO oder BuchhaltungsButler (Spalte
                         Quelle; in Lexware-Office-ID steht bei sevDesk Art und ID, z. B. invoice/123,
                         bei FastBill und MOCO mit Präfix, z. B. fastbill/invoice/123) mit
                         Originaldateien und Dateistand (belege.csv), Einzelzahlungen aus
                         sevDesk (zahlungen.csv), später nachgetragene Zahlungsstände aus
                         sevDesk und Lexware Office (zahlungsstand.csv), Bankumsätze aus sevDesk (bankumsaetze.csv,
                         ohne Tage, die der Zeitraum eines Kontoauszugs oder Abrufs in
                         Haben für dasselbe Konto abdeckt), was an Dateien fehlte oder nachkam
                         (dateistand.csv), die Zeilen des
                         DATEV-Buchungsstapels (datev-buchungen.csv) und die unveränderten
                         Originalexporte des Jahres (originale/: DATEV, IDEA,
                         ELSTER-Protokolle, Kontoauszüge, Finanzberichte der
                         App-Stores, Sonstiges wie die Dateiablage aus sevDesk).
                         Belege aus sevDesk tragen in belege.csv die Tags (Spalte Tags).
                         Bei Umzug aus Lexware Office außerdem Angebote, Auftragsbestätigungen
                         und Lieferscheine (auftraege.csv, auftraege/).
sevdesk/                 Nur bei Umzug aus sevDesk: Angebote, Auftragsbestätigungen und
                         Lieferscheine (auftraege.csv, mit Spalte Tags), Mahnungen,
                         Voranmeldungen, der Verlauf der Objekte im Jahr mit Notizen und
                         Einträgen des Systems (verlauf.csv; eine bearbeitete Notiz mit jeder
                         Fassung), die Notizen je Kontakt als Text (kontaktnotizen.txt), die
                         Zeiten des Jahres (zeiten.csv), die im Jahr aus sevDesk versendeten
                         E-Mails mit Empfänger, Text und weiteren Anhängen
                         (emails.csv) und beim Export die Kontaktfelder,
                         die Haben nur archiviert, samt den eigenen (kontaktfelder.csv)
                         und die Textvorlagen (textvorlagen.csv).
protokoll/audit.csv      Änderungsprotokoll des Jahres mit altem und neuem Wert, in der
                         Reihenfolge der Hash-Kette mit Vorgänger-Hash und Hash je Eintrag.
protokoll/benutzer.csv   Suche den Wert aus „Benutzer“ in audit.csv in der Spalte „ID“.
                         Dort steht, welche Person, welches API-Token oder welcher Dienst
                         die Änderung vorgenommen hat. „Nicht zugeordnet“ bedeutet, dass
                         keine eindeutige Zuordnung möglich ist. Bei älteren Einträgen
                         kann die ID eine E-Mail-Adresse sein.
protokoll/pruefwert.txt  Prüfwert (Kopf der Hash-Kette) beim Erstellen des Archivs und am
                         Ende des Jahres.
protokoll/versionen.csv  Eingesetzte Haben- und PostgreSQL-Versionen im Jahr mit Startzeitpunkt
                         (einschließlich fortgeführtem Vorjahresstand und Verweis auf Hinweise).
verfahrensdokumentation.md
                         Verfahrensdokumentation in der Fassung beim Erstellen des Archivs
                         (Markdown), mit Stand und Haben-Version.
index.xml                Beschreibung aller CSV-Dateien (Pfad, Zeichensatz, Trenner, Spalten,
                         Beträge und Daten) nach dem Beschreibungsstandard der Finanzverwaltung
                         (GDPdU), mit der eine Prüfsoftware die Dateien einliest. Die DTD
                         gdpdu-01-03-2019.dtd gehört dazu und liegt nicht bei (Bezug: CaseWare
                         Germany). Ob eine Prüfsoftware die Datei annimmt, ist nicht geprüft.
pruefsummen.sha256       SHA-256 jeder Datei in diesem Archiv.


ORIGINALE

PDF-, XML- und Bilddateien sind byte-genau die gespeicherten Originale, unverändert.
Ausgenommen sind kasse/kassenbuch.pdf, kasse/zaehlprotokolle.pdf und die PDFs
in fahrtenbuch/, die beim Erstellen des Archivs entstehen.
Das XML unter rechnungen/ ist der gespeicherte Text in UTF-8. Nennt sein Kopf bei
einer aus einem Fremdsystem übernommenen Rechnung eine andere Kodierung, gilt das
Original im PDF daneben.
Die SHA-256-Werte in rechnungen.csv und belege.csv wurden beim Festschreiben bzw.
Hochladen berechnet und müssen zu den Dateien passen.


ÄNDERUNGSPROTOKOLL

Jeder Eintrag im Audit-Log ist mit seinem Vorgänger verkettet: Hash = SHA-256 aus
Vorgänger-Hash und Inhalt. Festgeschriebene Buchungen, Rechnungen, Belege,
Voranmeldungen und die Zeilen von Kassenbuch, Fahrtenbuch samt Privatanteil, Zuordnungen,
Pauschalen und AfA tragen ein Siegel über ihren Inhalt, das selbst im Protokoll steht.
Geprüft wird beides in Haben (Einstellungen › Prüfung und Betrieb › Änderungsprotokoll prüfen).
Den Prüfwert aus protokoll/pruefwert.txt außerhalb des Servers aufbewahren: Er zeigt
später, ob das Protokoll bis zu diesem Eintrag nachträglich verändert wurde. Die Kette
verhindert keine Änderung, sie macht sie sichtbar. Geheimnisse (Zugangsdaten) sind
in audit.csv entfernt; den Hash eines Eintrags nachrechnen kann daher nur Haben.
${leser === "steuerberatung" ? OHNE_WERTE : ""}

PRÜFSUMMEN PRÜFEN

Nach dem Entpacken im Archivordner:
  Linux:    sha256sum -c pruefsummen.sha256
  macOS:    shasum -a 256 -c pruefsummen.sha256
  Windows:  Get-FileHash -Algorithm SHA256 <Datei>   (PowerShell, einzeln vergleichen)


CSV-DATEIEN

UTF-8 mit BOM, Trennzeichen Semikolon, Beträge in Euro mit Dezimalkomma (1234,56),
Datumsangaben als JJJJ-MM-TT, Zeitpunkte in UTC (ISO 8601). Felder mit Semikolon,
Anführungszeichen oder Zeilenumbruch stehen in Anführungszeichen.


AUFBEWAHRUNG

Nach § 147 AO und den GoBD sind Bücher, Aufzeichnungen und Buchungsbelege
aufzubewahren: Bücher und Aufzeichnungen 10 Jahre, Buchungsbelege seit 2025 8 Jahre,
Handels- und Geschäftsbriefe 6 Jahre. Die Frist beginnt mit dem Ende des
Kalenderjahrs, hier also am 31.12.${year}. Am einfachsten bewahrst du das ganze Archiv
10 Jahre auf, bis mindestens 31.12.${year + 10}, unverändert und lesbar, zum Beispiel
zusätzlich zum Backup auf einem zweiten Datenträger. Elektronisch empfangene Rechnungen
(E-Rechnungen) müssen elektronisch aufbewahrt werden; ein Ausdruck reicht nicht.
`;
}
