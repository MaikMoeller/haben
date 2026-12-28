---
title: "Rechnungen und Belege im Dokumentenarchiv ablegen"
description: >-
  Festgeschriebene Rechnungen und auf Wunsch Eingangsdokumente schickt Haben als Kopie an ein Dokumentenarchiv
  wie Paperless-ngx oder Belegt; Belege aus dem Archiv kommen über die REST-API.
---

# Dokumentenarchiv

Wer alle Geschäftsunterlagen in einem Dokumentenarchiv sammelt, bekommt die eigenen Ausgangsrechnungen dort ohne Handgriff hinein: Haben schickt jede festgeschriebene Rechnung, Stornorechnung und Rechnungskorrektur einmal als Kopie an eine Adresse. Das Original bleibt in Haben, versiegelt und mit seinem SHA-256 ([Was beim Festschreiben passiert](rechnungen.md#was-beim-festschreiben-passiert)); das Archiv hat eine zweite Kopie. Auf Wunsch gehen auch die [Eingangsdokumente](#eingangsdokumente) mit.

Den umgekehrten Weg, Eingangsrechnungen aus dem Archiv nach Haben, geht das Archiv über die [REST-API](api.md#belege). Für jedes Archiv gilt dasselbe, keines bekommt eine eigene Anbindung ([Bewusst nicht](roadmap.md#bewusst-nicht)).

## Einrichten

Unter **Einstellungen › Export › Ablage im Dokumentenarchiv**:

| Feld | Bedeutung |
| --- | --- |
| Adresse | Die Adresse, an die das Archiv neue Dokumente annimmt, mit `https://` (oder `http://` im eigenen Netz) |
| Feld für die Datei | Name des Formularfelds mit der Datei, wie ihn das Archiv erwartet |
| Kopfzeile, Wert der Kopfzeile | Die Anmeldung, meist `Authorization` mit einem Token. Leer gelassen bleibt der gespeicherte Wert ([Sicherheit](#sicherheit)) |
| Zusatzfelder | Bis zu 10 feste Felder, die mitgehen, etwa ein Titel. Im Wert ersetzt Haben `{nummer}`, `{art}` (Rechnung, Stornorechnung, …), `{datum}` (Datum des Dokuments als JJJJ-MM-TT), `{kunde}` (Kunde oder Lieferant) und `{dateiname}` (`Rechnung-<Nummer>-<Betrieb>.pdf`, bei XML `Rechnung-<Nummer>-cii-<Betrieb>.xml` bzw. mit `-ubl-`; Eingangsdokumente behalten ihren Namen) |
| Datei | **E-Rechnung im Original**: das ZUGFeRD-PDF bzw. bei XRechnung das XML. **Immer das PDF**: für Archive, die kein XML annehmen |
| Link zum Dokument | Optional. Antwortet das Archiv mit JSON und einer `id`, setzt Haben sie für `{id}` ein und zeigt an der Rechnung **Im Archiv öffnen** |

Adresse, Kopfzeile und Zusatzfelder speicherst du nur in den ersten fünf Minuten nach der Anmeldung, ebenso das Einschalten der Eingangsdokumente; danach meldest du dich ab und wieder an.

Übertragen wird, was ab dem Speichern der Adresse festgeschrieben wird, nicht der Bestand davor. Ausschalten pausiert nur: Nach dem Wiedereinschalten gehen auch die Rechnungen aus der Pause ins Archiv. Erst eine neue Adresse beginnt neu. Rechnungen, die ein Umzug aus einem anderen Programm übernommen hat, liegen schon dort und gehen nicht mit.

### Paperless-ngx

| Feld | Wert |
| --- | --- |
| Adresse | `https://paperless.example/api/documents/post_document/` (mit dem Schrägstrich am Ende, sonst leitet Paperless weiter) |
| Feld für die Datei | `document` |
| Kopfzeile | `Authorization`, Wert `Token <Token>` (das API-Token aus dem Profil des Kontos in Paperless; das Konto braucht das Recht, Dokumente hinzuzufügen) |
| Zusatzfelder | `title` = `{art} {nummer} · {kunde}` |
| Datei | Immer das PDF: Paperless-ngx nimmt kein XML an |
| Link zum Dokument | leer lassen |

Paperless verarbeitet ein Dokument erst nach der Annahme und antwortet nur mit der Kennung dieser Aufgabe. Haben zeigt deshalb „Übertragen“ ohne Link; ob Paperless das Dokument danach angelegt hat, steht in dessen Liste der Aufgaben.

### Belegt

[Belegt](https://belegt.store) ist das Dokumentenarchiv aus der Speicherstadt, wie Haben Open Source und selbst gehostet: E-Mails, E-Rechnungen und Scans mit OCR, im GoBD-Modus unveränderbar bis zum Ende der Aufbewahrungsfrist.

| Feld | Wert |
| --- | --- |
| Adresse | `https://belegt.example/api/dokumente` |
| Feld für die Datei | `datei` |
| Kopfzeile | `Authorization`, Wert `Bearer belegt_…`; ein Token mit dem Recht „schreiben“ unter **Quellen und Schnittstellen** in Belegt |
| Datei | E-Rechnung im Original |
| Link zum Dokument | `https://belegt.example/dokumente/{id}` |

Belegt antwortet mit dem neuen Dokument samt `id`, an der Rechnung steht dann der Link.

## Eingangsdokumente

Mit **Auch Eingangsdokumente ablegen** schickt Haben beim Eingang auch, was bei ihm ankommt; der Schalter ist zunächst aus. Er gilt nur, solange die Ablage selbst eingeschaltet ist.

| Dokument | `{art}` | Wann |
| --- | --- | --- |
| Belege aus Upload, Mail-Eingang und REST-API ohne externe Referenz | Beleg | beim Eingang, nicht erst beim Buchen |
| Bescheide und andere Dokumente aus dem ELSTER-Postfach, ohne Testdaten | Bescheid | nach dem Abruf |
| Verträge der Dauerbelege | Vertrag | beim Anlegen und beim Austauschen der Datei |
| Anhänge an Rechnungen und Angeboten | Anhang | erst mit dem Festschreiben, vorher lassen sie sich austauschen; nachgereichte sofort |

- Gesendet wird, was ab dem Einschalten ankommt. Eine Datei, die vorher schon in Haben lag, bleibt Bestand, auch wenn du sie neu verwendest, etwa für einen Dauerbeleg aus einem alten Beleg. Ausschalten pausiert nur, wie bei den Rechnungen.
- Gesendet wird sofort. Liest die KI ein PDF oder Foto erst danach aus, sind `{nummer}` und `{kunde}` leer und `{datum}` ist der Tag des Eingangs.
- Jede Datei geht einmal an dieselbe Adresse, auch wenn sie mehrfach in Haben liegt oder gelöscht und neu hochgeladen wird.
- Nicht gesendet wird ein Beleg mit [externer Referenz](api.md#belege), auch wenn er nicht aus dem Archiv stammt: Haben nimmt an, dass er dort schon liegt. Ebenso nichts aus einem Umzug aus einem anderen Programm. Schickt ein Werkzeug Belege ohne `externalSource`, gelten sie als neu; ein Ablauf im Archiv, der Dokumente an Haben zurückschickt, sollte die aus Haben auslassen.
- **Löschen wirkt nicht im Archiv.** Löschst du einen ungebuchten Beleg in Haben, bleibt die schon übertragene Kopie dort; mit Object Lock bis zum Ende der Sperre. Lad deshalb nichts hoch, was nicht ins Archiv darf.
- Nicht dabei sind die Dateien an Kontakten, SEPA-Mandaten, Kasse, Gesellschafterbeschlüssen und Direktbuchungen, Kontoauszüge sowie Ausgangsrechnungen aus dem Mail-Ordner.

## Wann und wie oft

Haben überträgt gleich nach dem Festschreiben, Stornieren oder Eingang im Hintergrund und danach stündlich, was noch fehlt, auch wiederkehrende Rechnungen. Erfolg ist jede Antwort mit einem Status 2xx; danach geht das Dokument nicht noch einmal an dieselbe Adresse. Schlägt es fehl, versucht Haben es stündlich erneut, bis zu 24 Versuche insgesamt, dieselbe Datei unter demselben Namen; **Jetzt übertragen** versucht es sofort, auch darüber hinaus, und **Speichern** setzt die Zählung zurück, etwa nach einem neuen Token.

Den Stand zeigen Rechnung ([Festgeschriebene Rechnung](rechnungen.md#festgeschriebene-rechnung)) und Beleg unter **Archiv**, die letzten Fehlschläge stehen auch in den Einstellungen. Ausschalten, Entfernen oder eine neue Adresse oder Anmeldung halten auch einen laufenden Durchgang vor der nächsten Datei an.

## Sicherheit

- Die Kopfzeile geht nur an die eingestellte Adresse. Einer Weiterleitung folgt Haben nicht, sie zählt als Fehler.
- Ein Token gehört in die Kopfzeile, nicht in die Adresse: Die Adresse steht im Klartext im Änderungsprotokoll.
- Der Wert der Kopfzeile liegt verschlüsselt in der Datenbank und erscheint weder in der Oberfläche noch im Änderungsprotokoll noch in der [Verfahrensdokumentation](verfahrensdokumentation.md); diese nennt nur den Server des Archivs.
- Geht nach der Übertragung die Antwort verloren, etwa durch einen Abbruch der Verbindung, wiederholt Haben die Übertragung, und das Archiv kann das Dokument zweimal haben.

[Zurück zur Übersicht](ueberblick.md)
