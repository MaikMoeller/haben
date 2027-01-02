---
title: "sevDesk: Anlagen mit Restbuchwert übernehmen"
description: >-
  Schritt 4 beim Umzug aus sevDesk: Anlagen abrufen, Restbuchwerte vergleichen und übernehmen, mit Vorschlag
  je Fall und den Grenzen.
---

# Schritt 4: Anlagen übernehmen

Haben schlägt jede Anlage aus sevDesk zur [Übernahme mit Restbuchwert](anlagen-uebernehmen.md#übernahme-aus-einer-anderen-buchhaltung) vor. Gebucht wird nichts, bis du die AfA des Jahres buchst.

Mit verbundenem Token liest Haben das Anlagenverzeichnis frisch aus sevDesk. Ohne Token nimmt es den jüngsten Stand aus einer [Sicherung](sevdesk-ohne-api.md#sicherung-aus-der-web-oberfläche) oder einem früheren Abruf und nennt dessen Datum.

Fehlt das Verzeichnis, nennt Haben den Grund. Kommt die Sicherung aus einem älteren Skript, kopiere es neu und sichere noch einmal.

1. **Ersten Tag in Haben** wählen: ein 1. Januar, beim Wechsel unter dem Jahr der 1. Januar des Wechseljahrs. Der Restbuchwert gilt zum Vortag.
2. **Anlagen abrufen.** Die Liste zeigt Anschaffung, Kosten, Restbuchwert und die Art in Haben.
3. Restbuchwerte mit dem Anlagenverzeichnis in sevDesk vergleichen, fehlende Arten wählen, die gewünschten anhaken und **Anlagen übernehmen**.

sevDesk schreibt linear ab oder, bei Nutzungsdauer 0, sofort als GWG ([sevDesk: Abschreibungen](https://sevdesk.de/funktion-abschreibungen/)). Haben rechnet den Restbuchwert linear und monatsgenau nach ([§ 7 Abs. 1 EStG](https://www.gesetze-im-internet.de/estg/__7.html)).

| In sevDesk | Vorschlag in Haben |
| --- | --- |
| Nutzungsdauer über 0, Restbuchwert über 0 | Übernehmen, linear über die restliche Nutzungsdauer |
| GWG, voll abgeschrieben oder vor dem 1. Januar verkauft | Nicht nötig, außer ein Firmenwagen oder Fahrrad, das du weiter privat nutzt: dann mit **Anlage übernehmen** und Restbuchwert 0 € ([Übernahme](anlagen-uebernehmen.md#übernahme-aus-einer-anderen-buchhaltung)) |
| Im Wechseljahr bis zum [Stichtag der offenen Posten](umzug-offene-posten.md#stichtag) angeschafft | Übernehmen zum Anschaffungstag ohne Beleg (Vorsteuer steht schon in sevDesk), AfA ab dem Anschaffungsmonat ([§ 7 Abs. 1 Satz 4 EStG](https://www.gesetze-im-internet.de/estg/__7.html)), GWG ganz im Anschaffungsjahr ([§ 6 Abs. 2 EStG](https://www.gesetze-im-internet.de/estg/__6.html)) |
| Am Tag nach dem Stichtag der offenen Posten oder danach angeschafft | Von Hand: als Beleg mit der Kategorie Anlagegut |
| Gebäude, unbekannter Status, GWG über 800 €, Kaufpreis und gebuchter Betrag verschieden | Von Hand mit **Anlage übernehmen** |

Die Art folgt aus dem Buchungskonto (Pkw wird **Fahrzeug**); wo Haben sie nicht erkennt, wählst du sie, das Anlagekonto in SKR03 oder SKR04 ergibt sich daraus ([Art und Abschreibung](anlagen-abschreibung.md#art-und-abschreibung)). Hat sevDesk einen Computer voll im Anschaffungsjahr abgeschrieben, übernimm ihn von Hand. Einen Verkauf am 1. Januar oder danach trägst du auf der Seite der Anlage ein. Beim Wechsel unter dem Jahr bucht Haben die AfA des ganzen Wechseljahrs; in der zusammengeführten EÜR zählt sie nur aus Haben. Ist für das Jahr schon AfA gebucht oder das Jahr abgeschlossen, sperrt Haben die Übernahme ([CSV-Import](csv-import-anlagen.md#was-der-import-ablehnt)).
