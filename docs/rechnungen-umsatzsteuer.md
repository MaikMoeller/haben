---
title: "Umsatzsteuer auf der Rechnung wählen"
description: >-
  Welche Umsatzsteuer du auf einer Rechnung wählst: Inland, EU und Ausland, Hinweis auf dem Beleg und Vorgabe je Kunde in Haben.
---

# Umsatzsteuer wählen

Wie du eine Rechnung schreibst, steht unter [Rechnungen und E-Rechnung](rechnungen.md). Hier steht, welche Umsatzsteuer du wählst und was dann auf der Rechnung steht.

## Umsatzsteuer auf der Rechnung

Das Feld **Umsatzsteuer** im Editor legt fest, wie die Rechnung umsatzsteuerlich behandelt wird.

Daraus folgen Erlöskonto, Kennzahl der [Voranmeldung](umsatzsteuer-kennzahlen.md), Angaben in der E-Rechnung und der Pflichthinweis. Die Liste ordnet die Behandlungen nach Inland, EU und außerhalb der EU; der Ort steht in der Gruppe, nicht im Namen. Unter der Auswahl steht die Vorschrift.

Das geschlossene Feld, die Angaben der Rechnung und die Übernahme fremder Rechnungen zeigen die kurze Form mit dem Ort vorn, etwa „EU: Dienstleistung ohne Reverse Charge“.

