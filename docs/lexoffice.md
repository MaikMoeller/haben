---
title: "Umzug aus Lexware Office (vormals Lexoffice)"
description: >-
  Von Lexware Office (vormals Lexoffice) zu Haben wechseln: die drei Wege nach Tarif, Voraussetzungen, was bei offenen
  Posten anders ist und die Checkliste.
---

# Umzug aus Lexware Office (vormals Lexoffice) { #umzug-aus-lexoffice--lexware-office }

Haben übernimmt deinen Bestand aus Lexware Office, je nach Tarif auf einem von [drei Wegen](#drei-wege).

Den Ablauf, der für jeden Umzug gilt (Stichtag, offene Posten, Exporte, Abgleich je Jahr, Checkliste), beschreibt [Umzug nach Haben](umzug.md); hier steht, was bei Lexware Office anders ist. Unter **Einstellungen › Import** wählst du unter **Bisherige Buchhaltung** „Lexware Office (vormals Lexoffice)“ und klickst **Import starten**.

> [!WARNING]
> Der Abruf über die API ist gegen die öffentliche Dokumentation von Lexware Office gebaut und mit nachgestellten Antworten getestet; ein Lauf gegen ein echtes Konto steht noch aus. Rechne beim ersten echten Abruf mit Fehlern und kündige erst, wenn der Abgleich für jedes Jahr aufgeht.

## Drei Wege

Buchungen, Bankumsätze und ELSTER-Protokolle liefert keiner der Wege; die legst du immer als [Exporte](umzug-exporte.md#schritt-4-exporte-ablegen) ab.

| | [Public API](lexoffice-api.md#schritt-1-und-2-über-die-public-api) | [Sicherung aus der Web-Oberfläche](lexoffice-sicherung.md#sicherung-aus-der-web-oberfläche) | [Nur über die Exporte](lexoffice-sicherung.md#nur-über-die-exporte) |
| --- | --- | --- | --- |
| Tarif | XL | jeder, auch S, M und L | jeder |
| So geht es | API-Schlüssel in Haben eintragen, **Alles abrufen** | Skript aus Haben in der Browser-Konsole von `app.lexware.de` starten, die ZIP-Dateien in Haben hochladen | DATEV-Buchungsstapel und Belegexport aus Lexware Office hochladen |
| Schritte | 1 bis 5 | 2 bis 5 | 4 und 5 |
| [Kontakte](#kontakte) | ✓ | ✓, ohne Ansprechpartner und Leitweg-ID | per [CSV-Import](csv-import-kontakte.md#kontakte) |
| Artikel | ✓ | ✓ | per [CSV-Import](csv-import-artikel.md#artikel) |
| Rechnungen und Belege mit Positionen, Zahlungen und Steuerart | ✓ | ✓, Steuer je Position nachgerechnet | – |
| Original-PDF je Beleg | ✓ | ✓ | nur als ZIP im Archiv, ohne Suche nach Nummer |
| [XML von XRechnungen](#xml-von-xrechnungen) | ✓ | nur bei empfangenen | nur als ZIP im Archiv, ohne Suche nach Nummer |
| [Angebote, Auftragsbestätigungen und Lieferscheine](#angebote-auftragsbestätigungen-und-lieferscheine) | ✓ | ✓ | – |
| [Serienvorlagen](#serienvorlagen) | ✓, pausiert | – | – |
| [Buchungen ohne Beleg](lexoffice-sicherung.md#buchungen-ohne-beleg) | – | ✓ | nur im DATEV-Stapel |
| Offene Posten übernehmen | ✓ | ✓ | von Hand anlegen |
| Umsatzsteuer je Monat im Abgleich | ✓ | ✓ | – (Summen je Jahr näherungsweise aus dem DATEV-Stapel) |
| Jahr im Abgleich „vollständig“ | ✓ | ✓ | nie |
| Wie verlässlich | dokumentierte Schnittstelle; gegen ein echtes Konto noch nicht gelaufen | nicht dokumentierte Adressen der Web-Oberfläche, Stand November 2026; ändert Lexware sie, kann das Skript scheitern | Standardformat (DATEV EXTF) |

Im Umzug fragt Haben zuerst, ob du die Public API hast, und zeigt dann die Schritte dieses Wegs; „Nein oder weiß ich nicht“ führt zur Sicherung aus der Web-Oberfläche.

Hast du Tarif XL, nimm die Public API. Sonst ist die Sicherung aus der Web-Oberfläche der Weg, der bis auf die Serienvorlagen und das [XML deiner eigenen XRechnungen](#xml-von-xrechnungen) dieselben Daten bringt. Nur über die Exporte bleibt, wenn das Skript scheitert.

Bei jedem Weg gilt: Anlagen trägst du mit dem Restbuchwert ein, einzeln oder als CSV-Liste ([Anlagen](anlagen-uebernehmen.md#übernahme-aus-einer-anderen-buchhaltung), [CSV-Import](csv-import-anlagen.md#anlagen)). Mahnungen übernimmt Haben nicht.

Unter **Archiv › Belege** öffnest du die PDFs und Bilder übernommener Belege in der [Seitenansicht](belege-pruefen.md#seitenansicht-im-archiv).

### Kontakte

Zu Name, Rolle, Nummern, Rechnungsadresse, [Lieferanschriften](kontakte-ansprechpartner.md#lieferanschriften) und USt-IdNr. kommen mit:

| In Lexware Office | In Haben |
| --- | --- |
| Alle gültigen E-Mail-Adressen | [E-Mail](kontakte-felder.md#e-mail) mit Zweck Allgemein. Hat ein Kontakt danach mehrere und keine mit eigenem Zweck, gehen Rechnungen und Mahnungen an alle, Angebote auch, wenn kein Ansprechpartner mit E-Mail vorausgewählt ist. Der Abruf nennt geänderte Empfänger bei den offenen Punkten |
| Alle gültigen Telefon-, Mobil- und Faxnummern | [Telefon](kontakte-felder.md#telefon) mit Zweck Arbeit, Mobil, Privat oder Fax. Ein Kontakt fasst je Art höchstens fünf, was darüber liegt, steht in der Notiz |
| Notiz und Steuernummer | [Notiz am Kontakt](kontakte-notizen.md#notizen); für die Steuernummer hat der Kontakt kein eigenes Feld |
| Ansprechpartner mit Name, E-Mail und Telefon, nur Public API | [Ansprechpartner](kontakte-ansprechpartner.md#ansprechpartner), der Hauptansprechpartner als Standard, wenn der Kontakt noch keine Personen hat |
| Leitweg-ID, nur Public API | [Leitweg-ID](kontakte-felder.md#leitweg-id); ein Wert in anderer Form steht in einer Notiz. Mit Leitweg-ID schlägt Haben neue Rechnungen als XRechnung vor, wenn der Kontakt kein eigenes Format hat |
| Lieferantennummer beim Kunden, nur Public API | Unsere Lieferantennummer bei diesem Kunden |

Bei schon vorhandenen Kontakten, auch gleichnamigen, füllt der Abruf nur leere Felder: die aus der Tabelle und die Nummern. Adresse und USt-IdNr. bleiben, wie sie sind. Trägt ein anderer Kontakt die Kundennummer aus Lexware Office schon, bleibt das Feld leer, die Nummer steht in einer Notiz und der Kontakt bei den offenen Punkten. Hat der Kontakt schon eine Kundennummer, eine E-Mail-Adresse, eine Telefonnummer, einen Ansprechpartner, eine Leitweg-ID oder eine Lieferantennummer, bleibt es dabei, und andere Werte aus Lexware Office stehen in einer Notiz am Kontakt. Was du daran geändert, geleert oder gelöscht hast, kommt mit einem weiteren Abruf nicht zurück; einen ganz gelöschten Kontakt legt er neu an. Hast du mit einer älteren Version abgerufen, holt **Erneut abrufen** oder dieselbe Sicherung die Angaben nach dieser Regel nach.

Eine ungültige E-Mail-Adresse oder Telefonnummer steht ebenfalls in einer Notiz, hatte der Kontakt noch keine, auch bei den offenen Punkten; trag sie vor der Kündigung richtig nach. Eine Notiz, die du in Haben geändert oder gelöscht hast, ergänzt ein weiterer Abruf nicht mehr. Ungültige Lieferanschriften und Ansprechpartner ohne Namen entfallen ohne Hinweis.

**Nicht übernommen** werden Bankverbindungen, Webseite, weitere Rechnungsadressen, die Anrede, Tags, Dateien am Kontakt und das Kennzeichen für steuerfreie Rechnungen. Aus der Sicherung der Web-Oberfläche liest Haben auch Ansprechpartner noch nicht: Bei welchen Kontakten sie oder Bankverbindungen fehlen, steht bei den offenen Punkten. Eine Leitweg-ID trägst du dort von Hand nach, Haben erkennt sie in der Sicherung nicht.

### Angebote, Auftragsbestätigungen und Lieferscheine

Sie liegen nach dem Umzug unter **Archiv › Auftragsdokumente** mit Status, Kontakt, Positionen, Bruttobetrag und PDF; ein Lieferschein hat keinen Betrag. Sie buchen nichts und zählen nicht zum Abgleich. Entwürfe bleiben draußen, auch Auftragsbestätigungen und Lieferscheine, die du in Lexware Office nie abgeschlossen hast.

Ein neuer Abruf oder eine neue Sicherung legt nichts doppelt an und versucht ein fehlendes PDF noch einmal; sonst reichst du es auf der Detailseite nach. Hat sich das Dokument seit der Archivierung in Lexware Office geändert, hängt Haben das PDF nicht an und nennt es bei den offenen Punkten; nur der Status darf weiter sein. Ziehst du erst über die Public API und dann mit der Sicherung um oder umgekehrt, vergleicht Haben, was beide Wege nennen: Nummer, Datum, Titel, Texte, Anschrift, Positionen und Summen.

- **Public API:** Ein API-Schlüssel aus der Zeit, bevor Lexware Office Angebote über die API anbot, darf sie nicht lesen. Der Abruf läuft dann durch, archiviert Auftragsbestätigungen und Lieferscheine und nennt die Angebote bei den offenen Punkten; mit einem neuen Schlüssel holt der nächste Abruf sie nach.
- **Sicherung aus der Web-Oberfläche:** Eine Sicherung, die ein Skript aus Haben bis Version 0.20 erstellt hat, enthält sie nicht. Kopiere das Skript neu und lass es noch einmal laufen.

Schreibst du die Rechnung zu einem Angebot in Haben, trag die Angebotsnummer als **Auftrag (vom Verkäufer)** ein ([Referenznummern](rechnungen-angaben.md#referenznummern)).

### Serienvorlagen

Über die Public API kommt jede Serienvorlage als [wiederkehrende Rechnung](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen), **pausiert**, als Entwurf und ohne E-Mail, damit nicht Lexware Office und Haben dieselbe Rechnung schicken. Beende die Serienvorlage in Lexware Office, prüfe sie in Haben und hake dann unter **Am Termin** **Vorlage aktiv** an. Ein neuer Abruf legt keine Vorlage doppelt an, auch wenn du sie in Haben gelöscht hast. Was du danach in Lexware Office an ihr änderst, kommt nicht nach.

- **Nächste Rechnung am** ist der nächste Termin aus Lexware Office, liegt er in der Vergangenheit, der erste ab heute. Eine in Lexware Office pausierte Vorlage hat dort keinen Termin; Haben rechnet ab der letzten Ausführung oder dem Startdatum weiter, ohne beides steht das heutige Datum da. Prüfe ihn vor dem Aktivieren gegen die letzte Rechnung aus Lexware Office, sonst rechnest du doppelt ab.
- **Textpositionen** werden Textzeilen nach der Position davor, vor der ersten Position Teil des Kopftexts.
- **Zu prüfen** ist, was auf der Seite der Vorlage unter „Aus Lexware Office übernommen“ steht, etwa Enddatum, Leistungszeitraum, Skonto, gerundete Preise und Mengen, Positionen zu 0 % oder eine andere Steuerart als regulär.
- **Nicht übernommen:** beendete Vorlagen und etwa solche mit Rabatt, in anderer Währung, mit anderem Steuersatz, für Photovoltaik oder OSS, ohne Positionen oder ohne übernommenen Kunden. Der Abruf nennt sie mit Grund, beendete nur als Anzahl.

Ohne Public API kommen sie nicht mit: [Serienvorlagen neu anlegen](lexoffice-sicherung.md#serienvorlagen-neu-anlegen).

### Weiterer Abruf

Ein neuer Abruf oder eine neuere Sicherung ergänzt neue Belege und zieht bei den archivierten nach, was sich in Lexware Office geändert hat:

- **Zahlungen:** Status, offener Betrag und Zahlungen kommen auf den neuen Stand. Bei Ist-Versteuerung ändert das die Umsatzsteuer je Monat im Abgleich, bei Soll-Versteuerung nur für [Abschlagsrechnungen](lexoffice-abgleich.md#abschlagsrechnungen).
- **Ungeprüfte Belege:** Sobald du sie in Lexware Office gebucht hast, kommen Beträge, Steuer und Kategorie. Die ungeprüfte Fassung zählt nicht mehr; du öffnest sie aus der Belegansicht der gebuchten.

Das gilt, solange aus dem Beleg in Haben noch nichts gebucht ist. Hast du ihn schon als [offenen Posten](umzug-offene-posten.md) übernommen oder hat sich der Betrag eines gebuchten Belegs geändert, bleibt er unverändert. Der Lauf nennt ihn dann unter „in Lexware Office geändert, in Haben unverändert“.

Eine Sicherung, die älter ist als der Stand in Haben, ändert an vorhandenen Belegen nichts; fehlende Belege und Dateien ergänzt sie trotzdem.

### XML von XRechnungen

Bei einer XRechnung ist das XML das Original; das PDF dazu erzeugt Lexware Office nur als [Ansicht](https://developers.lexware.io/docs/#invoices-endpoint-download-an-invoice-file). Bewahre deshalb das XML auf ([§ 14b Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html)). Bei ZUGFeRD steckt es im PDF.

- **Public API:** Das XML kommt mit, dazu die PDF-Ansicht. Liegt von einer früher übernommenen Eingangsrechnung nur die Ansicht im Archiv, lädt der nächste Abruf das XML nach.
- **Sicherung aus der Web-Oberfläche:** Bei empfangenen E-Rechnungen kommt das XML mit, wenn Lexware Office es herausgibt, bei deinen eigenen XRechnungen nicht. Erkennt Haben, dass es fehlt, steht am Beleg „Anhang fehlt“, der Abgleich zählt ihn mit, und als offener Posten lässt er sich erst mit dem XML übernehmen.

Fehlt ein XML, lade es in Lexware Office herunter und reiche es in der Belegansicht unter **Dateistand** mit **XML nachreichen** nach. Die Rechnungsnummer muss übereinstimmen. Hast du das bei einem ungeprüften Beleg getan, gilt das XML nach dem Buchen in Lexware Office weiter, solange die Nummer dieselbe ist.

Woran die Web-Oberfläche eine XRechnung kennzeichnet, ist nicht dokumentiert und an keinem echten Konto geprüft. Sieh deshalb vor der Kündigung selbst nach, ob zu jeder XRechnung das XML im Archiv liegt.

## Voraussetzungen

- Für die Public API brauchst du den **Tarif XL**. Den API-Schlüssel erzeugst du in Lexware Office unter **Erweiterungen › Public API** (`app.lexware.de/addons/public-api`).
- Die Versteuerungsart in Haben sollte dieselbe sein wie in Lexware Office ([Voraussetzungen](umzug-planen.md#voraussetzungen)).
- Für die Public API braucht der Server Zugriff auf `https://api.lexware.io`.

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-rocket-launch-outline: **[Public API](lexoffice-api.md)**

    Schritt 1 und 2 im Tarif XL.

- :material-code-tags: **[Ohne Public API](lexoffice-sicherung.md)**

    Skript oder nur Exporte.

- :material-chart-box-outline: **[Abgleich](lexoffice-abgleich.md)**

    Steuerarten, GmbH und UG, §13b, Einfuhrumsatzsteuer.

</div>

## Schritt 3 bis 5

Offene Posten, Exporte und Abgleich je Jahr stehen unter [Umzug nach Haben](umzug.md): [Stichtag](umzug-offene-posten.md#stichtag), [offene Posten](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen), [DATEV-Buchungsstapel](umzug-exporte.md#datev-buchungsstapel), [Abgleich je Jahr](umzug-abgleich.md#schritt-5-abgleich-je-jahr), [Eröffnung aus dem DATEV-Stapel (GmbH und UG)](umzug-gmbh.md#eröffnung-aus-dem-datev-stapel-gmbh-und-ug) und [Vor der Kündigung](umzug.md#vor-der-kündigung). Bei Lexware Office kommt dazu:

- **Zahllast der Voranmeldung:** Lexware Office führt sie als Ausgabebeleg des Finanzamts mit einer Nummer wie „UStVA-2026-10“. Haben erkennt sie daran oder am Finanzamt als Kontakt mit Umsatzsteuer in Kategorie oder Nummer und übernimmt sie nicht als Beleg ([Schritt 3](umzug-offene-posten.md#schritt-3-offene-posten-übernehmen)).
- **Kategorie** eines übernommenen Ausgabebelegs leitet Haben je Position grob aus dem Kategorienamen ab.
- **Privates, Darlehen, Gewerbesteuer, Einkommensteuer und Anlagegüter** erkennt Haben am Namen der Kategorie und übernimmt solche Belege nicht, Anlagegüter nur bei EÜR ([Gründe](umzug-offene-posten.md#was-nicht-übernommen-wird)).
- **Exporte:** den IDEA-Export für die Betriebsprüfung und den DATEV-Export findest du unter **Einstellungen › Export**.

## Vor der Kündigung

Zur [gemeinsamen Checkliste](umzug.md#vor-der-kündigung):

- [ ] Bei Umzug per API: Buchungen ohne Beleg mit dem Skript nachgeholt
- [ ] Angebote, Auftragsbestätigungen und Lieferscheine im Archiv, fehlende PDFs nachgereicht
- [ ] Serienvorlagen in Lexware Office beendet, in Haben geprüft und aktiviert, ohne Public API neu angelegt
- [ ] XML aller XRechnungen im Archiv, fehlende nachgereicht
- [ ] API-Schlüssel in Haben entfernt und in Lexware Office widerrufen
