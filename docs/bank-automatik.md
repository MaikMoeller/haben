---
title: "Zahlungen und Umbuchungen automatisch zuordnen"
description: >-
  Eindeutige Zahlungseingänge und Überträge zwischen eigenen Konten ohne Klick buchen: Haken, Bedingungen und
  Aufheben.
---

# Automatisch zuordnen

Hier steht, was Haben ohne Klick bucht, wenn du den Haken am Konto einschaltest.

## Eindeutige Zahlungseingänge automatisch zuordnen

Den Haken setzt du unter [**Name und Zweck …**](bank-konto-einstellungen.md#name-und-zweck). Ohne ihn bucht Haben so nichts von selbst.

- **Bankkonto:** **Eindeutige Zahlungseingänge und Rücklastschriften automatisch zuordnen**
- **[Zahlungsdienstleister](bank-gebuehren.md#zahlungen-automatisch-zuordnen):** **Eindeutige Zahlungseingänge automatisch zuordnen**
- Am Privatkonto und an der Kreditkarte gibt es ihn nicht, auf einem [stillgelegten Konto](bank-konto-entfernen.md#konto-stilllegen) wirkt er nicht mehr.

Haben bestätigt dann nach jedem Abruf oder Import und einmal je Stunde die Vorschläge, bei denen nichts zu entscheiden ist, auf demselben Weg wie [**… bestätigen**](bank-umsatzliste.md#vorschläge-bestätigen), mit derselben Buchung und denselben Sperren. Dafür muss alles zutreffen:

- ein Zahlungseingang in Euro, noch ganz offen und nie zugeordnet gewesen, nicht von einer [externen Quelle](bank-verbinden.md#externe-quelle) über die REST-API geliefert;
- sein Betrag ist genau der offene Betrag einer festgeschriebenen Ausgangsrechnung in Euro, ohne Skonto, Kursdifferenz, Teilzahlung oder offene Korrektur;
- der Umsatz nennt die Rechnung:
    - Der Verwendungszweck enthält die ganze Rechnungsnummer oder den Verwendungszweck der Rechnung (ab acht Buchstaben oder Ziffern, an keiner anderen offenen Rechnung), ohne Buchstaben oder Ziffern direkt davor oder danach (`RE-1001` zählt in „Rechnung re 1001“, nicht in „Ware 1001“ oder „RE-10012“).
    - Oder der Umsatz trägt die Referenz einer [Lastschrift aus Haben](bank-lastschriften.md#lastschriften-aus-haben).
    - IBAN und Name allein reichen nicht. Die Bestellnummer reicht nur beim Zahlungsdienstleister.
- nennt der Verwendungszweck nur die Rechnungsnummer, gehört sie dort an mindestens einer Stelle zu nichts anderem („Rechnung 2026-001 zu Angebot AN-2026-001“ zählt):
    - Ein Kürzel oder Wort, das mit Binde- oder Unterstrich davor hängt, steht für eine Rechnung. Für die Rechnung `2026-001` zählt `RE-2026-001`, nicht `AN-2026-001` oder `WC-2026-001`, für die Rechnung `1001` auch nicht `AN-2026-1001`.
    - Hat die Nummer keine Buchstaben, steht direkt davor auch sonst kein Wort für etwas anderes. Solche Wörter sind:

        - Angebot, Kostenvoranschlag, Auftrag, Auftragsbestätigung, Bestellung, Lieferschein, Vertrag oder Projekt, auch am Ende eines längeren Worts („Rahmenauftrag“, nicht aber Dauer-, Zahlungs- oder Überweisungsauftrag);
        - ebenso Kunde oder Kundennummer;
        - übliche Kürzel wie `AN`, `KVA`, `PO` oder `Kd.`;
        - und die englischen Wörter dafür.

        „Zahlung 2026-001“ zählt, „Angebot 2026-001“ nicht, für die Rechnung `1001` auch nicht „Angebot 2026-1001“;
- kein anderer offener Posten hat denselben Betrag oder ist ebenfalls genannt;
- das Konto hat ihn nicht schon zurückgebucht: kein Abgang über denselben Betrag am selben Tag oder später, bei einer Rückgabe durch die Bank auch über mehr (Entgelt), der die Rechnung nennt oder sich laut Abruf auf diese Zahlung bezieht.

    - Ein Abgang an denselben Zahler zählt auch, solange er nicht zugeordnet ist und keine andere Rechnung nennt;
- sein Buchungstag liegt in keinem schon gemeldeten Zeitraum: keine gesendete oder [vermerkte](umsatzsteuer-abgeben.md#abgabe-außerhalb-von-haben-vermerken) Voranmeldung für den Monat oder das Quartal, keine gesendete oder [vermerkte](jahreserklaerung-vermerken.md#abgabe-außerhalb-von-haben-vermerken) Jahreserklärung, kein abgeschlossenes Jahr.

    - Von Hand kannst du dorthin buchen, außer in ein abgeschlossenes Jahr, brauchst dann aber eine [berichtigte Anmeldung](umsatzsteuer-abgeben.md#berichtigte-anmeldung); ohne Klick bleibt der Umsatz ein Vorschlag, und die [Überwachung](installation-ueberwachung.md) meldet ihn einmal.

Von zwei offenen Zahlungen derselben Rechnung zählt die ältere, auch auf einem anderen Konto; darf nur eine Person sie zuordnen, etwa weil dort der Haken fehlt, bleiben beide Vorschläge. Ging eine der beiden als Erstattung zurück, zählt die erste, nach einer Rücklastschrift keine.

An einem Bankkonto bucht derselbe Haken auch eindeutige [Rücklastschriften](bank-lastschriften.md#rücklastschrift-automatisch-zuordnen).

Alles andere bleibt ein Vorschlag für dich, auch Belege, [Dauerbelege](bank-dauerbelege.md) und Buchungen ohne Rechnung. Eigene Haken gibt es für [Umbuchungen zwischen deinen Konten](#umbuchungen-automatisch-zuordnen) und [PayPal-Gebühren](bank-paypal.md#paypal-gebühren-automatisch-buchen).

Die IBAN des Zahlers hinterlegt Haben dabei nicht am Kontakt: Sonst änderte jeder, der Nummer und Betrag einer Rechnung kennt, die Stammdaten des Kunden.

## Was du danach siehst

In der Liste steht unter dem Verwendungszweck **automatisch zugeordnet**, ebenso an der Zuordnung in den Details; im [Änderungsprotokoll](buchhaltung-unveraenderbar.md#änderungsprotokoll) trägt sie den Akteur `system:bank-zuordnung`, das Ein- und Ausschalten das Konto, das es getan hat.

[Aufheben](bank-aufheben.md) geht wie bei jeder Zuordnung; einen aufgehobenen Umsatz ordnet Haben nicht noch einmal von selbst zu. Ist die Rechnung damit bezahlt, meldet Haben [`rechnung.bezahlt`](webhooks.md) wie nach einer Zuordnung von Hand.

## Umbuchungen automatisch zuordnen

Überweist du zwischen deinen Konten, etwa jeden Monat die Umsatzsteuer aufs Steuerkonto, schaltest du unter [**Name und Zweck …**](bank-konto-einstellungen.md#name-und-zweck) **Umbuchungen zwischen eigenen Konten automatisch zuordnen** ein. Den Haken haben Geschäfts-, Steuer- und Rücklagenkonto; er wirkt nur, wenn ihn beide Konten haben.

Haben bucht dann beide Seiten als [Geldtransit](bank-vorschlaege-ohne-rechnung.md), sobald das Paar eindeutig ist:

- ein Abgang und ein Zugang in Euro über denselben Betrag, höchstens fünf Tage auseinander, beide noch ganz offen und nie zugeordnet gewesen;
- jede Seite nennt die IBAN des anderen Kontos;
- kein anderer Umsatz kommt als Gegenbuchung in Frage: Zwei gleich hohe Umbuchungen in denselben Tagen bleiben Vorschläge;
- keine offene Rechnung und kein offener Beleg passt als [Vorschlag](bank-vorschlaege.md), etwa weil der Betrag gleich ist oder der Verwendungszweck die Rechnungsnummer nennt;
- kein Umsatz steht unter [Dublettenverdacht](bank-dubletten.md#dubletten), hat einen ungeklärten [Konflikt](bank-abruf.md#konflikt-klären) aus dem Bankabruf oder stammt von einer [externen Quelle](bank-verbinden.md#externe-quelle) über die REST-API, keiner liegt in einem schon gemeldeten Zeitraum, und keines der beiden Konten ist [stillgelegt](bank-konto-entfernen.md#konto-stilllegen).

Nach dem Einschalten bucht Haben auch ältere offene Paare, auf die das zutrifft. Zeitpunkt, Kennzeichen und Änderungsprotokoll sind wie bei den Zahlungseingängen. [Aufheben](bank-aufheben.md) musst du jede Seite einzeln, sonst bleibt auf dem Geldtransitkonto ein Saldo stehen.
