import { load } from 'cheerio/slim';
import { describe, expect, it } from 'vitest';
import {
  buildNextDataHtml,
  buildTransactionRows,
  lastPageHtml,
  transactionsHtml,
} from '../../test/fixtures/amazon';
import {
  buildTransactionsApiRequest,
  nextTransactionsRequest,
  parseTransactionsApiResponse,
  readTransactionsApiPaging,
  TRANSACTIONS_API_URL,
  type TransactionsApiSession,
} from './transactionsApi';

const nextDataOf = (html: string): string =>
  /<script id="__NEXT_DATA__" type="application\/json">(.*)<\/script>/s.exec(html)?.[1] ?? '';

const row = {
  formattedAmount: '-$70.32',
  formattedDate: 'Dec 07, 2026',
  orderDisplayString: 'Order #113-1111111-1111111',
};

const pagedNextData = nextDataOf(
  buildNextDataHtml([row], {
    token: 'JWT_TOKEN',
    slateToken: 'SLATE_TOKEN',
    hasMore: true,
    lastEvaluatedPageKey: 'CURSOR_1',
  }),
);

const session: TransactionsApiSession = {
  token: 'JWT_TOKEN',
  slateToken: 'SLATE_TOKEN',
  locale: 'en_US',
  surfaceInfo: { clientApplicationType: 'browser', surfaceType: 'desktop' },
  requestTraceId: 'REQ123',
  applicationInstanceTraceId: 'APP123',
};

describe('readTransactionsApiPaging', () => {
  it('reads the session and cursor when the page has more rows', () => {
    expect(readTransactionsApiPaging(pagedNextData)).toEqual({ session, cursor: 'CURSOR_1' });
  });

  it('returns null when the page has no more rows', () => {
    const nextData = nextDataOf(
      buildNextDataHtml([row], { token: 'JWT_TOKEN', hasMore: false, lastEvaluatedPageKey: 'X' }),
    );
    expect(readTransactionsApiPaging(nextData)).toBeNull();
  });

  it('returns null without a cursor', () => {
    const nextData = nextDataOf(buildNextDataHtml([row], { token: 'JWT_TOKEN', hasMore: true }));
    expect(readTransactionsApiPaging(nextData)).toBeNull();
  });

  it('returns null without a token', () => {
    const nextData = nextDataOf(
      buildNextDataHtml([row], { hasMore: true, lastEvaluatedPageKey: 'CURSOR_1' }),
    );
    expect(readTransactionsApiPaging(nextData)).toBeNull();
  });

  it('reads a missing slate token as null', () => {
    const nextData = nextDataOf(
      buildNextDataHtml([row], { token: 'JWT_TOKEN', hasMore: true, lastEvaluatedPageKey: 'C' }),
    );
    expect(readTransactionsApiPaging(nextData)?.session.slateToken).toBeNull();
  });

  it('returns null for text that is not JSON', () => {
    expect(readTransactionsApiPaging('not json')).toBeNull();
  });
});

describe('buildTransactionsApiRequest', () => {
  const request = buildTransactionsApiRequest(session, 'CURSOR_1');

  it('posts JSON to the transactions API', () => {
    expect(request.url).toBe(TRANSACTIONS_API_URL);
    expect(request.init.method).toBe('POST');
    expect(request.init.headers).toMatchObject({
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
  });

  it('sends both tokens as headers', () => {
    expect(request.init.headers).toMatchObject({
      'x-amzn-upx-token': 'JWT_TOKEN',
      'x-upx-slate-token': 'SLATE_TOKEN',
    });
  });

  it('omits the slate token header when the page had none', () => {
    const headers = buildTransactionsApiRequest({ ...session, slateToken: null }, 'C').init.headers;
    expect(headers).not.toHaveProperty('x-upx-slate-token');
  });

  it('asks for the page after the cursor', () => {
    expect(JSON.parse(request.init.body)).toEqual({
      type: 'GetTransactions',
      locale: 'en_US',
      surfaceInfo: session.surfaceInfo,
      requestTraceId: 'REQ123',
      applicationInstanceTraceId: 'APP123',
      transactionsViewRequest: { filtersControls: { includeFilters: true } },
      exclusiveStartKey: 'CURSOR_1',
    });
  });
});

describe('parseTransactionsApiResponse', () => {
  const transactionsList = buildTransactionRows([
    row,
    {
      formattedAmount: '$12.50',
      formattedDate: 'Dec 05, 2026',
      orderDisplayString: 'Order #113-3333333-3333333',
      status: 'Refund',
    },
  ]);

  it('reads charges, credits, and the next cursor', () => {
    expect(
      parseTransactionsApiResponse({
        displayResponse: { transactionsList, lastEvaluatedKey: 'CURSOR_2' },
      }),
    ).toEqual({
      charges: [
        {
          orderId: '113-1111111-1111111',
          date: '2026-12-07',
          amount: 70.32,
          paymentMethod: 'Prime Visa ****1234',
        },
      ],
      credits: [
        {
          orderId: '113-3333333-3333333',
          date: '2026-12-05',
          amount: 12.5,
          paymentMethod: 'Prime Visa ****1234',
        },
      ],
      cursor: 'CURSOR_2',
    });
  });

  it('returns a null cursor on the last page', () => {
    expect(parseTransactionsApiResponse({ displayResponse: { transactionsList } })?.cursor).toBeNull();
  });

  it('returns null when the response has no transaction list', () => {
    expect(parseTransactionsApiResponse({ failureCode: 'Throttled' })).toBeNull();
    expect(parseTransactionsApiResponse(null)).toBeNull();
  });
});

describe('nextTransactionsRequest', () => {
  it('posts the widget form on the classic page', () => {
    expect(nextTransactionsRequest(load(transactionsHtml))).toMatchObject({ kind: 'form-post' });
  });

  it('calls the API with the cursor on the redesigned page', () => {
    const html = buildNextDataHtml([row], {
      token: 'JWT_TOKEN',
      slateToken: 'SLATE_TOKEN',
      hasMore: true,
      lastEvaluatedPageKey: 'CURSOR_1',
    });
    expect(nextTransactionsRequest(load(html))).toEqual({ kind: 'api', session, cursor: 'CURSOR_1' });
  });

  it('returns null on the last page of either layout', () => {
    expect(nextTransactionsRequest(load(lastPageHtml))).toBeNull();
    expect(nextTransactionsRequest(load(buildNextDataHtml([row], { token: 'T', hasMore: false })))).toBeNull();
  });
});
