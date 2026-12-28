import { datesInText, formatDate, formatDateTime, parseTypedDate } from "@/lib/dates";

describe("dates are shown as dd/mm/yyyy", () => {
  it("formats in Belgian time", () => {
    expect(formatDate("2026-03-04T00:00:00Z")).toBe("04/03/2026");
    expect(formatDateTime("2026-12-28T23:30:00Z")).toBe("29/12/2026 00:30");
    expect(formatDateTime("2026-07-01T12:05:00Z")).toBe("01/07/2026 14:05");
  });

  it("rewrites dates inside texts from elsewhere", () => {
    expect(datesInText("retired 2026-12-31, cached 2026-01-02 10:00")).toBe("retired 31/12/2026, cached 02/01/2026 10:00");
    expect(datesInText("January 2, 2017")).toBe("02/01/2017");
    expect(datesInText("Sept. 9, 2021 and May 10, 2022")).toBe("09/09/2021 and 10/05/2022");
    expect(datesInText("February 2024")).toBe("February 2024");
    expect(datesInText("SKU 12026-12-311")).toBe("SKU 12026-12-311");
  });

  it("reads a typed date day first", () => {
    expect(parseTypedDate("03/04/2026")?.toISOString()).toBe("2026-04-03T00:00:00.000Z");
    expect(parseTypedDate(" 3-4-2026 ")?.toISOString()).toBe("2026-04-03T00:00:00.000Z");
    expect(parseTypedDate("12/28/2026")).toBeNull();
    expect(parseTypedDate("31/02/2026")).toBeNull();
    expect(parseTypedDate("2026-04-03")).toBeNull();
  });
});
