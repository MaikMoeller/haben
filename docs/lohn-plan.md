---
title: "Lohn: Plan, Grundsätze und offene Punkte"
description: >-
  Wie Haben den Lohn angeht: nur sichere Fälle, Sozialversicherung als Ausfüllliste, was umgesetzt ist,
  was offen ist, Pflichten einer Lohnsoftware und Quellen.
---

# Lohn in Haben – Plan und offene Punkte

Was Haben beim Lohn kann und wie du es bedienst, steht unter [Lohn](lohn.md). Diese Seite hält fest, warum Haben den Lohn so angeht, was offen ist und auf welche Quellen es sich stützt.

## Warum so

- **Rechnen geht ohne Zertifizierung:** Lohnsteuer, Soli und Kirchensteuer nach dem Programmablaufplan (PAP) des BMF, SV-Beiträge nach Rechengrößen und Beitragssätzen, Buchungen ins Journal.
- **Finanzamt über ERiC:** Lohnsteuer-Anmeldung wie UStVA und KapEStA mit der vorhandenen Hersteller-ID. Die Lohnsteuerbescheinigung geht ab dem Jahr 2026 als LSTMitteilung über ElsterKMV, deren Schnittstelle nicht im ERiC-Paket liegt ([offen](#offen)).
- **Sozialversicherung nicht direkt:** Meldungen und Beitragsnachweise sind nur aus systemgeprüften Programmen oder Ausfüllhilfen zulässig (§ 95b Abs. 1 SGB IV); die Systemprüfung durch die ITSG mit Pilotphase, laufender Kontrolle und befristetem Zertifikat ist für ein Open-Source-Projekt nicht realistisch ([Nicht machbar](roadmap.md#nicht-machbar-ohne-zertifizierung-oder-lizenz)).
- **SV-Meldeportal statt Datei:** Das Portal der ITSG (Ausfüllhilfe nach § 95a SGB IV) rechnet nicht, nimmt keine Datei an und verbietet automatisches Befüllen: „Das SV-Meldeportal darf ausschließlich und ohne jede Ausnahme nur händisch mit Daten gefüllt werden“ (Fragen und Antworten 9.7). Es kostet 36 € netto für 36 Monate mit einer Betriebsnummer (99 € mit mehreren) und braucht ein ELSTER-Organisationszertifikat, ausnahmsweise die BundID (Stand November 2026). Haben liefert deshalb eine Ausfüllliste.

<a id="vorgehen-vorschlag"></a>

## Vorgehen

- **Nur sichere Fälle rechnen.** Was Haben nicht sicher kann, meldet es als „nicht unterstützt“ und rechnet es nicht still falsch; der Lohn wird dann außerhalb von Haben abgerechnet. Eine manuelle Buchung auf die Lohnkonten lehnt Haben ab ([Lohn](lohn.md#buchung)).
- **Stufen nach Risiko:** A) Gesellschafter-Geschäftsführer ohne SV-Pflicht (nur Lohnsteuer), B) Minijob, C) Angestellte mit Sozialversicherung nur als Entwurf, bis ein echter Fall gegen ein Lohnprogramm oder die Steuerberatung gegengerechnet ist.
- **Sozialversicherung dauerhaft als Ausfüllliste**, keine eigene ITSG-Zertifizierung.
- **Jahreswerte von Tests erzwungen:** Ohne Werte für ein Jahr sperrt Haben die Abrechnung, statt mit Vorjahreswerten zu rechnen ([Jahreswerte](entwicklung.md#jahreswerte)).
- **ELStAM** von Hand aus dem ELSTER-Portal eintragen.

## Umsetzung

Die Kommentare im Code verweisen auf diese Schritte:

| Schritt | Was | Wo |
| --- | --- | --- |
| PR 1 | Lohnsteuer nach PAP mit Kirchensteuer | `packages/core/src/lohnsteuer/` |
| PR 2 | SV-Beiträge je Monat | `packages/core/src/sozialversicherung/` |
| PR 3 | Mitarbeiter und Lohnabrechnung | Modul `lohn`, [Lohn](lohn.md) |
| PR 4 | Buchung der Abrechnung, EÜR nach Zahlung | `packages/core/src/lohn-buchung.ts`, [Buchung](lohn.md#buchung) |
| PR 5 | Lohnsteuer-Anmeldung über ERiC | `packages/elster/src/lsta.ts`, [Lohnsteuer-Anmeldung](lohn.md#lohnsteuer-anmeldung) |
| PR 6 | Ausfüllliste für SV-Meldeportal und Minijob-Zentrale | Modul `sv-meldungen`, [SV-Meldeportal](lohn.md#sv-meldeportal) |
| PR 7 | Lohnsteuerbescheinigung (bis 2025 über ERiC, ab 2026 im ELSTER-Portal mit Vermerk); ELStAM offen | `packages/elster/src/lstb.ts`, [Lohnsteuerbescheinigung](lohn.md#lohnsteuerbescheinigung) |

## Offen

- **Angestellte voll abrechnen oder nicht:** Haftung des Arbeitgebers (§ 42d EStG, § 28e SGB IV), Stundenlohn, Teilmonate, sonstige Bezüge, ELStAM-Abruf (braucht die Hersteller-ID eine Freischaltung für ElsterLohn2?) und Lohnsteuerbescheinigung ab 2026 über die LSTMitteilung, sobald ihr Schema vorliegt: [#1205](https://github.com/Speicherstadt/haben/issues/1205).
- **Dienstwagen als Sachbezug** für den Gesellschafter-Geschäftsführer: [#2293](https://github.com/Speicherstadt/haben/issues/2293).
- **Extern abgerechnete Monate buchen:** [#2159](https://github.com/Speicherstadt/haben/issues/2159).
- **Jahreswerte 2027:** Lohnsteuer-PAP [#2327](https://github.com/Speicherstadt/haben/issues/2327), Sozialversicherung samt Pauschalbeitrag zur KV für Minijobs [#2328](https://github.com/Speicherstadt/haben/issues/2328).

## Gesellschafter-Geschäftsführer

- **SV-frei**, wenn er mindestens 50 % des Kapitals hält oder eine echte, umfassende Sperrminorität hat (BSG, B 12 R 5/16 R; B 12 R 1/19 R; B 12 R 19/19 R). Eine Sperrminorität nur im Anstellungsvertrag reicht nicht.
- **Statusfeststellung:** Die Anmeldung eines GmbH-Gesellschafter-Geschäftsführers mit Statuskennzeichen 2 löst eine Prüfung durch die Clearingstelle der DRV Bund aus: Ergibt sich aus der Meldung, dass der Beschäftigte geschäftsführender Gesellschafter einer GmbH ist, stellt die Einzugsstelle den Antrag auf Statusfeststellung (§ 7a Abs. 1 Satz 2 SGB IV); das Statuskennzeichen 2 als Merkmal dafür in der Meldung ist zu prüfen. Stellt sie Versicherungsfreiheit fest, fallen keine Beiträge und keine Beitragsnachweise an; welche DEÜV-Meldungen danach noch nötig sind, ist zu prüfen.
- **Trotzdem:** Lohnsteuer-Anmeldung, LStB, ELStAM, Lohnkonto. Im PAP ohne RV-Pflicht (KRV), meist privat versichert (PKV, AG-Zuschuss nur, wenn vereinbart; steuerpflichtig, wenn kein § 3 Nr. 62 EStG greift). Unfallversicherung nach Satzung der Berufsgenossenschaft. Keine Insolvenzgeldumlage.

## Pflichten einer Lohnsoftware

- Lohnkonto je Arbeitnehmer und Kalenderjahr (§ 41 Abs. 1 EStG, Einzelangaben in § 4 LStDV), aufbewahren bis zum Ablauf des sechsten Kalenderjahres, das auf die zuletzt eingetragene Lohnzahlung folgt (§ 41 Abs. 1 Satz 9 EStG).
- Entgeltunterlagen elektronisch (§ 28f SGB IV, § 8 BVV), aufbewahren bis Ende des Jahres nach der letzten Betriebsprüfung.
- Entgeltabrechnung in Textform (§ 108 GewO).
- GoBD: festgeschrieben, versiegelt, Korrektur nur als Storno; passt zu Haben.
- Nicht in Haben: elektronischer Lohnnachweis an die Berufsgenossenschaft, eAU-Abruf, A1, euBP. Alles über das SV-Meldeportal oder das BG-Portal.

## Quellen

- PAP 2026, BMF-Schreiben 12.11.2025: https://www.ihk-muenchen.de/ihk/documents/Recht-Steuern/Steuerrecht/Einkommensteuer/2025-11-12-PAP-2026-anlage-1.pdf
- PAP-XML: https://www.bmf-steuerrechner.de/jakarta.faces.resource/daten/xmls/Lohnsteuer2026.xml.xhtml
- LstGen (PAP → PHP, Python, Java, JavaScript, Go; Lizenz am Repo prüfen): https://github.com/jenner/LstGen
- lohnsteuer-bmf (MIT): https://github.com/L1nch-lab/lohnsteuer-bmf
- Weitere: https://github.com/MarcelLehmann/Lohnsteuer (Apache-2.0), https://github.com/canida-software/lohnsteuer (MIT), https://github.com/taxcalcs/taxjs (MIT)
- § 95b SGB IV: https://www.gesetze-im-internet.de/sgb_4/__95b.html; Herkunft aus § 28a Abs. 1 Satz 2 und 3 laut Änderungshistorie: https://www.buzer.de/95b_SGB_IV.htm
- § 7a SGB IV: https://www.gesetze-im-internet.de/sgb_4/__7a.html; § 41 EStG: https://www.gesetze-im-internet.de/estg/__41.html
- Systemprüfung: https://www.informationsportal.de/aok-hessen/sv-bibliothek/meldeverfahren/gemeinsame-meldeverfahren/sonstige-themen-3/systemuntersuchung/
- Gemeinsame Grundsätze § 22 DEÜV: https://files.viactiv.de/uploads/sites/11/25_06_15_GG_22_DEUEV.pdf
- sv.net abgeschaltet: https://www.tk.de/firmenkunden/versicherung/meldeverfahren-faq/faq-sv-meldeportal/sv-net-wird-abgeschaltet-2154774 (30.06.2024), https://www.tk.de/firmenkunden/versicherung/meldeverfahren-faq/faq-sv-meldeportal/sv-net-ist-abgeschaltet-2155552; verschobener Termin 29.02.2024: https://www.deutsche-rentenversicherung.de/DRV/DE/Ueber-uns-und-Presse/Presse/Meldungen/2024/240322-sv-meldeportal-schon-umgestiegen.html
- SV-Meldeportal, Start, Kosten und dass es nicht rechnet: https://www.tk.de/firmenkunden/versicherung/meldeverfahren-faq/faq-sv-meldeportal/was-kostet-sv-meldeportal-2154136, https://www.tk.de/firmenkunden/versicherung/meldeverfahren-faq/faq-sv-meldeportal/varianten-im-sv-meldeportal-2155412, https://www.tk.de/firmenkunden/versicherung/meldeverfahren-faq/faq-sv-meldeportal/was-ist-das-sv-meldeportal-2154134
- SV-Meldeportal, Primärquellen: Benutzerhandbuch (Stand 01.12.2025) https://info.sv-meldeportal.de/wp-content/uploads/de-benutzerhandbuch.pdf, Fragen und Antworten https://info.sv-meldeportal.de/fragen-antworten/, Registrierung und Preise https://info.sv-meldeportal.de/registrierung/, Einführung https://info.sv-meldeportal.de/einfuehrung, Flyer https://info.sv-meldeportal.de/wp-content/uploads/Flyer_SVMeldeportal_05_08_24.pdf
- SV-Meldeportal, weitere: https://www.barmer.de/firmenkunden/sozialversicherung/sozialversicherungswissen/meldungen-sozialversicherung/sv-meldeportal-1143484, https://www.tk.de/resource/blob/2157898/7fdcc5766678c59178a71c281bb963cf/beratungsblatt-sv-meldeportal-data.pdf, https://arbeitgeber.de/wp-content/uploads/bda-arbeitgeber-faq-fragen_und_antworten_zur_nutzung_des_SVMeldeportals-2025-09-08.pdf
- Rechengrößen 2026, amtlich: Sozialversicherungs-Rechengrößenverordnung 2026, https://www.gesetze-im-internet.de/svbezgrv_2026/ (§ 2 Abs. 2 BBG KV/PV 69.750 €, § 4 Abs. 1 BBG RV/AV 101.400 €); Beitragssätze KV https://www.gesetze-im-internet.de/sgb_5/__241.html, AV https://www.gesetze-im-internet.de/sgb_3/__341.html
- Rechengrößen 2026, weitere: https://www.deutsche-rentenversicherung.de/DRV/DE/Ueber-uns-und-Presse/Presse/Meldungen/2025/250910-sv-rechengroessen-vo-2026.html, https://www.tk.de/firmenkunden/service/fachthemen/fachthema-beitraege/sozialversicherungs-rechengroessen-2026-2203234
- Übergangsbereich: https://www.tk.de/resource/blob/2031420/c5924456e673ed942a4be369a4ad070f/beratungsblatt-beschaeftigung-im-uebergangs-midijobbereich-data.pdf
- Insolvenzgeldumlage 2026: https://www.tk.de/firmenkunden/versicherung/beitraege-faq-und-mehr/zahlen-und-grenzwerte/insolvenzgeldumlage-2047584
- Minijob: https://www.aok.de/fk/nordwest/tools/weitere-inhalte/beitraege-und-rechengroessen-der-sozialversicherung/beitraege-fuer-minijobs/
- Statusfeststellung GGF: https://www.tk.de/firmenkunden/service/fachthemen/versicherung-fachthema/statusfeststellungsverfahren-2047006, BSG B 12 R 19/19 R: https://rewis.io/urteile/urteil/jsm-01-02-2022-b-12-r-1919-r/
- ELStAM: https://www.elster.de/elsterweb/infoseite/elstam_(arbeitgeber), BMF-Schreiben 13.12.2024: https://elster.de/elsterweb/attachments/elstam_(arbeitgeber)/2024-12-13-ELStAM-elektr-lohnsteuerabzugsmerkmale.pdf
- ELSTER-Entwickler: https://www.elster.de/eportal/infoseite/entwickler
- Konten: DATEV-Kontenrahmen 2026 SKR 03 https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11174%20SKR03%20BilrUg.pdf und SKR 04 https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11175%20SKR04%20BilrUg.pdf; Übersicht bei Lexware: https://help.lexware.de/de-form/articles/548092-kontentabellen-der-lohnbuchungsmaske
