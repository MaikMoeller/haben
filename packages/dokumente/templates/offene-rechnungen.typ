// Übersicht offener Rechnungen eines Kunden (#4060): eine Auskunft im Briefbogen, keine Rechnung und keine Mahnung. Sie
// trägt darum weder Belegnummer noch Umsatzsteuer. Alle Texte und Beträge kommen fertig formatiert als JSON über
// sys.inputs.data (offeneRechnungenPdfData in src/offene-rechnungen.ts); hier wird nichts berechnet.
#import "layout-basis.typ": *

#show: seite.with(groesse: 9.5pt)
#set text(lang: d.lang, region: if d.lang == "en" { "gb" } else { "de" })

#logo()
#anschrift()
#infoblock(rahmen: inhalt => block(inset: (left: 3mm), stroke: (left: 0.6pt + accent), inhalt))
#bis-betreff()
#info-ueberlauf(spalte: inhalt => block(width: 100%, inset: (left: 3mm), stroke: (left: 0.6pt + accent), inhalt))
#titel(groesse: 17pt)

#d.salutation
#parbreak()
#zellentext(d.intro)
#v(3mm)

#let kopf(body) = medium(text(size: 8pt, fill: accent, body))
// Unter der Bezeichnung klein, was der Kunde zu dieser Zeile wissen muss (Erstattung, Abtretung, Lastschrift)
#let bezeichnung(zeile) = stack(
  spacing: 1.2mm,
  zellentext(zeile.label),
  ..zeile.hints.map(hinweis => text(size: 8pt, fill: muted, zellentext(hinweis))),
)
#let faellig(zeile) = stack(spacing: 1.2mm, zeile.due, ..if zeile.overdue != none { (text(size: 8pt, semibold(zeile.overdue)),) })
#satz-tabelle(
  columns: (1fr, auto, auto, auto, auto, auto),
  align: (left, right, right, right, right, right),
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + accent) } else { (bottom: 0.4pt + rule) },
  table.header(..d.columns.map(kopf)),
  ..d.rows.map(zeile => (bezeichnung(zeile), zeile.date, faellig(zeile), zeile.gross, zeile.paid, zeile.open)).flatten(),
)
#v(3mm)
// Je Währung eine Summe, nie zusammengerechnet
#align(right, block(width: 95mm, breakable: false, {
  set block(spacing: 0pt)
  for (i, summe) in d.totals.enumerate() {
    if i > 0 { v(2.2mm) }
    if i == 0 { line(length: 100%, stroke: 0.6pt + accent); v(2.2mm) }
    grid(columns: (1fr, auto), align: (left, right), semibold(summe.label), semibold(summe.value))
  }
}))
#v(8mm)

#for absatz in d.notes.slice(0, -1) {
  block(breakable: false, zellentext(absatz))
}
// Der letzte Satz bleibt beim Gruß, damit der nicht allein auf einer Seite steht
#block(breakable: false, {
  zellentext(d.notes.last())
  v(2mm)
  d.greeting.split("\n").join(linebreak())
})
