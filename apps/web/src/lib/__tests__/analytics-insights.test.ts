/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  requireUserId: vi.fn(),
  ensureRecurringFresh: vi.fn(),
  todayInTehranIso: vi.fn(),
  getInsightsPeriodData: vi.fn(),
  listBudgetsWithProgress: vi.fn(),
  listCategories: vi.fn(),
  analyticsPost: vi.fn(),
}));

vi.mock("@/lib/dal", () => ({
  requireUserId: h.requireUserId,
  ensureRecurringFresh: h.ensureRecurringFresh,
}));

vi.mock("@/lib/finance/today", () => ({
  todayInTehranIso: h.todayInTehranIso,
}));

vi.mock("@/lib/finance/dashboard", () => ({
  getInsightsPeriodData: h.getInsightsPeriodData,
}));

vi.mock("@/lib/finance/budgets", () => ({
  listBudgetsWithProgress: h.listBudgetsWithProgress,
}));

vi.mock("@/lib/finance/categories", () => ({
  listCategories: h.listCategories,
}));

vi.mock("@/lib/analytics/client", () => ({
  analyticsPost: h.analyticsPost,
}));

import { computeInsightsPeriods, getInsights } from "@/lib/analytics/insights";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const emptyPeriod = () => ({ income: 0, expenseCount: 0, expenses: [] });

beforeEach(() => {
  vi.clearAllMocks();
  h.requireUserId.mockResolvedValue(OWNER);
  h.ensureRecurringFresh.mockResolvedValue(undefined);
  h.todayInTehranIso.mockReturnValue("2026-10-18"); // 1405/07/26 Mehr
  h.getInsightsPeriodData.mockResolvedValue(emptyPeriod());
  h.listBudgetsWithProgress.mockResolvedValue([]);
  h.listCategories.mockResolvedValue([]);
  h.analyticsPost.mockResolvedValue({
    ok: true,
    data: { status: "insufficient_data", insights: [] },
  });
});

describe("computeInsightsPeriods", () => {
  it("computes current month-to-date and previous same-days window", () => {
    // 2026-10-18 = 1405/07/26 (Mehr, 30 days). Start 2026-09-23.
    const periods = computeInsightsPeriods("2026-10-18");
    expect(periods).toEqual({
      current: { from: "2026-09-23", to: "2026-10-18" },
      previous: { from: "2026-08-23", to: "2026-09-17" },
      daysElapsed: 26,
      daysInPeriod: 30,
    });
  });

  it("caps previous period to previous month length (31-day current, 30-day previous)", () => {
    // 2026-04-20 = 1405/01/31 (Farvardin 31 days). Previous is Esfand 1404 (29 days).
    const periods = computeInsightsPeriods("2026-04-20");
    expect(periods).toEqual({
      current: { from: "2026-03-21", to: "2026-04-20" },
      previous: { from: "2026-02-20", to: "2026-03-20" }, // full Esfand 29 days
      daysElapsed: 31,
      daysInPeriod: 31,
    });
  });

  it("handles Esfand (29 days) current month to full previous 30-day month capped", () => {
    // 2026-03-20 = 1404/12/29 (Esfand 1404, 29 days). Previous is Bahman 1404 (30 days).
    const periods = computeInsightsPeriods("2026-03-20");
    expect(periods).toEqual({
      current: { from: "2026-02-20", to: "2026-03-20" },
      previous: { from: "2026-01-21", to: "2026-02-18" }, // 29 days of Bahman
      daysElapsed: 29,
      daysInPeriod: 29,
    });
  });

  it("handles 30-day current month with previous 31-day month (uses same day count)", () => {
    // 2026-10-22 = 1405/07/30 (Mehr, 30 days). Previous is Shahrivar (31 days).
    const periods = computeInsightsPeriods("2026-10-22");
    expect(periods).toEqual({
      current: { from: "2026-09-23", to: "2026-10-22" },
      previous: { from: "2026-08-23", to: "2026-09-21" }, // 30 days of Shahrivar
      daysElapsed: 30,
      daysInPeriod: 30,
    });
  });

  it("handles first day of month", () => {
    // 2026-09-23 = 1405/07/01
    const periods = computeInsightsPeriods("2026-09-23");
    expect(periods).toEqual({
      current: { from: "2026-09-23", to: "2026-09-23" },
      previous: { from: "2026-08-23", to: "2026-08-23" },
      daysElapsed: 1,
      daysInPeriod: 30,
    });
  });
});

