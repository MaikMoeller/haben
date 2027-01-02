---
title: "Fahrtenbuch: Kilometer und betrieblicher Anteil"
description: >-
  Fahrten je Fahrzeug mit Kilometerstand festhalten oder importieren, betrieblichen Anteil ausrechnen, den
  Privatanteil mit den tatsächlichen Kosten buchen, als CSV und PDF ausgeben.
---

# Fahrtenbuch

Unter **Fahrtenbuch** hältst du Fahrten je Fahrzeug fest, privat oder betrieblich, in jeder Rechtsform. Haben rechnet daraus die Kilometer je Art und den betrieblichen Anteil. Beim betrieblichen Fahrzeug kannst du damit den [Privatanteil](#privatanteil-buchen) buchen.

## Wofür du es brauchst

| Zweck | Zeitraum | Was genügt |
| --- | --- | --- |
| Als Einzelunternehmen oder GbR zeigen, dass ein Fahrzeug zu mehr als 50 % betrieblich genutzt wird, etwa für die [1-%-Regel](anlagen-firmenwagen.md#private-nutzung-von-firmenwagen) | zusammenhängend und repräsentativ, in der Regel drei Monate | betriebliche Fahrten mit Anlass und Strecke, Kilometerstand zu Beginn und am Ende |
| Private Nutzung mit den tatsächlichen Kosten statt nach der 1-%-Regel ansetzen | das ganze Jahr, ohne Lücke | jede Fahrt mit allen Angaben, zeitnah eingetragen |
| Fahrten mit dem Privatfahrzeug belegen, die du als [Pauschale](pauschalen-fahrten.md#fahrten-mit-dem-privatfahrzeug) buchst | die einzelnen Fahrten | Anlass, Dauer und Weg der Reise; das Fahrtenbuch ist ein möglicher Nachweis (R 9.4 Satz 5 LStR) |

Quellen: BMF-Schreiben vom 18.11.2009 (BStBl I S. 1326), [Rn. 4 bis 7 und 21 bis 32](https://esth.bundesfinanzministerium.de/esth/2024/C-Anhaenge/Anhang-16/III/inhalt.html), und [R 8.1 Abs. 9 Nr. 2 LStR](https://lsth.bundesfinanzministerium.de/lsth/2026/A-Einkommensteuergesetz/II-Einkommen-2-24b/4-Ueberschuss-d-Einnahmen-ueber-die-Werbungsk-8-9a/Paragraf-8/inhalt.html). Ob das Finanzamt ein Fahrtenbuch anerkennt, entscheidet es im Einzelfall.

## Fahrzeug anlegen

Ein Fahrzeug hat eine Bezeichnung, ein Kennzeichen und eine Zuordnung: **Privates Fahrzeug** oder **Betriebliches Fahrzeug**. Ein betriebliches kannst du mit seiner [Anlage](anlagen.md) oder dem [gemieteten oder geleasten Fahrzeug](anlagen-leasing.md#gemietete-und-geleaste-fahrzeuge) verknüpfen.

An deren Buchungen ändert das nichts, beim [Privatanteil](#privatanteil-buchen) zählt dann aber die AfA der Anlage mit.

- Bezeichnung und Kennzeichen änderst du jederzeit unter **Bearbeiten**.
- Die Zuordnung steht ab dem ersten Eintrag fest. Wechselt das Fahrzeug zwischen privat und betrieblich, legst du es neu an.
- Ein Fahrzeug, das du nicht mehr fährst, archivierst du unter **⋯**. Seine Einträge bleiben sichtbar und im Export. Löschen lässt es sich nicht.

## Fahrten eintragen

| Art | Angaben |
| --- | --- |
| Betriebliche Fahrt | Datum und Kilometerstand zu Beginn und am Ende, Ziel, Zweck; Geschäftspartner, wenn du jemanden besucht hast; Umweg, wenn du einen gefahren bist |
| Weg zur Betriebsstätte, auch Familienheimfahrt bei doppelter Haushaltsführung | Datum und Kilometerstand zu Beginn und am Ende; die Betriebsstätte, wenn du mehrere hast |
| Privatfahrt | Datum und Kilometerstand zu Beginn und am Ende |
| Nur Kilometerstand | Datum und Kilometerstand, ohne Fahrt |

- **Beginnen:** Trag zuerst den Kilometerstand ein, dann zählt jeder Kilometer ab diesem Tag. Danach ist der Stand zu Beginn mit dem letzten vorbelegt.
- **Zeitraum begrenzen:** Trag auch am letzten Tag den Kilometerstand ein, etwa am 31. Dezember. Eine Fahrt über das Ende hinaus zählt ganz in den Zeitraum, in dem sie beginnt; willst du sie aufteilen, trag sie als zwei Fahrten ein.
- **Mehrere Kunden auf einer Fahrt** stehen in einem Eintrag, in der Reihenfolge der Besuche (BFH vom 16.03.2006, [VI R 87/04](https://lexetius.com/2006,606)). Fährst du dazwischen privat, beginnt ein neuer Eintrag.
- **Geschäftspartner:** Haben schlägt deine [Kontakte](kontakte.md) vor, ein freier Text geht auch. Gespeichert wird nur der Text, ohne Verbindung zum Kontakt.

Überschneiden sich die Kilometerstände mit einem anderen Eintrag oder passen die Tage nicht zur Reihenfolge, lehnt Haben den Eintrag ab und nennt den anderen.

### Fahrten aus einer App oder Tabelle

Hältst du deine Fahrten in einer App oder Tabelle fest, übernimmst du sie mit **⋯ › CSV importieren** ([Fahrten importieren](csv-import-fahrten.md)).

> [!WARNING]
> Eine Tabelle, etwa in Excel oder Calc, die sich ändern lässt, ohne dass die Datei es zeigt, ist kein ordnungsgemäßes Fahrtenbuch, auch wenn du jede Fahrt sofort einträgst (BFH vom 16.11.2005, [VI R 64/04](https://lexetius.com/2005,3467); BMF-Schreiben vom 18.11.2009, Rn. 23 und 24). Für den Privatanteil nach den [tatsächlichen Kosten](#privatanteil-buchen) reicht sie deshalb nicht.
>
> Der Import macht daraus kein ordnungsgemäßes Fahrtenbuch: Haben hält Änderungen erst ab dem Import fest, nicht davor.

## Korrigieren

Mit dem Eintragen steht eine Fahrt fest: Ändern oder Löschen geht nicht, weil ein elektronisches Fahrtenbuch Änderungen ausschließen oder offenlegen muss (BFH vom 16.11.2005, [VI R 64/04](https://lexetius.com/2005,3467)).

Ein falscher Eintrag wird mit **Stornieren** aufgehoben und neu eingetragen. Der stornierte bleibt durchgestrichen stehen, auch im Export, und zählt nicht mit. Jede Zeile trägt ein [Siegel](buchhaltung-siegel.md).

Zu jedem Eintrag zeigt Haben den Tag der Erfassung. Liegt er mehr als sieben Tage nach der Fahrt, steht dort **Spät erfasst**.

Das ist nur ein Hinweis: Eine Frist in Tagen gibt es nicht, das BMF verlangt aber zeitnahe Einträge (Rn. 24 des Schreibens).

## Auswertung

Oben wählst du Monat, Quartal, Wirtschaftsjahr oder **Von–bis**. Haben zeigt die Kilometer je Art und den betrieblichen Anteil:

- Betriebliche Fahrten zählen als betrieblich, bei Einzelunternehmen und GbR auch die Wege zur Betriebsstätte (BMF-Schreiben vom 18.11.2009, Rn. 1).
- In einer GmbH oder UG zählen die Wege nicht als betrieblich: Beim Dienstwagen gehören sie zusammen mit den Privatfahrten zum Arbeitslohn ([§ 8 Abs. 2 Satz 4 EStG](https://www.gesetze-im-internet.de/estg/__8.html)).
- Kilometer zwischen zwei Einträgen, zu denen nichts eingetragen ist, stehen als **Ohne Aufzeichnung** in der Liste und zählen als nicht betrieblich. Mit **Als privat eintragen** machst du daraus eine Privatfahrt.

    Können die Kilometer in zwei Zeiträumen gefahren sein, zählt die Lücke in beiden ganz. Steht am letzten Tag ein Kilometerstand, zählt erst im nächsten, was danach fehlt, außer dort steht gleich am ersten Tag wieder einer.
- Bei Einzelunternehmen und GbR sagt ein Hinweis, wenn der Anteil nicht zur Zuordnung passt: ein privates Fahrzeug mit mehr als der Hälfte, ein betriebliches mit höchstens der Hälfte betrieblicher Kilometer.

## Privatanteil buchen

Führst du für ein betriebliches Fahrzeug ein Fahrtenbuch, kannst du statt der [1-%-Regel](anlagen-firmenwagen.md#private-nutzung-von-firmenwagen) den privaten Teil der tatsächlichen Kosten als Entnahme ansetzen ([§ 6 Abs. 1 Nr. 4 Satz 3 EStG](https://www.gesetze-im-internet.de/estg/__6.html)).

Das geht im Einzelunternehmen und in der GbR; in GmbH und UG ist die private Nutzung Arbeitslohn.

1. Klick auf der Karte **Privatanteil** auf **Privatanteil buchen** und wähl den Zeitraum. Er ist so lang wie deine Voranmeldung und lässt sich ab seinem letzten Tag buchen, wenn darin private Kilometer stehen.

    Gibst du keine Voranmeldungen ab, etwa als Kleinunternehmer, buchst du nur das Jahr. Ein anderes Jahr wählst du oben auf der Seite.
2. Trag die Kosten des Fahrzeugs in diesem Zeitraum ein, getrennt nach Kosten mit und ohne Vorsteuer. Haben sucht sie nicht selbst zusammen; die Summen findest du etwa unter **Konten**.

    Kosten nur für Privatfahrten, etwa Maut im Urlaub, lässt du weg und buchst sie ganz als Privatentnahme; außergewöhnliche Kosten, etwa nach einem Unfall, ordnest du ebenso vorab der privaten oder betrieblichen Nutzung zu.
3. Ist eine Anlage verknüpft, fragt Haben **Beim Kauf Vorsteuer gezogen**, außer bei Kleinunternehmern; mit einem Beleg zur Anlage ist die Antwort vorbelegt.
4. Leasingraten und den Ansatz bei Elektro- und bestimmten Hybridautos, angeschafft 2019 bis 2030, trägst du unter **Leasing, Elektro und Hybrid** ein. Ob die Hälfte oder ein Viertel gilt, prüft Haben nicht.
5. Schreib unter **Herkunft der Kosten** dazu, woher die Summen stammen. Die Notiz bleibt mit der Buchung gespeichert.
6. In der GbR wählst du den Gesellschafter, der das Fahrzeug privat nutzt. Die Entnahme zählt dann auf seinem [Kapitalkonto](gbr-kapitalkonten.md).
7. **Berechnen** zeigt dir die Beträge. Gebucht wird erst mit **Buchen**. Ändert sich bis dahin eine Fahrt, etwa in einem zweiten Tab, bucht Haben nichts, und du berechnest neu.

Haben rechnet mit den privaten Kilometern geteilt durch alle Kilometer des Zeitraums. Kilometer ohne Aufzeichnung zählen als privat. Fehlen Einträge am Anfang oder Ende des Zeitraums, weist Haben vor dem Buchen darauf hin.

| | Entnahme | Umsatzsteuer (19 %, Kennzahl 81) |
| --- | --- | --- |
| Laufende Kosten | alle | nur mit Vorsteuer |
| Leasingraten | alle, bei Elektro- und bestimmten Hybridautos zur Hälfte oder zu einem Viertel | nur mit Vorsteuer, ungekürzt |
| Kauf | AfA der verknüpften Anlage ohne Sonder-AfA, gekürzt wie die Leasingraten | Anschaffungskosten, verteilt auf fünf Jahre oder die kürzere Nutzungsdauer, wenn du beim Kauf Vorsteuer gezogen hast; [nachträgliche Kosten](anlagen-beleg.md#nachträgliche-anschaffungskosten) mit Vorsteuer je ab ihrem Tag über fünf Jahre |

Quellen: BMF-Schreiben vom 18.11.2009, Rn. 32, [§ 10 Abs. 4 Satz 1 Nr. 2 UStG](https://www.gesetze-im-internet.de/ustg_1980/__10.html) und Abschnitt 15.23 Abs. 5 [UStAE](https://www.bundesfinanzministerium.de/Web/DE/Themen/Steuern/Steuerarten/Umsatzsteuer/Umsatzsteuer_Anwendungserlass/umsatzsteuer_anwendungserlass.html).

Als Kleinunternehmer trägst du die Kosten brutto ein, Haben rechnet dann keine Umsatzsteuer; hast du das Fahrzeug vor dem Wechsel mit Vorsteuer gekauft, gilt dasselbe wie bei der [1-%-Regel](anlagen-firmenwagen.md#als-kleinunternehmer). Gebucht wird auf dieselben [Konten](anlagen-firmenwagen.md#eür-und-buchung) wie bei der 1-%-Regel.

### Jahr ausgleichen

Maßgeblich sind die Kilometer und Kosten des ganzen Jahres. Ab dem 31. Dezember wählst du als Zeitraum das Jahr und trägst die Kosten des ganzen Jahres ein; vorbelegt ist die Summe der gebuchten Zeiträume.

Haben bucht zum 31. Dezember nur den Unterschied, der auch negativ sein kann. In der GbR trifft er den Gesellschafter, den du dabei wählst.

> [!NOTE]
> Stimm den Jahresausgleich mit deiner Steuerberatung ab, bevor du die Jahreserklärungen abgibst.

### Eine Methode je Fahrzeug und Jahr

- Ist die Anlage oder das gemietete Fahrzeug verknüpft und gilt dort die 1-%-Regel, lehnt Haben den Privatanteil ab. Umgekehrt lässt sich die 1-%-Regel dort nicht einschalten, solange ein Privatanteil gebucht ist.
- Ohne Verknüpfung kann Haben das nicht prüfen, und die AfA fehlt in der Rechnung.
- Ein geleastes Fahrzeug, für das du das Fahrtenbuch nutzt, trägst du nicht unter [Gemietete und geleaste Fahrzeuge](anlagen-leasing.md#gemietete-und-geleaste-fahrzeuge) ein: Dort rechnet Haben immer nach der 1-%-Regel.

### Privatanteil korrigieren

**Stornieren** bucht den Betrag zum Tag der Buchung gegen, danach buchst du den Zeitraum neu. Ist das Jahr schon ausgeglichen, stornierst du zuerst das Jahr.

Ändern sich Fahrten in einem gebuchten Zeitraum, steht dort **Kilometer geändert**. Bei Monat und Quartal gleicht der Jahresausgleich das aus, das Jahr stornierst du und buchst es neu.

## Export

**CSV** und **PDF** enthalten den gewählten Zeitraum eines Fahrzeugs mit allen Angaben, dem Tag der Erfassung, Stornos und Lücken. Im [Jahresarchiv](exporte-inhalt.md) liegt unter `fahrtenbuch/` für jedes Fahrzeug mit Einträgen beides für das Kalenderjahr, dazu `privatanteil.csv` mit jeder Buchung des Privatanteils.

## Was noch fehlt

- Pauschalen für Fahrten mit dem Privatfahrzeug bucht das Fahrtenbuch nicht, die trägst du unter [Pauschalen](pauschalen.md) ein.
- Beim Privatanteil zählen Wege zur Betriebsstätte ganz als betrieblich. Den Teil ihrer Kosten, der über die Entfernungspauschale hinausgeht und deshalb nicht abziehbar ist ([§ 4 Abs. 5 Satz 1 Nr. 6 EStG](https://www.gesetze-im-internet.de/estg/__4.html)), rechnet Haben nicht.
- Den [Batterieabschlag](anlagen-firmenwagen.md#batterieabschlag) rechnet Haben beim Privatanteil nicht.
- Die 1-%-Regel gilt an einer Anlage für alle Jahre. Ist dort schon AfA oder ein Privatanteil gebucht, lässt sie sich weder ein- noch ausschalten. Ein Wechsel der Methode geht dann auch zum nächsten Jahr nicht.
- In der GbR trifft eine Buchung einen Gesellschafter. Nutzen mehrere dasselbe Fahrzeug privat, teilt Haben den Privatanteil nicht zwischen ihnen auf.
- Nach einem Tausch des Tachos legst du das Fahrzeug neu an: Einen niedrigeren Kilometerstand an einem späteren Tag lehnt Haben ab.
