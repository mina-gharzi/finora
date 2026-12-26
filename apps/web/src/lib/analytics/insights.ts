import "server-only";

import { z } from "zod";
import { analyticsPost, type AnalyticsUnavailableReason } from "@/lib/analytics/client";
import { ensureRecurringFresh, requireUserId } from "@/lib/dal";
import { logger } from "@/lib/logger";
import { listCategories } from "@/lib/finance/categories";
import { listBudgetsWithProgress } from "@/lib/finance/budgets";
import {
  getInsightsPeriodData,
  type DashboardRangeBounds,
} from "@/lib/finance/dashboard";
import {
  addDays,
  endOfJalaliMonth,
  jalaliParts,
  startOfJalaliMonth,
} from "@/lib/finance/dashboard-range";
import { todayInTehranIso } from "@/lib/finance/today";

const UNCATEGORIZED_CATEGORY_ID = "__uncategorized__";
const UNCATEGORIZED_CATEGORY_NAME = "بدون دسته‌بندی";

// Mirrors MAX_EXPENSES and MAX_BUDGETS in services/analytics/app/insights.py.
const MAX_EXPENSES = 500;
const MAX_BUDGETS = 500;

const insightSeveritySchema = z.enum(["critical", "warning", "info"]);
const insightCodeSchema = z.enum([
  "TOTAL_UP",
  "TOTAL_DOWN",
  "CATEGORY_SPIKE",
  "TOP_CATEGORY",
  "OVERSPENDING",
  "GOOD_SAVINGS",
  "BUDGET_EXCEEDED",
  "BUDGET_AT_RISK",
]);

const insightSchema = z.object({
  code: insightCodeSchema,
  severity: insightSeveritySchema,
  category_id: z.string().min(1).nullable(),
  amount: z.number().int().nullable(),
  percent: z.number().int().nullable(),
});

export const insightsResponseSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    insights: z.array(insightSchema),
  }),
  z.object({
    status: z.literal("insufficient_data"),
    insights: z.array(insightSchema).max(0),
  }),
]);

type RawInsight = z.infer<typeof insightSchema>;

export type InsightSeverity = z.infer<typeof insightSeveritySchema>;
export type InsightCode = z.infer<typeof insightCodeSchema>;

export interface Insight {
  code: InsightCode;
  severity: InsightSeverity;
  categoryId: string | null;
  categoryName: string | null;
  amount: number | null;
  percent: number | null;
}

export type InsightsResult =
  | { status: "ok"; insights: Insight[] }
  | { status: "insufficient_data"; insights: [] }
  | { status: "unavailable"; reason: AnalyticsUnavailableReason };

interface InsightsPeriodPayload {
  income: number;
  expense_count: number;
  expenses: Array<{ category_id: string; amount: number }>;
}

export interface InsightsPayload {
  current: InsightsPeriodPayload;
  previous: InsightsPeriodPayload;
  budgets: Array<{ category_id: string; limit: number }>;
  days_elapsed: number;
  days_in_period: number;
}

export interface InsightsPeriods {
  current: DashboardRangeBounds;
  previous: DashboardRangeBounds;
  daysElapsed: number;
  daysInPeriod: number;
}

function assertSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a safe non-negative integer.`);
  }
  return value;
}

function daysInJalaliMonth(isoDate: string): number {
  const endDay = jalaliParts(endOfJalaliMonth(isoDate)).day;
  return assertSafeInteger(endDay, "daysInPeriod");
}

export function computeInsightsPeriods(todayIso: string): InsightsPeriods {
  const currentFrom = startOfJalaliMonth(todayIso);
  const currentTo = todayIso;
  const daysElapsed = assertSafeInteger(jalaliParts(todayIso).day, "daysElapsed");
  const daysInPeriod = daysInJalaliMonth(todayIso);

  const previousMonthStart = startOfJalaliMonth(addDays(currentFrom, -1));
  const previousMonthLength = daysInJalaliMonth(previousMonthStart);
  const previousDays = Math.min(daysElapsed, previousMonthLength);

  return {
    current: { from: currentFrom, to: currentTo },
    previous: {
      from: previousMonthStart,
      to: addDays(previousMonthStart, previousDays - 1),
    },
    daysElapsed,
    daysInPeriod,
  };
}

async function buildPeriodPayload(
  userId: string,
  range: DashboardRangeBounds,
): Promise<InsightsPeriodPayload> {
  const data = await getInsightsPeriodData(userId, range);

  return {
    income: assertSafeInteger(data.income, "income"),
    expense_count: assertSafeInteger(data.expenseCount, "expense_count"),
    expenses: data.expenses.map((row) => ({
      category_id: row.categoryId ?? UNCATEGORIZED_CATEGORY_ID,
      amount: assertSafeInteger(row.amount, "amount"),
    })),
  };
}

function mapInsight(
  insight: RawInsight,
  categoryNames: ReadonlyMap<string, string>,
): Insight {
  const categoryName =
    insight.category_id === null
      ? null
      : categoryNames.get(insight.category_id) ?? null;
  return {
    code: insight.code,
    severity: insight.severity,
    categoryId: insight.category_id,
    categoryName,
    amount: insight.amount,
    percent: insight.percent,
  };
}

export async function getInsights(): Promise<InsightsResult> {
  const userId = await requireUserId();
  await ensureRecurringFresh(userId);

  const periods = computeInsightsPeriods(todayInTehranIso());
  const [current, previous, budgets, ownedCategories] = await Promise.all([
    buildPeriodPayload(userId, periods.current),
    buildPeriodPayload(userId, periods.previous),
    listBudgetsWithProgress(userId, periods.current.from ?? todayInTehranIso()),
    listCategories(userId),
  ]);

  const payload: InsightsPayload = {
    current,
    previous,
    budgets: budgets.map((budget) => ({
      category_id: budget.categoryId,
      limit: assertSafeInteger(budget.limitAmount, "budget.limit"),
    })),
    days_elapsed: periods.daysElapsed,
    days_in_period: periods.daysInPeriod,
  };

  // Python enforces max_length=500 on both expense and budget lists and
  // rejects the whole request if either is exceeded. Never truncate: a partial
  // payload would produce wrong totals and insights. Log only the reason.
  if (current.expenses.length > MAX_EXPENSES || previous.expenses.length > MAX_EXPENSES) {
    logger.warn("analytics.insights.payload_limit_exceeded", { reason: "expenses_limit" });
    return { status: "unavailable", reason: "payload_limit" };
  }
  if (payload.budgets.length > MAX_BUDGETS) {
    logger.warn("analytics.insights.payload_limit_exceeded", { reason: "budgets_limit" });
    return { status: "unavailable", reason: "payload_limit" };
  }

  const result = await analyticsPost("/insights", payload, insightsResponseSchema);
  if (!result.ok) {
    return { status: "unavailable", reason: result.reason };
  }

  const categoryNames = new Map<string, string>([
    [UNCATEGORIZED_CATEGORY_ID, UNCATEGORIZED_CATEGORY_NAME],
  ]);
  for (const category of ownedCategories) {
    if (category.userId === userId) {
      categoryNames.set(category.id, category.name);
    }
  }

  if (result.data.status === "insufficient_data") {
    return { status: "insufficient_data", insights: [] };
  }

  return {
    status: "ok",
    insights: result.data.insights.map((insight) => mapInsight(insight, categoryNames)),
  };
}
