from typing import Any

from app.insights import (
    CATEGORY_SPIKE_MAX_RESULTS,
    MIN_EXPENSE_COUNT_FOR_COMPARISON,
    MIN_EXPENSE_COUNT_FOR_STATUS,
    InsightsRequest,
    compute_insights,
)
from fastapi.testclient import TestClient

from tests.helpers import auth_headers

ENDPOINT = "/insights"


def period(
    *,
    income: int = 0,
    expense_count: int | None = None,
    expenses: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    exps = expenses if expenses is not None else []
    if expense_count is None:
        expense_count = max(MIN_EXPENSE_COUNT_FOR_STATUS, len(exps)) if exps else 0
    return {
        "income": income,
        "expense_count": expense_count,
        "expenses": exps,
    }


def payload(
    *,
    current: dict[str, Any] | None = None,
    previous: dict[str, Any] | None = None,
    budgets: list[dict[str, Any]] | None = None,
    days_elapsed: int = 10,
    days_in_period: int = 30,
) -> dict[str, Any]:
    return {
        "current": current or period(),
        "previous": previous or period(),
        "budgets": budgets if budgets is not None else [],
        "days_elapsed": days_elapsed,
        "days_in_period": days_in_period,
    }


def post_insights(
    client: TestClient, body: dict[str, Any], token: str | None = None
) -> Any:
    headers = auth_headers(token)
    return client.post(ENDPOINT, json=body, headers=headers)


def find_insights(result: dict[str, Any], code: str) -> list[dict[str, Any]]:
    return [i for i in result["insights"] if i["code"] == code]


class TestAuth:
    def test_insights_requires_token(self, client: TestClient) -> None:
        response = client.post(ENDPOINT, json=payload())
        assert response.status_code == 401
        assert response.json() == {"detail": "Unauthorized"}
        assert response.headers.get("www-authenticate") == "Bearer"

    def test_insights_rejects_invalid_token(self, client: TestClient) -> None:
        response = client.post(
            ENDPOINT, json=payload(), headers={"Authorization": "Bearer bad"}
        )
        assert response.status_code == 401


class TestValidation:
    def test_rejects_extra_field_top_level(self, client: TestClient) -> None:
        body = payload()
        body["extra"] = 1
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_extra_field_in_period(self, client: TestClient) -> None:
        body = payload()
        body["current"]["extra"] = 1
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_extra_field_in_expense(self, client: TestClient) -> None:
        body = payload(
            current=period(expenses=[{"category_id": "c1", "amount": 1, "x": 1}])
        )
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_float_money(self, client: TestClient) -> None:
        body = payload(current=period(income=1.5))  # type: ignore[arg-type]
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_bool_as_int(self, client: TestClient) -> None:
        body = payload(current=period(income=True))
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_negative_amount(self, client: TestClient) -> None:
        body = payload(current=period(expenses=[{"category_id": "c1", "amount": -1}]))
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_zero_amount(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=1, expenses=[{"category_id": "c1", "amount": 0}]
            )
        )
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_expenses_present_when_expense_count_zero(
        self, client: TestClient
    ) -> None:
        body = payload(
            current=period(
                expense_count=0, expenses=[{"category_id": "c1", "amount": 100}]
            )
        )
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_empty_expenses_when_expense_count_positive(
        self, client: TestClient
    ) -> None:
        body = payload(current=period(expense_count=5, expenses=[]))
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_more_expense_categories_than_expense_count(
        self, client: TestClient
    ) -> None:
        body = payload(
            current=period(
                expense_count=1,
                expenses=[
                    {"category_id": "c1", "amount": 100},
                    {"category_id": "c2", "amount": 200},
                ],
            )
        )
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_negative_income(self, client: TestClient) -> None:
        body = payload(current=period(income=-1))
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_negative_expense_count(self, client: TestClient) -> None:
        body = payload(current=period(expense_count=-1))
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_zero_budget_limit(self, client: TestClient) -> None:
        body = payload(budgets=[{"category_id": "c1", "limit": 0}])
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_negative_budget_limit(self, client: TestClient) -> None:
        body = payload(budgets=[{"category_id": "c1", "limit": -100}])
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_duplicate_expense_category_ids(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expenses=[
                    {"category_id": "c1", "amount": 100},
                    {"category_id": "c1", "amount": 200},
                ]
            )
        )
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_duplicate_budget_category_ids(self, client: TestClient) -> None:
        body = payload(
            budgets=[
                {"category_id": "c1", "limit": 100},
                {"category_id": "c1", "limit": 200},
            ]
        )
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_days_elapsed_greater_than_period(self, client: TestClient) -> None:
        body = payload(days_elapsed=31, days_in_period=30)
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_days_in_period_zero(self, client: TestClient) -> None:
        body = payload(days_elapsed=0, days_in_period=0)
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_negative_days_elapsed(self, client: TestClient) -> None:
        body = payload(days_elapsed=-1, days_in_period=30)
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_too_many_expenses(self, client: TestClient) -> None:
        expenses = [{"category_id": f"c{i}", "amount": 1} for i in range(501)]
        body = payload(current=period(expense_count=501, expenses=expenses))
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_too_many_budgets(self, client: TestClient) -> None:
        budgets = [{"category_id": f"c{i}", "limit": 1} for i in range(501)]
        body = payload(budgets=budgets)
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_empty_category_id(self, client: TestClient) -> None:
        body = payload(current=period(expenses=[{"category_id": "", "amount": 1}]))
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_rejects_missing_field(self, client: TestClient) -> None:
        body = payload()
        del body["budgets"]
        response = post_insights(client, body)
        assert response.status_code == 422

    def test_accepts_empty_lists(self, client: TestClient) -> None:
        body = payload(
            current=period(income=0, expense_count=0, expenses=[]),
            previous=period(income=0, expense_count=0, expenses=[]),
            budgets=[],
            days_elapsed=0,
            days_in_period=30,
        )
        response = post_insights(client, body)
        assert response.status_code == 200
        assert response.json() == {"status": "insufficient_data", "insights": []}


