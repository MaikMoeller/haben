---
title: "Kontoauszüge als Datei"
description: >-
  Kontoauszüge als PDF oder Bild zu den Umsätzen hochladen, Salden prüfen, festschreiben und stornieren.
---

# Kontoauszüge als Datei

Den Kontoauszug deiner Bank oder deines Zahlungsdienstleisters lädst du zu den Umsätzen hoch, die auf ihm stehen. Du findest die Seite unter **Bank** im Menü des Kontos mit **⋯ › Kontoauszüge**.

## Hochladen

**Auszug hochladen** nimmt PDF, JPEG und PNG bis 20 MB. Haben liest aus der Datei nichts: Zeitraum, Auszugsnummer, Anfangs- und Endsaldo trägst du vom Auszug ab; Nummer und Salden sind freiwillig.

Zum Zeitraum zeigt Haben die Umsätze des Kontos:

- Die Umsätze mit Buchungstag im Zeitraum sind vorgewählt, bestätigte [Dubletten](bank.md#dubletten) nicht.
- Umsätze bis zehn Tage davor und danach lassen sich dazunehmen, etwa wenn die Bank sie auf diesem Auszug führt.
- Ein Umsatz steht auf höchstens einem Auszug, dieselbe Datei ebenso.

Gehen die Salden nicht auf, sagt Haben das: Anfangssaldo plus gewählte Umsätze gegen den Endsaldo, und der Anfangssaldo gegen den Endsaldo des unmittelbar davor endenden Auszugs. Der Hinweis sperrt nichts.

## Festschreiben und stornieren

Ein Entwurf lässt sich ändern und löschen. **Festschreiben** sperrt Datei, Angaben und Umsätze und versiegelt den Auszug ([Unveränderbarkeit](buchhaltung.md#gobd-unveränderbarkeit-in-der-datenbank)). Ein Fehler wird nicht geändert: **Stornieren** kennzeichnet den Auszug als storniert, er bleibt samt Datei stehen, und seine Umsätze und die Datei sind für einen neuen Auszug frei.

Ein Konto mit einem Entwurf oder einem festgeschriebenen, nicht stornierten Auszug lässt sich nicht [ausschließen](bank.md#fremdes-konto-ausschließen).

## Wo du den Auszug wiederfindest

- Am Umsatz steht unter **Kontoauszug** der Auszug, auf dem er liegt.
- In der Umsatzliste schränkt der Filter **Ohne Auszug** auf Umsätze ein, die noch auf keinem stehen. Der Filter für den Stand gilt weiter: Für alle, auch zugeordnete, wähle **Alle**.
- Im [Jahresarchiv](exporte.md) liegen die Dateien mit der Zuordnung zu den Umsätzen. Der DATEV-Export enthält sie nicht.
