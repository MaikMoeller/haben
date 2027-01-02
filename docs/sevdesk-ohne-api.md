---
title: "sevDesk ohne REST-API übernehmen"
description: >-
  Ohne API-Token aus sevDesk umziehen: Sicherung mit einem Skript aus der Web-Oberfläche oder nur über den
  Export Buchungsdaten & Belegbilder.
---

# Ohne REST-API

Ist die REST-API nicht Teil deines Tarifs, holt ein Skript dieselben Daten aus der Web-Oberfläche von sevDesk, in jedem Tarif. Was für Skripte im Browser gilt, steht unter [Skripte im Browser](umzug-skripte.md#skripte-im-browser).

## Sicherung aus der Web-Oberfläche

Die Web-Oberfläche von sevDesk fragt selbst dieselben Adressen ab wie die REST-API, mit deiner Anmeldung. Das Skript ruft sie mit dem Client von Haben auf, wie der Abruf mit Token, und lädt die Antworten als ZIP-Dateien herunter.

Haben spielt sie beim Hochladen in denselben Abruf ein. [Schritt 2](sevdesk-kontakte.md#schritt-1-und-2) übernimmt also dasselbe wie mit Token, auch das [Anlagenverzeichnis](sevdesk-anlagen.md#schritt-4-anlagen-übernehmen).

1. In Haben im Schritt **Sicherung aus der Web-Oberfläche** auf **Skript kopieren** klicken. „Skript ansehen“ zeigt es vorher; es liegt auch unter `/sevdesk-sicherung.js` deiner Haben-Instanz.
2. In `my.sevdesk.de` anmelden, die Entwicklerwerkzeuge öffnen (F12) und dort die **Konsole**. Skript einfügen und mit Enter starten.

    Chrome, Edge und Brave verlangen beim ersten Einfügen, dass du „allow pasting“ eintippst. Die Seite **Mein Steuerberater** dabei nicht öffnen: Sie bucht beim Laden fehlgeschlagene Buchungen nach.
3. Nach etwa einer Stunde meldet sevDesk die Anmeldung ab. Das Skript hält dann an und sagt es in der Konsole: Seite neu laden (F5), Skript wieder einfügen. Es setzt fort und fragt nichts doppelt ab, auch keinen zweiten DATEV-Export.
4. Meldet die Konsole „Fertig“, liegen `sevdesk-sicherung-<Datum>-teil-01.zip`, `…-teil-02.zip` usw. im Download-Ordner, dazu je Jahr `sevdesk-datev-<Jahr>.zip`. Alle Teile der Sicherung zusammen auswählen und **Hochladen und übernehmen**; den Fortschritt zeigt der Kasten darunter.
5. Die DATEV-Exporte im Schritt **DATEV-Export übernehmen** hochladen, je Jahr eine ZIP.

> [!WARNING]
> Füge in die Konsole nur dieses Skript aus deiner eigenen Haben-Instanz ein, nie Code, den dir jemand schickt. Kein Support fragt dich danach.

Das Skript liest nur. Jede Anfrage prüft es, bevor sie hinausgeht: nur lesende Abfragen unter `/api/v1`. Einzige Ausnahme ist der Auftrag für den DATEV-Export je Jahr, den sevDesk nur als POST annimmt; er steht fest auf „nicht festschreiben“ (`enshrineDocuments=false`), wie beim [DATEV-Export über die API](sevdesk.md#schritt-3-5-und-6).

Bis zum Herunterladen liegen die Antworten im Speicher des Browsers für `my.sevdesk.de`; nach mehr als einem Tag oder in einem anderen sevDesk-Konto beginnt das Skript von vorn. Wer später noch einmal sichert und hochlädt, bekommt fehlende Belege und Dateien und den neuen [Zahlungsstand](sevdesk-zahlungen.md#zahlungen) nach, sonst überspringt Haben Vorhandenes.

Ein Skript aus einer älteren Version von Haben kann Antworten auslassen, die eine neuere braucht. Haben nennt solche Belege unter den offenen Punkten des Abrufs („Nicht in der Sicherung“); kopiere das Skript dann neu und sichere noch einmal.

## Darf ich das?

Es gilt dasselbe wie für alle [Skripte im Browser](umzug-skripte.md#darf-ich-das). Dazu bei sevDesk: Haben meldet sich nie selbst bei sevDesk an und bekommt deine Sitzung nicht.

So bleibt die REST-API, die sevDesk für Buchhaltung Pro vorsieht, unberührt. Für einen Abruf über die API kannst du stattdessen **vorübergehend auf Buchhaltung Pro wechseln** (Laufzeit und Kündigungsfrist vorher bei sevDesk prüfen).

## Nur über den Export

Ohne Skript und ohne API:

1. In sevDesk unter **Steuern › Mein Steuerberater** je Geschäftsjahr den Datei-Export **Buchungsdaten & Belegbilder** erstellen, mit Belegbildern und mit den Häkchen für festgeschriebene Daten und für offene Rechnungen und Belege ([sevDesk-Hilfe: Export](https://hilfe.sevdesk.de/de/articles/9373838-export)).
2. In Haben bei **DATEV-Export übernehmen** unter „Oder Export-ZIP hochladen“ die ZIP wählen (höchstens 100 MB, sonst kürzere Zeiträume exportieren), **Hochladen und prüfen**, dann **Übernehmen**.
3. Die Stammdaten aus der ZIP (`EXTF_GP_Stamm_….csv`) mit Debitor und Kreditor über den [CSV-Import der Kontakte](csv-import-datev.md#kontakte-aus-datev) übernehmen.
4. Den GoBD-Export, die ELSTER-Protokolle und die Kontoauszüge [ablegen](umzug-exporte.md#schritt-4-exporte-ablegen); offene Posten trägst du von Hand ein.

Haben legt die ZIP als **Sonstiges** ab, den Buchungsstapel daraus als **DATEV-Buchungsstapel** und je Beleg einen Beleg mit Belegbild (Quelle „sevDesk-Export“).

Einnahme oder Ausgabe richtet sich nach der Buchung; Zweifelsfälle nennt der Hinweis „Richtung prüfen“. Einen Beleg in Fremdwährung ohne Euro-Betrag legt Haben nicht an und nennt ihn.

Ein zweiter Upload legt nichts doppelt an; in Jahren mit Belegen aus der API ergänzt der Export nur fehlende Belegbilder, wenn Nummer, Datum und Richtung genau einen Beleg ergeben.

Einnahmen, Ausgaben und Umsatzsteuer eines Jahres aus dem Export rechnet der Abgleich aus dem Buchungsstapel nach Kontenbereich, nicht aus diesen Belegen ([Abgleich je Jahr](umzug-abgleich.md#schritt-5-abgleich-je-jahr)); ein Darlehen zählt dort weder als Einnahme noch als Ausgabe.

Statt „Belege und Rechnungen per API abgerufen“ zeigt der Abgleich „Belege aus dem sevDesk-Export übernommen“ mit drei Zahlen:

- **mit Datei:** Belegbild im Export;
- **Datei fehlt im Export:** genannt, aber nicht in der ZIP; hält „Jeder Beleg hat eine Datei“ offen;
- **ohne Belegbild im Export:** kein Bild genannt.

Positionen, Steuerregel, Zahlungsstand, Angebote, Aufträge und Anlagen fehlen im Export. Ohne Token und ohne Sicherung überspringst du Schritt 4 und [trägst die Anlagen selbst ein](anlagen-uebernehmen.md#so-gehst-du-vor). Bei **Ist-Versteuerung** bleibt „Zahlungshistorie vollständig“ deshalb offen, denn die Umsatzsteuer je Monat lässt sich aus dem Export nicht ableiten; vergleiche sie mit den Voranmeldungen in sevDesk.
