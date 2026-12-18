import type { AmazonCharge } from './amazon';

export type PageStopReason = 'empty-first-page' | 'past-cutoff' | 'limit' | 'last-page' | 'max-pages';

export type PageDecision<Next> = { kind: 'fetch-next'; next: Next } | { kind: 'stop'; reason: PageStopReason };

/** True when the page itself ended paging (no rows, or no next page).
 * That page is the evidence for a pagination parse failure, so keep it. */
export function shouldCaptureTransactionsPage(decision: PageDecision<unknown>): boolean {
  return decision.kind === 'stop' && (decision.reason === 'empty-first-page' || decision.reason === 'last-page');
}

export interface PageDecisionInput<Next> {
  page: number;
  pageCharges: number;
  pageCredits: number;
  oldestDateOnPage: string | null;
  chargesSoFar: number;
  sinceDate: string;
  limit: number;
  /** How to fetch the following page; null when the page offers none. */
  next: Next | null;
  maxPages: number;
}

export function decideAfterPage<Next>(input: PageDecisionInput<Next>): PageDecision<Next> {
  if (input.page === 1 && input.pageCharges === 0 && input.pageCredits === 0) {
    return { kind: 'stop', reason: 'empty-first-page' };
  }
  if (input.oldestDateOnPage !== null && input.oldestDateOnPage < input.sinceDate) {
    return { kind: 'stop', reason: 'past-cutoff' };
  }
  if (input.chargesSoFar >= input.limit) return { kind: 'stop', reason: 'limit' };
  if (input.next === null) return { kind: 'stop', reason: 'last-page' };
  if (input.page >= input.maxPages) return { kind: 'stop', reason: 'max-pages' };
  return { kind: 'fetch-next', next: input.next };
}

export function finalizeCharges(
  charges: AmazonCharge[],
  credits: AmazonCharge[],
  window: { sinceDate: string; untilDate: string | undefined; limit: number },
): { charges: AmazonCharge[]; credits: AmazonCharge[] } {
  const inWindow = (item: AmazonCharge) =>
    item.date >= window.sinceDate && (!window.untilDate || item.date <= window.untilDate);
  return {
    charges: charges.filter(inWindow).slice(0, window.limit),
    credits: credits.filter(inWindow),
  };
}

export function oldestDate(entries: AmazonCharge[]): string | null {
  let oldest: string | null = null;
  for (const entry of entries) {
    if (oldest === null || entry.date < oldest) oldest = entry.date;
  }
  return oldest;
}