class TestInsufficientData:
    def test_current_expense_count_below_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=MIN_EXPENSE_COUNT_FOR_STATUS - 1,
                expenses=[{"category_id": "c1", "amount": 500}],
            ),
            previous=period(
                income=1000,
                expense_count=10,
                expenses=[{"category_id": "c1", "amount": 100}],
            ),
            days_elapsed=30,
            days_in_period=30,
        )
        response = post_insights(client, body)
        assert response.status_code == 200
        assert response.json() == {"status": "insufficient_data", "insights": []}

    def test_current_expense_count_at_threshold_is_not_insufficient(
        self, client: TestClient
    ) -> None:
        body = payload(
            current=period(
                income=0,
                expense_count=MIN_EXPENSE_COUNT_FOR_STATUS,
                expenses=[
                    {"category_id": f"c{i}", "amount": 100}
                    for i in range(MIN_EXPENSE_COUNT_FOR_STATUS)
                ],
            ),
            previous=period(income=0, expense_count=0, expenses=[]),
        )
        response = post_insights(client, body)
        assert response.status_code == 200
        assert response.json()["status"] == "ok"


class TestTotalChange:
    def test_total_up_at_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1100}],
            ),
            previous=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1000}],
            ),
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "TOTAL_UP")
        assert len(insights) == 1
        assert insights[0]["severity"] == "warning"
        assert insights[0]["amount"] == 100
        assert insights[0]["percent"] == 10

    def test_total_up_below_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1099}],
            ),
            previous=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1000}],
            ),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "TOTAL_UP") == []
        assert find_insights(result, "TOTAL_DOWN") == []

    def test_total_up_above_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1200}],
            ),
            previous=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1000}],
            ),
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "TOTAL_UP")
        assert len(insights) == 1
        assert insights[0]["amount"] == 200
        assert insights[0]["percent"] == 20

    def test_total_down_at_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 900}],
            ),
            previous=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1000}],
            ),
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "TOTAL_DOWN")
        assert len(insights) == 1
        assert insights[0]["severity"] == "info"
        assert insights[0]["amount"] == 100
        assert insights[0]["percent"] == 10

    def test_total_down_below_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 901}],
            ),
            previous=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1000}],
            ),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "TOTAL_DOWN") == []

    def test_total_down_above_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 800}],
            ),
            previous=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1000}],
            ),
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "TOTAL_DOWN")
        assert len(insights) == 1
        assert insights[0]["amount"] == 200
        assert insights[0]["percent"] == 20

    def test_no_comparison_when_previous_expense_count_too_low(
        self, client: TestClient
    ) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 2000}],
            ),
            previous=period(
                expense_count=MIN_EXPENSE_COUNT_FOR_COMPARISON - 1,
                expenses=[{"category_id": "c1", "amount": 100}],
            ),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "TOTAL_UP") == []
        assert find_insights(result, "TOTAL_DOWN") == []

    def test_zero_previous_total_no_total_change(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 500}],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "TOTAL_UP") == []
        assert find_insights(result, "TOTAL_DOWN") == []


