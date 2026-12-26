# Finora 2.0 Plan

> Rule: features return "not enough data" instead of guessing when inputs are insufficient.

- [x] **T1 â€” FastAPI skeleton, tooling, CI job**
  - Done when: `services/analytics` runs locally, exposes `/health`, and CI runs ruff/mypy/pytest.
- [x] **T2 â€” Service-to-service auth (short-lived JWT)**
  - Done when: analytics rejects requests without a valid short-lived JWT signed/verified by a shared secret.
- [x] **T3 â€” Server-only Next.js client with timeout and fallback**
  - Done when: Next.js calls analytics server-side with timeout; on failure/timeout, existing features still work.
- [ ] **T4 â€” Smart financial insights**
  - Done when: insights endpoint returns explainable insights from user-scoped data or "not enough data".
- [ ] **T5 â€” Financial health score (explainable)**
  - Done when: score response includes component breakdown and explanation; not an opaque single number.
- [ ] **T6 â€” Smart budget planner**
  - Done when: planner suggests per-category budgets from history with a clear basis, or "not enough data".
- [ ] **T7 â€” Expense prediction (range, not a single number)**
  - Done when: prediction returns a min/max range with assumptions; never a single-point guess.
- [ ] **T8 â€” Anomaly detection**
  - Done when: anomalies are flagged with reason and baseline comparison, or "not enough data".
- [ ] **T9 â€” Insights UI (one page, no extra navigation levels)**
  - Done when: one Persian/RTL page shows insights/score/budget/prediction/anomalies with graceful fallback states.
- [ ] **T10 â€” Rule-based Persian assistant (no paid APIs)**
  - Done when: assistant answers supported finance questions via rules/templates only; no external paid API calls.
- [ ] **T11 â€” Security review and deployment**
  - Done when: auth, PII minimization, timeouts, logs, and deployment runbook are reviewed and signed off.
