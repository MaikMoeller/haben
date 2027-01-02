---
title: "Webhooks: Ereignisse aus Haben an n8n und andere Werkzeuge"
description: >-
  Haben meldet Ereignisse wie „Rechnung bezahlt“ signiert an eine Adresse, etwa an n8n.
  Ereignisse, Signatur, Zustellung, Webhooks über die REST-API.
---

# Webhooks

Ein Webhook meldet Ereignisse an eine Adresse, sobald sie in Haben passieren, etwa an n8n: Ein Workflow startet dann, wenn eine Rechnung bezahlt ist, statt die API regelmäßig abzufragen.

Webhooks legst du unter **Einstellungen → KI-Assistenten und API → Webhooks** an oder ein Werkzeug über die API.

Die Karte **Webhooks** erscheint, sobald der Zugang für KI-Assistenten und API eingeschaltet ist.

In den Einstellungen legst du einen Webhook nur in den ersten fünf Minuten nach der Anmeldung an; danach meldest du dich ab und wieder an. Pausieren, Fortsetzen und Löschen gehen immer.

| Ereignis | Wann | Lesen mit |
| --- | --- | --- |
| `rechnung.festgeschrieben` | eine Rechnung ist festgeschrieben, auch eine Stornorechnung | `rechnungen:lesen` |
| `rechnung.versendet` | Haben hat die Rechnung per E-Mail verschickt | `rechnungen:lesen` |
| `rechnung.bezahlt` | nichts mehr offen, egal ob über Bank (auch [automatisch zugeordnet](bank-automatik.md#eindeutige-zahlungseingänge-automatisch-zuordnen)), Kasse oder Verrechnung; einmal je Rechnung, bis zu etwa 15 Sekunden später; es geht an die Webhooks, die dann aktiv sind | `rechnungen:lesen` |
| `rechnung.zahlung` | eine Zahlung ist der Rechnung zugeordnet oder aufgehoben: Bank, Kasse, Verrechnung, Ausbuchung oder Rücklastschrift (auch [automatisch zugeordnet](bank-lastschriften.md#rücklastschrift-automatisch-zuordnen)); mehrere in etwa 15 Sekunden ergeben ein Ereignis. Gemeldet wird jede Rechnung, die die Zahlung unter [`payments`](api-abschlaege.md#zahlungen-einer-rechnung) nennt, bei einer Verrechnung also auch die Korrektur | `rechnungen:lesen` |
| `rechnung.storniert` | eine Rechnung ist storniert; `id` ist die stornierte Rechnung; eine [zurückgenommene Übernahme](rechnungen-fremdsystem.md#falsch-übernommen) meldet nichts | `rechnungen:lesen` |
| `angebot.festgeschrieben`, `angebot.angenommen`, `angebot.abgelehnt` | ein Angebot ist festgeschrieben oder hat eine neue Antwort des Kunden; eine Rechnung oder wiederkehrende Rechnung aus dem Angebot zählt als angenommen | `angebote:lesen` |
| `auftragsbestaetigung.festgeschrieben` | eine [Auftragsbestätigung](auftragsbestaetigungen.md) ist festgeschrieben, in Haben oder über die API, auch zu einem [importierten Angebot](angebote-abrechnen.md#importierte-angebote) | `auftragsbestaetigungen:lesen` |
| `auftragsbestaetigung.storniert` | eine Auftragsbestätigung oder ihr offener Rest ist [storniert](auftragsbestaetigungen.md#stornieren) | `auftragsbestaetigungen:lesen` |
| `lieferschein.festgeschrieben` | ein [Lieferschein](lieferscheine.md) ist festgeschrieben, auch eine Korrektur; `id` ist dann der neue, für den ersetzten kommt kein eigenes Ereignis (welcher es ist, nennt [`replacesId`](api-lieferscheine.md#storno-und-korrektur-erkennen)) | `lieferscheine:lesen` |
| `lieferschein.storniert` | ein Lieferschein ist storniert | `lieferscheine:lesen` |
| `beleg.hochgeladen` | ein Beleg ist hochgeladen, per E-Mail-Postfach oder über die API angekommen oder dupliziert; eine doppelte Datei und ein Beleg aus einem Dauerbeleg nicht | `belege:lesen` |
| `beleg.gebucht` | ein Beleg ist gebucht, auch ein Beleg aus einem Dauerbeleg | `belege:lesen` |
| `beleg.bezahlt` | ein gebuchter Beleg ist ganz bezahlt: über das Geschäftskonto, sobald nichts mehr offen ist, bar oder privat mit dem Buchen; einmal je Beleg, bis zu etwa 15 Sekunden später; es geht an die Webhooks, die dann aktiv sind | `belege:lesen` |
| `kontakt.angelegt`, `kontakt.geaendert` | ein Kontakt ist in Haben oder über die API angelegt oder geändert, auch archiviert, mit geänderter Lieferanschrift oder Bankverbindung oder mit der IBAN aus der ersten Zahlung | `kontakte:lesen` |

Keine Ereignisse melden: Rechnungen und Belege aus einem Import oder Umzug, übernommene Ausgangsrechnungen aus einem Fremdsystem, Auftragsbestätigungen und Lieferscheine aus einem Umzug, Kontakte aus einem CSV-Import oder Umzug und Rechnungen und Belege, die schon bezahlt waren, und Zahlungen, die schon zugeordnet waren, bevor es einen Webhook gab.

Wird eine übernommene Rechnung später in Haben bezahlt, meldet Haben `rechnung.zahlung` und `rechnung.bezahlt`, bei einem übernommenen offenen Beleg `beleg.bezahlt`.

Änderst du die [Tags](kontakte.md#tags) an einem Kontakt und speicherst ihn, meldet Haben `kontakt.geaendert`. Einen Tag in den Einstellungen umzubenennen, zusammenzuführen oder zu löschen, meldet nichts. Brauchst du das, schreib ein [Issue](https://github.com/Speicherstadt/haben/issues).

Innerhalb von `v1` kommen Ereignisse und Felder nur dazu: Namen, Felder und `data.url` ändern sich nicht. Ein Empfänger übergeht Arten und Felder, die er nicht kennt. Welche Arten deine Version kennt, steht in `/api/v1/openapi.json` beim Anlegen eines Webhooks.

Der Inhalt nennt nur Art und Objekt; die Daten liest der Empfänger mit einem Token über die API:

```json
{
  "type": "rechnung.bezahlt",
  "timestamp": "2026-12-14T09:30:00.000Z",
  "data": { "id": "6f1c…", "url": "https://haben.example.de/api/v1/rechnungen/6f1c…" }
}
```

## Signatur prüfen

Haben signiert jede Zustellung nach [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md). Das Secret (`whsec_…`) zeigt Haben nur beim Anlegen. Der Empfänger prüft:

1. `webhook-timestamp` (Unix-Sekunden) liegt höchstens fünf Minuten zurück.
2. `webhook-signature` enthält `v1,` und den HMAC-SHA256 über `<webhook-id>.<webhook-timestamp>.<Body>`, Base64-kodiert. Der Schlüssel ist der Teil des Secrets nach `whsec_`, Base64-dekodiert. Den Body unverändert nehmen, nicht neu serialisiert.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function echt(secret, headers, body) {
  const alter = Math.abs(Date.now() / 1000 - Number(headers["webhook-timestamp"]));
  if (!(alter <= 300)) return false;
  const schluessel = Buffer.from(secret.slice("whsec_".length), "base64");
  const erwartet = Buffer.from("v1," + createHmac("sha256", schluessel)
    .update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64"));
  return (headers["webhook-signature"] ?? "").split(" ").map((s) => Buffer.from(s))
    .some((s) => s.length === erwartet.length && timingSafeEqual(s, erwartet));
}
```

## Zustellung

- Jede Antwort mit 2xx innerhalb von 15 Sekunden gilt als zugestellt. Weiterleitungen folgt Haben nicht.
- Sonst versucht Haben es erneut, nach 5 Sekunden, 5 und 30 Minuten, 2, 5, 10 und 14 Stunden, insgesamt gut 31 Stunden lang. Danach gilt die Zustellung als aufgegeben; **Erneut senden** in den Einstellungen holt sie zurück.
- Antwortet der Empfänger mit `410 Gone`, pausiert Haben den Webhook. Fortsetzen kannst du ihn nur in den Einstellungen, nicht über die API.
- Ist der Webhook pausiert, der Zugang für die API ausgeschaltet oder das Token des Webhooks abgelaufen oder widerrufen, sendet Haben nichts.

    Ereignisse aus dieser Zeit merkt sich Haben nicht und meldet sie auch später nicht. Zustellungen, die schon vorgemerkt waren, warten; nach 30 Tagen löscht Haben sie.
- Ein Ereignis kann zweimal ankommen, etwa wenn die Antwort verloren geht. `webhook-id` bleibt bei jedem Versuch gleich; der Empfänger erkennt Doppelte daran.
- Während eines Updates von Haben warten die Zustellungen und gehen danach hinaus.
- Ein Webhook gehört zur Adresse, unter der Haben beim Anlegen lief. Eine Kopie unter einer anderen Adresse, etwa eine Testinstanz aus dem Backup, stellt nichts zu; die Karte zeigt dann **Andere Adresse**.

    Ziehst du Haben auf eine neue Adresse um, setzt **Fortsetzen** jeden Webhook dort wieder in Gang. Über die API steht dann `deliverable: false`; ein Werkzeug legt seinen Webhook neu an.
- An einen Webhook sendet Haben in der Reihenfolge, in der die Ereignisse passiert sind; nach einem Fehlschlag kann ein späteres Ereignis vor der Wiederholung ankommen.

    Laufen mehrere Instanzen von Haben auf einer Datenbank, gilt die Reihenfolge nicht. `timestamp` nennt, wann das Ereignis passiert ist.
- Die Adresse darf im eigenen Netz liegen, etwa `http://n8n:5678/webhook/…` im selben Docker-Netz, oder auf demselben Rechner, außer der Betreiber [erlaubt nur öffentliche Ziele](installation-konfiguration.md#umgebungsvariablen).

    Gesperrt sind Link-Local-Adressen wie `169.254.169.254` (die Metadaten eines Cloud-Servers) und unbestimmte wie `0.0.0.0`, auch hinter einem Namen oder in einer IPv6-Adresse: Haben prüft die Adresse beim Anlegen und vor jedem Senden und sendet an die geprüfte.

    Löst ein Name auf mehrere Adressen auf, etwa `localhost` auf `::1` und `127.0.0.1`, versucht Haben die nächste, wenn die Verbindung abgelehnt wird; alle Versuche zusammen haben 15 Sekunden. Erlaubt ist aus Link-Local nur `169.254.1.2`, darüber erreicht ein Container mit Podman den eigenen Server (`host.containers.internal`).

    Über das Internet nimm HTTPS: Mit HTTP kann jeder auf dem Weg die Ereignisse mitlesen.
- **Letzte Zustellungen** in den Einstellungen zeigt die letzten 50 Zustellungen, höchstens 30 Tage zurück: was wann an welchen Webhook ging, ohne Inhalte.

## Ausgehender Proxy

Setzt du `HTTPS_PROXY`, `HTTP_PROXY` oder `ALL_PROXY` am Container, gehen Webhooks, die Ablage im [Dokumentenarchiv](dokumentenarchiv.md) und die Prüfung [eigener Seiten](eigene-seiten.md) über den Proxy. Er löst den Namen auf; Haben sieht die Adresse dahinter nicht und sperrt dann nur Ziele, die selbst als gesperrte IP-Adresse eingetragen sind.

Welche internen Adressen der Proxy erreichen darf, regelst du dort. Ziele aus `NO_PROXY` prüft und erreicht Haben direkt.

## Webhooks über die API

Ein Werkzeug wie ein n8n-Trigger legt seinen Webhook selbst an und löscht ihn wieder. Das Token braucht dafür `webhooks:verwalten` und für jedes Ereignis das Leserecht aus der Tabelle oben; sonst antwortet Haben mit `403` und nennt das fehlende Recht.

| Aufruf | Was |
| --- | --- |
| `POST /webhooks` | anlegen mit `url`, `events` und optional `description`; die Antwort enthält einmalig `secret` |
| `GET /webhooks`, `GET /webhooks/{id}` | eigene Webhooks lesen, ohne Secret; `deliverable` sagt, ob Haben gerade an ihn sendet |
| `DELETE /webhooks/{id}` | löschen; offene Zustellungen verfallen |
| `POST /webhooks/{id}/test` | ohne Body: ein Ereignis `webhook.test` sofort senden, ohne Wiederholung; `data` nennt nur die `id` des Webhooks, ohne `url`. Die Antwort nennt `ok`, `httpStatus` und `error`, einen groben Grund: `Zeitüberschreitung`, `Nicht erreichbar`, `Gesperrte Adresse` oder den HTTP-Status. Die Ursache zeigt nur die Karte in den Einstellungen |

Ein Token sieht und löscht nur Webhooks, die es selbst angelegt hat, und legt höchstens 50 an. In den Einstellungen stehen sie mit dem Namen des Tokens.

Kommt die Antwort auf `POST /webhooks` nicht an, ist der Webhook womöglich trotzdem angelegt, sein Secret aber verloren: Lies `GET /webhooks` und lösche Webhooks mit derselben `url`, deren `id` du nicht kennst.

## n8n

Für [n8n](https://n8n.io/) gibt es den Community-Node [`n8n-nodes-haben`](https://github.com/Jonasdero/n8n-nodes-haben). Du installierst ihn in n8n unter **Settings → Community Nodes** mit dem Namen `n8n-nodes-haben`.

Er legt Kontakte und Rechnungsentwürfe an, liest Rechnungen, Angebote und Belege, und sein Trigger startet einen Workflow bei jedem Ereignis aus der Tabelle oben.

Den Webhook legt der Trigger beim Veröffentlichen des Workflows selbst an. Welche Rechte das Token je Aktion braucht, steht in seiner Beschreibung.
