---
title: "Umzug aus MOCO mit Abgleich je Jahr"
description: >-
  Von MOCO zu Haben wechseln: Rechnungen samt Stornos und Zahlungen, Angebote, Firmen und Ansprechpartner, wiederkehrende
  Zusatzleistungen und offene Zeiten über die API übernehmen, unveränderlich archivieren und kündigen.
---

# Umzug aus MOCO

Haben übernimmt deine Rechnungen, Angebote, Kontakte und wiederkehrenden Zusatzleistungen aus MOCO, damit du für Rechnungen nur noch Haben nutzt und MOCO kündigen oder nur noch für Projekte und Zeiten behalten kannst.

Den Ablauf, der für jeden Umzug gilt (Stichtag, offene Posten, Exporte, Abgleich je Jahr, Checkliste), beschreibt [Umzug nach Haben](umzug.md); hier steht, was bei MOCO anders ist. Unter **Einstellungen › Import** wählst du unter **Bisherige Buchhaltung** „MOCO“ und klickst **Import starten**.

MOCO schreibt Rechnungen, führt aber keine Buchhaltung: Buchungen und Bankumsätze liefert die API nicht, Eingangsrechnungen übernimmt Haben noch nicht ([Schritt 3 bis 5](#schritt-3-bis-5)).

Projekte, nicht abrechenbare Zeiten, Zahlungspläne von Festpreisprojekten, schon erzeugte und noch nicht abgerechnete Zusatzleistungen, Leads und Deals, Planung und Spesen kommen nicht mit.

> [!WARNING]
> Der Abruf ist gegen die [API-Dokumentation von MOCO](https://everii-group.github.io/mocoapp-api-docs/) gebaut, mit nachgestellten Antworten getestet und einmal gegen ein echtes Konto gelaufen (Dezember 2026). Kündige erst, wenn der Abgleich für jedes Jahr aufgeht.

## Voraussetzungen

- Die **Subdomain** deines Kontos, etwa `firma` für `firma.mocoapp.com`.
- Einen **API-Schlüssel**: deinen eigenen aus dem Profil unter „Integrationen“ oder einen Konto-Schlüssel mit Leserechten unter **Einstellungen › Erweiterungen › API & Webhooks**.

    Er muss Rechnungen, Angebote und Kontakte lesen dürfen, für die [wiederkehrenden Zusatzleistungen](#wiederkehrende-zusatzleistungen) auch Projekte und für die [offenen Zeiten](#offene-zeiten) Projekte und Zeiten.
- Der Server braucht Zugriff auf `https://<subdomain>.mocoapp.com`.

> [!IMPORTANT]
> Ein Schlüssel mit Schreibrechten kann die Daten in MOCO ändern. Haben liest nur. Entferne den Zugang nach dem Umzug in Haben; das löscht ihn nur in Haben, nicht in MOCO.

## Schritt 1 und 2

Trag Subdomain und API-Schlüssel ein und klicke **Prüfen und speichern**. **Alles abrufen** holt dann:

1. **Firmen** als Kontakte: Kunden mit Kundennummer, Lieferanten als Lieferant, dazu Land, E-Mail, Telefon und USt-IdNr.; archivierte kommen archiviert an, deine eigene Firma bleibt draußen. Die **Ansprechpartner** einer Firma kommen mit Name, E-Mail, Telefon und Position als Funktion.
2. **Rechnungen** ohne Entwürfe, je mit PDF und Zahlungen. Eine Rechnung, deren PDF nicht kommt, bleibt draußen und steht in der Liste der fehlgeschlagenen Belege.
3. **Angebote** samt PDF als Auftragsdokumente ins Archiv, ohne Buchungswirkung. Fehlt das PDF, reichst du es auf der Seite des Angebots nach.
4. **[Wiederkehrende Zusatzleistungen](#wiederkehrende-zusatzleistungen)** als pausierte wiederkehrende Rechnungen.

Bei einigen hundert Rechnungen dauert der erste Abruf eine Viertelstunde.

**Adresse:** MOCO führt die Rechnungsadresse als einen Text, den Haben in Straße, PLZ, Ort und Adresszusatz zerlegt.

Steht in der letzten Zeile keine PLZ, etwa weil dort ein anderes Land steht, landet die ganze Adresse im Adresszusatz; prüfe solche Kontakte vor der ersten Rechnung.

### Wie MOCO-Rechnungen abgebildet werden

| In MOCO | In Haben |
| --- | --- |
| Rechnung | Rechnung mit dem Steuersatz der Rechnung; MOCO kennt keinen Satz je Position |
| Storno | Gutschrift mit negativem Betrag, verweist auf die stornierte Rechnung |
| Stornierte Rechnung | storniert; mit ihrem Storno ausgeglichen, beide heben sich im Umsatz auf |
| Ignoriert, ohne Storno | ausgebucht: gezahlte Beträge zählen, der Rest ist Forderungsverlust zum Rechnungsdatum |
| Entwurf | bleibt draußen |

Den Tag des Ausbuchens nennt MOCO nicht.

Wurde eine ausgebuchte Rechnung erst nach dem Stichtag zuletzt geändert, war sie vielleicht am Stichtag noch offen: Sie steht dann bei den offenen Posten als „Stand am Stichtag unklar“, und du prüfst in MOCO, wann sie ausgebucht wurde.

**Überzahlte Rechnung:** Tragen die Zahlungen mehr als den Rechnungsbetrag, etwa nach einer doppelten Überweisung, zeigt der Abgleich „Keine überzahlte Rechnung zu prüfen“. Kläre, ob das Geld erstattet oder verrechnet wurde.

### Steuerarten im Abgleich

Ohne die Schalter „Reverse Charge“ und „innergemeinschaftlich“ zählt eine Rechnung nach ihrem Satz zu Kz 81 (19 %) oder Kz 86 (7 %).

Mit einem der Schalter, mit 0 % oder einem anderen Satz steht sie unter „Andere Sätze“, denn MOCO sagt nicht, ob Lieferung oder Leistung, EU oder Drittland, steuerfrei oder nicht steuerbar. Im [Gesamtumsatz nach § 19 UStG](auswertungen-gesamtumsatz.md#gesamtumsatz-nach--19-ustg) zählt sie deshalb nicht als Inlandsumsatz; prüfe solche Rechnungen.

### Wiederkehrende Zusatzleistungen

Wiederkehrende Zusatzleistungen an Projekten, etwa Hosting oder eine Betreuungspauschale, kommen als [wiederkehrende Rechnung](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen), **pausiert**, als Entwurf und ohne E-Mail, damit nicht MOCO und Haben dieselbe Leistung abrechnen.

Beende die Zusatzleistungen in MOCO, prüfe die Vorlage in Haben und hake dann unter **Am Termin** **Vorlage aktiv** an. Ein neuer Abruf legt keine Vorlage doppelt an, auch wenn du sie in Haben gelöscht hast.

- **Je Projekt eine Vorlage:** MOCO rechnet alle Zusatzleistungen eines Projekts auf einer Rechnung ab. Zusatzleistungen eines Projekts mit gleichem Intervall, Leistungszeitraum und nächstem Termin werden eine Vorlage, „Projektname (Projektnummer)“, mit einer Position je Zusatzleistung.
- **Nächste Rechnung am** ist der nächste Termin in MOCO, liegt er in der Vergangenheit, der erste ab heute.

    Prüfe ihn gegen die letzte Abrechnung in MOCO, sonst kommt die Rechnung doppelt. Ein Enddatum gibt es, wenn alle Zusatzleistungen der Vorlage eins haben (das letzte). Beendete Zusatzleistungen bleiben draußen.
- **Leistungszeitraum:** „forward“ wird **Laufender Zeitraum**, „backward“ **Vergangener Zeitraum**. Liegt der Termin bei Monaten nicht am Monatsersten, bleibt es bei **Kein Leistungszeitraum**; dann wählst du selbst: **Ab Rechnungsdatum** für den Zeitraum ab dem Termin, **Bis zum Vortag** für den davor.
- **Umsatzsteuer:** Den Satz gibt MOCO am Kunden vor; übernommen werden 19, 7 und 0 % regulär, bei 0 % mit dem Hinweis, die Steuerart zu prüfen.
- **Nicht übernommen:** nicht abrechenbare Zusatzleistungen, andere Währung, unbekanntes Intervall, Projekte ohne übernommenen Kunden, Kunden ohne Steuerangabe, mit Reverse Charge oder innergemeinschaftlich (wie unter [Steuerarten](#steuerarten-im-abgleich)) oder einem anderen Satz.

    Scheitert eine Zusatzleistung, fehlt die ganze Vorlage, zu der sie gehört; nicht abrechenbare fehlen nur selbst. Der Abruf nennt sie.
- Was zu prüfen ist, steht auf der Seite der Vorlage unter „Aus MOCO übernommen“.

## Schritt 3 bis 5

Offene Posten, Exporte und Abgleich laufen wie beim Umzug aus jedem Programm ([offene Posten](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen), [Exporte](umzug-exporte.md#schritt-4-exporte-ablegen), [Abgleich je Jahr](umzug-abgleich.md#schritt-5-abgleich-je-jahr)). Bei MOCO:

- Eine stornierte Rechnung ist nur offen, wenn das Storno erst nach dem Stichtag kam („Storno nach dem Stichtag“); eine ausgebuchte mit dem, was nach dem Stichtag noch gezahlt wurde.
- Den **DATEV-Buchungsstapel** je Geschäftsjahr holst du aus dem DATEV-Export in MOCO oder von deiner Steuerberatung.
- Eingangsrechnungen (in MOCO „Ausgaben“): Lade die Belege in MOCO herunter und lege sie je Jahr als „Sonstiges“ ab.
- Einen Export für die Betriebsprüfung (IDEA) hat MOCO nicht; „IDEA-Export archiviert“ bleibt offen, solange ihn nicht deine Steuerberatung liefert.

### Offene Zeiten

Der Ablauf steht unter [Offene Zeiten](umzug-abruf.md#offene-zeiten-fastbill-und-moco). Übernommen werden Arbeitstag, gearbeitete und abrechenbare Dauer, Projektname und der Stundensatz der Zeit (0 heißt: der des Kunden in Haben).

Name des Mitarbeiters, Leistung und Beschreibung stehen zusammen in der Tätigkeit, etwa „Anna Muster: Konzept – Startseite“; unterschiedliche Sätze werden beim Abrechnen eigene Positionen. Nicht übernommen:

- nicht abrechenbare und schon in MOCO abgerechnete Zeiten,
- Zeiten aus archivierten Projekten (die Vorschau nennt ihre Anzahl; hol das Projekt in MOCO aus dem Archiv, wenn du sie abrechnen willst),
- Zeiten mit laufendem Timer, ohne abrechenbare Dauer oder mit mehr als 24 Stunden,
- Zeiten aus Festpreisprojekten, aus Projekten in anderer Währung oder solchen, die MOCO nicht liefert,
- Zeiten zu einem Kunden, der in Haben fehlt, archiviert oder kein Kunde ist.

## Vor der Kündigung

Zur [gemeinsamen Checkliste](umzug.md#vor-der-kündigung):

- [ ] Angebote im Archiv, fehlende PDFs nachgereicht
- [ ] Kontakte mit Adresse nur im Adresszusatz geprüft
- [ ] Überzahlte Rechnungen geklärt
- [ ] Offene Zeiten übernommen oder in MOCO abgerechnet
- [ ] Wiederkehrende Zusatzleistungen in MOCO beendet, die Vorlagen in Haben geprüft und aktiviert
