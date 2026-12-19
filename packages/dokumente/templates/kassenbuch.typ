// Kassenbuch (#3363) quer auf A4: Kopf mit den vier Summen, die Zeilen des Zeitraums, darunter die Summen je Art und die
// Hinweise. Alle Texte und Beträge kommen fertig formatiert als JSON über sys.inputs.data, hier wird nichts berechnet.

#let d = json(bytes(sys.inputs.data))
#import "barrierefreiheit.typ": titel-h1
#import "footer-format.typ": zellentext

#let ink = rgb(d.palette.ink)
#let muted = rgb(d.palette.muted)
#let rule = rgb(d.palette.rule)

#let semibold(body) = text(font: "IBM Plex Sans SmBld", body)
#let lines(values) = values.map(v => [#v]).join(linebreak())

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

#show heading.where(level: 2): it => block(above: 1.6em, below: 0.8em, semibold(text(size: 1.3em, it.body)))

#titel-h1[#semibold(text(size: 1.75em, d.title))]
#if d.firma != "" { text(size: 1.2em, d.firma) }
#block(above: 0.7em, text(fill: muted, d.account))

#v(2mm)
#grid(
  columns: (1fr,) * d.figures.len(),
  gutter: 3mm,
  ..d.figures.map(f => block(stroke: 0.4pt + rule, inset: 2.5mm, radius: 1mm, width: 100%)[
    #text(fill: muted, f.label) \
    #semibold(text(size: 1.4em, [#f.value €]))
  ])
)
#if d.preliminary != none { block(above: 1em, text(fill: muted, d.preliminary)) }

#v(3mm)
#table(
  // Beleg und Steuer mit fester Breite: Eine lange Belegnummer nähme sonst dem Text den Platz
  columns: (auto, auto, auto, auto, 1fr, 32mm, auto, 30mm, auto, auto, auto),
  align: (x, y) => if x == 0 or x >= 8 { right + top } else { left + top },
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink) } else if y == d.rows.len() + 2 { (top: 0.6pt + ink) } else { (bottom: 0.4pt + rule) },
  inset: (x: 0.6em, y: 0.5em),
  table.header(..d.columns.map(c => text(fill: muted, c))),
  ..d.opening.map(c => text(fill: muted, c)),
  ..d.rows.map(r => (
    text(fill: muted, r.number),
    r.date,
    r.recordedOn,
    r.label,
    lines(r.text),
    zellentext(r.reference),
    lines(r.contraAccounts),
    lines(r.taxes),
    r.income,
    r.expense,
    r.balance,
  )).flatten(),
  ..d.total.map(semibold),
)
#if d.empty != none { text(fill: muted, d.empty) }

#if d.byLabel.len() > 0 {
  block(breakable: false, above: 7mm)[
    #heading(level: 2, outlined: false)[Summen je Art]
    #table(
      columns: (18em, 9em, 9em),
      align: (x, y) => if x == 0 { left } else { right },
      stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink) } else { (bottom: 0.4pt + rule) },
      inset: (x: 0.6em, y: 0.5em),
      table.header(..("Art", "Einnahme", "Ausgabe").map(c => text(fill: muted, c))),
      ..d.byLabel.flatten(),
    )
  ]
}

#v(3mm)
#for n in d.notes { block(text(fill: muted, n)) }
