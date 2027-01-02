---
title: "Rechnung per E-Mail senden, mit Anhängen"
description: >-
  Festgeschriebene Rechnungen aus Haben mailen oder später senden, PDFs anhängen oder in die E-Rechnung einbetten und E-Mail-Vorlagen anpassen.
---

# Versenden und Anhänge

So kommt die [Rechnung](rechnungen.md) zum Kunden, auf Wunsch mit weiteren Unterlagen.

## Zusätzliche Anhänge

Manche Kunden wollen mit der Rechnung weitere Unterlagen: Lieferscheine, Stundenzettel, Leistungsnachweise, Abnahmeprotokolle.

> [!WARNING]
> An einer festgeschriebenen Rechnung lassen sich PDFs nachreichen, aber nicht mehr löschen. Haben speichert sie dauerhaft.

1. Den Entwurf einmal speichern. Danach steht unter den Positionen der eingeklappte Abschnitt **Anhänge**, in der Überschrift mit der Zahl der Dateien.
2. **PDF anhängen** öffnet die Dateiauswahl; mehrere Dateien gehen auf einmal.
3. Oder **Lieferschein anhängen**, siehe unten.
4. **Entfernen** nimmt einen Anhang nach einer Rückfrage wieder ab, solange die Rechnung ein Entwurf ist. Nutzt sonst nichts die Datei, ist sie danach aus Haben gelöscht; hast du sie nur hier, lade sie vorher herunter.

