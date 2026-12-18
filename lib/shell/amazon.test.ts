import { afterEach, describe, expect, it, vi } from 'vitest';
import { TRANSACTIONS_URL } from '../core/amazon';
import { TRANSACTIONS_API_URL } from '../core/transactionsApi';
import { buildNextDataHtml, buildTransactionRows, type NextDataRow } from '../../test/fixtures/amazon';
import { fetchAmazonCharges } from './amazon';

const charge = (orderSuffix: string, date: string): NextDataRow => ({
  formattedAmount: '-$10.00',
  formattedDate: date,
  orderDisplayString: `Order #113-0000000-000000${orderSuffix}`,
});

interface FakeAmazon {
  apiPages: Map<string, Response | (() => Response)>;
  apiRequests: { cursor: unknown; token: string | null }[];
}

function fakeAmazon(firstPageHtml: string): FakeAmazon {
  const world: FakeAmazon = { apiPages: new Map(), apiRequests: [] };
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if (input === TRANSACTIONS_URL) {
      return Promise.resolve(new Response(firstPageHtml, { status: 200 }));
    }
    if (input === TRANSACTIONS_API_URL) {
      const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      const cursor =
        typeof body === 'object' && body !== null && 'exclusiveStartKey' in body
          ? body.exclusiveStartKey
          : undefined;
      const headers = new Headers(init?.headers);
      world.apiRequests.push({ cursor, token: headers.get('x-amzn-upx-token') });
      const page = world.apiPages.get(String(cursor));
      if (page === undefined) return Promise.resolve(new Response('{}', { status: 404 }));
      return Promise.resolve(typeof page === 'function' ? page() : page.clone());
    }
    return Promise.reject(new Error(`unexpected fetch ${input}`));
  });
  return world;
}

const apiPage = (rows: NextDataRow[], lastEvaluatedKey?: string): Response =>
  Response.json({
    displayResponse: { transactionsList: buildTransactionRows(rows), lastEvaluatedKey },
  });

const firstPage = buildNextDataHtml([charge('1', 'Dec 07, 2026')], {
  token: 'JWT_TOKEN',
  hasMore: true,
  lastEvaluatedPageKey: 'CURSOR_1',
});

const scan = () => fetchAmazonCharges({ sinceDate: '2026-01-01', limit: 200 });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchAmazonCharges on the redesigned transactions page', () => {
  it('follows the API cursor until the last page', async () => {
    const world = fakeAmazon(firstPage);
    world.apiPages.set('CURSOR_1', apiPage([charge('2', 'Dec 01, 2026')], 'CURSOR_2'));
    world.apiPages.set('CURSOR_2', apiPage([charge('3', 'Nov 24, 2026')]));

    const result = await scan();

    expect(result.charges.map((item) => item.date)).toEqual([
      '2026-12-07',
      '2026-12-01',
      '2026-11-24',
    ]);
    expect(world.apiRequests).toEqual([
      { cursor: 'CURSOR_1', token: 'JWT_TOKEN' },
      { cursor: 'CURSOR_2', token: 'JWT_TOKEN' },
    ]);
  });

  it('keeps the charges already read when the API fails', async () => {
    const world = fakeAmazon(firstPage);
    world.apiPages.set('CURSOR_1', () => new Response('nope', { status: 500 }));

    const result = await scan();

    expect(result.charges.map((item) => item.date)).toEqual(['2026-12-07']);
    expect(result.captures).toHaveLength(1);
    expect(result.captures[0]?.requestedUrl).toBe(TRANSACTIONS_API_URL);
    expect(result.captures[0]?.html).toContain('Transactions API request failed');
  });

  it('keeps the response in the capture when the API answers with an unknown shape', async () => {
    const world = fakeAmazon(firstPage);
    world.apiPages.set('CURSOR_1', Response.json({ failureCode: 'Throttled' }));

    const result = await scan();

    expect(result.charges).toHaveLength(1);
    expect(result.captures[0]?.html).toContain('Throttled');
  });
});
