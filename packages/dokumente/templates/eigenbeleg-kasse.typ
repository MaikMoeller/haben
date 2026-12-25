// Eigenbeleg zu einer Kassenzeile (#3377), A4 hoch: Betrieb, die Angaben der Zeile und Felder für die Unterschrift. Alle
// Texte kommen fertig formatiert als JSON über sys.inputs.data.

#let d = json(bytes(sys.inputs.data))
#import "barrierefreiheit.typ": titel-h1

#let ink = rgb(d.palette.ink)
#let muted = rgb(d.palette.muted)
#let rule = rgb(d.palette.rule)

#let semibold(body) = text(font: "IBM Plex Sans SmBld", body)

#set document(title: d.docTitle, author: d.author)
#set text(font: "IBM Plex Sans", size: 10.5pt, fill: ink, lang: "de", region: "de", number-type: "lining")
#set page(
  paper: "a4",
  margin: (top: 25mm, bottom: 20mm, left: 25mm, right: 20mm),
  footer: text(size: 0.8em, fill: muted, [#d.docTitle, #d.created]),
)

#for line in d.company { block(above: 0.6em, below: 0.6em, line) }
#v(10mm)
#titel-h1[#semibold(text(size: 1.75em, d.title))]
#v(6mm)
#table(
  columns: (48mm, 1fr),
  stroke: (x: none, top: none, bottom: 0.4pt + rule),
  inset: (x: 0pt, y: 3mm),
  ..d.rows.map(r => (
    text(fill: muted, r.label),
    // Ohne Wert bleibt Platz für zwei Zeilen von Hand
    if r.value == none { v(12mm) } else { r.value },
  )).flatten(),
)
#v(22mm)
#grid(
  columns: (1fr,) * d.signature.len(),
  gutter: 8mm,
  ..d.signature.map(s => block(width: 100%, stroke: (top: 0.6pt + ink), inset: (top: 2mm), text(size: 0.85em, fill: muted, s))),
)
