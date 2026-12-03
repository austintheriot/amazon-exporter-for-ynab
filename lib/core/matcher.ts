import type { AmazonCharge, AmazonItem, AmazonOrder } from './amazon';
import {
  dollarsToOutflowMilliunits,
  type YnabSplit,
  type YnabTransaction,
} from './ynab';

const MEMO_MAX_LENGTH = 480;
const AMAZON_PAYEE_PATTERN = /amazon|amzn/i;
/** Max sales tax assumed when attributing a partial refund to one item */
const MAX_TAX_RATE = 0.12;

export function isAmazonPayee(name: string | null | undefined): boolean {
  return AMAZON_PAYEE_PATTERN.test(name ?? '');
}

/** How a YNAB transaction was tied to an Amazon entry: by an Amazon payee
 * name plus amount, or by amount alone on a transaction whose payee does not
 * name Amazon (a masked card descriptor such as `****-****`). */
export type MatchBasis = 'amazon-payee' | 'amount-only';

export interface ChargeMatch {
  charge: AmazonCharge;
  txn: YnabTransaction;
  basis: MatchBasis;
}

export interface ClaimedMatch {
  charge: AmazonCharge;
  candidateId: string;
  basis: MatchBasis;
}

/** Append the order ID and cap at YNAB's memo length, truncating the body
 * (never the order ID) when over. */
function withOrderId(body: string, orderId: string): string {
  const suffix = ` [${orderId}]`;
  const max = MEMO_MAX_LENGTH - suffix.length;
  if (body.length > max) {
    body = body.slice(0, max - 1) + '…';
  }
  return body + suffix;
}

export function buildMemo(items: string[], orderId: string): string {
  return withOrderId(items.join(', '), orderId);
}

/** Memo for a refund credit. Names the returned item when the refund covers
 * the whole order or the amount singles out one item (price plus up to
 * MAX_TAX_RATE tax); otherwise lists the order's items so the category is
 * still recoverable. */
export function buildRefundMemo(
  order: AmazonOrder,
  refundAmount: number,
  originalCategory: string | null,
): string {
  const names = order.items.map((i) => i.name);
  let body: string;
  if (Math.abs(refundAmount - order.total) <= 0.01) {
    body = `Refund: ${names.join(', ')}`;
  } else {
    const priced = order.items.filter(
      (i) =>
        i.price !== null &&
        refundAmount >= i.price - 0.01 &&
        refundAmount <= i.price * (1 + MAX_TAX_RATE) + 0.02,
    );
    const [onlyPriced] = priced;
    body =
      priced.length === 1 && onlyPriced
        ? `Refund: ${onlyPriced.name}`
        : `Partial refund of $${order.total.toFixed(2)} order: ${names.join(', ')}`;
  }
  if (originalCategory) {
    body += ` → was: ${originalCategory}`;
  }
  return withOrderId(body, order.id);
}

function hasPrice(item: AmazonItem): item is AmazonItem & { price: number } {
  return item.price !== null;
}

/** Split `totalCents` across `weights` in proportion, in whole cents, so the
 * parts sum exactly. Largest remainder method: each part gets its floored
 * share, and the leftover cents go to the largest fractional shares (earlier
 * index wins a tie). */
function apportionCents(totalCents: number, weights: number[]): number[] {
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const exactShares = weights.map((weight) => (totalCents * weight) / weightSum);
  const floors = exactShares.map(Math.floor);
  const leftover = totalCents - floors.reduce((sum, cents) => sum + cents, 0);
  const bonusIndexes = new Set(
    exactShares
      .map((share, index) => ({ index, fraction: share - Math.floor(share) }))
      .sort((left, right) => right.fraction - left.fraction || left.index - right.index)
      .slice(0, leftover)
      .map(({ index }) => index),
  );
  return floors.map((cents, index) => cents + (bonusIndexes.has(index) ? 1 : 0));
}

const dollarsToCents = (dollars: number): number => Math.round(dollars * 100);

/** Per-item splits for a charge. The charge minus the item prices (tax and
 * shipping) is spread across the items in proportion to price, so each split
 * carries its own share. Only when the charge covers the whole order and
 * every item has a parsed price; returns null otherwise (split shipments and
 * unpriced invoices stay memo-only). */
export function buildSplits(
  order: AmazonOrder,
  chargeAmount: number,
): YnabSplit[] | null {
  if (order.items.length < 2) return null;
  if (Math.abs(chargeAmount - order.total) > 0.01) return null;
  const pricedItems = order.items.filter(hasPrice);
  if (pricedItems.length !== order.items.length) return null;

  const priceCents = pricedItems.map((item) => dollarsToCents(item.price));
  const itemCents = priceCents.reduce((sum, cents) => sum + cents, 0);
  const remainderCents = dollarsToCents(chargeAmount) - itemCents;
  if (remainderCents < 0) return null; // item prices exceed the charge: discount/promo, don't guess
  if (itemCents === 0) return null;
  const shareCents = apportionCents(remainderCents, priceCents);

  return pricedItems.map((item, index) => ({
    amount: dollarsToOutflowMilliunits(((priceCents[index] ?? 0) + (shareCents[index] ?? 0)) / 100),
    memo: item.name.length > MEMO_MAX_LENGTH ? item.name.slice(0, MEMO_MAX_LENGTH) : item.name,
  }));
}

function daysBetween(a: string, b: string): number {
  return (new Date(b).getTime() - new Date(a).getTime()) / 86_400_000;
}

export interface MatchCandidate {
  id: string;
  date: string;
  amount: number;
  payee: string;
  hasMemo: boolean;
}