class TestCategorySpike:
    def test_at_threshold(self, client: TestClient) -> None:
        # previous total = 1000, category prev=200, increase=50
        # 50/200 = 25% >= 20%, 50/1000 = 5% >= 5%
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 250},
                    {"category_id": "other", "amount": 750},
                ],
            ),
            previous=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 200},
                    {"category_id": "other", "amount": 800},
                ],
            ),
        )
        result = post_insights(client, body).json()
        spikes = find_insights(result, "CATEGORY_SPIKE")
        assert len(spikes) == 1
        assert spikes[0] == {
            "code": "CATEGORY_SPIKE",
            "severity": "warning",
            "category_id": "food",
            "amount": 50,
            "percent": 25,
        }

    def test_below_category_percent_threshold(self, client: TestClient) -> None:
        # prev cat 500, current 599, increase 99 => 19.8% of category
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 599},
                    {"category_id": "other", "amount": 401},
                ],
            ),
            previous=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 500},
                    {"category_id": "other", "amount": 500},
                ],
            ),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "CATEGORY_SPIKE") == []

    def test_below_previous_total_share_threshold(self, client: TestClient) -> None:
        # prev cat 200, current 249, increase 49
        # 24.5% of category but 4.9% of prev total
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 249},
                    {"category_id": "other", "amount": 751},
                ],
            ),
            previous=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 200},
                    {"category_id": "other", "amount": 800},
                ],
            ),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "CATEGORY_SPIKE") == []

    def test_above_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 300},
                    {"category_id": "other", "amount": 700},
                ],
            ),
            previous=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 200},
                    {"category_id": "other", "amount": 800},
                ],
            ),
        )
        result = post_insights(client, body).json()
        spikes = find_insights(result, "CATEGORY_SPIKE")
        assert len(spikes) == 1
        assert spikes[0]["amount"] == 100
        assert spikes[0]["percent"] == 50

    def test_max_three_largest_increase_first(self, client: TestClient) -> None:
        # previous total 1000, 4 categories each 100 prev
        # all spike by different amounts
        body = payload(
            current=period(
                expense_count=10,
                expenses=[
                    {"category_id": "c1", "amount": 200},  # +100
                    {"category_id": "c2", "amount": 400},  # +300 (largest)
                    {"category_id": "c3", "amount": 250},  # +150
                    {"category_id": "c4", "amount": 350},  # +250
                    {"category_id": "c5", "amount": 1},  # decrease, no spike
                ],
            ),
            previous=period(
                expense_count=10,
                expenses=[
                    {"category_id": "c1", "amount": 100},
                    {"category_id": "c2", "amount": 100},
                    {"category_id": "c3", "amount": 100},
                    {"category_id": "c4", "amount": 100},
                    {"category_id": "c5", "amount": 600},
                ],
            ),
        )
        result = post_insights(client, body).json()
        spikes = find_insights(result, "CATEGORY_SPIKE")
        assert len(spikes) == CATEGORY_SPIKE_MAX_RESULTS
        assert [s["category_id"] for s in spikes] == ["c2", "c4", "c3"]
        assert [s["amount"] for s in spikes] == [300, 250, 150]

    def test_no_spike_when_previous_expense_count_too_low(
        self, client: TestClient
    ) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 999}],
            ),
            previous=period(
                expense_count=MIN_EXPENSE_COUNT_FOR_COMPARISON - 1,
                expenses=[{"category_id": "food", "amount": 1}],
            ),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "CATEGORY_SPIKE") == []

    def test_zero_previous_total_no_spikes(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 500}],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "CATEGORY_SPIKE") == []

    def test_new_category_with_zero_previous_amount_is_skipped(
        self, client: TestClient
    ) -> None:
        # prev has other categories but not "food"; prev total > 0
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 500},
                    {"category_id": "other", "amount": 500},
                ],
            ),
            previous=period(
                expense_count=5,
                expenses=[{"category_id": "other", "amount": 1000}],
            ),
        )
        result = post_insights(client, body).json()
        # "food" had no previous amount (0) -> cannot compute finite percent; skipped
        assert find_insights(result, "CATEGORY_SPIKE") == []


