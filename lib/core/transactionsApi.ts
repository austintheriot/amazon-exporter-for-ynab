import type { CheerioAPI } from 'cheerio/slim';
import { z } from 'zod/mini';
import { buildNextPageBody, parseTransactionRows, type AmazonCharge } from './amazon';

/** The endpoint the redesigned Transactions page calls as the user scrolls.
 * Mapped from Amazon's client bundle (UPX "iris" proxy, GetTransactions). */
export const TRANSACTIONS_API_URL =
  'https://www.amazon.com/payments-portal/data/iris/live/v1/data/manage/get-transactions';

/** Credentials and request context the page hands its own client code. The
 * token is a short-lived JWT (30 minutes when observed). */
export interface TransactionsApiSession {
  token: string;
  slateToken: string | null;
  locale: string | null;
  surfaceInfo: unknown;
  requestTraceId: string | null;
  applicationInstanceTraceId: string | null;
}

const pagedNextDataSchema = z.object({
  props: z.object({
    pageProps: z.object({
      token: z.string(),
      slateToken: z.nullish(z.string()),
      manageWalletRequest: z.nullish(
        z.object({
          requestContext: z.nullish(
            z.object({
              localeInfo: z.nullish(z.object({ locale: z.nullish(z.string()) })),
              surfaceInfo: z.unknown(),
              traceInfo: z.nullish(z.object({ requestId: z.nullish(z.string()) })),
            }),
          ),
        }),
      ),
      request: z.nullish(
        z.object({
          applicationInstanceTraceId: z.nullish(z.string()),
          locale: z.nullish(z.string()),
        }),
      ),
      state: z.object({
        transactionResponseState: z.object({
          hasMore: z.nullish(z.boolean()),
          lastEvaluatedPageKey: z.nullish(z.string()),
        }),
      }),
    }),
  }),
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Read the API session and the cursor for page 2 from the page's
 * __NEXT_DATA__ JSON. Null when the page has no more rows or lacks a token. */
export function readTransactionsApiPaging(
  nextData: string,
): { session: TransactionsApiSession; cursor: string } | null {
  const parsed = pagedNextDataSchema.safeParse(parseJson(nextData));
  if (!parsed.success) return null;
  const props = parsed.data.props.pageProps;
  const paging = props.state.transactionResponseState;
  if (paging.hasMore !== true || !paging.lastEvaluatedPageKey) return null;
  const context = props.manageWalletRequest?.requestContext;
  return {
    session: {
      token: props.token,
      slateToken: props.slateToken ?? null,
      locale: context?.localeInfo?.locale ?? props.request?.locale ?? null,
      surfaceInfo: context?.surfaceInfo ?? null,
      requestTraceId: context?.traceInfo?.requestId ?? null,
      applicationInstanceTraceId: props.request?.applicationInstanceTraceId ?? null,
    },
    cursor: paging.lastEvaluatedPageKey,
  };
}

export interface TransactionsApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

export function buildTransactionsApiRequest(
  session: TransactionsApiSession,
  cursor: string,
): TransactionsApiRequest {
  return {
    url: TRANSACTIONS_API_URL,
    init: {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'x-amzn-upx-token': session.token,
        ...(session.slateToken !== null && { 'x-upx-slate-token': session.slateToken }),
      },
      body: JSON.stringify({
        type: 'GetTransactions',
        locale: session.locale,
        surfaceInfo: session.surfaceInfo,
        requestTraceId: session.requestTraceId,
        applicationInstanceTraceId: session.applicationInstanceTraceId,
        transactionsViewRequest: { filtersControls: { includeFilters: true } },
        exclusiveStartKey: cursor,
      }),
    },
  };
}

const apiResponseSchema = z.object({
  displayResponse: z.object({
    transactionsList: z.array(z.unknown()),
    lastEvaluatedKey: z.nullish(z.string()),
  }),
});

/** Null when the response does not carry a transaction list (a failure
 * envelope, or a shape change). */
export function parseTransactionsApiResponse(
  json: unknown,
): { charges: AmazonCharge[]; credits: AmazonCharge[]; cursor: string | null } | null {
  const parsed = apiResponseSchema.safeParse(json);
  if (!parsed.success) return null;
  const { transactionsList, lastEvaluatedKey } = parsed.data.displayResponse;
  return { ...parseTransactionRows(transactionsList), cursor: lastEvaluatedKey === '' ? null : (lastEvaluatedKey ?? null) };
}

/** How to fetch the page after the current one: the classic page posts its
 * widget form, the redesigned page calls the transactions API. */
export type NextTransactionsRequest =
  | { kind: 'form-post'; body: string }
  | { kind: 'api'; session: TransactionsApiSession; cursor: string };

export function nextTransactionsRequest($: CheerioAPI): NextTransactionsRequest | null {
  const body = buildNextPageBody($);
  if (body !== null) return { kind: 'form-post', body };
  const paging = readTransactionsApiPaging($('script#__NEXT_DATA__').first().text());
  return paging === null ? null : { kind: 'api', ...paging };
}
