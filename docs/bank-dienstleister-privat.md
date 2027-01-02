---
title: "PayPal privat und geschäftlich nutzen"
description: >-
  Ein privat genutztes PayPal-Konto in Haben: Zweck Privatkonto wählen, betriebliche Zahlungen und Gebühren buchen, Privates als privat kennzeichnen.
---

# Privat genutztes Konto

Zahlst du über dasselbe PayPal-Konto privat und für den Betrieb, wähle beim [Anlegen](bank-zahlungsdienstleister.md#konto-anlegen-und-importieren) **Mit Exportdatei** und im Schritt **Konto** den Zweck **Privatkonto**. Ob das Guthaben zum Betrieb gehört, klärst du im Zweifel mit deiner Steuerberatung.

Im nächsten Schritt importierst du die CSV-Datei oder wählst **Nur Konto anlegen, Datei später**. Willst du die Umsätze stattdessen [über die API abrufen](bank-verbindungen-api.md#welches-konto-eine-verbindung-füllt), legst du das Konto ohne Datei an und wählst es beim Verbinden unter **Konto in Haben** aus.

Bei einem bestehenden Konto änderst du den Zweck unter **⋯ › Name und Zweck …**, solange kein Umsatz je zugeordnet war und das Konto keinen Anfangsbestand hat. Auch eine wieder aufgehobene Zuordnung legt den Zweck fest.

## Was dann gilt

- **Kein Verrechnungskonto, kein Saldo:** Das Konto fehlt in der [Liquiditätsvorschau](liquiditaet.md).
- **Nichts automatisch:** Zahlungen und Gebühren bucht Haben dort nicht von selbst.
- **Abruf über die API** gibt es dort bei PayPal, Stripe und eBay. Die übrigen füllst du mit Exportdateien oder [von Hand](bank-von-hand.md); Google Play und App Store bleiben betrieblich.

Import und Abruf bringen auch die privaten Umsätze in Haben; löschen lassen sie sich nicht mehr.

## Umsätze im PayPal-Konto

| Umsatz im PayPal-Konto | Was du tust |
| --- | --- |
| Zahlung eines Kunden, Einkauf für den Betrieb | wie sonst der Rechnung oder dem Beleg zuordnen; statt des Verrechnungskontos steht [Entnahme oder Einlage](bank-privatkonto.md#privates-konto-geschäftsvorfälle-gegen-entnahme-und-einlage) |
| [Gebühr zu einer betrieblichen Zahlung](#gebühren) | als **Kontoführung und Bankgebühren** buchen oder einzeln dem Beleg des Anbieters zuordnen |
| privater Einkauf samt Gebühr | [**Privat, kein Betriebsvorgang**](bank-privatkonto.md#privates-konto-umsätze-ohne-buchungsart) |
| Bankgutschrift oder Abbuchung zwischen PayPal und deinem Bankkonto | **Privat, kein Betriebsvorgang** |

### Gebühren

Eine Gebühr zu einer betrieblichen Zahlung ist Betriebsausgabe ([§ 4 Abs. 4 EStG](https://www.gesetze-im-internet.de/estg/__4.html)). Haben schlägt sie nicht vor, weil es private und betriebliche Gebühren nicht unterscheiden kann.

## Auf dem Geschäftskonto

Die Lastschrift von PayPal oder die Auszahlung dorthin ist hier kein Geldtransit, sondern **Privat** (Entnahme bzw. Einlage). Haben schlägt das am gewählten Umsatz vor, wenn er PayPal nennt und der Gegenbetrag höchstens fünf Tage entfernt im privaten PayPal-Konto steht.

> [!WARNING]
> Ordne den Beleg eines Einkaufs nicht zusätzlich der Lastschrift zu, auch wenn Haben ihn dort vorschlägt.

**Beispiel:** Du zahlst das Hosting für 23,80 € mit PayPal, PayPal zieht den Betrag vom Geschäftskonto ein.

1. Den Beleg ordnest du der Zahlung im PayPal-Konto zu (Aufwand gegen Privateinlage 23,80 €).
2. Die Lastschrift auf dem Geschäftskonto buchst du als **Privat** (Privatentnahme 23,80 €).

Der Aufwand zählt einmal, Einlage und Entnahme gleichen sich aus.

## Schon als Zahlungsdienstleister gebucht

Der Zweck ist dann fest. So stellst du um:

1. Alle [Zuordnungen](bank-aufheben.md), Verrechnungen und Ausbuchungen des Kontos aufheben und eine Verbindung zum Anbieter entfernen.
2. Das Konto unter **Verbindungen** mit **⋯ › Konto ausschließen …** [ausschließen](bank-konto-entfernen.md#fremdes-konto-ausschließen).
3. Beim selben Anbieter ein neues Konto mit dem Zweck **Privatkonto** anlegen.
4. Dieselben Exportdateien dort importieren und die Umsätze neu zuordnen.

Hat das alte Konto schon Umsätze über die API bekommen, bleibt der Abruf an dieses Konto gebunden; das neue füllst du mit Exportdateien.
