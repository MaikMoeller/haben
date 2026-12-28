// Vereinbarung über Ratenzahlung zu einer Rechnung (#4065): ein Brief im Briefbogen, keine Rechnung und keine Mahnung. Er
// trägt darum keine eigene Belegnummer und keine Umsatzsteuer. Alle Texte und Beträge kommen fertig formatiert als JSON über
// sys.inputs.data (ratenzahlungPdfData in src/ratenzahlung.ts); hier wird nichts berechnet.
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
#satz-tabelle(
  columns: (1fr, auto, auto),
  align: (left, right, right),
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + accent) } else { (bottom: 0.4pt + rule) },
  table.header(..d.columns.map(kopf)),
  ..d.rows.map(zeile => (zeile.label, zeile.due, zeile.amount)).flatten(),
)
#v(3mm)
#align(right, block(width: 95mm, breakable: false, {
  set block(spacing: 0pt)
  line(length: 100%, stroke: 0.6pt + accent)
  v(2.2mm)
  grid(columns: (1fr, auto), align: (left, right), semibold(d.total.label), semibold(d.total.value))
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
