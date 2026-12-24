/**
 * Query contract for the transfers list.
 *
 * Pure parsing/formatting with no database or session import, so it can be
 * unit tested in isolation. The owner id is never read from the URL; it always
 * comes from the session in the DAL.
 */

/** Rows fetched per page. One extra row is read to detect a further page. */
export const TRANSFERS_PAGE_SIZE = 50;

/** Upper bound on the page number, so a crafted offset cannot walk arbitrarily far. */
export const MAX_TRANSFERS_PAGE = 10_000;

/** Validates an untrusted `?page=` value into a safe positive page number. */
export function parseTransfersPage(
  value: string | string[] | undefined,
): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^\d+$/.test(raw)) return 1;
  const page = Number(raw);
  return page >= 1 && page <= MAX_TRANSFERS_PAGE ? page : 1;
}

/** Same-app href that selects a transfers page. */
export function buildTransfersHref(page: number): string {
  return page > 1 ? `/accounts/transfers?page=${page}` : "/accounts/transfers";
}