class TestTopCategory:
    def test_at_threshold(self, client: TestClient) -> None:
        # 30% exactly
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 300},
                    {"category_id": "a", "amount": 200},
                    {"category_id": "b", "amount": 200},
                    {"category_id": "c", "amount": 300},
                ],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "TOP_CATEGORY")
        assert len(insights) == 1
        # 300/1000 = 30%; tie-break by category_id => "c" < "food"? 'c' > 'f' no
        # amounts tied at 300: "c" vs "food" => "c" < "food" lexicographically
        assert insights[0] == {
            "code": "TOP_CATEGORY",
            "severity": "info",
            "category_id": "c",
            "amount": 300,
            "percent": 30,
        }

    def test_below_threshold(self, client: TestClient) -> None:
        # 29.9% (299/1000) is below 30%
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "a", "amount": 299},
                    {"category_id": "b", "amount": 251},
                    {"category_id": "c", "amount": 250},
                    {"category_id": "d", "amount": 200},
                ],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "TOP_CATEGORY") == []

    def test_above_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "food", "amount": 500},
                    {"category_id": "other", "amount": 500},
                ],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "TOP_CATEGORY")
        assert len(insights) == 1
        assert insights[0]["category_id"] == "food"
        assert insights[0]["percent"] == 50

    def test_no_top_category_when_all_below_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[
                    {"category_id": "a", "amount": 100},
                    {"category_id": "b", "amount": 100},
                    {"category_id": "c", "amount": 100},
                    {"category_id": "d", "amount": 100},
                    {"category_id": "e", "amount": 100},
                ],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "TOP_CATEGORY") == []


class TestOverspending:
    def test_overspending_when_expense_exceeds_income(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1500}],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "OVERSPENDING")
        assert len(insights) == 1
        assert insights[0] == {
            "code": "OVERSPENDING",
            "severity": "critical",
            "category_id": None,
            "amount": 500,
            "percent": 50,
        }

    def test_no_overspending_at_equal(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1000}],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "OVERSPENDING") == []

    def test_no_overspending_below_income(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 999}],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "OVERSPENDING") == []

    def test_no_overspending_when_income_zero(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=0,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 5000}],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "OVERSPENDING") == []


