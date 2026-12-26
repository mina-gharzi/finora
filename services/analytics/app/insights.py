"""Pure insight calculation. No IO, no DB, no user-facing text."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_EXPENSES = 500
MAX_BUDGETS = 500
MAX_CATEGORY_ID_LENGTH = 128

MIN_EXPENSE_COUNT_FOR_STATUS = 5
MIN_EXPENSE_COUNT_FOR_COMPARISON = 5
TOTAL_CHANGE_THRESHOLD_PERCENT = 10
CATEGORY_SPIKE_THRESHOLD_PERCENT = 20
CATEGORY_SPIKE_MIN_SHARE_OF_PREVIOUS_TOTAL_PERCENT = 5
CATEGORY_SPIKE_MAX_RESULTS = 3
TOP_CATEGORY_THRESHOLD_PERCENT = 30
GOOD_SAVINGS_THRESHOLD_PERCENT = 20
BUDGET_AT_RISK_THRESHOLD_PERCENT = 80

Severity = Literal["critical", "warning", "info"]
Status = Literal["ok", "insufficient_data"]
InsightCode = Literal[
    "TOTAL_UP",
    "TOTAL_DOWN",
    "CATEGORY_SPIKE",
    "TOP_CATEGORY",
    "OVERSPENDING",
    "GOOD_SAVINGS",
    "BUDGET_EXCEEDED",
    "BUDGET_AT_RISK",
]

SEVERITY_ORDER: dict[Severity, int] = {"critical": 0, "warning": 1, "info": 2}


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class ExpenseItem(StrictModel):
    category_id: str = Field(min_length=1, max_length=MAX_CATEGORY_ID_LENGTH)
    amount: int = Field(gt=0)


class Period(StrictModel):
    # expense_count = number of expense transactions in the period.
    # expenses = complete per-category totals for those same transactions
    # (uncategorized transactions use a fixed category_id). No other rows.
    income: int = Field(ge=0)
    expense_count: int = Field(ge=0)
    expenses: list[ExpenseItem] = Field(max_length=MAX_EXPENSES)

    @model_validator(mode="after")
    def validate_unique_category_ids(self) -> Period:
        ids = [item.category_id for item in self.expenses]
        if len(ids) != len(set(ids)):
            raise ValueError("expense category_id values must be unique")
        return self

    @model_validator(mode="after")
    def validate_expense_contract(self) -> Period:
        if len(self.expenses) > self.expense_count:
            raise ValueError("expense category count cannot exceed expense_count")
        if (self.expense_count == 0) != (len(self.expenses) == 0):
            raise ValueError("expenses must be empty exactly when expense_count is 0")
        return self


class BudgetItem(StrictModel):
    category_id: str = Field(min_length=1, max_length=MAX_CATEGORY_ID_LENGTH)
    limit: int = Field(gt=0)


class InsightsRequest(StrictModel):
    current: Period
    previous: Period
    budgets: list[BudgetItem] = Field(max_length=MAX_BUDGETS)
    days_elapsed: int = Field(ge=0)
    days_in_period: int = Field(gt=0)

    @model_validator(mode="after")
    def validate_days(self) -> InsightsRequest:
        if self.days_elapsed > self.days_in_period:
            raise ValueError("days_elapsed must be <= days_in_period")
        return self

    @model_validator(mode="after")
    def validate_unique_budget_category_ids(self) -> InsightsRequest:
        ids = [item.category_id for item in self.budgets]
        if len(ids) != len(set(ids)):
            raise ValueError("budget category_id values must be unique")
        return self


class Insight(StrictModel):
    code: InsightCode
    severity: Severity
    category_id: str | None = None
    amount: int | None = None
    percent: int | None = None


class InsightsResponse(StrictModel):
    status: Status
    insights: list[Insight]


@dataclass(frozen=True)
class _InsightData:
    code: InsightCode
    severity: Severity
    category_id: str | None = None
    amount: int | None = None
    percent: int | None = None

    def to_model(self) -> Insight:
        return Insight(
            code=self.code,
            severity=self.severity,
            category_id=self.category_id,
            amount=self.amount,
            percent=self.percent,
        )


def _total_expenses(expenses: list[ExpenseItem]) -> int:
    return sum((item.amount for item in expenses), 0)


def _expense_map(expenses: list[ExpenseItem]) -> dict[str, int]:
    return {item.category_id: item.amount for item in expenses}


def _percent(numerator: int, denominator: int) -> int:
    # Integer percent, floor. Caller must ensure denominator > 0.
    return numerator * 100 // denominator


def _total_change_insights(
    current_total: int, previous_total: int
) -> list[_InsightData]:
    if previous_total <= 0:
        return []
    delta = current_total - previous_total
    if delta == 0:
        return []
    abs_delta = abs(delta)
    if abs_delta * 100 < TOTAL_CHANGE_THRESHOLD_PERCENT * previous_total:
        return []
    percent = _percent(abs_delta, previous_total)
    if delta > 0:
        return [
            _InsightData(
                code="TOTAL_UP",
                severity="warning",
                amount=delta,
                percent=percent,
            )
        ]
    return [
        _InsightData(
            code="TOTAL_DOWN",
            severity="info",
            amount=abs_delta,
            percent=percent,
        )
    ]


def _category_spike_insights(
    current: Period, previous: Period, previous_total: int
) -> list[_InsightData]:
    if previous_total <= 0:
        return []
    prev_map = _expense_map(previous.expenses)
    spikes: list[tuple[int, str, _InsightData]] = []
    for item in current.expenses:
        prev_amount = prev_map.get(item.category_id, 0)
        increase = item.amount - prev_amount
        if increase <= 0:
            continue
        # category up >= 20%
        if prev_amount == 0:
            # Cannot compute a finite percent increase from a zero baseline.
            continue
        if increase * 100 < CATEGORY_SPIKE_THRESHOLD_PERCENT * prev_amount:
            continue
        # increase >= 5% of previous total
        if (
            increase * 100
            < CATEGORY_SPIKE_MIN_SHARE_OF_PREVIOUS_TOTAL_PERCENT * previous_total
        ):
            continue
        percent = _percent(increase, prev_amount)
        spikes.append(
            (
                increase,
                item.category_id,
                _InsightData(
                    code="CATEGORY_SPIKE",
                    severity="warning",
                    category_id=item.category_id,
                    amount=increase,
                    percent=percent,
                ),
            )
        )
    spikes.sort(key=lambda row: (-row[0], row[1]))
    return [insight for _, _, insight in spikes[:CATEGORY_SPIKE_MAX_RESULTS]]


def _top_category_insight(current: Period, current_total: int) -> list[_InsightData]:
    if current_total <= 0:
        return []
    # Highest share first; tie-break by category_id for determinism.
    top = min(current.expenses, key=lambda item: (-item.amount, item.category_id))
    if top.amount * 100 < TOP_CATEGORY_THRESHOLD_PERCENT * current_total:
        return []
    return [
        _InsightData(
            code="TOP_CATEGORY",
            severity="info",
            category_id=top.category_id,
            amount=top.amount,
            percent=_percent(top.amount, current_total),
        )
    ]


def _overspending_insights(current: Period, current_total: int) -> list[_InsightData]:
    if current.income <= 0:
        return []
    if current_total <= current.income:
        return []
    overspend = current_total - current.income
    return [
        _InsightData(
            code="OVERSPENDING",
            severity="critical",
            amount=overspend,
            percent=_percent(overspend, current.income),
        )
    ]


def _good_savings_insights(
    request: InsightsRequest, current_total: int
) -> list[_InsightData]:
    if request.days_elapsed != request.days_in_period:
        return []
    income = request.current.income
    if income <= 0:
        return []
    savings = income - current_total
    if savings * 100 < GOOD_SAVINGS_THRESHOLD_PERCENT * income:
        return []
    return [
        _InsightData(
            code="GOOD_SAVINGS",
            severity="info",
            amount=savings,
            percent=_percent(savings, income),
        )
    ]


def _budget_insights(request: InsightsRequest) -> list[_InsightData]:
    spent_by_category = _expense_map(request.current.expenses)
    results: list[_InsightData] = []
    for budget in request.budgets:
        spent = spent_by_category.get(budget.category_id, 0)
        if spent > budget.limit:
            results.append(
                _InsightData(
                    code="BUDGET_EXCEEDED",
                    severity="critical",
                    category_id=budget.category_id,
                    amount=spent - budget.limit,
                    percent=_percent(spent, budget.limit),
                )
            )
            continue
        if (
            request.days_elapsed < request.days_in_period
            and spent * 100 >= BUDGET_AT_RISK_THRESHOLD_PERCENT * budget.limit
        ):
            results.append(
                _InsightData(
                    code="BUDGET_AT_RISK",
                    severity="warning",
                    category_id=budget.category_id,
                    amount=spent,
                    percent=_percent(spent, budget.limit),
                )
            )
    return results


def compute_insights(request: InsightsRequest) -> InsightsResponse:
    if request.current.expense_count < MIN_EXPENSE_COUNT_FOR_STATUS:
        return InsightsResponse(status="insufficient_data", insights=[])

    current_total = _total_expenses(request.current.expenses)
    previous_total = _total_expenses(request.previous.expenses)

    insights: list[_InsightData] = []

    if request.previous.expense_count >= MIN_EXPENSE_COUNT_FOR_COMPARISON:
        insights.extend(_total_change_insights(current_total, previous_total))
        insights.extend(
            _category_spike_insights(request.current, request.previous, previous_total)
        )

    insights.extend(_top_category_insight(request.current, current_total))
    insights.extend(_overspending_insights(request.current, current_total))
    insights.extend(_good_savings_insights(request, current_total))
    insights.extend(_budget_insights(request))

    insights.sort(key=lambda item: (SEVERITY_ORDER[item.severity],))
    return InsightsResponse(
        status="ok",
        insights=[item.to_model() for item in insights],
    )