export function toMatchCandidate(transaction: YnabTransaction): MatchCandidate {
  return {
    id: transaction.id,
    date: transaction.date,
    amount: transaction.amount,
    payee: transaction.payee_name ?? '',
    hasMemo: !!transaction.memo?.trim(),
  };
}

function isOpen(candidate: MatchCandidate, sign: -1 | 1): boolean {
  return Math.sign(candidate.amount) === sign && !candidate.hasMemo;
}

export function isEligible(candidate: MatchCandidate, sign: -1 | 1): boolean {
  return isOpen(candidate, sign) && isAmazonPayee(candidate.payee);
}

export function isAmountOnlyEligible(candidate: MatchCandidate, sign: -1 | 1): boolean {
  return (
    isOpen(candidate, sign) && candidate.payee.trim() !== '' && !isAmazonPayee(candidate.payee)
  );
}

export function withinWindow(entryDate: string, candidateDate: string, maxDaysAfter: number): boolean {
  const diff = daysBetween(entryDate, candidateDate);
  return diff >= -1 && diff <= maxDaysAfter;
}

function claimNearest(
  entries: AmazonCharge[],
  eligible: MatchCandidate[],
  claimed: Set<string>,
  maxDaysAfter: number,
  sign: -1 | 1,
): { matches: { charge: AmazonCharge; candidateId: string }[]; unmatched: AmazonCharge[] } {
  const matches: { charge: AmazonCharge; candidateId: string }[] = [];
  const unmatched: AmazonCharge[] = [];
  for (const entry of entries) {
    const wantAmount = sign * Math.round(entry.amount * 1000);
    const found = eligible
      .filter(
        (candidate) =>
          !claimed.has(candidate.id) &&
          candidate.amount === wantAmount &&
          withinWindow(entry.date, candidate.date, maxDaysAfter),
      )
      .sort(
        (left, right) =>
          Math.abs(daysBetween(entry.date, left.date)) -
          Math.abs(daysBetween(entry.date, right.date)),
      );

    const best = found[0];
    if (!best) {
      unmatched.push(entry);
      continue;
    }
    claimed.add(best.id);
    matches.push({ charge: entry, candidateId: best.id });
  }
  return { matches, unmatched };
}

/**
 * One-to-one matching of Amazon amounts to YNAB transactions by exact amount
 * within a date window. Transactions that already have a memo are left
 * alone. Ambiguity resolves to the closest date; each transaction is claimed
 * once. `sign` selects outflows (-1, charges) or inflows (1, refunds).
 *
 * Amazon-named payees are claimed first. Entries still unmatched then try
 * transactions with any other non-blank payee, by amount alone.
 */
export function claimMatches(
  entries: AmazonCharge[],
  candidates: MatchCandidate[],
  maxDaysAfter: number,
  sign: -1 | 1,
): ClaimedMatch[] {
  const claimed = new Set<string>();
  const sorted = [...entries].sort((left, right) => left.date.localeCompare(right.date));
  const byPayee = claimNearest(
    sorted,
    candidates.filter((candidate) => isEligible(candidate, sign)),
    claimed,
    maxDaysAfter,
    sign,
  );
  const byAmount = claimNearest(
    byPayee.unmatched,
    candidates.filter((candidate) => isAmountOnlyEligible(candidate, sign)),
    claimed,
    maxDaysAfter,
    sign,
  );
  return [
    ...byPayee.matches.map((match) => ({ ...match, basis: 'amazon-payee' as const })),
    ...byAmount.matches.map((match) => ({ ...match, basis: 'amount-only' as const })),
  ];
}

function matchByAmount(
  entries: AmazonCharge[],
  transactions: YnabTransaction[],
  maxDaysAfter: number,
  sign: -1 | 1,
): ChargeMatch[] {
  const byId = new Map(
    [...transactions].reverse().map((transaction) => [transaction.id, transaction]),
  );
  return claimMatches(entries, transactions.map(toMatchCandidate), maxDaysAfter, sign).flatMap(
    ({ charge, candidateId, basis }) => {
      const txn = byId.get(candidateId);
      return txn ? [{ charge, txn, basis }] : [];
    },
  );
}

export function matchCharges(
  charges: AmazonCharge[],
  transactions: YnabTransaction[],
  maxDaysAfterCharge = 7,
): ChargeMatch[] {
  return matchByAmount(charges, transactions, maxDaysAfterCharge, -1);
}

export function matchRefunds(
  credits: AmazonCharge[],
  transactions: YnabTransaction[],
  maxDaysAfterCredit = 7,
): ChargeMatch[] {
  return matchByAmount(credits, transactions, maxDaysAfterCredit, 1);
}

/** Find the YNAB transaction for the original purchase of an order, to
 * recover its category for a refund memo. Prefers a memo containing the
 * order ID (memos we write include it); falls back to exact order-total
 * amount near the order date. */
export function findOriginalTransaction(
  order: AmazonOrder,
  transactions: YnabTransaction[],
  maxDaysAfterCharge = 7,
): YnabTransaction | null {
  const outflows = transactions.filter((t) => t.amount < 0);
  const byMemo = outflows.find((t) => t.memo?.includes(order.id));
  if (byMemo) return byMemo;

  const wantAmount = dollarsToOutflowMilliunits(order.total);
  const byAmount = outflows
    .filter((t) => {
      if (t.amount !== wantAmount) return false;
      if (!isAmazonPayee(t.payee_name)) return false;
      const diff = daysBetween(order.date, t.date);
      return diff >= -1 && diff <= maxDaysAfterCharge;
    })
    .sort(
      (a, b) =>
        Math.abs(daysBetween(order.date, a.date)) -
        Math.abs(daysBetween(order.date, b.date)),
    );
  return byAmount[0] ?? null;
}
