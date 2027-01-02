---
title: "Planung: Plan für ein Wirtschaftsjahr"
description: >-
  Plan je Monat aus Verträgen und Vorjahr festhalten und in der BWA mit Ist-Zahlen vergleichen.
---

# Planung

„Planung“ im Kopf der Auswertungen hält fest, was du für ein Wirtschaftsjahr erwartest, in den Zeilen der BWA, ohne Umsatzsteuer und je Monat.

Einen Plan gibt es je Jahr einmal, für das letzte, das laufende und das nächste. Er bucht nichts; die Steuerberatung sieht einen angelegten Plan und kann ihn nicht ändern.

Solange es keinen gibt, zeigt die Seite ab dem ersten vollen gebuchten Monat einen Vorschlag, den **Plan anlegen** so speichert, wie er dasteht:

- **Was schon feststeht**, zählt auf den Cent: aktive [Dauerbelege](belege-dauerbelege.md), [wiederkehrende Rechnungen](rechnungen-wiederkehrend.md#wiederkehrende-rechnungen), Abschreibungen aus dem [Anlagenverzeichnis](anlagen.md) (GWG, Computer und Software gehören zum Rest) und Zinsen laufender Darlehen.

    Schon angelegte Belege und Rechnungen zählen mit ihrem eigenen Betrag, ein neuer Preis erst danach.
- **Der Rest** kommt aus den Buchungen des Vorjahres. Ist es nicht vorbei oder nicht voll gebucht, nimmt Haben die letzten vollen Monate, höchstens zwölf; fehlende Monate bekommen den Durchschnitt.
- **Veränderung in %** gilt für diesen Rest und für alles, was du im Vorschlag übernimmst, nicht für das, was feststeht.
- **Verteilung** des Rests: wie bisher gebucht oder gleichmäßig auf die Monate.

Ein Klick auf eine Position zeigt, woraus sie besteht, bei mehreren Kostenarten je Kostenart, und die Monate auf den Cent. Im gespeicherten Plan wählst du dort den Steuersatz, mit dem die [Liquiditätsvorschau](liquiditaet-planrest.md#rest-des-plans) den Rest des Plans rechnet.

## Bearbeiten und neu vorbelegen

Im gespeicherten Plan öffnest du eine Position und bearbeitest dort die Monatswerte **je enthaltener Kostenart**. Ein geänderter Monat gilt von Hand und ersetzt die Vorbelegung nur in diesem Monat und dieser Kostenart; die übrigen Werte bleiben stehen. Eine eingetippte **0** ist ein echter Hand-Wert. Machst du das Feld leer, geht der Monat zurück zur Vorbelegung.

Auch **Veränderung in %** gibt es je Kostenart. Sie wirkt nur auf geschätzte und übernommene Werte, nicht auf weiterlaufende Verträge, Abschreibungen, Zinsen oder Hand-Monate. Ohne eigenen Regler einer Kostenart gilt die allgemeine Veränderung des Plans.

Ändern sich die Quellen nach dem Speichern, zeigt Haben dir beim Öffnen einen Hinweis, solange das Jahr noch planbar ist. Der gespeicherte Plan wird **nicht still fortgeschrieben**. **Neu vorbelegen** lädt, solange das Jahr noch planbar ist, zuerst eine Live-Vorschau mit allen Unterschieden; gespeichert wird erst mit dem späteren Knopf genau dieser geprüfte Stand. Automatische Werte dürfen sich dabei ändern. Hand-Monate einschließlich einer echten 0, Ausnahmen, Einzelentscheidungen und ausdrücklich gewählte Steuersätze bleiben erhalten. Haben sich die Quellen zwischen Vorschau und Speichern noch einmal geändert, bricht Haben ab und bittet um eine neue Vorschau, statt einen anderen Stand zu speichern.

Diese Vorschau und der Quellenhinweis sind **nur für den Inhaber**. Die Steuerberatung sieht den gespeicherten Plan, aber keine Entwurfsdaten, kein Banner und keine Bearbeitungsfelder.

## Nicht eingeplant

Unter **Nicht eingeplant** steht mit Grund, was nicht zählt:

- ein Partner mit Buchungen in nur einem Monat und mehr als einem Viertel der Kostenart,
- Erstattungen, der Buchwert verkaufter Anlagen, Betriebs- und Periodenfremdes,
- beendete Verträge, Darlehen und Anlagen,
- Vorlagen, die pausiert sind oder im Jahr keinen Termin haben.

**Übernehmen** nimmt den Posten in den Plan, auch später noch; **Nicht einplanen** in der geöffneten Zeile nimmt ihn wieder heraus. Im Vorschlag stehen Vorgaben und bis zu 50 übernommene Posten in der Adresse der Seite und bleiben beim Neuladen erhalten.

## Grenzen

- Hast du einen Vertrag bisher direkt vom Bankkonto ohne Beleg gebucht, erkennt Haben ihn am Namen im Kontoauszug oder an der IBAN des Kontakts.

    Weicht beides vom Dauerbeleg ab, ist die Kostenart eine andere oder der Betrag um mehr als ein Viertel anders, zählt der Vertrag doppelt.
- Ein stornierter Beleg eines Dauerbelegs und eine stornierte wiederkehrende Rechnung zählen ohne Ersatz weiter mit. Gibt es eine Neuerfassung, zählt der Termin einmal, mit dem Betrag und Datum des Belegs, der in die Periode eintritt; das gilt auch für eine ältere Neuerfassung, die die Vorlage nicht trägt.
- Kommen für ein Darlehen keine Raten mehr, obwohl noch etwas offen ist, bleibt es bei den Zinsen des Vorjahres.
- Bei mehreren [Betrieben](buchhaltung-betriebe.md#vorsteuerabzug-je-betrieb) mit unterschiedlichem Vorsteuerabzug gilt für künftige Belege der Abzug aus den Firmendaten.
- Nach einer Umstellung des Wirtschaftsjahres passen die Monate nicht mehr. Haben weist darauf hin; lösche den Plan und leg ihn neu an, solange sich das Jahr noch planen lässt. Danach ist ein gelöschter Plan endgültig weg.

## Vergleich mit dem Plan

**Plan** im Feld „Vergleich“ stellt den gespeicherten Plan des Wirtschaftsjahres neben die Zahlen, in Form 43 wie in Form 01. Dazu kommen zwei Spalten:

- **Zum Plan:** „Über Plan“, „Unter Plan“ oder „Im Plan“. Die Farbe des Punkts zeigt, ob die Abweichung dem Ergebnis hilft: Mehr Erlöse sind besser, mehr Kosten schlechter. In Form 01 zählen die verrechneten kalkulatorischen Kosten wie Erträge. Das steht auch als Satz über der Tabelle, in PDF und CSV am Ende unter „Hinweise“.
- **Noch offen im Jahr:** Jahresplan minus kumuliertes Ist; negativ, wenn der Jahresplan schon überschritten ist.

Bei Ist-Betrag 0 und einem Plan ungleich 0 steht bei der Abweichung kein Prozentwert. Sind Ist und Plan beide 0, bleibt die Richtungszelle „–“, während Plan 0 und die Herkunft sichtbar bleiben. Im Vergleich mit dem Vorjahr und der Vorperiode bleiben es dagegen ±100 %; die allgemeine Prozentregel steht unter [Spalten](bwa.md#spalten).

Ein Klick auf eine Zeile zeigt, woher ihr Planbetrag kommt, etwa „Dauerbelege“, „Bisherige Buchungen 2025, +5,0 %“ oder „Von Hand“.

- „–“ steht in Zeilen, die niemand plant, etwa Umsatzsteuer und Vorsteuer. In EÜR-Jahren vergleichst du deshalb das **Ergebnis ohne Umsatzsteuer**, das nur hier steht.
- In Bilanzjahren enthalten Summen und Ergebnisse auch Bestandsveränderungen, „Besondere Kosten“ und Beträge unter „Kontenklasse unbesetzt“, der Plan nicht. Gibt es sie, weist die BWA darauf hin.
- Der Vergleich gilt für ganze Monate eines einzigen Wirtschaftsjahres. Zeiträume über mehrere Wirtschaftsjahre, angebrochene Monate und fehlende Pläne entfallen mit Begründung. Im Rumpfjahr zählt der Monat der Gründung ab ihrem Tag ganz: Bei Gründung am 15. Oktober sind Zeiträume ab 1. oder 15. Oktober zulässig, ab 20. Oktober dagegen nicht.
