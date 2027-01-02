---
title: "E-Mail-Versand in Haben einrichten"
description: >-
  Rechnungen, Angebote und Mahnungen per E-Mail versenden: Zugang über SMTP eintragen, Signatur, Absender je
  Marke und Versand über den Betreiber.
---

# E-Mail-Versand

Für [Rechnungen, Angebote, Auftragsbestätigungen, Mahnungen und Übersichten offener Rechnungen per E-Mail](rechnungen-versenden.md#per-e-mail-versenden) braucht Haben einen E-Mail-Zugang über SMTP oder, für Postfächer in Microsoft 365, über [Microsoft Graph](einrichtung-email-microsoft.md#e-mail-über-microsoft-365).

Wenn die Instanz den Zugang nicht [vorgibt](#zugang-der-instanz), trägst du ihn unter **Einstellungen › E-Mail › E-Mail-Versand** ein:

| Feld | Inhalt |
| --- | --- |
| Anbieter | Gmail, GMX, web.de, Posteo oder mailbox.org belegen Server, Port und Verschlüsselung vor; sonst eigener Server |
| Benutzername, Passwort | Zugang zum Postfach |
| Absender | Adresse, von der gesendet wird |
| Absendername | Steht beim Empfänger vor der Adresse; leer der Firmenname, ohne Firmennamen „Haben“ |
| Antworten an | Optional: Antwortadresse (Reply-To), etwa wenn Haben von einer No-Reply-Adresse sendet |
| Empfänger der Erinnerungen | Bekommt Fristerinnerungen und die Test-Mail |

**Test-Mail senden** prüft den Zugang. Mit „Prüfwert des Änderungsprotokolls wöchentlich mailen“ bekommt der Empfänger der Erinnerungen einmal pro Woche den aktuellen Prüfwert, wenn sich etwas geändert hat oder die Prüfung einen neuen Befund oder [verwaiste Dateien](installation-backup.md#dokumentenspeicher-prüfen-und-aufräumen) meldet.

Bewahre diese Mails auf. Mit ihnen lässt sich später zeigen, dass das Protokoll bis dahin unverändert ist (siehe [Buchhaltung in Haben](buchhaltung-siegel.md)).

- **Gmail:** Zwei-Faktor-Anmeldung einschalten und unter myaccount.google.com › Sicherheit › App-Passwörter ein App-Passwort erzeugen; das ist das Passwort für Haben, Benutzername ist die Gmail-Adresse. Eine eigene Gmail-Anbindung über die Google-API braucht es nicht.
- **GMX und web.de:** im Postfach unter Einstellungen › POP3/IMAP den Zugriff per externem Programm erlauben.

**Gesendete Mails ablegen in Ordner** (nur SMTP): Trägst du einen Ordner ein, etwa „Gesendet“, legt Haben jede gesendete Mail mit Anhängen per IMAP dort ab (Port 993, Zugang wie bei SMTP); bei Gmail und Microsoft 365 passiert das von selbst.

Der **IMAP-Server** ist leer der SMTP-Server mit „imap.“ statt „smtp.“. Scheitert die Ablage oder dauert sie länger als zwei Minuten, ist die Mail trotzdem gesendet, und die zuletzt gesendeten Mails zeigen „gesendet, nicht abgelegt“ mit dem Grund.

**Unzustellbare Rechnungen, Angebote und Mahnungen melden** (ab Werk aus): siehe [Unzustellbare E-Mails](#unzustellbare-e-mails).

In der Karte **E-Mail-Vorlagen** legst du Betreff und Text der E-Mails je Art und Sprache fest, auf Wunsch mehrere mit eigenem Namen zur Wahl beim Versand (siehe [Vorlagen](rechnungen-versenden.md#vorlagen)).

Zum Ändern anderer Angaben das Passwortfeld leer lassen; mit neuem Server, Port, neuer Verschlüsselung oder neuem Benutzernamen gibst du das Passwort neu ein, damit das gespeicherte nie an einen anderen Server geht. Den Zugang einrichten oder Versandweg, Server, Anmeldedaten oder Postfach ändern geht nur in den ersten fünf Minuten nach der Anmeldung; danach meldest du dich ab und wieder an.

In der Oberfläche hinterlegtes SMTP-Passwort, Client Secret und privater Schlüssel liegen verschlüsselt in der Datenbank; sie stehen nicht im Audit-Log und werden nie angezeigt.

Tenant, Client, Fingerabdruck und Postfach stehen im Audit-Log, sie sind keine Geheimnisse. Sichere `HABEN_ENCRYPTION_KEY` wie sonst getrennt vom Backup.

## Signatur

In der Karte **Signatur** hinterlegst du einmal, was unter jeder E-Mail mit Rechnung, Angebot (auch beim Nachfassen), Auftragsbestätigung, Mahnung, [Übersicht offener Rechnungen](rechnungen-raten.md#offene-rechnungen-senden) oder [Ratenzahlung](rechnungen-raten.md#ratenzahlung) steht, etwa Name, Telefon und Website. Es ist reiner Text ohne Platzhalter, für deutsche und englische E-Mails derselbe.

Was du dort einträgst, nimm aus den **E-Mail-Vorlagen** heraus, sonst steht es doppelt da. Auch der Standardtext endet mit dem Firmennamen; steht der in der Signatur, leg eine eigene Vorlage ohne ihn an.

- **Logo in der Signatur zeigen** setzt das Logo aus der [Beleggestaltung](beleggestaltung-logo.md#logo) über den Text; ab Werk ist es aus.

    Mit **Logo unter dem Signaturtext anzeigen** steht es nach deinem Text und vor den automatisch ergänzten Pflichtangaben. Diese Einstellung gilt wie der Logo-Schalter für alle Markenprofile.
    Das Logo steckt in der E-Mail selbst, wird also nicht aus dem Internet geladen. Fehlt das Logo, geht die E-Mail ohne Bild hinaus.
- Mit mehreren [Markenprofilen](beleggestaltung-marken.md#markenprofile) wählst du unter **Markenprofil**, für welches der Text gilt; ein leerer Text übernimmt die Signatur für alle Marken.

    In Belegmails erscheint das Logo aus dem Profil des Belegs, bei der Übersicht das aus dem Profil des Kunden.
- Die [Pflichtangaben](rechnungen-festschreiben.md#pflichtangaben-einer-gmbh-oder-ug) von GmbH, UG und e.K. setzt Haben weiter selbst darunter.

Das Versandformular zeigt vor dem Senden, was Haben anhängt, und die **Test-Mail** kommt mit der Signatur an, die aus der Zeile eines [Markenprofils](#absender-je-marke) mit dessen Signatur.

## Unzustellbare E-Mails

Kommt eine E-Mail nicht an, schickt der Mailserver meist einen Zustellbericht an den Absender. Mit **Unzustellbare Rechnungen, Angebote und Mahnungen melden** sucht Haben stündlich danach und zeigt am Beleg und auf der Übersicht unter **Zu erledigen**, wen die Mail [nicht erreicht hat](rechnungen-versenden.md#nicht-zugestellt).

- **Im Postfach ändert sich nichts.** Haben öffnet per IMAP (Port 993, Server und Zugang wie bei der Ablage) nur den Posteingang und nur zum Lesen, ungelesene Mails bleiben ungelesen. Von jeder neuen Mail liest es die Kopfzeile, die ihre Art nennt (`Content-Type`), und nur von Zustellberichten den Status und den Anfang der ursprünglichen Mail, in dem ihre Kennung steht. Berichte zu Mails, die nicht von Haben kommen, speichert es nicht.
- **Ohne Meldung heißt nicht „angekommen“.** Nicht jeder Mailserver schickt einen Bericht. Haben erkennt nur maschinenlesbare (RFC 3464), die die Kopfzeilen deiner Mail mitschicken und höchstens 30 Tage alt sind. Im Spam-Ordner oder in einem Ordner, in den eine Regel sie verschiebt, sucht es nicht.
- **Verspätungen meldet Haben nicht**, erst den endgültigen Fehler.
- **Ein Bericht ist ein Hinweis, kein Beweis.** Wer deine E-Mail bekommen hat, kann einen fälschen.
- **Der Bericht muss in diesem Postfach ankommen.** Er geht an die Adresse unter **Absender**, bei einer [Marke mit eigener Adresse](#absender-je-marke) an diese.
- **Die Suche braucht ein Postfach**, das sich mit den Zugangsdaten des Versands öffnen lässt; ein reiner Versanddienst hat meist keines. Manche ersetzen auch die Kennung der Mail (`Message-ID`), etwa [Amazon SES](https://docs.aws.amazon.com/ses/latest/dg/header-fields.html), dann findet Haben den Beleg nicht. E-Mails, die vor Einführung der Meldung hinausgingen, erkennt es nicht.

Mit Microsoft 365 und beim [Zugang der Instanz](#zugang-der-instanz), dessen Postfach dem Betreiber gehört, gibt es die Suche nicht. Wann die Suche zuletzt gelang und woran sie scheitert, zeigt die Karte **E-Mail-Versand**.

## Zugang der Instanz

Steht der [SMTP-Zugang in der Konfiguration der Instanz](installation-konfiguration.md#e-mail-zugang-der-instanz), gilt er für alle Mails. Ein in Haben gespeicherter Zugang ruht so lange. Unter **E-Mail-Versand** kannst du eine Test-Mail senden.

Die Absenderadresse kommt aus `HABEN_MAIL_FROM`, der Name aus derselben Angabe oder aus den Firmendaten, bei einem [Markenprofil](#absender-je-marke) mit eigenem Absendernamen von dort. Scheitert Versand oder Ablage, zeigt Haben nur einen Hinweis. Die Ursache findet der Betreiber im [Server-Log](installation-konfiguration.md#e-mail-zugang-der-instanz).

Unter **Antworten, Ablage und Erinnerungen** wählst du Antwortadresse, Ordner für gesendete Mails und Empfänger der Erinnerungen. Der Server für die Ablage ergibt sich aus dem SMTP-Server wie oben. Ohne eingetragenen Empfänger nimmt Haben die Adresse des lokalen Inhabers, bei [mehreren](steuerberatung.md#weitere-inhaber) die desjenigen mit dem ältesten Zugang, der nicht gesperrt ist.

Bei SSO trägst du den Empfänger vor dem ersten Test ein. Fristerinnerungen und die Mail mit dem Prüfwert sind von Anfang an eingeschaltet. Deine Vorlagen kannst du weiter ändern. Beim [Wechsel in den Echtbetrieb](einrichtung-echtbetrieb.md#in-der-neuen-instanz) gelten für die Übernahme eigene Regeln.

## Absender je Marke

Mit mehreren [Markenprofilen](beleggestaltung-marken.md#markenprofile) gehen Rechnungen, Angebote, Auftragsbestätigungen, Mahnungen und Übersichten offener Rechnungen unter dem Absender ihrer Marke hinaus, über denselben Zugang.

In der Karte **Absender je Markenprofil** trägst du je Profil **Absender**, **Absendername** und **Antworten an** ein; was leer bleibt, kommt aus dem E-Mail-Versand. Das Versandformular nennt den Absender der Marke, die **Blindkopie an mich** geht an ihn.

- Dein E-Mail-Anbieter muss die Adresse für den Zugang erlauben, etwa als Alias oder als weitere Absenderadresse. Hat die Marke eine eigene Domain, trag den Anbieter auch dort in **SPF** und **DKIM** ein, sonst landen ihre Mails leicht im Spam.

    Lehnt er die Adresse ab, sendet Haben nichts und zeigt seine Meldung; unter dem Absender der Firma geht der Beleg nicht ersatzweise hinaus.
- Schick vor dem ersten Beleg eine **Test-Mail** aus der Zeile des Profils und sieh nach, wer als Absender dasteht. Manche Anbieter, etwa Gmail, setzen statt einer nicht eingerichteten Adresse ohne Meldung die des Kontos ein; das kann Haben nicht erkennen.
- Bei Microsoft 365 sendet Haben aus dem Postfach der Markenadresse, solange das Feld **Postfach** leer ist. Nimm es in [Schritt 5](einrichtung-email-microsoft.md#e-mail-über-microsoft-365) mit auf. Ist die Adresse nur ein Alias, trag unter **Postfach** das Postfach dazu ein.
- Beim [Zugang der Instanz](#zugang-der-instanz) bleibt es bei der Absenderadresse des Betreibers. Von der Marke gelten Absendername, Antwortadresse, Vorlagen und Signatur, eine früher eingetragene Adresse ruht so lange.

    Trag deshalb **Antworten an** ein: Fehlt die Adresse am Profil und unter **Antworten, Ablage und Erinnerungen**, gehen Antworten an den Betreiber.
- Fristerinnerungen und der wöchentliche Prüfwert behalten den Absender aus dem E-Mail-Versand.

Eigenen Betreff und Text je Marke wählst du in der Karte **E-Mail-Vorlagen** unter **Markenprofil**, auch den Gruß mit den Kontaktangaben der Marke. Was dort leer bleibt, kommt aus den Vorlagen für alle Marken. Ebenso geht es mit der [Signatur](#signatur).

## Versand über den Betreiber

Ohne eigenen Zugang in der Instanz oder in den Einstellungen kann dein Betreiber den Versand an dich übernehmen. Hat er den [Systemversand](installation-konfiguration.md#systemversand) eingerichtet, gehen Prüfwert, [Fristerinnerungen](fristen.md#erinnerungen-per-e-mail) und Test-Mail an die Adresse des lokalen Inhabers, bei mehreren an dieselbe wie oben.

Haben erinnert sieben Tage und einen Tag vor der Frist. Die Einstellungen zeigen die Adresse und **Test-Mail senden**. Bei SSO kann es mehrere Inhaber geben und Adressänderungen beim Anbieter kommen in Haben nicht zuverlässig an. Dafür brauchst du einen eigenen Mailzugang.

Sobald du deinen eigenen Zugang speicherst, gelten für alle Mails nur noch dieser Zugang und deine Einstellungen, auch bei einem Versandfehler. Entfernst du ihn, greift wieder der Systemversand. Mails an Kunden brauchen immer deinen eigenen Zugang.
