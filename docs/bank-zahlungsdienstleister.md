---
title: "PayPal, Stripe und andere Zahlungsdienstleister"
description: >-
  Zahlungsdienstleister als eigenes Konto anlegen: Export oder Abruf je Anbieter, dazu Gebühren, Auszahlungen und Saldo in Haben abgleichen.
---

# Zahlungsdienstleister

PayPal, Stripe, Shopify Payments, eBay, Etsy, Amazon, SumUp, Google Play oder der App Store führen ein eigenes Guthaben. Kunden zahlen dorthin, der Dienstleister behält Gebühren ein, zieht Erstattungen und Rückbuchungen ab und zahlt den Rest gesammelt auf dein Bankkonto aus.

Eine Auszahlung auf der Bank entspricht dann vielen Rechnungen abzüglich vieler Gebühren. Dafür legst du den Dienstleister als eigenes Konto an; für den Abruf von PayPal, Stripe, eBay und Etsy legt Haben es selbst an ([Verbindungen über die API](bank-verbindungen-api.md)).

## Dein Anbieter

| Anbieter | So kommen die Umsätze |
| --- | --- |
| [PayPal](bank-paypal.md) | CSV der Aktivitäten oder [über die API](bank-paypal.md#paypal-umsätze-über-die-api) |
| [Stripe](bank-stripe.md) | Saldenverlauf mit [zwei zusätzlichen Spalten](bank-stripe.md#export-von-stripe) oder [über die API](bank-stripe.md#stripe-umsätze-über-die-api) |
| [Shopify Payments](bank-shopify.md) | Export der Transaktionen |
| [eBay](bank-ebay.md) | Transaktionsbericht im Verkäufer-Cockpit Pro oder [über die API](bank-ebay.md#ebay-umsätze-über-die-api) |
| [Etsy](bank-etsy.md) | Monatliche Abrechnungen oder [Zahlungsverlauf über die API](bank-etsy.md#etsy-zahlungsverlauf-über-die-api) |
| [Amazon](bank-amazon.md) | Settlement Report im Format V2 im Seller Central oder [über die SP-API](bank-amazon.md#amazon-abrechnungen-über-die-sp-api) |
| [Google Play, App Store](bank-app-stores.md) | [Finanzberichte](bank-app-stores.md), kein Dateiimport |
| SumUp, **Anderer Zahlungsdienstleister** | [von Hand](bank-von-hand.md); die Einrichtung legt nur das Konto an |

## Konto anlegen und importieren

> [!WARNING]
> Importierte und abgerufene Umsätze lassen sich nicht löschen. Bevor du für denselben Zeitraum Exportdatei und Abruf nutzt, lies die Seite deines Anbieters: [Amazon](bank-amazon.md#datei-und-abruf-zusammen) erkennt vorhandene Umsätze, [Stripe](bank-stripe.md#stripe-umsätze-über-die-api) nur mit dem aktuellen Export; sonst nimm nur einen Weg.

1. Unter **Einstellungen › Bank** **Konten hinzufügen › Zahlungsdienstleister hinzufügen** wählen, dann den Anbieter in der Combobox suchen und übernehmen.

    Die Wahl führt direkt zur Einrichtung. Unter jedem Anbieter steht, wie seine Umsätze kommen. Bei manchen fragt [der erste Schritt nach dem Weg](#export-oder-abruf-wählen).

2. Im Schritt **Konto** wählst du, falls angeboten, ein bestehendes Konto des Anbieters. Einem neuen Konto gibst du einen Namen und bei **Amazon** auch den Marktplatz. Nutzt du das neue Konto auch privat, wähle als Zweck [**Privatkonto**](bank-dienstleister-privat.md). Für Google Play, den App Store und den Abruf über die SP-API von Amazon brauchst du ein betriebliches Konto.
3. **Datei:** Der Schritt sagt, wo der Export beim Anbieter liegt. Haben legt das Konto an und importiert die gewählten Dateien; **Nur Konto anlegen, Datei später** legt es ohne Datei an.
4. Neue Exporte importierst du unter **Bank** beim gewählten Konto über **Datei importieren**; bei Google Play, App Store und SumUp fehlt der Punkt.

    Ohne Export und ohne Abruf trägst du die Umsätze über **⋯ › Umsatz eintragen …** [von Hand](bank-von-hand.md) ein.

### Export oder Abruf wählen

- **PayPal, Stripe, eBay:** über die API ([Verbindungen über die API](bank-verbindungen-api.md)) oder **Mit Exportdatei**.
- **Etsy:** über die [Verbindung unter **Einstellungen › Bank**](bank-etsy.md#etsy-zahlungsverlauf-über-die-api) oder mit Datei.
- **Amazon:** mit Exportdatei oder [über die SP-API](bank-amazon.md#amazon-abrechnungen-über-die-sp-api).

### Welches Konto ein Export annimmt

Ein Export geht nur in das Konto desselben Anbieters, nicht in ein Bankkonto und nicht in ein Konto, das Haben über die API abruft; Amazon nimmt beides an. Ein Konto „Anderer Zahlungsdienstleister“ nimmt jeden Export an, außer einer Amazon-Abrechnung.

### Verrechnungskonto

Ein betriebliches Konto beim Zahlungsdienstleister hat keine IBAN und bekommt ein eigenes Verrechnungskonto (SKR03 1361 bis 1369, SKR04 1461 bis 1469). Ein Privatkonto braucht kein eigenes Sachkonto.

Im Feld **Sachkonto** wählst du stattdessen ein Bank-Sachkonto (SKR03 1201 bis 1288, SKR04 1801 bis 1888), wenn deine Steuerberatung das Guthaben wie ein Bankkonto führt; ob das passt, klärst du mit ihr. Wie bei Bankkonten lässt es sich unter **Name und Zweck** bis zur ersten Buchung ändern ([Sachkonto](bank-konto-einstellungen.md#sachkonto)).

## Was der Import übernimmt

Jede Zeile des Exports wird zu bis zu zwei Umsätzen: dem Bruttobetrag (Kundenzahlung, Erstattung, Auszahlung) und der einbehaltenen Gebühr. Nur abgeschlossene Zeilen in Euro werden übernommen; die übrigen meldet Haben.

Ausnahme: [Amazon in fremder Währung](bank-amazon.md#amazoncouk-pl-und-se) rechnet Haben um.

## Danach

<div class="grid cards" markdown>

- :material-file-document-edit-outline: **[Zahlungen und Gebühren](bank-gebuehren.md)**

    Zuordnen, automatisch buchen, Sammelrechnung.

- :material-bank-outline: **[Auszahlungen und Saldo](bank-auszahlungen.md)**

    Geldtransit und Anfangsbestand.

- :material-api: **[Verbindungen über die API](bank-verbindungen-api.md)**

    PayPal, Stripe und eBay abrufen.

- :material-account-cash-outline: **[Privat genutztes Konto](bank-dienstleister-privat.md)**

    PayPal privat und für den Betrieb.

</div>
