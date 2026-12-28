// Barrierefreiheit der Belege (#2399): Typst schreibt ein getaggtes PDF; Briefpapier, Falzmarken und Entwurfsvermerk
// stehen im Hinter- oder Vordergrund der Seite und sind damit schon Artefakte, die Screenreader überspringen. Titel und
// Logo setzen alle eingebauten Vorlagen hierüber, damit ein Screenreader den Titel als Überschrift findet und das Logo
// benennt.

// Sichtbarer Titel als Überschrift der Stufe 1 (Tag H1), nicht im Inhaltsverzeichnis und darum auch nicht unter den
// Lesezeichen des PDFs. Die Show-Regel nimmt Größe und Schnitt zurück, die Typst einer Überschrift gibt, und setzt die
// Abstände eines Absatzes: So steht der Titel genau da, wo er als Absatz stand. Typst rechnet die Abstände eines Absatzes
// in der Schrift, die all sein Text gemeinsam hat; steht der Titel allein, ist das seine groesse, sonst bleibt sie auto.
#let titel-h1(groesse: auto, inhalt) = context {
  let schnitt = text.weight
  let umgebung = text.size
  show heading: it => {
    set text(size: if groesse == auto { umgebung } else { groesse }, weight: schnitt)
    block(above: par.spacing, below: par.spacing, it.body)
  }
  heading(level: 1, outlined: false, inhalt)
}

// Logo mit dem Namen der Firma als Alternativtext, so hoch wie hoehe, aber höchstens so breit wie breite
#let logo-bild(datei, name, hoehe, breite) = context {
  let hoch = image(datei, height: hoehe, alt: name)
  if measure(hoch).width > breite { image(datei, width: breite, alt: name) } else { hoch }
}

// Bild des Artikels im Angebot (#3342) unter der Bezeichnung, die auch sein Alternativtext ist: höchstens 30 mm hoch und
// 40 mm breit, nie breiter als die Spalte. Die Bezeichnung und die Kennzeilen über ihr (teile) bleiben mit ihm auf einer
// Seite, der Text zur Position läuft darunter weiter
#let mit-bild(l, teile, abstand) = {
  let datei = l.at("image", default: none)
  if datei == none { return teile }
  let bild = layout(platz => logo-bild(datei, l.description, 30mm, calc.min(40mm.to-absolute(), platz.width)))
  (block(breakable: false, stack(spacing: abstand, ..teile, pad(y: 0.6mm, bild))),)
}
