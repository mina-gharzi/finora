## Project
- pnpm monorepo: `apps/web` (Next.js, Drizzle, PostgreSQL), `apps/mobile` (out of scope), `packages/shared`.
- For web work, also follow `apps/web/AGENTS.md`.
- New: `services/analytics` (Python 3.12, FastAPI).

## Architecture
- Browser -> Next.js server -> analytics. Never browser -> analytics.
- Analytics is stateless with no database access.
- Next.js authenticates the user, queries only that user's data, and sends the minimum fields (no names, emails, or notes).
- If analytics is down, existing features keep working.

## Domain rules
- Money is integer Toman; never store or sum it as float.
- Transfers are neither income nor expense.
- Run `ensureRecurringFresh` before reading data for analysis.
- Month boundaries are computed by Next.js and sent to analytics.
- UI is Persian and RTL; reuse `components/ui`.

## Quality gate
- Python: `ruff check`, `ruff format --check`, `mypy --strict`, `pytest`.
- Web: `pnpm typecheck`, `pnpm lint`, `pnpm test:unit`, `pnpm build`.
- Never weaken or delete a test to make it pass.

## Working rules
- After a task passes the quality gate, tick it in docs/finora2/PLAN.md.
- One task per session; read only the files needed.
- No unrelated refactors; no new dependency without saying why.
- Never read or print `.env` files.
- Keep replies short.
