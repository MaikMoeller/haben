---
title: "REST-API: Haben mit eigenen Werkzeugen verbinden"
description: >-
  Die REST-API von Haben einschalten, Tokens und Rechte vergeben und sehen, was sie bei Kontakten, Belegen,
  Rechnungen und Bankumsätzen kann.
---

# REST-API

Über die REST-API legen eigene Werkzeuge und Automationen Kontakte, Rechnungs- und Angebotsentwürfe und festgeschriebene Auftragsbestätigungen in Haben an, etwa eine Automation, die Bestellungen aus Etsy oder eBay holt. Haben bekommt dafür keine eigene Bestellverwaltung: Die Bestellung bleibt auf der Plattform, Haben schreibt die Rechnung dazu.

Schreibt ein anderes Programm die Rechnung selbst, liefert es sie [zum Übernehmen](api-weitere-rechnungen.md#ausgangsrechnungen-aus-einem-fremdsystem) ein. Ebenso liefern eigene Werkzeuge, Dokumentenarchive und Skripte Eingangsbelege an Haben, die dort unter **Belege** als „Zu prüfen“ landen.

Die Oberfläche einer solchen Automation kannst du als [eigene Seite](eigene-seiten.md) ins Menü von Haben hängen.

Für n8n gibt es einen [Community-Node](webhooks.md#n8n).

Die API **bucht nur mit eigenen Rechten**: Einen Entwurf aus der API prüfst du in Haben und schreibst ihn dort fest; erst dann bekommt die Rechnung Nummer, PDF und Buchung. Ausgenommen sind Entwürfe einer freigegebenen Quelle: bereits bezahlte und, nur mit dem Haken dafür am Token, auch unbezahlte, Abschlags- und Schlussrechnungen nie ([Festschreiben und versenden](api-festschreiben.md#festschreiben-und-versenden)).

[Auftragsbestätigungen](api-angebote.md#auftragsbestätigungen) bekommen dagegen direkt Nummer und PDF, ohne Buchung.

[Lieferscheine zur Rechnung](api-lieferscheine.md#lieferschein-zur-rechnung) aus einer freigegebenen Quelle schreibt ein Token mit eigenem Recht fest. Überfällige Rechnungen einer freigegebenen Quelle [mahnt](api-mahnen.md) ein Token mit eigenem Recht, ohne zu buchen.

Storno, Korrektur und alles, was an ELSTER geht, bleiben ein Klick in Haben. Ein Beleg aus der API wird erst gebucht, wenn du ihn in Haben geprüft hast oder ein Token mit `belege:buchen` ihn [bucht](api-buchen.md), mit denselben Prüfungen wie in Haben.

| Bereich | Was die API kann |
| --- | --- |
| Kontakte | auflisten und suchen, auch über eine [externe Referenz](api-kontakte.md#externe-referenz-am-kontakt), lesen, anlegen, ändern ([löschen](kontakte.md#archivieren-und-löschen) nur in Haben), mit [Tags](api-kontakte.md#tags-am-kontakt), [Zahlungen je Kontakt lesen](api-kontakte.md#zahlungen-je-kontakt); [Kundennummernkreis](api-weitere-rechnungen.md#nummernkreise) lesen |
| Lastschriftmandate | [je Kunde lesen, mit Status am Stichtag, anlegen und widerrufen](api-kontakte.md#lastschriftmandate); nicht ändern oder löschen |
| Rechnungen | alle lesen, auch festgeschriebene, mit [PDF](api-festschreiben.md#pdf-festgeschriebener-rechnungen-und-angebote); Entwürfe anlegen, ändern und löschen, solange sie Entwurf sind, auch als [Abschlags- und Schlussrechnung](api-abschlaege.md#abschlags--und-schlussrechnung) (festschreiben nur in Haben), und ihnen [PDFs anhängen](api-abschlaege.md#anhänge-an-rechnungsentwürfen); Entwürfe einer freigegebenen Quelle [festschreiben und versenden](api-festschreiben.md#festschreiben-und-versenden), bereits bezahlte und mit dem Haken am Token auch unbezahlte; [melden, wann sie verschickt wurden](api-festschreiben.md#versand-melden); ihren [Mahnstand](api-mahnen.md#mahnstand-lesen) lesen und sie [mahnen](api-mahnen.md); den [Nummernkreis](api-weitere-rechnungen.md#nummernkreise) lesen |
| Ausgangsrechnungen aus einem Fremdsystem | [PDF oder E-Rechnung in XML einliefern](api-weitere-rechnungen.md#ausgangsrechnungen-aus-einem-fremdsystem), auch ein Storno oder eine Rechnungskorrektur (nur als E-Rechnung), und den Stand lesen; übernommen und gebucht wird in Haben |
| Wiederkehrende Rechnungen | [Vorlagen lesen, anlegen, ändern und löschen](api-weitere-rechnungen.md#wiederkehrende-rechnungen); an jeder Rechnung steht, aus welcher Vorlage sie entstand |
| Angebote | alle lesen, auch festgeschriebene, mit [PDF](api-festschreiben.md#pdf-festgeschriebener-rechnungen-und-angebote), der Antwort des Kunden und der Rechnung daraus; [Entwürfe](api-angebote.md#angebotsentwürfe) anlegen, ändern und löschen, solange sie Entwurf sind; aus einem festgeschriebenen Angebot einen [Rechnungsentwurf](api-angebote.md#rechnung-aus-einem-angebot) anlegen |
| Auftragsbestätigungen | [festschreiben, suchen, lesen und PDF herunterladen](api-angebote.md#auftragsbestätigungen); [Rechnungsentwürfe](api-angebote.md#rechnung-zur-auftragsbestätigung) dazu anlegen |
| Lieferscheine | [Entwürfe zu einer Auftragsbestätigung, zu einer Rechnung oder ohne beides anlegen, ändern und löschen, alle lesen und PDF herunterladen](api-lieferscheine.md#lieferscheine); Entwürfe zur Rechnung aus einer freigegebenen Quelle [festschreiben](api-lieferscheine.md#lieferschein-zur-rechnung), sonst wird in Haben festgeschrieben |
| Belege | hochladen (landen als „Zu prüfen“), auflisten und lesen, ob sie schon geprüft und gebucht sind; mit eigenen Rechten [ihre Datei herunterladen](api-belege.md#datei-herunterladen), sie [ändern und buchen](api-buchen.md); nicht löschen oder stornieren |
| Artikel | Katalogartikel auflisten, suchen, lesen, anlegen und ändern |
| Leistungen | Zeiteinträge je Kunde auflisten, lesen, anlegen (mit Kennung wiederholbar) und löschen, etwa aus Kimai |
| Bank | [Umsätze mit ihrem Zuordnungsstand lesen](api-bankumsaetze.md); [Umsätze liefern](api-bankimporte.md#bankumsätze), in eine am Konto freigegebene Quelle, und die Quellen mit ihrem Stand lesen; nichts zuordnen |
| Kontoauszüge | [als Datei hochladen](api-kontoauszuege.md); sie landen als Entwurf, festgeschrieben wird in Haben |
| Übersicht | [Stand auf einen Blick und offene Posten](api-uebersicht.md) lesen, für die Anzeige in eigenen Programmen |
| Webhooks | [Ereignisse melden](webhooks.md), etwa „Rechnung bezahlt“ an n8n; eigene Webhooks anlegen, lesen und löschen |

Die vollständige Beschreibung als OpenAPI 3.1 liefert Haben selbst unter `https://<deine Adresse>/api/v1/openapi.json`, ohne Token. Werkzeuge wie Swagger UI, Bruno oder Postman lesen sie ein. Ab dem ersten Release nach Version 0.19.1 hängt sie auch an jedem [GitHub-Release](https://github.com/Speicherstadt/haben/releases), als Datei `haben-openapi-X.Y.Z.json`.

## Wobei brauchst du Hilfe?

<div class="grid cards" markdown>

- :material-book-open-variant: **[Grundlagen](api-grundlagen.md)**

    Format, Einheiten, Fehler, Sicherheit.

- :material-code-tags: **[Beispiele](api-beispiele.md)**

    Anfragen, Ändern, Bestellungen.

- :material-domain: **[Kontakte](api-kontakte.md)**

    Referenzen, Felder, Mandate.

- :material-receipt-text-outline: **[Rechnungsentwürfe](api-rechnungen.md)**

    Zahlung, Steuer, Referenzen.

- :material-account-cash-outline: **[Rabatt und Abschläge](api-abschlaege.md)**

    Schlussrechnung, Zahlungen, Anhänge.

- :material-file-certificate-outline: **[Festschreiben](api-festschreiben.md)**

    Festschreiben, versenden, PDF.

- :material-file-document-edit-outline: **[Fremdsystem und Vorlagen](api-weitere-rechnungen.md)**

    Einliefern, Nummern, wiederkehrend.

- :material-book-edit-outline: **[Angebote und Aufträge](api-angebote.md)**

    Entwürfe, Bestätigungen, Rechnung dazu.

- :material-truck-outline: **[Lieferscheine](api-lieferscheine.md)**

    Entwürfe anlegen und festschreiben.

- :material-chart-box-outline: **[Artikel und Zeiten](api-leistungen.md)**

    Artikel, Kimai, Kosten, Anlagen.

- :material-file-document-edit-outline: **[Belege](api-belege.md)**

    Hochladen, lesen, OCR-Text.

- :material-map-outline: **[Dokumentenarchive](api-archiv.md)**

    Paperless-ngx, nur eine Kopie.

- :material-file-document-edit-outline: **[Belege buchen](api-buchen.md)**

    Ändern, buchen, Stapel.

- :material-receipt-text-outline: **[Mahnen](api-mahnen.md)**

    Überfällige Rechnungen mahnen.

- :material-chart-box-outline: **[Übersicht](api-uebersicht.md)**

    Offene Posten lesen.

- :material-bank-outline: **[Bankumsätze lesen](api-bankumsaetze.md)**

    Umsätze und fehlende Belege.

- :material-bank-outline: **[Bankimporte](api-bankimporte.md)**

    Umsätze an Haben liefern.

- :material-bank-outline: **[Kontoauszüge](api-kontoauszuege.md)**

    Auszüge als Datei hochladen.

</div>

## Einrichten

1. **Einstellungen › KI-Assistenten und API** öffnen und **Zugang für KI-Assistenten und API einschalten**.
2. Unter **API-Tokens** einen Namen vergeben (z. B. „Shop-Automation“), die Gültigkeit wählen (30 Tage, 90 Tage oder ein Jahr) und unter **Rechte** je Bereich nur die nötige Stufe wählen. Für Bestellungen sind das unter **REST-API** meist **Kontakte** → *Schreiben* und **Rechnungen** → *Entwürfe*; den Schalter unter **KI-Assistent (MCP)** stellst du dann auf *Aus*.
3. **Token anlegen** und das Token sofort kopieren: Haben speichert nur seinen SHA-256-Hash und zeigt es nie wieder an. Anlegen geht nur in den ersten fünf Minuten nach der Anmeldung; danach meldest du dich ab und wieder an.

Es sind dieselben Tokens wie für die [KI-Assistenten](ki-assistenten.md); was ein Token darf, sagen allein seine Rechte. Anlegen und widerrufen kann sie nur ein Inhaber, nicht der [Zugang der Steuerberatung](steuerberatung.md).

Jedes Werkzeug sollte sein eigenes Token bekommen. **Widerrufen** sperrt es sofort, den Zugang ausschalten sperrt alle auf einmal; abgelaufene und widerrufene bleiben in der Liste, und wer ein Token angelegt oder widerrufen hat, steht im Änderungsprotokoll.

| Recht | Erlaubt |
| --- | --- |
| `kontakte:lesen` | `GET /kontakte`, `GET /kontakte/{id}`, `GET /kontakte/nummernkreis`, `GET /tags` |
| `kontakte:schreiben` | dazu `POST /kontakte`, `PATCH /kontakte/{id}` |
| `mandate:lesen` | `GET /kontakte/{id}/mandate`, `GET /mandate/{id}` |
| `mandate:schreiben` | dazu `POST /kontakte/{id}/mandate`, `POST /mandate/{id}/widerruf` |
| `rechnungen:lesen` | `GET /kontakte/{id}/zahlungen`, `GET /rechnungen`, `GET /rechnungen/{id}`, `GET /rechnungen/{id}/pdf`, `GET /rechnungen/{id}/mahnungen` samt PDF, `GET /rechnungen/{id}/anhaenge`, `GET /rechnungen/nummernkreis`, `GET /rechnungen/wiederkehrend`, `GET /rechnungen/wiederkehrend/{id}` |
| `rechnungen:entwuerfe` | dazu `POST /rechnungen`, `PATCH /rechnungen/{id}`, `DELETE /rechnungen/{id}`, `POST /rechnungen/{id}/anhaenge`, `DELETE /rechnungen/{id}/anhaenge/{anhangId}`, `POST /angebote/{id}/rechnung`, `POST /auftragsbestaetigungen/{id}/rechnung` |
| `rechnungen:festschreiben` | alles von `rechnungen:lesen`, dazu `POST /rechnungen/{id}/festschreiben` (nur Entwürfe der gewählten Quelle, keine Abschlags- und Schlussrechnungen; unbezahlte nur mit **Auch unbezahlte Entwürfe festschreiben**) |
| `rechnungen:mahnen` | alles von `rechnungen:lesen`, dazu `POST /rechnungen/{id}/mahnungen` (nur Rechnungen der gewählten Quelle, [Mahnen](api-mahnen.md)) |
| `rechnungen:extern` | `POST /rechnungen/extern`, `GET /rechnungen/extern`, `GET /rechnungen/extern/{id}`, `POST /rechnungen/extern/{id}/versendet`, `GET /rechnungen/nummernkreis` |
| `rechnungen:versand-melden` | alles von `rechnungen:lesen`, dazu `POST /rechnungen/{id}/versendet` ([Versand melden](api-festschreiben.md#versand-melden)) |
| `rechnungen:vorlagen-anlegen` | `POST /rechnungen/wiederkehrend` |
| `rechnungen:vorlagen-bearbeiten` | `PATCH /rechnungen/wiederkehrend/{id}`, `DELETE /rechnungen/wiederkehrend/{id}` |
| `angebote:lesen` | `GET /angebote`, `GET /angebote/{id}`, `GET /angebote/{id}/pdf` |
| `angebote:entwuerfe` | dazu `POST /angebote`, `PATCH /angebote/{id}`, `DELETE /angebote/{id}` |
| `auftragsbestaetigungen:lesen` | `GET /auftragsbestaetigungen`, `GET /auftragsbestaetigungen/{id}`, `GET /auftragsbestaetigungen/{id}/pdf` |
| `auftragsbestaetigungen:anlegen` | dazu `POST /auftragsbestaetigungen` |
| `lieferscheine:lesen` | `GET /lieferscheine`, `GET /lieferscheine/{id}`, `GET /lieferscheine/{id}/pdf` |
| `lieferscheine:entwuerfe` | dazu `POST /lieferscheine`, `PATCH` und `DELETE /lieferscheine/{id}` |
| `lieferscheine:festschreiben` | alles von `lieferscheine:lesen`, dazu `POST /lieferscheine/{id}/festschreiben` (nur Entwürfe der gewählten Quelle, die zu einer Rechnung gehören) |
| `belege:lesen` | `GET /belege`, `GET /belege/{id}` |
| `belege:anlegen` | dazu `POST /belege` |
| `belege:dateien` | Lesen wie `belege:lesen`, dazu `GET /belege/{id}/datei` |
| `belege:bearbeiten` | Lesen wie `belege:lesen`, dazu `PATCH /belege/{id}` |
| `belege:buchen` | Lesen wie `belege:lesen`, dazu `GET /belege/{id}/buchungsvorschau`, `POST /belege/{id}/buchen` |
| `anlagen:lesen` | `GET /anlagen`, `GET /anlagen/{id}` |
| `ist-kosten:lesen` | `GET /ist-kosten` ([gebuchte Ist-Kosten](api-leistungen.md#gebuchte-ist-kosten)) |
| `artikel:lesen` | `GET /artikel`, `GET /artikel/{id}` |
| `artikel:schreiben` | dazu `POST /artikel`, `PATCH /artikel/{id}` |
| `leistungen:lesen` | `GET /leistungen`, `GET /leistungen/{id}` |
| `leistungen:schreiben` | dazu `POST /leistungen`, `DELETE /leistungen/{id}` |
| `bank:lesen` | `GET /bankumsaetze`, `GET /bankumsaetze/{id}` |
| `bank:importieren` | `GET /bankquellen`, `POST /bankimporte` |
| `kontoauszuege:anlegen` | `POST /kontoauszuege` ([Kontoauszüge](api-kontoauszuege.md)) |
| `uebersicht:lesen` | `GET /uebersicht`, `GET /offene-posten` |
| `webhooks:verwalten` | eigene [Webhooks](webhooks.md) anlegen, lesen, testen und löschen; jedes Ereignis braucht dazu sein Leserecht |
| `haben:lesen`, `haben:entwuerfe`, `haben:bankabruf` | nur die Werkzeuge über [MCP](ki-assistenten.md), nicht die REST-API |
| `adressbuch:lesen` | nur das [Adressbuch am Handy](adressbuch.md#adressbuch-am-handy) unter `/api/carddav/`, mit dem Token als Passwort; nicht die REST-API |

„Dazu“ bedeutet, dass das Recht auch die Lesezugriffe der Zeile darüber erlaubt. Ein Token ohne das nötige Recht bekommt `403`.

`rechnungen:festschreiben`, `rechnungen:mahnen` und `lieferscheine:festschreiben` liegen unter **Weitere Rechte**. Mit ihnen wählst du unter **Quelle des Dienstes** die `externalSource`, etwa `ebay`; sie gilt für alle drei Rechte des Tokens. Zur Wahl stehen nur Quellen, aus denen es schon Rechnungen oder Lieferscheine gibt; lege also zuerst mit einem anderen Token einen Entwurf an.

Gib dem Festschreiben ein eigenes Token, getrennt vom Token für die Entwürfe: So kannst du es einzeln widerrufen. Der Haken **Auch unbezahlte Entwürfe festschreiben** unter **Quelle des Dienstes** ist ohne Zutun aus ([Unbezahlte Entwürfe](api-festschreiben.md#unbezahlte-entwürfe)).

Ebenfalls unter **Weitere Rechte** liegen `belege:dateien`, `belege:bearbeiten` und `belege:buchen`. Keines davon schließt ein anderes oder `belege:anlegen` ein. Alle drei schließen `belege:lesen` ein; die Zeile **Belege** zeigt dann mindestens **Lesen**. Zum Entziehen entfernst du den Haken; hast du in der Zeile selbst **Lesen** oder **Hochladen** gewählt, stellst du sie auch auf **Aus**.
