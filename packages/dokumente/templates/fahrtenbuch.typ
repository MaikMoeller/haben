// Fahrtenbuch (#1092) quer auf A4: Kopf mit Fahrzeug, Kilometern je Art und betrieblichem Anteil, darunter die Einträge des
// Zeitraums und die Hinweise. Alle Texte kommen fertig formatiert als JSON über sys.inputs.data, hier wird nichts berechnet.

#let d = json(bytes(sys.inputs.data))
#import "barrierefreiheit.typ": titel-h1

#let ink = rgb(d.palette.ink)
#let muted = rgb(d.palette.muted)
#let rule = rgb(d.palette.rule)

#let semibold(body) = text(font: "IBM Plex Sans SmBld", body)
#let zelle(value) = if type(value) == array { value.map(v => [#v]).join(linebreak()) } else { [#value] }

#set document(title: d.docTitle, author: d.author)
#set text(font: "IBM Plex Sans", size: 8pt, fill: ink, lang: "de", region: "de", number-type: "lining", number-width: "tabular")
#set par(leading: 0.5em, spacing: 0.8em)
#set page(
  paper: "a4",
  flipped: true,
  margin: (top: 15mm, bottom: 15mm, left: 15mm, right: 15mm),
  footer: context {
    set text(size: 0.85em, fill: muted)
    grid(
      columns: (1fr, auto),
      [#d.docTitle, #d.created],
      [Seite #counter(page).display() von #counter(page).final().first()],
    )
  },
)

#titel-h1[#semibold(text(size: 1.75em, d.title))]
#if d.firma != "" { text(size: 1.2em, d.firma) }
#block(above: 0.7em, d.vehicle)
#if d.covered != none { block(above: 0.7em, text(fill: muted, d.covered)) }

#v(2mm)
#grid(
  columns: (1fr,) * d.figures.len(),
  gutter: 3mm,
  ..d.figures.map(f => block(stroke: 0.4pt + rule, inset: 2.5mm, radius: 1mm, width: 100%)[
    #text(fill: muted, f.label) \
    #semibold(text(size: 1.4em, f.value))
  ])
)
#if d.preliminary != none { block(above: 1em, text(fill: muted, d.preliminary)) }

#v(3mm)
#if d.rows.len() > 0 {
  table(
    columns: (30mm, 30mm, 1.3fr, 1fr, 1fr, auto, auto, auto, auto, 24mm),
    align: (x, y) => if x >= 5 and x <= 7 { right + top } else { left + top },
    stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink) } else { (bottom: 0.4pt + rule) },
    inset: (x: 0.6em, y: 0.5em),
    table.header(..d.columns.map(c => text(fill: muted, c))),
    ..d.rows.map(row => row.map(zelle)).flatten(),
  )
}
#if d.empty != none { text(fill: muted, d.empty) }

#v(3mm)
#for n in d.notes { block(text(fill: muted, n)) }
