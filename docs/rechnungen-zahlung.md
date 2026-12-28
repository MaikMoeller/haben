---
title: "Zahlung und Mahnung bei Rechnungen"
description: >-
  Fälligkeit, Skonto, GiroCode, Zahlungslink, SEPA-Lastschrift mit Sammeldatei für die Bank, Ratenzahlung
  und Mahnwesen für Rechnungen in Haben.
---

# Zahlung und Mahnung

## Fälligkeit

Fällig ist eine Rechnung am Rechnungsdatum plus Zahlungsziel. Fällt dieser Tag auf einen Samstag, Sonntag oder gesetzlichen Feiertag im Bundesland aus deinen Firmendaten, gilt der nächste Werktag (§ 193 BGB). Feiertage einzelner Gemeinden zählen nicht, ohne Bundesland nur die bundesweiten. Bei Zahlungsziel 0 ist die Rechnung am Rechnungsdatum fällig, auch an einem Wochenende.

Unter der Summe steht ein Satz zur Zahlung:

- Standard: „Bitte überweisen Sie den Betrag bis zum … unter Angabe der Rechnungsnummer.“ [Skonto](#skonto) folgt dahinter.
- Unter **Einstellungen › Belegtexte** kannst du die Sätze für Überweisung, Lastschrift, bereits bezahlte Rechnungen, Storno, Korrektur und Skonto sowie den Schlusssatz von Angeboten auf Deutsch und Englisch anpassen. Speichern geht erst, wenn alle Pflichtplatzhalter mindestens einmal vorkommen. Zum Standardtext kehrst du zurück, indem du den eigenen Text leerst und speicherst. Mit mehreren [Markenprofilen](beleggestaltung.md#markenprofile) wählst du oben, ob ein Text für alle Marken oder nur für ein Profil gilt; der des Profils geht vor.
- Die Auswahl richtet sich weiter nach Zahlungsart und Belegzustand: Lastschrift, bereits bezahlte Rechnungen, Storno, Korrektur und Rechnungen ohne Zahlbetrag zeigen ihren eigenen Satz. Neue Texte gelten ab dem nächsten Festschreiben; festgeschriebene PDFs bleiben unverändert.

### Zahlungsziel vom Kunden

Das Zahlungsziel aus den [Firmendaten](einrichtung.md) gilt für Kunden ohne eigenes, es ist keine Obergrenze. Bekommt ein Kunde andere Bedingungen, trägst du sie am [Kontakt](kontakte.md) unter **Weitere Angaben › Zahlungsziel in Tagen** ein. Beispiel: In den Firmendaten stehen 14 Tage, ein Kunde zahlt nach 30 Tagen netto oder mit 2 % Skonto in 20 Tagen. Mit 30 Tagen am Kontakt beginnt eine neue Rechnung an ihn mit diesem Ziel und behält die Skontostufe.

- **Wo es gilt:** beim Wählen des Kunden in einer neuen Rechnung oder [wiederkehrenden Rechnung](rechnungen.md#wiederkehrende-rechnungen), bei **Rechnung schreiben** auf der Seite des Kontakts, für Rechnung, Abschlags- und Schlussrechnung aus einem [Angebot](angebote.md), die [Rechnung aus einer Auftragsbestätigung](angebote.md#rechnungen-zur-auftragsbestätigung), Entwürfe an die [Store-Gesellschaft](bank-zahlungsdienstleister.md#google-play-und-app-store), das [Abrechnen von Zeiteinträgen](leistungen.md) und die [REST-API](api.md#zahlungsziel-am-kontakt), wenn sie kein eigenes nennt.
- **Im Entwurf änderbar:** Hast du das Zahlungsziel selbst eingetragen, bleibt es, wenn du danach den Kunden wechselst. Gespeicherte Entwürfe, Kopien und gespeicherte wiederkehrende Rechnungen behalten ihres. Soll eine gespeicherte Vorlage das neue Ziel bekommen, trägst du es dort ein; bis dahin misst Haben auch das Skonto an ihrem alten. Änderst du den Kontakt über den Stift im Entwurf, bleibt der Entwurf, wie er ist.
- **Skonto des Kunden:** Hat der Kunde ein eigenes Zahlungsziel, darf keine seiner Skontostufen länger sein; Speichern nennt sonst die Stufe. Hat er keins, zeigt der Kontakt einen Hinweis, wenn eine Stufe länger ist als das Ziel aus den Einstellungen, denn dann entfällt sie auf neuen Rechnungen.

## Skonto

Skonto ist ein Abzug, den der Kunde machen darf, wenn er früh zahlt, etwa 2 % bei Zahlung innerhalb von 10 Tagen. Im Rechnungseditor stehen unter dem Zahlungsziel bis zu drei **Skontostufen**, je mit **Skonto in %** (bis zu zwei Nachkommastellen) und **Frist in Tagen**. Neben jeder Stufe zeigt der Editor das Datum, den Skontobetrag und den Zahlbetrag. Mit **Skontostufe hinzufügen** kommt eine weitere Stufe dazu, das Kreuz entfernt eine; ohne Stufe hat die Rechnung kein Skonto.

- **Vorgabe:** Das Skonto eines neuen Entwurfs kommt vom Kunden, wenn dort ein eigenes eingetragen ist (siehe [Kontakte](kontakte.md)), sonst aus den [Firmendaten](einrichtung.md). Stufen mit einer Frist länger als das Zahlungsziel der Rechnung lässt Haben dabei weg. Dasselbe gilt für Rechnungen aus einem Angebot, wiederkehrende Rechnungen und Entwürfe aus der [REST-API](api.md).
- **Regeln:** Die Frist zählt ab dem Rechnungsdatum und endet spätestens mit dem Zahlungsziel; eine Stufe mit längerer Frist braucht einen kleineren Satz. Skonto gilt immer für den ganzen Rechnungsbetrag. Es gibt es nur bei Rechnungen in Euro, nicht bei Storno und Rechnungskorrektur.
- **Bis zum Festschreiben änderbar:** Danach ist das Skonto wie die ganze Rechnung gesperrt.
- **Auf dem PDF** steht unter der Zahlungsaufforderung je Stufe ein Satz wie „Bei Zahlung bis zum 05.10.2026 gewähren wir 2 % Skonto (95,20 €); Sie überweisen dann 4.664,80 €.“ Die Frist ist hier ein Datum: Rechnungsdatum plus Tage, ohne Verschiebung auf den nächsten Werktag. Fällt dieses Datum auf ein Wochenende oder einen Feiertag, gilt eine Zahlung am nächsten Werktag nach § 193 BGB trotzdem noch als rechtzeitig; so wertet sie der [Bankabgleich](bank.md#skonto-auf-eigene-rechnungen). Der GiroCode bleibt beim vollen Betrag, denn welches Skonto der Kunde nutzt, steht vorher nicht fest.
- **In der E-Rechnung** steht das Skonto maschinenlesbar, so dass die Buchhaltung des Kunden es übernimmt.
- **In der E-Mail** nennt der Platzhalter `{zahlbar}` die Skontofristen mit, etwa „zahlbar bis zum 09.10.2026 ohne Abzug oder bis zum 05.10.2026 abzüglich 2 % Skonto“.

Zahlt der Kunde in der Frist den Betrag abzüglich Skonto, erkennt der [Bankabgleich](bank.md#skonto-auf-eigene-rechnungen) die Zahlung und bucht das Skonto mit einem Klick aus; bei einer [Barzahlung](kasse.md#rechnung-bar-bezahlt) im Kassenbuch ebenso. Wie das Skonto Erlöse und Umsatzsteuer mindert, steht unter [Ausbuchen](rechnungen-korrigieren.md#ausbuchen). Nach der Fälligkeit gilt der volle Betrag: [Mahnungen](#mahnwesen) fordern den ganzen offenen Betrag und weisen darauf hin, dass das Skonto entfallen ist.

## Zahlungskonto

Auf der Rechnung steht als Zahlungskonto die Bankverbindung aus den [Firmendaten](einrichtung.md#firmendaten). Für Zahlungen auf ein anderes eigenes Konto, etwa je Objekt, Auftraggeber oder für Rücklagen, legst du unter **Einstellungen › Firma › Weitere Zahlungskonten** beliebig viele an: Bezeichnung (nur für die Auswahl), IBAN, Kontoinhaber, Bank und BIC. Das Konto aus den Firmendaten bleibt der **Standard**.

Sobald es ein weiteres gibt, steht in Rechnungen mit Überweisung und in Angeboten die Auswahl **Zahlungskonto**, am [Kontakt](kontakte.md) unter **Weitere Angaben** das **Bevorzugte Zahlungskonto**. Diese Auswahl gilt für eigene Konten. Bei einer Abtretung gelten die Angaben zum [abweichenden Zahlungsempfänger](#abweichender-zahlungsempfänger).

- **Vorgabe:** Ein neuer Entwurf nimmt das bevorzugte Zahlungskonto des Kunden. Ist am Beleg keins gewählt, gilt das Konto des [Markenprofils](beleggestaltung.md#markenprofile), sonst der Standard; die Auswahl „Standard“ zeigt dieses Konto. Das gilt auch bei wiederkehrenden Rechnungen, Rechnungen aus Zeiteinträgen und Entwürfen aus der [REST-API](api.md). Rechnung aus einem Angebot, Kopie, Storno und Korrektur übernehmen das Konto des Originals, solange es das Konto noch gibt.
- **Auf dem Beleg:** IBAN, BIC, Bank und Kontoinhaber des Zahlungskontos stehen in Fußzeile, Zahlungsaufforderung, [GiroCode](#girocode), den Platzhaltern `{iban}` und `{bic}` und in der E-Rechnung. Mit dem Festschreiben kopiert Haben sie in den Beleg; spätere Änderungen am Zahlungskonto berühren ihn nicht, und Mahnungen nennen weiter das Konto der Rechnung.
- **Lastschrift:** Bei [Lastschrift](#lastschrift) gibt es keine Auswahl; auf dem Beleg steht der Standard. Auf welches Konto das Geld kommt, wählst du beim Erzeugen der [Sammeldatei](#sammeldatei-für-die-bank).
- **Löschen:** Ein Zahlungskonto lässt sich jederzeit löschen, nach einer Rückfrage. Festgeschriebene Belege behalten ihre Kopie; Entwürfe und Kontakte, die es gewählt haben, nehmen danach den Standard.
- **Bankabgleich:** Geht eine Zahlung auf das Konto, dessen IBAN auf der Rechnung steht, zählt das für diese Rechnung ([Vorschläge](bank.md#vorschläge)).

## Abweichender Zahlungsempfänger

Für eine Rechnung per Überweisung kannst du im Zahlungsabschnitt **Abweichender Zahlungsempfänger** wählen. Ein abweichender Zahlungsempfänger setzt einen positiven Zahlbetrag voraus. Trage Name, IBAN und den Abtretungsvermerk ein. Wenn der Kontoinhaber anders heißt, gib ihn zusätzlich an. Haben verwendet hier den Standard-Zahlungssatz. Eine Ersatzrechnung übernimmt den Zahlungsempfänger. Bei einer normalen Kopie kannst du ihn neu wählen.

Beim Festschreiben speichert Haben die Angaben mit der Rechnung. Im Rechnungsdetail unter **Angaben** siehst du den Zahlungsempfänger, die IBAN und gegebenenfalls den Kontoinhaber. PDF und E-Rechnung enthalten dieselbe Bankverbindung. Ein vorhandener [GiroCode](#girocode) verwendet sie ebenfalls. XRechnung (CII und UBL) und ZUGFeRD führen den Zahlungsempfänger im eigenen Feld. Der Abtretungsvermerk erscheint im PDF und als Bemerkung im XML. Im Standardlayout entfallen die Bankdaten des Verkäufers in der Fußzeile. Im Bankabgleich wird das Verkäuferkonto bei diesen Rechnungen nicht als erwartetes Zahlungskonto gewertet.

Prüfe bei eigenem Briefpapier und freien Typst-Layouts vor dem Festschreiben in der Vorschau, ob der Beleg den Abtretungsvermerk und die richtigen Zahlungsdaten zeigt. Fest eingetragene Bankdaten auf dem Briefpapier solltest du für diese Rechnungen entfernen.

Haben sperrt eigene Mahnungen für solche Rechnungen. Kläre offene Zahlungen mit dem Zahlungsempfänger.

## GiroCode

Neben der Zahlungsaufforderung druckt Haben einen GiroCode, also einen EPC-QR-Code nach dem Standard des European Payments Council. Der Kunde scannt ihn mit der Banking-App, und die Überweisung ist ausgefüllt:

- Kontoinhaber (oder Name des Zahlungsempfängers, wenn kein Kontoinhaber hinterlegt ist), IBAN des [Zahlungskontos](#zahlungskonto) und gegebenenfalls BIC,
- der Rechnungsbetrag,
- der Verwendungszweck „Rechnung 2026-001“.

Läuft dein Konto nicht auf den Firmennamen, z. B. auf dich als Person, trag unter **Einstellungen › Firma** den **Kontoinhaber** ein. Die Bank deines Kunden vergleicht den Empfängernamen bei der Überweisung mit dem Inhaber des Kontos (Empfängerüberprüfung, seit Oktober 2025) und warnt sonst. Der Kontoinhaber steht auch in der Bankspalte der Fußzeile und in der E-Rechnung.

Der Code steht nur auf Rechnungen in Euro mit Zahlbetrag und einer IBAN zum gewählten Zahlungskonto oder zum abweichenden Zahlungsempfänger. Stornorechnungen und Korrekturen bekommen keinen, Rechnungen per [Lastschrift](#lastschrift) auch nicht. Mahnungen tragen den Code über den offenen Gesamtbetrag samt Gebühren und Zinsen. Im [Entwurfs-PDF](rechnungen.md#entwurf-als-pdf) steht an seiner Stelle ein Platzhalter.

## Zahlungslink

Mit einem Zahlungslink zahlt der Kunde über einen Zahlungsdienst wie PayPal.me: Haben druckt neben den GiroCode einen zweiten QR-Code, im PDF lässt er sich auch anklicken.

Trag den Link unter **Einstellungen › Firma › Rechnungen und Angebote** ein, etwa `https://paypal.me/deinname/{betrag}{waehrung}`. Haben setzt ein:

| Platzhalter | Wert |
| --- | --- |
| `{betrag}` | Zahlbetrag mit Punkt, ohne Tausenderpunkt: `1234.50` |
| `{waehrung}` | `EUR` oder die [Fremdwährung](rechnungen.md#rechnungen-in-fremdwährung) der Rechnung |
| `{nummer}` | Rechnungsnummer |

- **Adresse:** Sie beginnt mit `https://`, Platzhalter stehen erst hinter dem Namen der Website.
- **Beschriftung:** steht unter dem Code, höchstens 40 Zeichen. Ohne eigene heißt er „Online bezahlen“, auf englischen Rechnungen immer „Pay online“.
- **Wo er steht:** auf Rechnungen mit Zahlbetrag, aber nicht bei Lastschrift, „Bereits bezahlt“, Storno, Korrektur und [abweichendem Zahlungsempfänger](#abweichender-zahlungsempfänger); auf Mahnungen über den offenen Gesamtbetrag bei jeder Zahlungsart. In Fremdwährung fehlt er, wenn der Link `{betrag}` ohne `{waehrung}` enthält. Entwurf und Vorschau zeigen einen Platzhalter.
- **Eigene Layouts** drucken ihn nur mit den Feldern `paymentLinkQr` oder `paymentLink` ([Feldvertrag](belegvorlagen.md)).
- **Ausschalten:** Unter [Logo und Blatt](beleggestaltung.md#logo-und-blatt) nimmst du ihn vom Blatt; `{zahlungslink}` in der E-Mail bleibt.
- **Betrag:** wie beim GiroCode der volle Betrag ohne Abzug von Skonto.
- **In der E-Mail:** mit `{zahlungslink}` in der [Vorlage](rechnungen-texte.md#platzhalter).

Die E-Rechnung nennt den Link nicht. Festgeschriebene Rechnungen behalten ihr PDF, wenn du den Link änderst. Ob bezahlt wurde, erfährt Haben nicht über den Link: Ordne die Zahlung wie jede andere im [Bankabgleich](bank.md) zu.

## Bereits bezahlt

Wähle im Rechnungseditor unter **Zahlungsart** **Bereits bezahlt**. Trag unter **Bezahlt über** den Namen des Zahlungsdienstleisters (etwa eBay oder PayPal) oder `bar` ein und unter **Bezahlt am** das Zahlungsdatum. Es darf vor dem Rechnungsdatum liegen.

Das PDF nennt die erfolgte Zahlung und enthält weder Zahlungsfrist noch Bankverbindung oder GiroCode; die E-Rechnung weist den Betrag als bezahlt aus. **Der Vermerk bucht keinen Zahlungseingang.** Die Rechnung bleibt offen, bis du die Zahlung im [Bankabgleich](bank.md) oder [Kassenbuch](kasse.md) zuordnest.

## Lastschrift

Statt auf die Überweisung zu warten, ziehst du den Betrag per SEPA-Lastschrift ein. Dafür braucht es die Gläubiger-ID in den [Firmendaten](einrichtung.md#firmendaten) und ein gültiges [Mandat des Kunden](kontakte.md#sepa-lastschriftmandate), seine Einzugsermächtigung.

Im Rechnungseditor stellst du die **Zahlungsart** auf **SEPA-Lastschrift**; das jüngste gültige Mandat des Kunden ist vorgewählt. Hat der Kunde keins, führt ein Link zu den Mandaten beim Kontakt. Eingezogen wird am Fälligkeitstag, also Rechnungsdatum plus Zahlungsziel.

**Hinweis auf der Rechnung.** Statt der Bitte um Überweisung steht unter der Summe: „Den Betrag von … ziehen wir am … per SEPA-Lastschrift von Ihrem Konto … ein (Mandatsreferenz …, Gläubiger-ID …).“ Das ist die Vorabankündigung, die vor jedem Einzug nötig ist ([SDD Core Rulebook](https://www.europeanpaymentscouncil.eu/sites/default/files/kb/file/2026-09/EPC016-06%202025%20SDD%20Core%20Rulebook%20version%201.2.pdf)). Ohne andere Absprache muss sie spätestens 14 Kalendertage vor dem Einzug beim Kunden sein; ein kürzeres Zahlungsziel setzt eine Absprache voraus, etwa im Mandat. Einen GiroCode gibt es dann nicht, damit der Kunde nicht doppelt zahlt.

**In der E-Rechnung** stehen Lastschrift, Mandatsreferenz, Gläubiger-ID und IBAN des Kunden und derselbe Hinweis wie im PDF.

**Vor dem Festschreiben** prüft Haben: Gläubiger-ID vorhanden, Mandat des Kunden der Rechnung, Mandat am Einzugstag gültig ([nicht widerrufen, nicht verfallen](kontakte.md#sepa-lastschriftmandate)), Rechnung in Euro und ohne Skonto, denn eingezogen wird der volle Betrag. Storno und Rechnungskorrektur werden nie eingezogen; sie bekommen die Zahlungsart Überweisung.

**Wiederkehrende Rechnungen** haben dieselbe Zahlungsart; jede Rechnung nimmt das jüngste am Fälligkeitstag gültige Mandat. Gibt es keins, entsteht keine Rechnung, und die Vorlage zeigt den Grund; der nächste Lauf holt den Termin nach, sobald ein Mandat da ist. Passe dann Rechnungsdatum und Zahlungsziel vor dem Festschreiben an, denn eingezogen wird erst nach der Vorabankündigung.

### Sammeldatei für die Bank

Unter **Verkauf › Lastschriften** stehen alle festgeschriebenen, offenen Rechnungen mit Zahlungsart Lastschrift, die in keiner Datei stehen (nach einer [Rücklastschrift](bank.md#lastschriften-aus-haben) wieder). Du wählst das **Konto, auf das das Geld kommt** (Gläubigerkonto), und die Rechnungen und lädst mit **Lastschriftdatei erzeugen** eine oder mehrere SEPA-Dateien (pain.008, nach dem [DFÜ-Abkommen](https://www.ebics.de/de/datenformate/gueltige-version) der Deutschen Kreditwirtschaft) herunter, die du alle im Online-Banking hochlädst. Vor dem Erzeugen fragt Haben nach und nennt Zahl und Summe der Lastschriften, das Konto und die Zahl der Dateien.

- **Einzugstag** ist die Fälligkeit der Rechnung, frühestens der zweite Bankgeschäftstag (TARGET) nach heute. Hat deine Bank eine frühere Annahmeschlusszeit, lade die Datei entsprechend früher hoch.
- **Frühestens 14 Kalendertage vor Fälligkeit** lässt sich eine Lastschrift einreichen; spätere Rechnungen stehen mit dem Tag in der Liste, ab dem sie gehen.
- Die Bank schreibt jeden Sammler als eine Summe gut; der Bankabgleich teilt sie auf die Rechnungen auf. Im Verwendungszweck steht „Rechnung“ und die Nummer.
- Die Liste lässt sich nach Einzugstag und Verfahren filtern. **Alle auswählen** nimmt nur die gezeigten Rechnungen, und nur sie gehen in die Datei.
- Basis- und Firmenlastschriften (CORE und B2B) kommen in getrennte Dateien, ebenso je höchstens 500 Lastschriften, weil manche Banken nicht mehr annehmen (etwa die [Deutsche Bank über HBCI/FinTS](https://www.deutsche-bank.de/pk/konto-und-karte/services/hbci-fints.html), die [Commerzbank beim Hochladen](https://www.commerzbank.de/hilfe/online-banking-login-zugang/online-banking-sepa-datei-hochladen/) nimmt 999). Auf einmal gehen bis zu 10.000 Rechnungen.
- Das Mandat muss am Einzugstag gelten. Jede Lastschrift zählt als Einzug für den [Verfall nach 36 Monaten](kontakte.md#sepa-lastschriftmandate), auch wenn sie zurückkommt.
- Lastschriften gehen nur von Konten im EWR.

Gebucht wird beim Erzeugen nichts. Die Rechnung bleibt offen, bis der Bankabgleich die Gutschrift zuordnet. Unter **Erzeugte Dateien** lädst du jede Datei erneut herunter; Datei und Lastschriften lassen sich nicht ändern oder löschen.

## Offene Rechnungen senden

Fragt ein Kunde, was noch offen ist, schickst du ihm alles auf einem Blatt: Auf der Seite des [Kontakts](kontakte.md) öffnet **Offene Rechnungen senden** die Übersicht mit dem Stand von heute. Den Knopf gibt es, sobald eine Rechnung des Kunden offen ist, auch vor der Fälligkeit.

- **Inhalt:** je Rechnung Nummer, Datum, Fälligkeit, Betrag, was schon beglichen ist, und der offene Rest; Überfälliges ist gekennzeichnet. Darunter steht die Summe; in Euro entspricht sie den offenen Beträgen der Rechnungsliste. Entwürfe und Ausgebuchtes fehlen, eine nicht verrechnete Korrektur oder Erstattung steht mit Minus darin.
- **Zahlung:** Ist etwas zu überweisen, nennt das Blatt das [Zahlungskonto](#zahlungskonto), das auf den Rechnungen steht, bei übernommenen den Standard vom Tag der Übernahme. Haben sie verschiedene, steht es bei jeder Rechnung; ebenso, wenn der Kunde in einer Währung nach Abzug der Korrekturen nichts schuldet. Deren Rechnungen nennen dann keines. Bei Lastschrift, „Bereits bezahlt“ und einer Rechnung mit abweichendem Zahlungsempfänger sagt ein Hinweis, wie sie gezahlt wird.
- **Fremdwährung:** Beträge in der Währung der Rechnung, je Währung mit eigener Summe. Nach einer Teilzahlung rechnet Haben den Rest zum Kurs der Rechnung um, weil die Bank nur den Euro-Betrag bucht. Er kann deshalb von dem abweichen, was der Kunde noch schuldet; Seite und Blatt weisen darauf hin.
- **Aussehen:** Briefbogen aus dem [Markenprofil](beleggestaltung.md#markenprofile) und Sprache des Kontakts. Eigene Vorlagen für Rechnung und Mahnung gelten hier nicht.
- **Herunterladen** speichert das PDF, **Jetzt senden** schickt es mit der Vorlage „Übersicht offener Rechnungen“ an die Adresse, an die auch Mahnungen gehen ([Per E-Mail versenden](rechnungen.md#per-e-mail-versenden)). Unter **Rechnungen mitsenden** wählst du, welche Rechnungen mitgehen, höchstens 50. Kommt nach dem Öffnen eine Zahlung dazu oder beginnt ein neuer Tag, sendet Haben nicht und bittet dich, die Seite neu zu laden.

Die Übersicht ist eine Auskunft: keine Belegnummer, keine Umsatzsteuer, keine Buchung, und die Mahnstufe bleibt, wie sie ist. Haben speichert das Blatt nicht; wann es an wen ging, steht auf derselben Seite unter **Per E-Mail**. Ist nichts mehr offen, führt am Kontakt **Gesendete Übersichten** dorthin.

## Ratenzahlung

Kann ein Kunde eine offene Rechnung nicht auf einmal zahlen, vereinbarst du Raten: auf der Seite der Rechnung unter **Zahlungen** mit **Ratenzahlung vereinbaren**. Du gibst die Zahl der Raten oder den Betrag je Rate, den ersten Termin und den Abstand an. Haben rechnet die Raten aus, der Rest steht in der letzten; jeder Termin und jeder Betrag lässt sich ändern. Fällt ein Termin auf ein Wochenende oder einen Feiertag, gilt wie bei der [Fälligkeit](#fälligkeit) der nächste Werktag. Zusammen ergeben sie den offenen Betrag, es sind 2 bis 60 Raten zu mindestens einem Cent. Eine offene Rechnungskorrektur verrechnest du vorher.

- **Unverändert bleiben** die Rechnung, ihre Buchung und die Umsatzsteuer. Bei Sollversteuerung entsteht die Steuer schon mit Ablauf des Voranmeldungszeitraums der Leistung ([§ 13 Abs. 1 Nr. 1 Buchst. a UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html)), auch wenn der Kunde später zahlt.
- **Fällig wird nur die verpasste Rate**, am Tag nach ihrem Termin. Zahlungen füllen die Raten der Reihe nach, egal wie viel auf einmal kommt; Skonto, Ausbuchung und Verrechnung zählen mit. Rechnungsliste, [Mahnwesen](#mahnwesen), [offene Posten](auswertungen.md#offene-posten) und [Liquiditätsvorschau](liquiditaet.md) rechnen mit den Raten. Die [Übersicht offener Rechnungen](#offene-rechnungen-senden) nennt den Termin der ersten offenen Rate, aber den ganzen offenen Betrag.
- **Schreiben:** Haben legt die Vereinbarung als PDF im Briefbogen ab, in der Sprache der Rechnung. Du findest es unter **Ratenzahlung** und schickst es dort **per E-Mail**. Es nennt Rechnung, offenen Betrag, Termine und Bankverbindung, aber keine Zinsen und nicht, was bei Verzug gilt. Willst du das vereinbaren, brauchst du ein eigenes Schreiben.
- **Rest fällig stellen** macht alle späteren Raten heute fällig, ab morgen lassen sie sich mahnen. Von selbst passiert das nie. Ob du es verlangen darfst, hängt von eurer Vereinbarung ab.
- **Aufheben:** Danach gilt wieder die Fälligkeit der Rechnung für alles, was offen ist, und frühere Mahnungen zählen wieder: Dran ist die Stufe nach der höchsten. Für andere Termine oder Beträge hebst du auf und vereinbarst neu; das alte Schreiben bleibt gespeichert.

Nicht möglich ist das bei Rechnungen in Fremdwährung, per [Lastschrift](#lastschrift), mit [abweichendem Zahlungsempfänger](#abweichender-zahlungsempfänger) und mit dem Vermerk [Bereits bezahlt](#bereits-bezahlt). Ersetzt du eine Rechnung, gilt die Vereinbarung nicht für die neue.

## Mahnwesen

Die folgenden Einstiege zum Mahnen erscheinen, wenn **Mahnwesen** unter [Einstellungen › Bereiche](einrichtung.md#bereiche-ausblenden) eingeschaltet ist. Bereits erstellte Mahnungen kannst du weiterhin als PDF öffnen.

Unter **Rechnungen › Mahnwesen** stehen alle überfälligen Rechnungen: festgeschrieben, nicht storniert, mit offenem Betrag und abgelaufener Fälligkeit. Ob eine Rechnung bezahlt ist, ergibt sich aus den Zuordnungen im [Bankabgleich](bank.md), auch zu [von Hand eingetragenen](bank-von-hand.md) Umsätzen, und den Bareinnahmen im [Kassenbuch](kasse.md#rechnung-bar-bezahlt). Je Rechnung siehst du, auch am Handy, ihre Nummer mit Link auf die Rechnung, wie viele Tage sie überfällig ist, den offenen Betrag und die letzte Mahnung mit ihrer Frist.

Der Knopf rechts schlägt die nächste Stufe vor:

| Stufe | Titel auf dem Schreiben |
|---|---|
| Zahlungserinnerung | Zahlungserinnerung |
| 1. Mahnung | Mahnung |
| Letzte Mahnung | Letzte Mahnung, mit Hinweis auf gerichtliche Schritte |

Läuft die Frist der letzten Mahnung noch, steht unter „Zuletzt“ „Frist läuft bis …“. Mahnen kannst du trotzdem.

Bei einer aus sevDesk übernommenen Rechnung zählt die Mahnstufe aus sevDesk mit ([Mahnungen aus sevDesk](sevdesk.md#mahnungen)).

Rechnungen, die ein eigener Dienst über die REST-API anlegt, kann er mit eigenem Recht auch selbst mahnen, nie aber, solange eine passende Zahlung im Bankabgleich auf ihre Zuordnung wartet ([Rechnungen mahnen](api-mahnen.md)).

Gemahnt wird der volle offene Betrag, bei einer [Ratenzahlung](#ratenzahlung) nur, was an Raten fehlt. Das Schreiben nennt dann jede fehlende Rate mit ihrem Termin. Sind alle gemahnten Raten bezahlt, beginnt die nächste verpasste wieder mit der Zahlungserinnerung. Bot die Rechnung [Skonto](#skonto) an, ist dessen Frist bei der Mahnung vorbei (sie endet spätestens mit dem Zahlungsziel); das Schreiben sagt deshalb unter der Zahlungsaufforderung, dass das Skonto entfallen ist.

Im Formular legst du fest:

| Feld | Bedeutung |
|---|---|
| Stufe | Vorschlag ist die nächste, frühere sind gesperrt; beim Wechsel tauscht Haben Einleitung und Schluss gegen die Vorlage der Stufe |
| Neue Zahlungsfrist | Vorschlag: heute plus die Frist aus den Einstellungen (10 Tage) |
| Mahngebühr | Vorschlag je Stufe aus den Einstellungen, höchstens 1.000 € |
| Verzugszinsen | Geschäftskunde: Basiszinssatz plus 9 Prozentpunkte, Verbraucher: plus 5 (§ 288 BGB). Taggenau ab dem Tag nach der Fälligkeit bis heute, auf 365 Tage, auf den offenen Betrag, bei Raten auf jede fehlende ab dem vereinbarten Termin, auch wenn du den Rest früher fällig gestellt hast (§ 286 BGB). Nur mit Basiszinssatz in den Einstellungen. |
| Verzugspauschale | 40 € nach § 288 Abs. 5 BGB, nur gegenüber Geschäftskunden. Von Mahngebühr und Pauschale zählt nur der höhere Betrag. |
| Einleitung und Schluss | Vorlage je Stufe oder der [Standard-Textbaustein](rechnungen-texte.md#standard-je-belegart) der Stufe, frei änderbar, auch [fett, kursiv und Listen](rechnungen-texte.md#fett-kursiv-unterstrichen-und-listen). Die Anrede ist die erste Zeile der Einleitung. Du kannst sie ändern oder löschen |

Die Karte **Forderung** zeigt den Gesamtbetrag. Oben rechts im Kopf, am Handy in der Leiste unten:

- **Vorschau** zeigt das Blatt der Mahnung, während du änderst ([wie bei der Rechnung](rechnungen.md#vorschau)).
- **Entwurf als PDF herunterladen** im Menü **⋯** lädt sie mit dem Vermerk „ENTWURF“ herunter, ohne zu speichern ([Entwurf als PDF](rechnungen.md#entwurf-als-pdf)).
- **… erstellen** (am Handy **Erstellen**) fragt nach, speichert dann die Mahnung mit PDF und öffnet es: im Briefbogen der Rechnung mit Rechnungsnummer und -datum, Fälligkeit, offenem Betrag, Gebühren und Zinsen, Gesamtbetrag und Zahlungsaufforderung mit IBAN. Hat sich inzwischen der Betrag geändert, etwa durch eine Teilzahlung, oder der Name des Kunden, speichert Haben nichts und fragt mit den neuen Angaben erneut nach. Ist nichts mehr offen oder die Frist verstrichen, meldet Haben das stattdessen. Deine Texte bleiben dabei stehen.

Eine erstellte Mahnung ist wie ein verschicktes Schreiben unveränderlich; eine falsche ersetzt du durch eine neue.

Auf der Seite der Rechnung stehen alle Mahnungen mit Link zum PDF, bei überfälligen, nicht [ausgenommenen](#vom-mahnen-ausnehmen) Rechnungen auch der Knopf für die nächste Stufe.

**Gebühren und Zinsen buchen:** Sie sind keine Rechnung und erhöhen nicht die Forderung. Zahlt der Kunde mehr als die Rechnung, ordnest du im Bankabgleich die Rechnung und den Rest als **Mahngebühren und Verzugszinsen** zu. Gebucht wird Bank an 2650 bzw. 7100 „Sonstige Zinsen und ähnliche Erträge“, ohne Umsatzsteuer (Schadensersatz, kein Entgelt). Zur Zuordnung in der EÜR siehe [Bruttomethode](auswertungen.md#bruttomethode). Hat der Kunde nur zu viel überwiesen und bekommt es zurück, ist der Rest eine [Überzahlung](bank.md#überzahlung-eines-kunden).

Jede Mahnung lässt sich auf der Seite der Rechnung **per E-Mail** schicken, mit dem PDF der Mahnung im Anhang (siehe [Per E-Mail versenden](rechnungen.md#per-e-mail-versenden)). Daneben steht [**Teilen**](rechnungen.md#teilen), wenn dein Browser das kann.

### Zahlungserinnerungen vorbereiten lassen

Bei Kunden, die eine Rechnung gern übersehen, legt Haben dir die Zahlungserinnerung fertig zur Freigabe vor. Ohne deinen Klick geht nichts hinaus.

1. Schalte beim Kunden unter [Weitere Angaben](kontakte.md) **Zahlungserinnerungen vorbereiten** ein. Ab Werk ist das aus.
2. Ist eine seiner Rechnungen 7 Tage überfällig, steht sie unter **Rechnungen › Mahnwesen › Zahlungserinnerungen freigeben**, mit Empfänger und offenem Betrag. **Zu erledigen** auf der Übersicht nennt die Zahl. Die Tage änderst du unter **Einstellungen › Firma › Mahnwesen**.
3. Wähle ab, was nicht hinausgehen soll, und sende den Rest gesammelt.

Gesendet wird die erste Stufe mit den Texten und der E-Mail-Vorlage der Zahlungserinnerung, ohne Gebühr, Verzugspauschale und Zinsen, mit der Zahlungsfrist aus den Einstellungen. Sie geht an die Adresse, an die Haben die Rechnung zuletzt geschickt hat. An der Rechnung steht sie wie jede andere, mit dem Zusatz „von Haben vorbereitet“. Alle weiteren Stufen erstellst du selbst.

Haben hält eine Erinnerung an und nennt den Grund, wenn

- im Bankabgleich ein Eingang wartet, der zur Rechnung passen kann, oder irgendeiner vom Kunden, auch über einen anderen Betrag oder erst vorgemerkt,
- das Konto auf der Rechnung nicht im Bankabgleich ist oder dort Umsätze fehlen: Vom Rechnungsdatum bis vor höchstens drei Tagen müssen sie ohne Lücke da sein. Umsätze von Hand und gefilterte Exporte zählen nicht. Nennt eine Datei weder Zeitraum noch Saldo, etwa von N26, C24 oder der Commerzbank, zählen ihr erster und letzter Umsatz; ob zwischen zwei solchen Dateien eine fehlt, erkennt Haben nicht,
- Haben die Rechnung nicht per E-Mail gesendet hat,
- die Rechnung vom Mahnen [ausgenommen](#vom-mahnen-ausnehmen), abgetreten, als bereits bezahlt ausgestellt oder in fremder Währung ist oder per Lastschrift eingezogen wird.

Beim Senden prüft Haben jede Rechnung noch einmal. Ist inzwischen eine Zahlung da oder haben sich Betrag oder Empfänger geändert, geht diese Erinnerung nicht hinaus. Haben bereitet je Rechnung höchstens eine vor, und keine, wenn es schon eine Mahnung gibt, auch eine aus der bisherigen Buchhaltung.

Scheitert der Versand, steht sie mit dem Grund unter **Nicht gesendet**, und beim nächsten Versuch geht dieselbe hinaus. Wurde der Versand unterbrochen, weiß Haben nicht, ob die E-Mail ankam: Diese wählst du selbst aus, nachdem du im Postfach nachgesehen hast. Ist der letzte Tag der Frist erreicht, steht sie unter **Angehalten**, und du mahnst von Hand.

### Vom Mahnen ausnehmen

Beanstandet der Kunde eine Rechnung oder hat er die Zahlung zugesagt, nimmst du sie vom Mahnen aus: in der Liste im Menü **⋯** der Zeile oder auf der Seite der überfälligen Rechnung mit **Nicht mahnen bis …**, mit Datum und kurzem Grund.

- Die Rechnung bleibt offen und überfällig und zählt überall weiter mit. Gebucht wird nichts, die Voranmeldung ändert sich nicht.
- Bis einschließlich des Datums steht sie im Mahnwesen unter **Vom Mahnen ausgenommen**, mit Datum und Grund statt der letzten Mahnung. Es entsteht keine Mahnung, auch nicht als Entwurf oder über die [REST-API](api-mahnen.md), und eine vorhandene geht nicht per E-Mail hinaus.
- Am Tag danach ist sie von selbst wieder dabei. **Aufheben** geht jederzeit.
- Der Grund ist nur intern und steht auf keinem Schreiben. Setzen und Aufheben stehen im Änderungsprotokoll.