describe("getInsights", () => {
  it("scopes to the session user and runs ensureRecurringFresh before querying", async () => {
    await getInsights();

    expect(h.requireUserId).toHaveBeenCalledTimes(1);
    expect(h.ensureRecurringFresh).toHaveBeenCalledWith(OWNER);
    expect(h.ensureRecurringFresh.mock.invocationCallOrder[0]).toBeLessThan(
      h.getInsightsPeriodData.mock.invocationCallOrder[0]!,
    );
    expect(h.getInsightsPeriodData).toHaveBeenCalledWith(OWNER, expect.any(Object));
    expect(h.listBudgetsWithProgress).toHaveBeenCalledWith(OWNER, "2026-09-23");
    expect(h.listCategories).toHaveBeenCalledWith(OWNER);
  });

  it("sends only ids and numbers (no names/notes) from the single-query period data", async () => {
    h.getInsightsPeriodData
      .mockResolvedValueOnce({
        income: 5_000_000,
        expenseCount: 5,
        expenses: [
          { categoryId: "cat-food", amount: 700_000 },
          { categoryId: null, amount: 500_000 },
        ],
      })
      .mockResolvedValueOnce({
        income: 4_000_000,
        expenseCount: 4,
        expenses: [{ categoryId: "cat-food", amount: 900_000 }],
      });
    h.listBudgetsWithProgress.mockResolvedValueOnce([
      { categoryId: "cat-food", limitAmount: 1_000_000 },
    ]);

    await getInsights();

    expect(h.analyticsPost).toHaveBeenCalledTimes(1);
    const [path, payload, schema] = h.analyticsPost.mock.calls[0] as [string, unknown, unknown];
    expect(path).toBe("/insights");
    expect(schema).toBeDefined();

    expect(payload).toEqual({
      current: {
        income: 5_000_000,
        expense_count: 5,
        expenses: [
          { category_id: "cat-food", amount: 700_000 },
          { category_id: "__uncategorized__", amount: 500_000 },
        ],
      },
      previous: {
        income: 4_000_000,
        expense_count: 4,
        expenses: [{ category_id: "cat-food", amount: 900_000 }],
      },
      budgets: [{ category_id: "cat-food", limit: 1_000_000 }],
      days_elapsed: 26,
      days_in_period: 30,
    });

    // No names/notes leak into analytics payload.
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("name");
    expect(serialized).not.toContain("note");
    expect(serialized).not.toContain("Groceries");
  });

  it("queries current and previous ranges with dashboard-style bounds (no transfers)", async () => {
    await getInsights();

    expect(h.getInsightsPeriodData).toHaveBeenNthCalledWith(1, OWNER, {
      from: "2026-09-23",
      to: "2026-10-18",
    });
    expect(h.getInsightsPeriodData).toHaveBeenNthCalledWith(2, OWNER, {
      from: "2026-08-23",
      to: "2026-09-17",
    });
  });

  it("maps category_id to owned category names only", async () => {
    h.getInsightsPeriodData.mockResolvedValueOnce({
      income: 0,
      expenseCount: 7,
      expenses: [
        { categoryId: "cat-owned", amount: 100 },
        { categoryId: "cat-foreign", amount: 200 },
        { categoryId: null, amount: 50 },
      ],
    });
    h.listCategories.mockResolvedValueOnce([
      { id: "cat-owned", name: "خوراک", userId: OWNER },
      { id: "cat-other", name: "Other user", userId: OTHER },
    ]);
    h.analyticsPost.mockResolvedValueOnce({
      ok: true,
      data: {
        status: "ok",
        insights: [
          { code: "TOP_CATEGORY", severity: "info", category_id: "cat-owned", amount: 100, percent: 28 },
          { code: "CATEGORY_SPIKE", severity: "warning", category_id: "cat-foreign", amount: 200, percent: 50 },
          { code: "BUDGET_AT_RISK", severity: "warning", category_id: "__uncategorized__", amount: 50, percent: 80 },
          { code: "OVERSPENDING", severity: "critical", category_id: null, amount: 350, percent: 100 },
        ],
      },
    });

    const result = await getInsights();

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.insights[0]).toMatchObject({ categoryId: "cat-owned", categoryName: "خوراک" });
    expect(result.insights[1]).toMatchObject({ categoryId: "cat-foreign", categoryName: null });
    expect(result.insights[2]).toMatchObject({
      categoryId: "__uncategorized__",
      categoryName: "بدون دسته‌بندی",
    });
    expect(result.insights[3]).toMatchObject({ categoryId: null, categoryName: null });
  });

  it("returns insufficient_data as typed result", async () => {
    h.analyticsPost.mockResolvedValueOnce({
      ok: true,
      data: { status: "insufficient_data", insights: [] },
    });

    const result = await getInsights();
    expect(result).toEqual({ status: "insufficient_data", insights: [] });
  });

  it("returns unavailable when analytics is down/misconfigured", async () => {
    h.analyticsPost.mockResolvedValueOnce({ ok: false, reason: "timeout" });

    const result = await getInsights();
    expect(result).toEqual({ status: "unavailable", reason: "timeout" });
  });

  it("handles empty month (no expenses) with contract-safe payload", async () => {
    await getInsights();

    const [, payload] = h.analyticsPost.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.current).toEqual({ income: 0, expense_count: 0, expenses: [] });
    expect(payload.previous).toEqual({ income: 0, expense_count: 0, expenses: [] });
    expect(payload.budgets).toEqual([]);
  });

  it("does not post when expenses exceed 500, logs only the reason without data", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const manyExpenses = Array.from({ length: 501 }, (_, index) => ({
      categoryId: `secret-category-${index}`,
      amount: 1_000 + index,
    }));
    h.getInsightsPeriodData.mockResolvedValueOnce({
      income: 123_456,
      expenseCount: 501,
      expenses: manyExpenses,
    });

    const result = await getInsights();

    expect(result).toEqual({ status: "unavailable", reason: "payload_limit" });
    expect(h.analyticsPost).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const logLine = String(warn.mock.calls[0]![0]);
    expect(logLine).toContain("analytics.insights.payload_limit_exceeded");
    expect(logLine).toContain("expenses_limit");
    expect(logLine).not.toContain("secret-category");
    expect(logLine).not.toContain("123456");
    expect(logLine).not.toContain("501");
    warn.mockRestore();
  });

  it("does not post when previous-period expenses exceed 500", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.getInsightsPeriodData.mockResolvedValueOnce(emptyPeriod());
    h.getInsightsPeriodData.mockResolvedValueOnce({
      income: 0,
      expenseCount: 501,
      expenses: Array.from({ length: 501 }, (_, index) => ({
        categoryId: `cat-${index}`,
        amount: 100,
      })),
    });

    const result = await getInsights();

    expect(result).toEqual({ status: "unavailable", reason: "payload_limit" });
    expect(h.analyticsPost).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("does not post when budgets exceed 500, logs only the reason without data", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.listBudgetsWithProgress.mockResolvedValueOnce(
      Array.from({ length: 501 }, (_, index) => ({
        categoryId: `secret-budget-${index}`,
        limitAmount: 2_000 + index,
      })),
    );

    const result = await getInsights();

    expect(result).toEqual({ status: "unavailable", reason: "payload_limit" });
    expect(h.analyticsPost).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const logLine = String(warn.mock.calls[0]![0]);
    expect(logLine).toContain("analytics.insights.payload_limit_exceeded");
    expect(logLine).toContain("budgets_limit");
    expect(logLine).not.toContain("secret-budget");
    expect(logLine).not.toContain("501");
    warn.mockRestore();
  });

  it("posts at the exact 500 expenses / 500 budgets limits", async () => {
    const expenses = Array.from({ length: 500 }, (_, index) => ({
      categoryId: `cat-${index}`,
      amount: 100,
    }));
    h.getInsightsPeriodData.mockResolvedValue({
      income: 0,
      expenseCount: 500,
      expenses,
    });
    h.listBudgetsWithProgress.mockResolvedValueOnce(
      Array.from({ length: 500 }, (_, index) => ({
        categoryId: `cat-${index}`,
        limitAmount: 1_000,
      })),
    );

    const result = await getInsights();

    expect(result).toEqual({ status: "insufficient_data", insights: [] });
    expect(h.analyticsPost).toHaveBeenCalledTimes(1);
  });
});
