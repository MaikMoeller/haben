---
title: "REST-API: Rechnungen mahnen"
description: >-
  Überfällige Rechnungen aus einem eigenen Dienst mahnen, mit eigenem Recht, nur für die Quelle des Tokens und nie, solange
  eine passende Zahlung im Bankabgleich wartet.
---

# Rechnungen mahnen

Ein Dienst, der seine Rechnungen über die API anlegt, etwa eine eigene Abo-Plattform, mahnt sie damit auch, sobald sie überfällig sind. Haben erstellt die Mahnung wie unter [Mahnwesen](rechnungen-zahlung.md#mahnwesen), mit PDF im Briefbogen und auf Wunsch per E-Mail. Gebucht wird nichts. Im Änderungsprotokoll steht das Token. Adresse und Token stehen wie in den [Beispielen der REST-API](api.md#beispiele) in `HABEN` und `TOKEN`.

## Einrichten

`rechnungen:mahnen` liegt unter **Weitere Rechte** ([Einrichten](api.md#einrichten)). Mit ihm wählst du die **Quelle des Dienstes**, dieselbe `externalSource` wie beim [Festschreiben](api.md#festschreiben-und-versenden). Das Recht gilt nur für Rechnungen dieser Quelle und schließt `rechnungen:lesen` ein. Eine Rechnung aus einer anderen Quelle lehnt die API mit `403` ab, eine in Haben angelegte mit `422`.

## Mahnstand lesen

`GET /rechnungen/{id}/mahnungen` liefert mit `rechnungen:lesen`:

- `overdue`: überfällig wie unter Mahnwesen
- `open`: offener Betrag in Cent
- `overdueAmount`: davon heute überfällig, so viel wird gemahnt: `0`, solange nichts überfällig ist, sonst `open`, bei einer [Ratenzahlung](rechnungen-zahlung.md#ratenzahlung) nur die fehlenden Raten
- `nextLevel`: nächste Stufe, `null`, solange nichts überfällig oder die Rechnung ausgenommen ist
- `holdUntil`: bis einschließlich dieses Datums [vom Mahnen ausgenommen](rechnungen-zahlung.md#vom-mahnen-ausnehmen), sonst `null`; der Grund bleibt in Haben
- `waiting`: die Frist der letzten Mahnung läuft noch
- `data`: die Mahnungen aus Haben, neueste zuerst; `pdfUrl` an jeder liefert ihr PDF

## Mahnen

```sh
curl -s -X POST "$HABEN/rechnungen/5f3e…/mahnungen" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{ "level": 1, "senden": true }'
```

- `level`: 1 Zahlungserinnerung, 2 Mahnung, 3 letzte Mahnung. Eine frühere Stufe als die nächste geht wie in Haben nicht.
- Frist (heute plus die Frist aus den Einstellungen) und Mahngebühr der Stufe kommen aus den [Einstellungen](einrichtung.md#mahnwesen), Einleitung und Schluss aus dem [Standard-Textbaustein](rechnungen-texte.md#standard-je-belegart) der Stufe. `flatFee: true` setzt die Verzugspauschale an, `interest` (`geschaeftskunde`, `verbraucher`) die Verzugszinsen.
- `senden: true` schickt die Mahnung mit der Vorlage der Stufe und dem PDF an den Kunden. Ohne E-Mail-Zugang oder Adresse kommt `422`; keine Mahnung entsteht oder geht hinaus. `versand` in der Antwort wie beim [Festschreiben](api.md#festschreiben-und-versenden).
- Jede Stufe entsteht höchstens einmal, bei einer Ratenzahlung einmal je Forderung: Sind die gemahnten Raten bezahlt, beginnt die nächste verpasste wieder bei Stufe 1. Gibt es die Stufe schon, kommt sie mit `gemahnt: false` zurück, und eine Mail geht nur, solange zu ihr noch keine erfolgreich gegangen ist, die Rechnung offen ist, ihre Frist noch läuft und es keine höhere Stufe gibt; sonst kommt `422`. Auch bei gleichzeitigen Aufrufen geht nur eine.

Ist die Rechnung vom Mahnen ausgenommen, kommt `422` mit dem Datum, auch für eine vorhandene Stufe. Ist sie nicht fällig oder nichts mehr offen, kommt `422`; bei einer vorhandenen Stufe nur, wenn noch eine Mail gehen soll. Für Mahnungen gibt es keinen Webhook.

## Zahlung im Bankabgleich

Offen ist eine Rechnung für Haben, bis ihr eine Zahlung zugeordnet ist. Liegt im [Bankabgleich](bank.md) ein noch nicht zugeordneter Eingang, der zur Rechnung passt, mahnt die API nicht und antwortet mit `422`. Ein Eingang passt, wenn

- die Rechnungsnummer im Verwendungszweck steht, gleich mit welchen Trennzeichen, bei einer übernommenen Rechnung auch ihr Verwendungszweck, oder
- er genau den offenen Betrag hat, bei einer Ratenzahlung auch den einer Rate oder die Summe der überfälligen, auch vor dem Rechnungsdatum (ein Dienst, der im Voraus einzieht).

Das gilt für eine neue Stufe ebenso wie für das spätere Senden einer vorhandenen. Ordne den Eingang zu, dann geht es weiter. Ein Eingang über denselben Betrag von jemand anderem hält die Mahnung ebenfalls auf; lieber eine Mahnung später als eine an jemanden, der schon gezahlt hat.
