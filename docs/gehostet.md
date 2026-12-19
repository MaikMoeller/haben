---
title: "Ohne eigenen Server"
description: >-
  Haben ohne eigenen Server: bei Haben Cloud gehostet oder über einen IT-Dienstleister aus dem
  Partnerprogramm. Was in der Doku dann für dich gilt und wie du auf den eigenen Server wechselst.
---

# Ohne eigenen Server

Haben ist Open Source und kostenlos selbst zu betreiben. Ohne eigenen Server hosten wir es für dich, oder ein
IT-Dienstleister richtet es dir ein. Die Software ist in jedem Fall dieselbe.

<a id="haben-gehostet"></a><a id="hosting-der-maintainer"></a>

## Haben Cloud

Bei [Haben Cloud](https://haben.cloud/) hosten wir Haben für dich: Du bekommst deine eigene Instanz, um Updates und
tägliche Backups kümmern wir uns. Dein Vertragspartner ist Teufel-IT ([Impressum](https://haben.cloud/impressum/)),
nicht das Open-Source-Projekt. Das
Hosting finanziert die Entwicklung von Haben mit.

<a id="so-läuft-es-ab"></a><a id="häufige-fragen"></a>Was dabei ist, Preis, Buchung, Kündigung, AGB und den Vertrag
zur Auftragsverarbeitung findest du auf haben.cloud, dort auch eine Demo-Instanz auf Anfrage.

[Zu Haben Cloud](https://haben.cloud/){ .md-button .md-button--primary } [Selbst betreiben](installation.md){ .md-button }

<a id="was-dabei-ist"></a><a id="selbst-betreiben-oder-gehostet"></a>

### Was in dieser Doku für dich gilt

- **Betrieb entfällt:** [Installation](installation.md) sowie [Backup und Updates](installation-backup.md) übernehmen
  wir. Die [Anbindung](installation-anbindungen.md) für ELSTER ist eingerichtet.
- **ELSTER:** Du bestätigst die Datenschutzhinweise der Finanzverwaltung und lädst deine Zertifikatsdatei hoch. Eine
  eigene [Hersteller-ID](einrichtung-elster.md#hersteller-id-wer-ist-hersteller) brauchst du nicht.
- **Bankabruf:** Umsätze holst du über [Enable Banking](installation-anbindungen.md#kontoabruf-enable-banking) mit
  eigenem Zugang, Redirect URL `https://<name>.haben.cloud/api/bank/callback`, oder importierst sie als Datei. Den Abruf
  über FinTS gibt es nur auf dem [eigenen Server](installation-anbindungen.md#kontoabruf-über-fints).
- **KI-Auslesung:** Optional, mit Claude oder einem OpenAI-kompatiblen Modell. Deinen Zugang trägst du in den
  [Einstellungen](einrichtung.md#ki-auslesung-von-belegen) ein; Adressen eigener Dienste müssen öffentlich erreichbar sein.
- **Alles andere**, von den [ersten Schritten](einrichtung.md) bis zur E-Bilanz, gilt wie beschrieben.

<a id="partnerprogramm"></a>

## Mit einem IT-Partner

IT-Dienstleister und Hoster richten Haben für ihre Kunden ein und betreuen es, auf eigenen Servern oder bei
Haben Cloud, auf Wunsch unter eigenem Namen ([Eigene Marke](installation-instanzen.md#eigene-marke)). Partner verdienen
mit Haben und geben einen Teil davon an das Projekt zurück, je nach Geschäft; wie, steht im
[Partnerprogramm der Speicherstadt](https://speicherstadt.org/partner/). Was sie beim Hosting bekommen, steht auf
[haben.cloud](https://haben.cloud/#partner). Für Steuerberatungen und ihre Mandanten gibt es dort
[eigene Konditionen](https://haben.cloud/#steuerberatung).

<a id="kein-lock-in"></a>

## Wechseln

Deine Daten binden dich nicht an Haben Cloud. Das [Jahresarchiv](exporte.md#jahresexport) und den
[DATEV-Export](exporte.md#datev-export-für-die-steuerberatung) lädst du jederzeit selbst herunter. Für den
eigenen Server bekommst du das vollständige Backup mit den Schlüsseln der Instanz und dem Passwort des Backups.
Festschreibungen, Änderungsprotokoll und Siegel kommen unverändert mit.

1. Umziehen, wie unter [Auf einen anderen Server umziehen](installation-backup.md#auf-einen-anderen-server-umziehen)
   beschrieben. Die Anmeldung mit Passwort lässt du in deiner gehosteten Instanz zu und notierst dort den Prüfwert.
   Dann forderst du das Backup an. Wir halten deine Instanz an und machen das letzte Backup.
2. Für ELSTER [ERiC laden](einrichtung-elster.md#schritte) und die eigene
   [Hersteller-ID](einrichtung-elster.md#hersteller-id-beantragen) beantragen, bis dahin über
   [Mein ELSTER](elster-abgabe.md) abgeben. Auf dem eigenen Server geht auch der Bankabruf über
   [FinTS](installation-anbindungen.md#kontoabruf-über-fints); die Registrierungsnummer bringt das offizielle Image mit.

Die Aufbewahrungspflicht für deine Unterlagen bleibt bei dir, auch nach dem Ende des Vertrags.

## Fragen

Fragen zur Bedienung beantworten wir öffentlich in den [Discussions](https://github.com/Speicherstadt/haben/discussions),
im [Discord](https://discord.gg/CT2GQytSYH) oder in den [Issues](https://github.com/Speicherstadt/haben/issues), damit
alle etwas davon haben. Fragen zum Hosting, zu einer Buchung oder zur Partnerschaft gehen über das
[Kontaktformular](https://haben.cloud/kontakt/).
