---
title: "Rückblick: wie gut lag die Vorschau?"
description: >-
  Frühere Momentaufnahmen mit dem tatsächlichen Kontostand vergleichen und sehen, woher die Abweichung
  kommt.
---

# Rückblick

Unter **Rückblick** im Kopf der Seite [Liquidität](liquiditaet.md) siehst du, wie gut eine frühere Vorschau lag.

## So vergleichst du

1. Wähle eine [Momentaufnahme](#momentaufnahmen). Ohne Wahl steht dort die jüngste, die mindestens vier Wochen alt ist, sonst die älteste.
2. Kurve und Tabelle vergleichen den vorhergesagten mit dem tatsächlichen Kontostand, je Woche oder Monat zum letzten Tag.
3. Noch nicht bekannte Zeiträume klappst du unter der Tabelle auf.

Ein Minus heißt: weniger Geld als vorhergesagt.

## Was verglichen wird

- Verglichen werden dieselben Konten wie in der Aufnahme. Der tatsächliche Stand ist der letzte bekannte minus die Umsätze danach.
- Der Vergleich endet gestern oder dort, wo die Umsätze eines Kontos enden; ein Hinweis nennt das Konto.
- Bei Bankkonten, Stripe, PayPal und eBay zählt auch ein Abruf ohne neue Umsätze, ein gescheiterter nicht. Blieb bei Stripe, PayPal oder eBay davor etwas offen, zählt er erst, wenn es nachgeholt ist.
- Der Rückblick nennt auch Kontoauszüge seit der Aufnahme, die nicht aneinander anschließen, stillgelegte Konten, auf denen noch Geld steht, und Konten ohne Umsätze.
- Ist ein Konto der Aufnahme inzwischen ausgeschlossen oder ohne Kontostand, bleibt nur die Vorhersage stehen.

## Woher die Abweichung kommt

Die Aufschlüsselung steht unter der Kurve für alle ganz bekannten Wochen, die größte Abweichung zuerst. Was tatsächlich floss, nimmt Haben aus dem [Bankabgleich](bank.md):

| Gruppe | Was dazu zählt |
| --- | --- |
| Rechnungen | auch wiederkehrende, Abschläge und Überzahlungen, dazu geplante Einnahmen |
| Belege | auch Dauerbelege, dazu geplante Ausgaben |
| Steuern | Umsatzsteuer, Vorauszahlungen und Nachzahlungen |
| Lohn und Beiträge | Löhne, Lohnsteuer und Sozialversicherung |
| Darlehen | Raten; eine Auszahlung kennt die Vorschau nicht |
| Planposten und Sonstiges | [Planposten](liquiditaet-planposten.md#planposten) und was die Vorschau nicht kennt, etwa Privatentnahmen ohne Planposten, Gebühren, Direktbuchungen, Übertrag auf ein anderes Konto und Umsätze eines seitdem privaten Kontos |
| Noch nicht zugeordnet | Umsätze ohne Zuordnung |
| Startstand | Der Stand vor der Aufnahme hat sich nachträglich geändert, etwa durch später importierte Umsätze oder einen Anfangsbestand |

Bezahlst du einen Planposten über eine Rechnung oder einen Beleg, steht die Zahlung in deren Gruppe; die beiden Abweichungen heben sich auf.

Ob eine Zahlung nur später kommt oder ausbleibt, zeigt erst die Zeit danach. Ansehen ändert nichts; die Steuerberatung sieht den Rückblick auch.

## Als CSV und PDF herunterladen

**CSV** und **PDF** im Kopf der Seite laden die gewählte Aufnahme im gewählten Raster herunter, ohne Dialog: mit der Aufnahme und ihren Konten im Kopf, den Kennzahlen, „Woher die Abweichung kommt“, dem Vergleich je Woche oder Monat und den Hinweisen am Ende der Datei. Was noch nicht bekannt ist, steht als Text in der Zelle. Die Links erscheinen, sobald es eine Aufnahme gibt. Das PDF ist quer auf A4. Auch die [Steuerberatung](steuerberatung.md) kann beide Links abrufen.

## Momentaufnahmen

Einmal je Woche, ab Montag, speichert Haben, was die Vorschau für die nächsten 13 Wochen erwartet: Kontostand am Start, Stand je Tag und die Summe je Quelle und Woche, ohne Namen und Einzelposten.

- Die erste entsteht kurz nach dem Update. Lief Haben am Montag nicht, holt es die Aufnahme in derselben Woche nach, eine ganz verpasste Woche nicht.
- Ohne Kontostand gibt es keine Aufnahme; einer nur für Kreditkarten oder Rücklagen genügt nicht.
- Ohne Zeitplaner ([`HABEN_SCHEDULER=off`](installation-konfiguration.md#umgebungsvariablen)) entstehen keine Aufnahmen und damit kein Rückblick.
- Nach zwei Jahren löscht Haben sie; das [Änderungsprotokoll](architektur-sicherheit.md#unveränderbarkeit-und-manipulationserkennung) behält ihren Inhalt.
