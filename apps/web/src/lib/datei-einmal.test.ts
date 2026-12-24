import { describe, expect, it } from "vitest";
import { dateiEinmal } from "./datei-einmal.ts";

describe("Datei nur einmal hochladen (#3743)", () => {
  const datei = (name: string) => new File(["x"], name);
  function server() {
    const aufrufe: string[] = [];
    let bekannt = true;
    const hole = dateiEinmal(async (mit, kennung, _anfrage: null) => {
      aufrufe.push(mit ? `Datei ${mit.name}` : `Kennung ${kennung}`);
      if (!mit && !bekannt) return { dateiFehlt: true as const };
      bekannt = true;
      return { datei: "k1" };
    });
    return { hole, aufrufe, vergessen: () => (bekannt = false) };
  }

  it("schickt die Datei beim ersten Mal, danach die Kennung, eine andere Datei wieder mit", async () => {
    const { hole, aufrufe } = server();
    const a = datei("a.pdf");
    await hole(a, null);
    await hole(a, null);
    await hole(datei("b.pdf"), null);
    expect(aufrufe).toEqual(["Datei a.pdf", "Kennung k1", "Datei b.pdf"]);
  });

  it("schickt die Datei noch einmal, wenn der Server sie nicht mehr hat", async () => {
    const { hole, aufrufe, vergessen } = server();
    const a = datei("a.pdf");
    await hole(a, null);
    vergessen();
    expect(await hole(a, null)).toEqual({ datei: "k1" });
    expect(aufrufe).toEqual(["Datei a.pdf", "Kennung k1", "Datei a.pdf"]);
  });
});