class TestGoodSavings:
    def test_at_threshold_full_period(self, client: TestClient) -> None:
        # savings = 200 out of 1000 income = 20%
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 800}],
            ),
            previous=period(expense_count=0, expenses=[]),
            days_elapsed=30,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "GOOD_SAVINGS")
        assert len(insights) == 1
        assert insights[0] == {
            "code": "GOOD_SAVINGS",
            "severity": "info",
            "category_id": None,
            "amount": 200,
            "percent": 20,
        }

    def test_below_threshold(self, client: TestClient) -> None:
        # savings = 199 out of 1000 = 19.9%
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 801}],
            ),
            previous=period(expense_count=0, expenses=[]),
            days_elapsed=30,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "GOOD_SAVINGS") == []

    def test_above_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 500}],
            ),
            previous=period(expense_count=0, expenses=[]),
            days_elapsed=30,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "GOOD_SAVINGS")
        assert len(insights) == 1
        assert insights[0]["amount"] == 500
        assert insights[0]["percent"] == 50

    def test_not_full_period(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 100}],
            ),
            previous=period(expense_count=0, expenses=[]),
            days_elapsed=29,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "GOOD_SAVINGS") == []

    def test_zero_income(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=0,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 100}],
            ),
            previous=period(expense_count=0, expenses=[]),
            days_elapsed=30,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "GOOD_SAVINGS") == []


class TestBudgetExceeded:
    def test_exceeded(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 1200}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "BUDGET_EXCEEDED")
        assert len(insights) == 1
        assert insights[0] == {
            "code": "BUDGET_EXCEEDED",
            "severity": "critical",
            "category_id": "food",
            "amount": 200,
            "percent": 120,
        }

    def test_at_exact_limit_not_exceeded(self, client: TestClient) -> None:
        # spent == limit is NOT exceeded
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 1000}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
            days_elapsed=10,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "BUDGET_EXCEEDED") == []
        # but it is at risk (80%+) and not full period
        at_risk = find_insights(result, "BUDGET_AT_RISK")
        assert len(at_risk) == 1

    def test_below_limit_not_exceeded(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 999}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
            days_elapsed=30,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "BUDGET_EXCEEDED") == []

    def test_exceeded_uses_spent_minus_limit(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 1001}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "BUDGET_EXCEEDED")
        assert insights[0]["amount"] == 1
        assert insights[0]["percent"] == 100  # integer floor


class TestBudgetAtRisk:
    def test_at_threshold(self, client: TestClient) -> None:
        # 80% exactly, not exceeded, not full period
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 800}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
            days_elapsed=10,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "BUDGET_AT_RISK")
        assert len(insights) == 1
        assert insights[0] == {
            "code": "BUDGET_AT_RISK",
            "severity": "warning",
            "category_id": "food",
            "amount": 800,
            "percent": 80,
        }

    def test_below_threshold(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 799}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
            days_elapsed=10,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "BUDGET_AT_RISK") == []

    def test_above_threshold_but_not_exceeded(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 950}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
            days_elapsed=15,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        insights = find_insights(result, "BUDGET_AT_RISK")
        assert len(insights) == 1
        assert insights[0]["percent"] == 95

    def test_not_at_risk_when_full_period(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 900}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
            days_elapsed=30,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "BUDGET_AT_RISK") == []

    def test_not_at_risk_when_exceeded(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "food", "amount": 1500}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
            days_elapsed=10,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "BUDGET_AT_RISK") == []
        assert len(find_insights(result, "BUDGET_EXCEEDED")) == 1

    def test_budget_with_no_matching_expenses(self, client: TestClient) -> None:
        body = payload(
            current=period(
                expense_count=5,
                expenses=[{"category_id": "transport", "amount": 100}],
            ),
            previous=period(expense_count=0, expenses=[]),
            budgets=[{"category_id": "food", "limit": 1000}],
            days_elapsed=10,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "BUDGET_AT_RISK") == []
        assert find_insights(result, "BUDGET_EXCEEDED") == []


