---
title: "Buchhaltung für GmbH und UG: Bilanz, E-Bilanz, KSt"
description: >-
  Bücher einer kleinen GmbH oder UG führen: doppelte Buchführung, Bilanz und GuV, E-Bilanz,
  Körperschaft- und Gewerbesteuererklärung, Gewinnausschüttung.
---

# GmbH und UG

Haben führt die Bücher einer GmbH oder UG (haftungsbeschränkt) mit doppelter Buchführung und Bilanz: vom ersten Beleg bis zur E-Bilanz, Körperschaft- und Gewerbesteuererklärung und Gewinnausschüttung.

Gedacht ist das für eine kleine GmbH, etwa die eines Freiberuflers mit einem oder wenigen Gesellschaftern, ohne Beteiligungen an anderen Gesellschaften und ohne Organschaft. Bilanz und GuV sind ein Entwurf; lasst Abschluss und Erklärungen von der Steuerberatung ansehen, bevor ihr echt sendet.

## Einrichten

- **Rechtsform** GmbH oder UG in den Firmendaten wählen, bevor die erste Buchung entsteht; danach ist sie fest. Was sich gegenüber dem Einzelunternehmen ändert, steht unter [Rechtsform](einrichtung.md#rechtsform-einzelunternehmen-gmbh-oder-ug).
- **Kontenrahmen** SKR03 oder SKR04, wie bei der Steuerberatung. Bei GmbH und UG ist er ab der ersten Buchung fest, weil die Salden über die Jahre vorgetragen werden.
- **Neu gegründet:** [Stammkapital und Gründungstag](#stammkapital-und-eröffnungsbilanz) in den Fragen zur Einrichtung angeben.
- **Bestände übernehmen**, wenn die Buchhaltung nicht in Haben beginnt:
    - mit dem DATEV-Stapel des Vorjahres im Archiv die [Eröffnung aus der Schlussbilanz des Stapels](umzug.md#eröffnung-aus-dem-datev-stapel-gmbh-und-ug), die Haben vorschlägt und nach deiner Bestätigung bucht,
    - sonst die [Eröffnungsbuchung](gmbh-abschluss.md#saldenvortrag-und-eröffnung-gmbh-und-ug) von Hand mit Bank, Stammkapital, Gewinnvortrag und Gesellschafter-Verrechnungskonto,
    - offene Rechnungen und Belege über den Umzug aus [Lexware Office](lexoffice.md) oder [sevDesk](sevdesk.md), offen am [Stichtag](umzug.md#stichtag) 31.12. und gebucht zum 1.1.; Gesellschafter, Kapital, Darlehen und Steuern vom Einkommen [weist der Abgleich eigens aus](lexoffice.md#einordnung-bei-gmbh-und-ug),
    - Anlagen über das [Anlagenverzeichnis](anlagen.md).
- **Altes Jahr vergleichen:** Aus dem archivierten DATEV-Buchungsstapel der bisherigen Buchhaltung rechnet Haben Bilanz, GuV und Steuern eines Jahres zum Vergleich mit der Steuerberatung, ohne etwas zu buchen: [Abschluss aus dem DATEV-Stapel](umzug.md#abschluss-aus-dem-datev-stapel-gmbh-und-ug).
- **Handelsregister und Geschäftsführung** in den Firmendaten: Sitz, Registergericht, Registernummer und alle Geschäftsführer. Haben druckt sie als Pflichtangaben nach § 35a GmbHG in den Fuß von Rechnung, Angebot, Mahnung und Lieferschein, schreibt sie in die E-Rechnung und hängt sie an E-Mails an, siehe [Pflichtangaben einer GmbH oder UG](rechnungen.md#pflichtangaben-einer-gmbh-oder-ug).
- **Anteilseigner** mit Beteiligung in Euro, Anteil, Steuer-ID und Kirchensteuerabzugsmerkmal in den [Angaben zur Körperschaftsteuererklärung](jahreserklaerung.md#körperschaft--und-gewerbesteuererklärung-gmbh-und-ug) erfassen; Ausschüttungen und Erklärung nutzen sie.

### Stammkapital und Eröffnungsbilanz

Antwortest du in den [Fragen zur Einrichtung](einrichtung.md#fragen-zur-einrichtung) mit „Ich fange neu an“ und gibt es noch keine Buchung, fragt Haben nach Stammkapital und Gründungstag, bei der GmbH auch nach dem Teil, der sofort einzuzahlen ist. Das gilt für die Bargründung; Sacheinlagen einer GmbH buchst du [von Hand](buchhaltung.md#manuelle-und-freie-buchungen), bei der UG sind sie ausgeschlossen (§ 5a Abs. 2 GmbHG).

1. **Buchen:** Nach „Fertig“ zeigt eine Rückfrage die Buchung zum Gründungstag, erst „Buchen“ bucht sie. Wie bei jeder ersten Buchung stehen danach Rechtsform, Kontenrahmen und [Beginn des Wirtschaftsjahres](einrichtung.md#rechtsform-einzelunternehmen-gmbh-oder-ug) fest; bis zum Jahreswechsel lässt sich die Versteuerung nicht umstellen und Kleinunternehmer nicht einschalten. Ist davon etwas offen oder weicht das Wirtschaftsjahr ab, lass das Stammkapital zuerst leer und trag es beim [erneuten Durchgehen](einrichtung.md#fragen-zur-einrichtung) ein.
2. **Einzahlen:** Solange die Einlage offen ist, [schlägt die Bank die Einzahlung vor](bank.md#vorschläge-ohne-rechnung-und-geldtransit). Ohne andere Buchungen steht das Gesellschafter-Verrechnungskonto danach auf null; zahlt ein Gesellschafter nur einen Teil ein, bleibt der Rest offen. Ausgelegte Belege rechnet Haben nicht auf die Einlage an.
3. **Eröffnungsbilanz:** Im Jahr der Gründung steht unter **Buchhaltung › Jahresabschluss** die Eröffnungsbilanz zum Gründungstag als PDF (§ 242 Abs. 1 HGB), zum Unterschreiben. Sie braucht die Buchung am Gründungsdatum der [Firmendaten](einrichtung.md#firmendaten); auch eine von Hand erfasste zählt, wenn sie nur die Konten der Tabelle anspricht. Mit einer Sacheinlage am selben Tag gibt es kein PDF. Dem Finanzamt ist sie elektronisch zu übermitteln ([§ 5b Abs. 1 EStG](https://www.gesetze-im-internet.de/estg/__5b.html)); das kann Haben nicht, dafür brauchst du die Steuerberatung oder ein anderes Programm.

| Buchung zum Gründungstag | SKR03 | SKR04 |
| --- | --- | --- |
| sofort einzuzahlen | 0730 an 0800 | 3510 an 2900 |
| erst später einzuzahlen (nicht eingefordert) | 0820 an 0800 | 2910 an 2900 |

- **Mindestens einzuzahlen** sind bei der GmbH vor der Anmeldung ein Viertel jedes Geschäftsanteils, insgesamt aber mindestens 12.500 € ([§ 7 Abs. 2 GmbHG](https://www.gesetze-im-internet.de/gmbhg/__7.html)), bei der UG alles ([§ 5a Abs. 2 GmbHG](https://www.gesetze-im-internet.de/gmbhg/__5a.html)). Haben prüft das Viertel nur am ganzen Stammkapital.
- **Nicht eingeforderte Einlagen** setzt die Bilanz vom gezeichneten Kapital ab; was eingefordert, aber noch nicht eingezahlt ist, steht gesondert unter den Forderungen ([§ 272 Abs. 1 HGB](https://www.gesetze-im-internet.de/hgb/__272.html)). Fordern die Gesellschafter den Rest später ein, buchst du das [von Hand](buchhaltung.md#manuelle-und-freie-buchungen).
- **Am Jahresende noch offen:** Im Jahresabschluss und in der E-Bilanz steht die offene Einlage im Saldo des Verrechnungskontos, nicht gesondert. Klärt den Ausweis mit der Steuerberatung; DATEV hat dafür die Konten 0830 (SKR04: 1298).
- **Gründungstag:** Das Gesetz nennt für die Eröffnungsbilanz nur den Beginn des Handelsgewerbes. Frühestens passt der Tag der Beurkundung beim Notar, spätestens der Tag, an dem die Einlage eingeht ([IHK Kassel-Marburg](https://www.ihk.de/kassel-marburg/beratung-service/recht/fimenrecht-und-handelsregister-sammlung-downloads/gmbh-gruendungscheck-4069220)). Er wird das [Gründungsdatum der Firmendaten](einrichtung.md#firmendaten), nach dem sich auch Kleinunternehmergrenze und Voranmeldung richten. Beginnt die Tätigkeit erst später, etwa im nächsten Jahr, stimmt den Tag mit der Steuerberatung ab.

Falsch gebucht? Storniere die Buchung unter **Buchungen** und erfasse sie dort neu; die Einrichtung fragt danach nicht noch einmal.

## Im Jahr

- **Rechnungen, Belege, Bank und Kasse** wie im Einzelunternehmen. Statt Privatentnahme und -einlage gibt es das [Gesellschafter-Verrechnungskonto](einrichtung.md#rechtsform-einzelunternehmen-gmbh-oder-ug) (SKR03 0730, SKR04 3510): Legt der Gesellschafter etwas aus oder bekommt Geld von der GmbH, steht es dort.
- **Manuelle Buchungen** für alles, was nicht aus einem Beleg kommt, etwa Abschlussbuchungen: [Manuelle Buchungen](buchhaltung.md#manuelle-und-freie-buchungen).
- **Darlehen** einer Bank oder eines anderen Darlehensgebers unter **Geld › Darlehen** anlegen; Auszahlung, Tilgung, Zinsen und Gebühren ordnest du im Bankabgleich zu, siehe [Darlehen](bank-steuern-darlehen.md#darlehen). Darlehen von Gesellschaftern laufen über das Gesellschafter-Verrechnungskonto.
- **Lohn** des Geschäftsführers und weiterer Beschäftigter unter **Personal › Lohn**: Abrechnung, Buchung beim Festschreiben und Lohnsteuer-Anmeldung, siehe [Lohn](lohn.md).
- **Umsatzsteuer-Voranmeldung** wie gewohnt über [ELSTER](umsatzsteuer.md).
- **Gewinnausschüttung** unter **Steuern › Ausschüttungen**: Gewinnverwendungsbeschluss buchen, Kapitalertragsteuer, Soli und Kirchensteuer je Gesellschafter einbehalten, die Kapitalertragsteuer-Anmeldung senden und jedem Gesellschafter die Steuerbescheinigung nach § 45a EStG als PDF geben, siehe [Gewinnausschüttung](gmbh-abschluss.md#gewinnausschüttung-gmbh-und-ug).

## Zum Jahresende

1. **Jahresabschluss** unter **Buchhaltung › Jahresabschluss**: Bilanz und GuV in der Form der Kleinstkapitalgesellschaft (§ 267a HGB), mit Saldenvortrag ins nächste Jahr; nach den Abschlussbuchungen die Restlaufzeiten der Forderungen und Verbindlichkeiten bestätigen (sonst fehlen sie unter der Bilanz und in der E-Bilanz, und die Bilanz zur Hinterlegung lässt sich nicht herunterladen), siehe [Jahresabschluss](gmbh-abschluss.md#jahresabschluss-gmbh-und-ug) und [Vermerke unter der Bilanz](gmbh-abschluss.md#vermerke-unter-der-bilanz).
2. **Körperschaft- und Gewerbesteuer** rechnen und die Rückstellungen buchen: [Körperschaft- und Gewerbesteuer](gmbh-abschluss.md#körperschaft--und-gewerbesteuer-gmbh-und-ug).
3. **Jahr abschließen**, sobald die [Voraussetzungen für den Abschluss](gmbh-abschluss.md#jahresabschluss-gmbh-und-ug) erfüllt sind; danach lässt sich in das Jahr nichts mehr buchen.
4. **E-Bilanz** an das Finanzamt (§ 5b EStG), von ERiC geprüft, mit Kontennachweis je Konto: [E-Bilanz](gmbh-abschluss.md#e-bilanz-gmbh-und-ug).
5. **Hinterlegung** beim Unternehmensregister, spätestens ein Jahr nach dem Stichtag: Bilanz als PDF mit den Vermerken zu Restlaufzeiten und gegenüber Gesellschaftern und den Angaben unter der Bilanz, nach der Feststellung durch die Gesellschafter, siehe [Hinterlegung](gmbh-abschluss.md#hinterlegung-beim-unternehmensregister-gmbh-und-ug). Sitz, Registergericht und Registernummer stehen in den [Firmendaten](einrichtung.md#firmendaten).
6. **Erklärungen** an das Finanzamt: Umsatzsteuer, Körperschaftsteuer mit der Feststellung des Einlagekontos (Anlage KSt 1 F) und Gewerbesteuer, siehe [Jahreserklärungen](jahreserklaerung.md#körperschaft--und-gewerbesteuererklärung-gmbh-und-ug).

Die Termine für Voranmeldung, Kapitalertragsteuer-Anmeldung und Erklärungen stehen unter [Fristen](fristen.md).

## Was Haben nicht macht

- Offenlegung des Jahresabschlusses (nötig, sobald die Gesellschaft keine Kleinstkapitalgesellschaft mehr ist) und das Hochladen auf die Publikations-Plattform; die Bilanz zur Hinterlegung erstellt Haben, hochladen tust du sie selbst.
- Die Abfrage der Kirchensteuerabzugsmerkmale beim Bundeszentralamt für Steuern und Steuerbescheinigungen für Gesellschafter, die selbst Gesellschaften sind.
- Organschaft, Beteiligungen an anderen Gesellschaften, verdeckte Gewinnausschüttungen, Spenden, Einlagen in das Einlagekonto, ausländische Einkünfte; die Liste je Erklärung steht bei den [Jahreserklärungen](jahreserklaerung.md#körperschaft--und-gewerbesteuererklärung-gmbh-und-ug).
- Eine Überleitung von der Handels- zur Steuerbilanz; rein steuerliche Abschreibungen wie die Staffel für Elektrofahrzeuge (§ 7 Abs. 2a EStG) gibt es deshalb nicht, siehe [Elektrofahrzeuge](anlagen.md#elektrofahrzeuge). Ausgenommen sind Investitionsabzugsbetrag und Sonder-AfA nach § 7g EStG: Die E-Bilanz übernimmt sie aus dem steuerlichen Abschreibungsplan, siehe [Sonder-AfA](anlagen.md#sonder-afa-nach--7g-estg).

Was davon geplant ist, steht im [Project „Roadmap Haben“](https://github.com/orgs/Speicherstadt/projects/3).
