---
title: "ELSTER: unklare Übermittlung und Meldungen"
description: >-
  Was du tust, wenn eine Übermittlung unklar ist oder nicht gespeichert wurde, und was die häufigsten Meldungen bedeuten.
---

# Wenn etwas schiefgeht

## Unklare Übermittlung klären

Endet der Server oder ERiC beim echten Senden ohne Antwort von ELSTER, weiß Haben nicht, ob die Daten angekommen sind. Abfragen lässt sich das bei ELSTER nicht. An der Abgabe steht dann „Übermittlung vom … unklar“ mit dem Grund.

Hat ELSTER die Daten angenommen und Haben konnte das nicht speichern, etwa weil die Datenbank kurz weg war, steht dort „Übermittlung vom … nicht gespeichert“. Bis du das klärst:

- Echt senden und [vermerken](elster-vermerken.md#abgabe-außerhalb-von-haben-vermerken) geht für diese Abgabe nicht, ebenso das Storno einer Ausschüttung.
- Einen [Wechsel des Voranmeldungszeitraums](umsatzsteuer-zeitraum.md#wechsel-des-zeitraums) lehnt Haben ab, wenn die Voranmeldung oder Zusammenfassende Meldung danach nicht mehr zum Zeitraum passt.
- Die Wege über Mein ELSTER (**XML für Mein ELSTER**, **Für ELSTER kopieren**, Ausfüllliste) fehlen, damit die Abgabe nicht doppelt ankommt.
- **Nur prüfen** und die Testübermittlung gehen weiter.

So klärst du es. Ist sie nur **nicht gespeichert**, entfällt die Nachfrage: Im Dialog steht das Transferticket schon als Nachweis, du klickst nur noch **Als übermittelt vermerken**. Wieder freigeben lässt sie sich nicht, sonst ginge sie doppelt hinaus.

1. Beim Finanzamt nachfragen, ob die Abgabe angekommen ist, bei der Zusammenfassenden Meldung beim Bundeszentralamt für Steuern.
2. **Klären** öffnen und das Ergebnis wählen:
    - **… angekommen**, etwa „Beim Finanzamt angekommen“: Haben schreibt die Abgabe mit den damals gesendeten Werten fest, auch wenn sich die Buchungen seitdem geändert haben, und sendet nichts.

        Als Tag der Abgabe gilt der des Sendens. Im Verlauf stehen Transferticket und Protokoll-PDF, wenn Haben sie noch bekam, sonst dein Nachweis.
    - **Nicht angekommen:** Das Senden ist wieder frei. Lag die Abgabe doch schon vor, ist sie danach doppelt. Der abgebrochene Versuch steht mit deinem Nachweis als Fehler im Verlauf.
3. Als **Nachweis** eintragen, wer es wann bestätigt hat, etwa „Telefonat mit dem Finanzamt am 23.12.2026“.
4. **Als übermittelt vermerken** oder **Senden wieder freigeben** klicken.

Kann Haben den gesendeten Stand nicht mehr entschlüsseln, etwa nach einem Wechsel des Schlüssels, lässt er sich nicht nachtragen, und der Dialog fragt nach dem Ergebnis.

Wähle dann auch für eine angekommene Abgabe **Nicht angekommen**, nenne im Nachweis das Transferticket oder den bestätigten Eingang und vermerke sie danach als außerhalb von Haben abgegeben. Sende sie nicht erneut, sonst ist sie doppelt.

Ergebnis, Nachweis, Konto und Zeit stehen im [Änderungsprotokoll](buchhaltung-unveraenderbar.md#änderungsprotokoll).

## Meldungen

| Meldung | Was du tust |
| --- | --- |
| „In den Firmendaten fehlen …“ oder „Steuernummer in den Firmendaten: …“ | Die genannten Angaben unter **Einstellungen › Firmendaten** ergänzen ([Firmendaten](einrichtung-firmendaten.md#firmendaten)), auf den meisten Seiten führt **Zu den Firmendaten** direkt hin: Firmenname, Anschrift, Bundesland und eine zum Bundesland passende Steuernummer. Bis dahin sind Prüfen und Senden gesperrt. |
| **Fehler** mit Code im Verlauf, „Antwort des ELSTER-Servers: …“ | Hinter dem Text von ERiC steht, was der Server bemängelt. Daten korrigieren, erneut **Nur prüfen**. |
| Code 610001002 mit dem Grund, etwa „Feld „Steuernummer“: Sie haben eine ungültige Steuernummer angegeben.“ | Die Prüfung von ERiC hat die Daten abgelehnt. Die genannte Angabe korrigieren, die Steuernummer etwa unter **Einstellungen › Firmendaten**, dann erneut **Nur prüfen**. „E8122110“ und Ähnliches ist die Kennung des Felds bei ELSTER; in Klammern steht, welcher von mehreren Einträgen gemeint ist („Einzel 2“) und wo die Angabe im amtlichen Formular steht („Zeile 12 im Vordruck“). |
| Code 610001002, aber der Grund passt nicht zu deinen Angaben | Die Vordrucke ändern sich jedes Jahr ein wenig. Die Meldung aus dem Verlauf [als Issue melden](https://github.com/Speicherstadt/haben/issues); bis dahin über Mein ELSTER abgeben. |
| „Übermittlung vom … unklar“, „Der Server wurde während der **Übermittlung** neu gestartet …“, „Eine Bestätigung von ELSTER fehlt …“ oder „Ob die Übermittlung vom … angekommen ist, ist unklar …“ | ELSTER kann die Daten schon haben. Seite neu laden und [klären](#unklare-übermittlung-klären). |
| „Übermittlung vom … nicht gespeichert“, „ELSTER hat die Daten angenommen …“ oder „ELSTER hat die Übermittlung vom … angenommen …“ | Nicht erneut senden. Seite neu laden und [nachtragen](#unklare-übermittlung-klären). |
| „Die Übermittlung vom … brach mit einem Neustart des Servers ab …“ | Sie stammt von vor dem Update und lässt sich in Haben nicht klären. Beim Finanzamt nachfragen und nur erneut senden, wenn sie nicht angekommen ist: Der Hinweis kommt einmal, der nächste Klick sendet. |
| „ERiC-Prozess … abgebrochen“ oder „ERiC-Prozess abgestürzt“, ohne dass eine Übermittlung unklar ist | Echt gesendet ist nichts. Den Vorgang wiederholen. Ausnahme: Stand eine echte Übermittlung schon vor dem Update so im **Verlauf**, kann ELSTER sie haben. Dann erst beim Finanzamt nachfragen und nur erneut senden, wenn sie nicht angekommen ist. |
| „Der Server wurde während des Vorgangs neu gestartet. Bitte erneut versuchen.“ | Echt gesendet ist nichts. Den Vorgang wiederholen. |
| Zertifikat abgelaufen | Neues Zertifikat unter **Einstellungen › ELSTER** hochladen ([ELSTER einrichten](einrichtung-elster.md#schritte)). |
