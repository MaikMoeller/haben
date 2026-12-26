import { describe, expect, it } from "vitest";
import { einstieg, startDateien } from "./regel.ts";

const lies = (dateien: Record<string, string>) => (datei: string) => dateien[datei] ?? "";

describe("startDateien", () => {
  it("nimmt den nachgeladenen Router und alle festen Importe, auch über mehrere Stufen und im Kreis", () => {
    const code = {
      "index.js": 'import{a}from"./helfer.js";import(`./client.js`)',
      "client.js": 'import"./stil.js";import{b as c}from"./feld.js";export{x}from"./weiter.js"',
      "feld.js": 'import{d}from"./client.js";import{e}from"./tief.js"',
    };
    expect(startDateien("index.js", lies(code)).sort()).toEqual(["client.js", "feld.js", "helfer.js", "index.js", "stil.js", "tief.js", "weiter.js"]);
  });

  it("lässt aus, was erst eine Seite nachlädt", () => {
    const code = { "index.js": "import(`./client.js`)", "client.js": "const s=()=>import(`./seite.js`)" };
    expect(startDateien("index.js", lies(code))).toEqual(["index.js", "client.js"]);
  });
});

describe("einstieg", () => {
  it("liest den Namen aus dem Manifest", () => {
    expect(einstieg('scripts: [{ attrs: {\n\ttype: "module",\n\tsrc: "/assets/index-Ab_1.js"\n} }]')).toBe("index-Ab_1.js");
    expect(einstieg("{}")).toBeUndefined();
  });
});
