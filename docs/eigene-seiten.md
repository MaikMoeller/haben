---
title: "Eigene Seiten: Werkzeuge ins Menü einbinden"
description: >-
  Eigene Werkzeuge wie n8n-Formulare, Bestellübersichten oder Lagerlisten als Seite ins Menü von
  Haben einbinden.
---

# Eigene Seiten

Unter **Einstellungen › Eigene Seiten** verlinkst du als Inhaber etwa dein Kundenportal oder eine Bestellübersicht aus [n8n](https://n8n.io). Nur Inhaber der Instanz sehen die eigenen Seiten.

## Einrichten

1. Gib den **Namen im Menü** (höchstens 40 Zeichen) und die **Adresse** mit `https://` oder `http://` ein. Benutzernamen und Passwörter in der Adresse lehnt Haben ab, weil sie im Menü und im Änderungsprotokoll stünden.
2. Wähle die **Position**. **Hinter der Navigation** ist die Vorgabe. **Vor der Navigation** setzt den Link über **Übersicht**, unter **Firma wechseln** oder **Zum Firmenportal**, falls vorhanden. An jeder Position sind deine Seiten nach Namen sortiert.
3. Wähle unter **Öffnen** das Ziel.
4. Klicke auf **Seite hinzufügen**. Die [Schnellsuche](suche.md) öffnet die Seite genauso wie das Menü.

| Öffnen | Symbol | Wirkung |
| --- | --- | --- |
| In Haben, neben dem Menü | Fenster mit Seitenleiste | Die Seite erscheint im Rahmen. Haben prüft nach Eingabe der Adresse, ob die Seite das Einbetten verbietet. |
| In neuem Tab | Pfeil aus dem Kasten | Haben bleibt im bisherigen Tab offen. |
| Im selben Tab | Kettenglieder | Du verlässt Haben. Mit **Zurück** im Browser kommst du wieder zu Haben. |

Nur der Rahmen braucht die Erlaubnis zum Einbetten. Erreicht der Server die Seite bei der Prüfung nicht, etwa weil sie nur in deinem Netz läuft, probiere sie nach dem Speichern im Menü aus. Über **In neuem Tab öffnen** oben rechts gibst du einer eingebetteten Seite mehr Platz.

Mit **Bearbeiten** änderst du alle vier Angaben. **Entfernen** löscht nur den Menüeintrag. Jede Änderung steht im Änderungsprotokoll. Beim [Instanzwechsel](einrichtung-echtbetrieb.md) gehen Position und Öffnen mit. Seiten aus älteren Dateien stehen wie bisher hinter der Navigation und öffnen im Rahmen oder im neuen Tab.

## Links des Betreibers

[Links des Betreibers](installation-instanzen.md#links-des-betreibers) sehen auch die Steuerberaterinnen und Steuerberater. An jeder Position stehen sie in der vorgegebenen Reihenfolge vor deinen eigenen Seiten. In den Einstellungen erkennst du sie an **Vom Betreiber vorgegeben**. Nur der Betreiber kann sie ändern oder entfernen. Diese Links gehören zur Instanz und fehlen deshalb im Export.

## Was die Seite können muss

- **Eine eigene Adresse.** Nutze einen anderen Hostnamen als für Haben, etwa `n8n.example.de` neben `haben.example.de`. Haben lehnt die eigene Herkunft ab. Ein anderer Port ist zwar erlaubt, doch beim gleichen Hostnamen kann der Browser das Sitzungscookie von Haben auch an diesen Port senden.
- **Einbetten erlauben** (nur für **In Haben**). Viele Seiten verbieten, dass eine andere Seite sie im Rahmen zeigt (`X-Frame-Options: DENY` oder `SAMEORIGIN`, oder `Content-Security-Policy: frame-ancestors` ohne die Adresse von Haben). Dann bleibt der Rahmen leer oder der Browser meldet, dass die Verbindung abgelehnt wurde. Abhilfe: die Seite mit diesem Header ausliefern, mit der Adresse deiner Haben-Instanz:

    ```
    Content-Security-Policy: frame-ancestors https://haben.example.de
    ```

    Liefert ein Workflow in n8n die Seite über den Knoten **Respond to Webhook**, setzt du den Header dort unter den Response-Headers. Lässt sich die Seite nicht ändern, öffne sie im selben oder in einem neuen Tab.

- **Gleiches Protokoll** (nur für **In Haben**). Läuft Haben unter `https://`, zeigt der Browser im Rahmen keine Seite mit `http://` an (gemischte Inhalte). Läuft Haben im Heimnetz unter `http://`, geht beides.

## Anmeldung und Zugriff auf Haben

Haben fügt dem Link kein Anmeldetoken hinzu. Rahmen und Links senden keinen Referrer. Die Seite kümmert sich selbst um ihre Anmeldung, etwa mit der Anmeldung von n8n oder einem Reverse-Proxy davor.

Braucht die Seite Daten aus Haben, nutzt sie die [REST-API](api.md) mit einem eigenen API-Token. Das Token gehört auf den Server, also in den Workflow in n8n, nicht in das JavaScript der Seite: Was im Browser steht, kann jeder lesen, der die Seite öffnet. Für eine Bestellübersicht, die Rechnungen anlegt, reichen meist die Rechte „Kontakte lesen, anlegen und ändern“ und „Rechnungen lesen, Entwürfe anlegen, ändern und löschen“. Mit diesen Rechten bucht nichts und nichts wird festgeschrieben: Die Rechnung schreibst du in Haben fest.

## Was die Seite im Rahmen darf

Der Rahmen ist eingeschränkt (`sandbox`). Erlaubt ist, was solche Werkzeuge brauchen:

| Erlaubt | Wofür |
| --- | --- |
| Skripte, Formulare, eigene Herkunft | Die Seite funktioniert wie im eigenen Tab, mit ihrer eigenen Anmeldung |
| Neue Fenster und Downloads | Etwa ein Versandetikett als PDF |
| Dialoge | `alert`, `confirm` und Drucken (`print()`), etwa für den Etikettendrucker |

Nicht erlaubt ist, das Fenster von Haben wegzunavigieren oder auf Haben zuzugreifen. Eine Seite, die mehr braucht, öffnest du ohne Rahmen.

## Beispiel: Bestellungen aus n8n

1. In n8n einen Workflow mit einem **Webhook** (GET) anlegen, der die offenen Bestellungen liest und als HTML-Seite mit **Respond to Webhook** zurückgibt, mit dem Header `Content-Security-Policy: frame-ancestors https://haben.example.de`.
2. Knöpfe auf der Seite („Briefmarke drucken“, „Als versendet markieren“) schicken ein Formular an weitere Webhooks desselben Workflows.
3. Für die Rechnung zu einer Bestellung ruft der Workflow `POST /api/v1/rechnungen` mit der Bestellnummer als externer Referenz auf ([Ablauf für Bestellungen](api.md#ablauf-für-bestellungen)).
4. In Haben unter **Einstellungen › Eigene Seiten** die Adresse des Webhooks eintragen, etwa `https://n8n.example.de/webhook/bestellungen`.

[Zurück zur Übersicht](ueberblick.md)
