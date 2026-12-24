import { describe, expect, it } from "vitest";
import {
  buildTransfersHref,
  MAX_TRANSFERS_PAGE,
  parseTransfersPage,
  TRANSFERS_PAGE_SIZE,
} from "../transfers-query";

describe("transfers query helpers", () => {
  it("defaults invalid page values to 1", () => {
    expect(parseTransfersPage(undefined)).toBe(1);
    expect(parseTransfersPage(["2", "3"])).toBe(2);
    for (const value of ["0", "-1", "1.5", "abc", "", " 2 ", "1e2", "+2"]) {
      expect(parseTransfersPage(value)).toBe(1);
    }
    expect(parseTransfersPage(String(MAX_TRANSFERS_PAGE + 1))).toBe(1);
  });

  it("accepts valid page numbers within the bound", () => {
    expect(parseTransfersPage("1")).toBe(1);
    expect(parseTransfersPage("2")).toBe(2);
    expect(parseTransfersPage(String(MAX_TRANSFERS_PAGE))).toBe(
      MAX_TRANSFERS_PAGE,
    );
  });

  it("builds page links and matches the DAL page size", () => {
    expect(TRANSFERS_PAGE_SIZE).toBe(50);
    expect(buildTransfersHref(1)).toBe("/accounts/transfers");
    expect(buildTransfersHref(2)).toBe("/accounts/transfers?page=2");
  });
});