Erlaubt sind PDF-Dateien bis 20 MB, höchstens zehn je Rechnung, den [Stundennachweis](leistungen-abrechnen.md#stundennachweis) eingerechnet. Dieselben Anhänge im Entwurf gibt es am [Angebot](angebote-positionen.md#anhänge). Bei [wiederkehrenden Rechnungen](rechnungen-wiederkehrend.md#anhänge-an-der-vorlage) hängst du die Dateien an die Vorlage.

### Lieferschein anhängen

**Lieferschein anhängen** zeigt die festgeschriebenen [Lieferscheine](lieferscheine.md#lieferscheine) des gewählten Kunden, die weder storniert noch ersetzt sind; die Wahl hängt ihr PDF an, ohne Herunterladen und Hochladen.

- **Dateiname:** Als Anhang heißt es ohne den Betrieb (`Lieferschein-<Nummer>.pdf`), beim Herunterladen mit.
- **Referenz:** Hat die Rechnung noch keine [Referenz](rechnungen-angaben.md#referenznummern) **Lieferschein**, trägt Haben die Nummer ein; sie gilt nach dem Speichern.
- **Kunde:** Den Knopf gibt es nur an einer Rechnung mit Kunden; hast du den Kunden gewechselt, bittet der Dialog erst ums Speichern.
- Lieferscheine an einen Empfänger ohne Kontakt stehen nicht in der Liste.

### Nach dem Festschreiben

Mit dem Festschreiben sind die bestehenden Anhänge im Siegel der Rechnung gesperrt. Weitere PDFs reichst du über **PDF anhängen** nach, auch direkt im Formular unter **Versand**.

Sie werden dauerhaft an der Rechnung gespeichert, lassen sich nicht mehr löschen und stehen mit Datum im Änderungsprotokoll sowie im [Jahresarchiv](exporte-jahresarchiv.md#jahresexport) unter `rechnungen/anhaenge/`. Rechnung und Siegel bleiben unverändert.

Eigene Werkzeuge hängen PDFs über die [REST-API](api-abschlaege.md#anhänge-an-rechnungsentwürfen) an Entwürfe.

### Anhänge in der E-Rechnung

Ohne weitere Wahl gehen die Anhänge nur als eigene Dateien mit der E-Mail. Mit **Anhänge in die E-Rechnung** unter **Rechnungsart, E-Rechnung und Sprache** bettet Haben beim Festschreiben alle Anhänge samt Stundennachweis in das XML ein, in jedem Format.

Das brauchst du, wenn der Empfänger Anlagen nur eingebettet annimmt: Die Rechnungseingangsplattform des Bundes nimmt per E-Mail nur eine XRechnung ohne weitere Dateien an ([Leitfaden OZG-RE](https://xrechnung-bdr.de/edi/assets/ozg/de/Leitfaden-OZG-RE.pdf), S. 28).

Ein Link auf ein externes Ziel genügt nicht ([Abschnitt 14.5 Abs. 15 UStAE](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=57)).

Das XML darf höchstens 10 MB groß werden, so viel nimmt die Plattform des Bundes an; das sind etwa 7 MB Anhänge. Ist es mehr, lehnt das Festschreiben ab: Anhänge verkleinern oder den Schalter ausschalten.

## Per E-Mail versenden

Mit einem E-Mail-Zugang ([Einstellungen › E-Mail › E-Mail-Versand](einrichtung-email.md)) verschickt Haben festgeschriebene Rechnungen, Stornos, Korrekturen, Mahnungen und Vereinbarungen über [Raten](rechnungen-raten.md#ratenzahlung), dazu [Angebote](angebote-versenden.md#per-e-mail-senden) und [Auftragsbestätigungen](auftragsbestaetigungen.md#per-e-mail-senden), vom Kontakt aus auch [Übersichten offener Rechnungen](rechnungen-raten.md#offene-rechnungen-senden). Auf der Seite der Rechnung unter **Versand**:

1. **Rechnung senden** (nach einem Versand **Erneut senden**) öffnet das Formular.
2. Empfänger, Betreff und Text prüfen. Vorbelegt sind der Empfänger aus dem Kontakt (die Adressen der Stufe für die Belegart, siehe [Kontakte](kontakte-felder.md#e-mail)) und Betreff und Text aus der Vorlage. Nennt die Rechnung den [Empfänger hinter einem Sammelkontakt](rechnungen-fremdsystem-kunden.md#storno-korrektur-und-ersatzrechnung-aus-haben), ist nur dessen Adresse vorbelegt.
3. Unter **Zusätzliche Anhänge mitsenden** abhaken, was nicht mitgehen soll.
4. Bei Bedarf **Kopie an …** und **Blindkopie an mich** wählen.
5. **Jetzt senden** verschickt die Mail sofort, **Später senden …** [zu einem gewählten Zeitpunkt](#später-senden).

### Empfänger und Vorlage

Unter dem Feld steht, woher die Adresse kommt. Unter **Vorlage** wählst du eine andere, wenn es mehrere gibt. Mehrere Empfänger trennst du mit Komma (höchstens fünf).

Unter den Text setzt Haben deine [Signatur](einrichtung-email.md#signatur) und bei GmbH, UG und [e.K.](einrichtung-rechtsform.md#eingetragene-kaufleute-ek) die [Pflichtangaben](rechnungen-festschreiben.md#pflichtangaben-einer-gmbh-oder-ug); das Formular zeigt beides.

### Weitere PDFs beim Senden

Über **PDF anhängen** kannst du weitere PDFs auswählen. Versehentlich gewählte Dateien nimmst du über **Entfernen** wieder aus der Auswahl, solange du nicht auf **Jetzt senden** oder **Versand planen** geklickt hast.

Mit dem Klick speichert Haben sie dauerhaft an der Rechnung, auch wenn du den geplanten Versand danach zurücknimmst.

### Kopien

- **Kopie an …** schickt eine Kopie an den Ansprechpartner am Beleg; ohne Haken geht sie nicht mit. Nennt die Rechnung den Empfänger hinter einem Sammelkontakt, gibt es dessen Ansprechpartner dort nicht. Bei Angebot und Auftragsbestätigung entfällt sie, weil er dort schon der Empfänger ist.
- **Blindkopie an mich** schickt eine Kopie an den Absender aus den Einstellungen, bei einer Marke mit eigenem [Absender](einrichtung-email.md#absender-je-marke) an diesen.

Bei einem [Zugang der Instanz](einrichtung-email.md#zugang-der-instanz) geht die Blindkopie an die Antwortadresse der Marke oder deine, ohne beide an den Empfänger der Erinnerungen, sonst an den lokalen Inhaber, bei mehreren an den mit dem ältesten Zugang, der nicht gesperrt ist.

Bei SSO entfällt die Auswahl, solange keine dieser Adressen eingetragen ist.

### Was angehängt wird

| Format | Anhang |
| --- | --- |
| ZUGFeRD | `<Belegart>-<Nummer>-<Betrieb>.pdf` mit eingebettetem XML |
| XRechnung | `<Belegart>-<Nummer>-<Betrieb>.pdf` zur Ansicht und `<Belegart>-<Nummer>-cii-<Betrieb>.xml` bzw. mit `-ubl-` als E-Rechnung; bei einer ohne PDF übernommenen Rechnung nur das XML |
| Mahnung | das PDF der Mahnung, z. B. `Zahlungserinnerung-<Nummer>-<Betrieb>.pdf`, mit dem heutigen Firmennamen |
| [Übersicht offener Rechnungen](rechnungen-raten.md#offene-rechnungen-senden) | `Offene-Rechnungen-<Datum>-<Betrieb>.pdf`, dazu die gewählten Rechnungen |
| [Auftragsbestätigung](auftragsbestaetigungen.md#per-e-mail-senden) | ihr PDF, `Auftragsbestaetigung-<Nummer>-<Betrieb>.pdf`, auf Englisch `Order-confirmation-…` |
| Ratenzahlung | das PDF der Vereinbarung, `Ratenzahlung-<Nummer>-<Betrieb>.pdf`, bei englischen Rechnungen `Instalment-agreement-…` |

Jeder Versand steht mit Zeitpunkt, Empfänger und Anhängen unter **Versand**, auch fehlgeschlagene mit der Meldung des Servers (nicht bei einem [Zugang der Instanz](einrichtung-email.md#zugang-der-instanz)) und der [Ablage im Postfach](einrichtung-email.md#e-mail-versand). Das Protokoll ist unveränderlich.

## Anders versendet

Ging eine Rechnung mit deinem eigenen Mailprogramm, per Post oder persönlich zum Kunden, trägst du das nach. Haben sendet dabei nichts:

1. Auf der Seite der Rechnung unter **Versand** den Pfeil neben **Rechnung senden** öffnen und **Als versendet markieren …** wählen.
2. Datum (vorgeschlagen ist heute) und Weg wählen, auf Wunsch eine interne Notiz wie „Einschreiben“.

Verschickt ein anderes Programm deine Rechnungen, kann es das [über die REST-API melden](api-festschreiben.md#versand-melden).

Danach ist **Rechnung senden** nicht mehr der [nächste Schritt](rechnungen-liste.md#der-nächste-schritt), und die Liste zeigt einen Papierflieger mit Weg und Datum. **Markierung aufheben** nimmt sie jederzeit zurück; beides steht im [Änderungsprotokoll](buchhaltung-unveraenderbar.md#änderungsprotokoll).

In Haben geht das nur bei festgeschriebenen Rechnungen, die Haben noch nicht per E-Mail gesendet hat, auch bei denen [aus einem Fremdsystem](rechnungen-fremdsystem.md), nicht bei [aus dem Umzug übernommenen](rechnungen-fremdsystem.md#übernommene-rechnungen-aus-dem-umzug) und nicht bei Angebot, Storno, Korrektur und Mahnung. Ist noch eine E-Mail [geplant](#später-senden), nimm sie zuerst mit **Versand zurücknehmen** zurück; ging die geplante nicht hinaus, klick zuerst auf **Meldung verwerfen**.

## Später senden

**Später senden …** blendet Datum und volle Stunde in deutscher Zeit ein, vorgeschlagen ist der nächste Werktag um 8 Uhr.

**Versand planen** hält Empfänger, Kopien, Betreff, Text und Anhänge so fest, wie sie im Formular stehen; Absender und Signatur kommen beim Senden aus den Einstellungen.

Unter **Versand** (beim Angebot **Per E-Mail**) steht dann „Geplant für 12.05., 8 Uhr“ mit **Ändern** und **Versand zurücknehmen**. Über **Ändern** und **Jetzt senden …** schickst du die E-Mail doch sofort.

### Wenn sie nicht hinausgeht

- **Entfällt:** Stornierst oder korrigierst du die Rechnung vorher, nimmst du ihre [Übernahme zurück](rechnungen-fremdsystem.md#falsch-übernommen) oder sendest sie von Hand, geht die geplante E-Mail nicht mehr hinaus. Der Grund steht am Beleg. Geht die Rechnung mit einer [Übersicht offener Rechnungen](rechnungen-raten.md#offene-rechnungen-senden) mit, bleibt der Termin.
- **Haben lief zum Termin nicht:** Die E-Mail geht nach dem nächsten Start hinaus, wenn der Termin höchstens einen Tag her ist. Sonst bleibt sie liegen.
- **Nicht gesendet:** Eine gescheiterte oder liegen gebliebene E-Mail steht auf der Übersicht unter **Zu erledigen**. Haben versucht es nicht von selbst noch einmal.
- **Ungeklärt:** Endete Haben mitten im Senden oder antwortete der Mailserver nicht mehr, kann die E-Mail schon hinausgegangen sein. Auch das steht unter **Zu erledigen**; frag beim Kunden nach, bevor du sie noch einmal sendest.

Am Beleg sendest oder planst du eine nicht gesendete E-Mail mit **Neu senden** oder nimmst die Meldung mit **Meldung verwerfen** weg. Wer nur [Angebote und Rechnungsentwürfe](steuerberatung.md#angebote-und-rechnungen) bearbeitet, hat keine Übersicht und sieht die Meldung am Angebot.

### Was sich planen lässt

Planen lassen sich festgeschriebene Rechnungen, Stornos, Korrekturen und [Angebote](angebote-versenden.md#per-e-mail-senden), je Beleg eine E-Mail, solange sie nicht storniert, korrigiert, ersetzt oder beantwortet sind. Entwürfe, Auftragsbestätigungen, Mahnungen, das [Nachfassen](angebote-versenden.md#nachfassen) und die Übersicht offener Rechnungen lassen sich nicht planen.

## Nicht zugestellt

Haben kann [unzustellbare E-Mails melden](einrichtung-email.md#unzustellbare-e-mails), ab Werk ist das aus. An der Rechnung steht dann „Rechnung nicht zugestellt an …“ mit dem Tag des Berichts, bei mehreren Empfängern nur mit den betroffenen Adressen, auf der Übersicht ein Eintrag unter **Zu erledigen**. Ebenso bei Mahnung, Ratenzahlung, [Angebot](angebote-versenden.md#per-e-mail-senden) und [Auftragsbestätigung](auftragsbestaetigungen.md#per-e-mail-senden), nicht bei der [Übersicht offener Rechnungen](rechnungen-raten.md#offene-rechnungen-senden).

Der Hinweis verschwindet, sobald

- dieselbe E-Mail erneut hinausgeht, bei Mahnungen dieselbe Stufe,
- du auf **Abhaken** klickst,
- die Rechnung storniert, ihre Übernahme zurückgenommen oder das Angebot ersetzt oder beantwortet ist,
- bei der Auftragsbestätigung auf Abruf die Annahme zurückgenommen ist oder eine festgeschriebene hinausging.

Im Verlauf bleibt die E-Mail „Gesendet“. [Ohne Hinweis heißt nicht „angekommen“](einrichtung-email.md#unzustellbare-e-mails).

## Vorlagen

Betreff und Text stellst du unter **Einstellungen › E-Mail** in der Karte **E-Mail-Vorlagen** ein, je Sprache und Art:

| Vorlage | gilt für | leer |
| --- | --- | --- |
| Rechnung (allgemein) | alle Rechnungen ohne eigene Vorlage ihrer Art | Standardtext |
| Abschlagsrechnung, Schlussrechnung, Stornorechnung, Rechnungskorrektur | diese Art | Vorlage Rechnung, sonst Standardtext |
| Angebot | Angebote | Standardtext |
| Angebot nachfassen | [Nachfassen](angebote-versenden.md#nachfassen) vor dem Ablauf | Standardtext |
| Auftragsbestätigung | [Auftragsbestätigungen](auftragsbestaetigungen.md#per-e-mail-senden), festgeschrieben und auf Abruf | Standardtext |
| Mahnung (allgemein) | alle Mahnstufen ohne eigene Vorlage | Standardtext |
| Zahlungserinnerung, 1. Mahnung, Letzte Mahnung | diese Stufe | Vorlage Mahnung, sonst Standardtext |
| Übersicht offener Rechnungen | [Offene Rechnungen senden](rechnungen-raten.md#offene-rechnungen-senden) am Kunden | Standardtext |
| Ratenzahlung | Vereinbarung über Raten | Standardtext |

- **Sprache:** Es gilt die Sprache des Belegs, bei der Übersicht die des Kontakts; Mahnungen sind immer deutsch.
- **Leere Felder:** Betreff und Text fallen einzeln zurück; unter dem Feld steht, was gilt, wenn es leer bleibt.
- **Eigene Vorlagen:** **Vorlage hinzufügen** legt neben **Standard** weitere Vorlagen mit eigenem Namen an, etwa je Leistung; beim Versand wählst du zwischen ihnen.
- **Platzhalter:** Welche gelten, steht unter [Platzhalter](rechnungen-platzhalter.md#platzhalter).

Die Felder erscheinen erst mit eingerichtetem E-Mail-Zugang; **Entfernen** beim Zugang löscht auch die Vorlagen und die Signatur, die für alle Marken gelten. Absender, Vorlagen und Signaturen der Markenprofile bleiben.

### Mehrere Markenprofile

Mit mehreren [Markenprofilen](beleggestaltung-marken.md#markenprofile) wählst du oben, für welches die Vorlagen gelten. Eine Vorlage des Profils geht der für alle Marken vor, auch der ihrer Art: Die allgemeine Vorlage Rechnung einer Marke gilt vor der Vorlage Abschlagsrechnung für alle Marken.

Vorlagen mit eigenem Namen gelten für alle Marken.