class TestOrderingAndComposition:
    def test_order_is_critical_warning_info(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=10,
                expenses=[
                    {"category_id": "food", "amount": 900},
                    {"category_id": "rent", "amount": 600},
                ],
            ),
            previous=period(
                expense_count=10,
                expenses=[
                    {"category_id": "food", "amount": 500},
                    {"category_id": "rent", "amount": 500},
                ],
            ),
            budgets=[{"category_id": "food", "limit": 500}],
            days_elapsed=10,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert result["status"] == "ok"
        codes = [i["code"] for i in result["insights"]]
        severities = [i["severity"] for i in result["insights"]]
        # criticals first
        severity_rank = {"critical": 0, "warning": 1, "info": 2}
        assert severities == sorted(severities, key=lambda s: severity_rank[s])
        assert "OVERSPENDING" in codes  # critical
        assert "BUDGET_EXCEEDED" in codes  # critical
        assert "TOTAL_UP" in codes  # warning
        # TOP_CATEGORY may or may not be present depending on numbers; not required here

    def test_huge_amounts(self, client: TestClient) -> None:
        huge = 10**15
        body = payload(
            current=period(
                income=huge,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": huge - 10**13}],
            ),
            previous=period(
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": huge // 2}],
            ),
            budgets=[{"category_id": "c1", "limit": huge // 4}],
            days_elapsed=30,
            days_in_period=30,
        )
        response = post_insights(client, body)
        assert response.status_code == 200
        result = response.json()
        assert result["status"] == "ok"
        # Should produce sensible insights without overflow/float issues
        assert len(find_insights(result, "BUDGET_EXCEEDED")) == 1
        assert len(find_insights(result, "GOOD_SAVINGS")) == 0  # 1% savings

    def test_zero_previous_period(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 500}],
            ),
            previous=period(income=0, expense_count=0, expenses=[]),
            days_elapsed=30,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert result["status"] == "ok"
        # No comparison insights because previous expense_count < 5 and totals are zero
        assert find_insights(result, "TOTAL_UP") == []
        assert find_insights(result, "TOTAL_DOWN") == []
        assert find_insights(result, "CATEGORY_SPIKE") == []
        # Non-comparison insights still work
        assert len(find_insights(result, "GOOD_SAVINGS")) == 1

    def test_no_insights_when_no_rules_trigger(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=0,
                expense_count=5,
                expenses=[
                    {"category_id": "c1", "amount": 100},
                    {"category_id": "c2", "amount": 100},
                    {"category_id": "c3", "amount": 100},
                    {"category_id": "c4", "amount": 100},
                    {"category_id": "c5", "amount": 100},
                ],
            ),
            previous=period(
                income=0,
                expense_count=5,
                expenses=[
                    {"category_id": "c1", "amount": 100},
                    {"category_id": "c2", "amount": 100},
                    {"category_id": "c3", "amount": 100},
                    {"category_id": "c4", "amount": 100},
                    {"category_id": "c5", "amount": 100},
                ],
            ),
            budgets=[],
            days_elapsed=15,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert result["status"] == "ok"
        assert result["insights"] == []

    def test_zero_income_no_overspending_no_savings(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=0,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 100}],
            ),
            previous=period(expense_count=0, expenses=[]),
            days_elapsed=30,
            days_in_period=30,
        )
        result = post_insights(client, body).json()
        assert find_insights(result, "OVERSPENDING") == []
        assert find_insights(result, "GOOD_SAVINGS") == []

    def test_response_has_no_extra_fields(self, client: TestClient) -> None:
        body = payload(
            current=period(
                income=1000,
                expense_count=5,
                expenses=[{"category_id": "c1", "amount": 1500}],
            ),
            previous=period(expense_count=0, expenses=[]),
        )
        result = post_insights(client, body).json()
        assert set(result.keys()) == {"status", "insights"}
        for insight in result["insights"]:
            assert set(insight.keys()) == {
                "code",
                "severity",
                "category_id",
                "amount",
                "percent",
            }


class TestPureFunction:
    def test_compute_insights_directly(self) -> None:
        req = InsightsRequest.model_validate(
            payload(
                current=period(
                    income=1000000,
                    expense_count=5,
                    expenses=[{"category_id": "food", "amount": 400000}],
                ),
                previous=period(expense_count=0, expenses=[]),
                days_elapsed=30,
                days_in_period=30,
            )
        )
        result = compute_insights(req)
        assert result.status == "ok"
        codes = [i.code for i in result.insights]
        assert "GOOD_SAVINGS" in codes