Hinter jeder Behandlung steht in Klammern ihr Erlöskonto im Kontenrahmen der Firma, bei Reverse Charge etwa „(8336)“ in SKR03 und „(4336)“ in SKR04. „Regulär“ nennt keins, dort hängt das Konto am Steuersatz: Es steht in der Liste **USt** an der Position. Genannt ist das Standardkonto; wählst du an der Position ein [eigenes Erlöskonto](buchhaltung-eigene-konten.md#eigene-erlöskonten), bucht Haben dorthin. Bei einer [Anzahlung](rechnungen-abschlaege.md) fehlt die Nummer, weil Haben sie bei Bilanzierung bis zur Leistung nicht als Erlös bucht.

Was nicht zu deinem Stand als Kleinunternehmer passt (bei einer Rechnung im Jahr der Leistung), steht ausgegraut am Ende seiner Gruppe, mit einem Satz, was stattdessen gilt.

## Welche Behandlung?

**Inland:**

- [Regulär (19 %, 7 % oder 0 %)](rechnungen-steuerbehandlungen.md#regulaer)
- [Bauleistung (§ 13b)](rechnungen-steuerbehandlungen.md#bauleistung)
- [Steuerfreie Leistung](rechnungen-steuerbehandlungen.md#steuerfreie-leistung)
- [Steuerfrei mit Vorsteuerabzug](rechnungen-steuerbehandlungen.md#steuerfrei-mit-vorsteuerabzug)
- [Kleinunternehmer](rechnungen-steuerbehandlungen.md#kleinunternehmer)
- [Schadensersatz oder Mahnkosten](rechnungen-steuerbehandlungen.md#schadensersatz)

**EU:**

- [Dienstleistung mit Reverse Charge](rechnungen-steuerbehandlungen.md#reverse-charge)
- [Dienstleistung ohne Reverse Charge](rechnungen-steuerbehandlungen.md#ohne-reverse-charge)
- [Ware: innergemeinschaftliche Lieferung](rechnungen-steuerbehandlungen.md#innergemeinschaftliche-lieferung)

**Nicht-EU-Ausland:**

- [Dienstleistung ohne deutsche Umsatzsteuer](rechnungen-steuerbehandlungen.md#dienstleistung-drittland)
- [Ware: Ausfuhrlieferung](rechnungen-steuerbehandlungen.md#ausfuhr)

Bei 0 % auf „Regulär“ [fragt Haben vor dem Festschreiben nach](rechnungen-festschreiben.md#positionen-zu-0-).

Steuerfreie Umsätze gehören auf eine eigene Rechnung mit Befreiung. Durchlaufende Posten ([§ 10 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__10.html)) bildet Haben noch nicht ab.

## Rechnungen ohne Steuerausweis

- Alle Positionen stehen auf 0 %. In PDF und Vorschau steht in der Spalte für den Steuersatz „–“.
- Wechselst du in der offenen Rechnung oder im Angebot von Hand zurück auf **Regulär**, gilt für jede Position wieder ihr früherer Steuersatz, auch bewusst gewählte 0 %. Hast du inzwischen einen Artikel ausgewählt, gilt dessen Satz. Fehlt der frühere Satz, etwa nach erneutem Öffnen eines Entwurfs ohne Steuerausweis, setzt Haben 19 % ein. Eine Kaution bleibt ohne Umsatzsteuer.
- Der Hinweis steht fett über dem Satz zur Zahlung. Im Feld **Hinweis zur Umsatzsteuer** (bei den steuerfreien Behandlungen **Hinweis zur Steuerbefreiung**) ersetzt du ihn durch einen eigenen Text, außer eine gewählte Befreiungsvorschrift setzt ihn.
- Bei „Steuerfreie Leistung“ ordnest du **Heilbehandlung** (§ 4 Nr. 14 Buchst. a UStG) oder **Unterricht und Bildung** (§ 4 Nr. 21 UStG) zu, ohne Kleinunternehmerregelung auch eine andere Vorschrift als freien Hinweis.

    Ob die Leistung die Voraussetzungen erfüllt, prüfst du. Einen Hilfsumsatz kennzeichnest du unter **Angaben zum Gesamtumsatz** ([Gesamtumsatz](auswertungen-gesamtumsatz.md#gesamtumsatz-nach--19-ustg)).
- Bei „Steuerfrei mit Vorsteuerabzug“ wählst du unter **Befreiungsvorschrift** die **Luftfahrt** oder **Seeschifffahrt** (§ 4 Nr. 2 i. V. m. § 8 Abs. 2 bzw. 1 UStG); Haben setzt den Hinweis.

    Für § 4 Nr. 3 bis 7 wählst du **Andere Vorschrift** und trägst den Hinweis selbst ein.

    Die Behandlung gilt für die ganze Rechnung: Steuerfreie und steuerpflichtige Leistungen an denselben Kunden gehen auf zwei Rechnungen.

## Lieferung oder Leistung?

Dienstleistungen und Nutzungsrechte mit Leistungsort im Drittland sind in Deutschland nicht steuerbar (Kz 45).

Ware, die ins Drittland gelangt, ist eine steuerfreie **Ausfuhrlieferung** (Kz 43); die Vorsteuer aus dem Einkauf bleibt abziehbar.

Ware an ein Unternehmen im EU-Ausland ist keine Reverse-Charge-Leistung, sondern eine **innergemeinschaftliche Lieferung** (Kz 41).

## Umsatzsteuer vom Kunden

Schreibst du einem Kunden immer mit derselben Behandlung, etwa Bauleistungen nach § 13b an einen Bauträger, trägst du sie am [Kontakt](kontakte-felder.md#umsatzsteuer) unter **Weitere Angaben › Umsatzsteuer** ein.

Wählst du den Kunden in einer neuen Rechnung, einem Angebot oder einer wiederkehrenden Rechnung, übernimmt der Beleg die Behandlung, bei „Steuerfreie Leistung“ auch die Befreiungsvorschrift samt Hinweis.

Lässt die Behandlung keinen anderen Satz zu, setzt Haben alle Positionen auf 0 %.

Dasselbe gilt für **Rechnung schreiben** auf der Seite des Kontakts, für das [Abrechnen von Zeiteinträgen](leistungen-abrechnen.md) und für Entwürfe über die [REST-API](api-rechnungen.md#umsatzsteuer-und-gesamtumsatz), die keine eigene Behandlung nennen.

- Es ist nur eine Vorgabe. Ob die Voraussetzungen beim Kunden noch gelten, etwa seine Bescheinigung USt 1 TG, prüfst du am Beleg; beim Festschreiben gelten dieselben Prüfungen wie sonst.
- Hast du im Beleg die Umsatzsteuer, die Befreiungsvorschrift oder den Hinweis selbst gewählt, bleibt die Umsatzsteuer, wenn du danach den Kunden wechselst. Ein gespeicherter Entwurf, eine gespeicherte Vorlage und eine Schlussrechnung behalten ihre Behandlung.

    Wechselst du sonst zu einem Kunden ohne Vorgabe, gilt wieder die aus den Einstellungen; Positionen, die eine Behandlung auf 0 % gesetzt hatte, stehen dann wieder auf 19 %, mit Kleinunternehmerregelung bleiben sie bei 0 %.
- Passt die Vorgabe nicht zu deiner Einstellung zur Kleinunternehmerregelung, etwa die Bauleistung nach § 13b nach dem Wechsel zum Kleinunternehmer, gilt die aus den Einstellungen.

    Am Kontakt steht vor der Vorgabe dann „(gilt nicht)“, und in einer neuen Rechnung, einem Angebot oder einer wiederkehrenden Rechnung nennt ein Hinweis unter **Kunde** den Grund, solange du die Umsatzsteuer nicht selbst gewählt und den Beleg nicht gespeichert hast.

    Am Kontakt bleibt die Vorgabe erhalten: Wechselst du zurück, gilt sie wieder.

## Weitere Themen

<div class="grid cards" markdown>

- :material-file-document-edit-outline:{ .lg .middle } **[Kleinunternehmer](rechnungen-kleinunternehmer.md)**

    § 19 und der Wechsel

- :material-domain:{ .lg .middle } **[Privatkunden in der EU](rechnungen-eu-privatkunden.md)**

    Die Schwelle von 10.000 €

- :material-receipt-text-outline:{ .lg .middle } **[§ 35a und Grundstück](rechnungen-steuerhinweise.md)**

    Hinweise für Privatkunden, Anlagenverkauf

- :material-book-edit-outline:{ .lg .middle } **[Buchungen](rechnungen-buchungen.md)**

    Konten und Steuerschlüssel

</div>
