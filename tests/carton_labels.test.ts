import { readFileSync } from "fs";
import { join } from "path";

/** The label reader lives in the plain JavaScript of the 3D house page: take just that part. */
const app = readFileSync(join(process.cwd(), "public/stock3d/app.js"), "utf8");
const part = (from: string, to: string) => app.slice(app.indexOf(from), app.indexOf(to));
const line = (from: string) => app.slice(app.indexOf(from)).split("\n")[0];
const { gtin, azerty, interno } = new Function(
  `${line("const BE=")}\n${line("const azerty=")}\n${line("const digito=")}\n${line("const interno=")}\n${part("function cuantos(", "function resuelve(")}
  return { gtin, azerty, interno };`,
)() as { gtin: (c: string) => { c: string; k: number; cx: number }; azerty: (c: string) => string; interno: (c: string) => boolean };

const SET = "5702016914177";
const LABEL = `020${SET}373`;

describe("outer box labels", () => {
  test.each([
    ["plain", LABEL],
    ["scanner prefix", `]C1${LABEL}`],
    ["prefix without its bracket", `C1${LABEL}`],
    ["separator in front", `\x1d${LABEL}`],
    ["prefix and separator", `]C1\x1d${LABEL}`],
    ["printed brackets", `(02)0${SET}(37)3`],
    ["batch after a separator", `${LABEL}\x1d10AB12`],
    ["date before the quantity", `020${SET}11251126373`],
  ])("the lower barcode gives the set and the quantity: %s", (_, code) => {
    expect(gtin(code)).toEqual({ c: SET, k: 3, cx: 2 });
  });

  test("a QWERTY scanner on an AZERTY keyboard", () => {
    const keys: Record<string, string> = { 0: "à", 1: "&", 2: "é", 3: '"', 4: "'", 5: "(", 6: "§", 7: "è", 8: "!", 9: "ç" };
    expect(gtin(azerty(`$C&${[...LABEL].map((d) => keys[d]).join("")}`))).toEqual({ c: SET, k: 3, cx: 2 });
  });

  test("the upper barcode is known as a carton, a set barcode is not", () => {
    expect(gtin(`0${SET}`)).toEqual({ c: SET, k: 0, cx: 1 });
    expect(gtin(SET)).toEqual({ c: SET, k: 0, cx: 0 });
    expect(gtin(`]E0${SET}`)).toEqual({ c: SET, k: 0, cx: 0 });
  });

  test("half a barcode is never counted, and other codes stay as they are", () => {
    expect(interno(LABEL.slice(-10))).toBe(true);
    for (const c of ["10300", "CMD-COUNT", "0-ABC-A01", "ISBN9781452182278"]) expect(gtin(c).c).toBe(c);
  });
});
