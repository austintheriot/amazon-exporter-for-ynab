# Amazon Exporter for YNAB

Chrome extension that matches your Amazon order history to your [YNAB](https://www.ynab.com/) transactions and enriches them with what you actually bought.

Amazon transactions land in YNAB as an amount and the payee "Amazon", nothing else. This extension fills the gap:

- **Item-name memos.** Each matched charge gets a memo listing the order's items, with the Amazon order ID appended for easy lookup (`Echo Dot (5th Gen) [111-1234567-7654321]`).
- **Refund attribution.** Refund credits are matched to YNAB inflows. A full-order refund lists the returned items; a partial refund names the single item whose price fits the amount, or falls back to listing the order's items. When the original purchase can be found, its category is noted (`→ was: Electronics`) so you know where to apply the refund.
- **Per-item splits.** Multi-item charges can be turned into YNAB split transactions (one subtransaction per item, with tax and shipping spread across the items in proportion to price) so each item gets its own category. Splits are only proposed when the charge covers the whole order and every item price parsed; otherwise the transaction stays memo-only.

Everything runs client-side in the extension. Your data goes to exactly two places: amazon.com (your existing login session) and api.ynab.com (via OAuth). No backend, no analytics, no third parties.

## How this fork differs

This is a fork of [jparavisini/amazon-exporter-for-ynab](https://github.com/jparavisini/amazon-exporter-for-ynab), branched from upstream release 0.1.1. The matching rules and memo format are the same. The changes are in the popup and in how the code is built and tested.

**Popup:** usability fixes. You can pick which matches to apply, see why a charge did not match, stop a scan or apply mid-run, and use the popup in dark mode or from the keyboard.

Under the hood:

- **Bun, Vitest, and strict tooling.** Bun replaces npm. Vitest with fast-check property tests replaces the smoke script. TypeScript and typescript-eslint run in their strictest modes.
- **Functional core, imperative shell.** `lib/core` holds pure logic and takes every input as data. Lint rules ban IO there. `lib/shell` and `entrypoints/` do every fetch, storage read, and clock read.
- **Zod at every boundary.** Stored state, messages, and API responses are parsed before use.
- **Popup on Lit with The Elm Architecture (TEA).** A pure `update` turns messages into a new model plus effects as data. One runtime interprets the effects through an injected services object. A pure view model feeds light-DOM Lit components that only render and emit messages. The popup bundle no longer includes cheerio (90 KB before, 69 KB now with Lit).

## How it works

1. Fetches `amazon.com/cpe/yourpayments/transactions` in the background service worker using your existing Amazon login cookies, paginating via the page's widget-form POST. Each entry is an actual card charge or refund credit (one per shipment, so split shipments match correctly) with its order ID.
2. Fetches YNAB transactions over the same period (plus a 60-day lookback so refunds can find their original purchase) and matches each charge to an outflow, and each credit to an inflow, with the exact same amount, an Amazon-ish payee, an empty memo, and a date within -1 to +7 days. Digital orders are skipped.
3. For matched orders, fetches the order details page and parses item names and prices with cheerio (handles both the modern data-component page and the legacy print invoice). Unparseable pages are skipped rather than guessed at, and their raw HTML is exportable from the popup for debugging.
4. Scanning is a dry run: proposals show in the popup and nothing is written until you click Apply. Applied transaction IDs are remembered so re-scans don't re-apply.

## Install

**From a release (no build tools needed):** download the latest `-chrome.zip` from the [Releases page](https://github.com/austintheriot/amazon-exporter-for-ynab/releases), unzip it, open `chrome://extensions`, enable Developer mode, click "Load unpacked", and select the unzipped folder. The zips on the upstream Releases page are upstream builds and do not contain this fork's changes.

To check that a zip came from this repo's release workflow, run `gh attestation verify <zip> --repo austintheriot/amazon-exporter-for-ynab`, or compare `sha256sum <zip>` with the release's `SHA256SUMS` file.

**From source:**

```bash
bun install
bun run build
```

Then open `chrome://extensions`, enable Developer mode, click "Load unpacked", and select `.output/chrome-mv3`.

Upstream has a Chrome Web Store listing in progress. That listing will be the upstream extension, not this fork.

## Setup

In the popup:

1. Click "Connect YNAB" and authorize the extension (OAuth; the short-lived access token is stored in the extension's local browser storage and sent only to api.ynab.com).
2. Pick your budget.
3. Click "Connect Amazon" to grant the host permission, and make sure you're signed in to amazon.com.
4. Click "Scan". Review the proposed memos and splits, uncheck any you do not want, then click "Apply N memos to YNAB".

### OAuth client (maintainers and forks)

The extension authenticates with YNAB via the OAuth implicit grant, so it needs a registered OAuth application:

1. Register one at YNAB → Account Settings → Developer Settings → New OAuth Application, with redirect URI `https://dfnmlcjhckaldmfigjhjomddnffjiljc.chromiumapp.org/`. That URI is stable because the extension ID is pinned by the `key` in `wxt.config.ts`, so every unpacked install shares it.
2. Put the client ID in `YNAB_OAUTH_CLIENT_ID` in `lib/core/oauth.ts`. There is no client secret in the implicit flow, so the ID is safe to commit.

If you fork and change the manifest `key`, your extension ID (and therefore the redirect URI you must register) changes with it. New YNAB OAuth applications start in restricted mode (25 users); see the [YNAB API docs](https://api.ynab.com/) for the review process.

**Chrome Web Store builds:** `bun run zip:store` builds a zip without the manifest `key`: the store rejects manifests that contain one and assigns its own extension ID. After the first store upload, add that ID's redirect URI (`https://<store-extension-id>.chromiumapp.org/`) to the YNAB OAuth application alongside the unpacked one. Store listing copy and permission justifications live in [docs/store-listing.md](docs/store-listing.md).

**Releases:** push a `vX.Y.Z` tag on a `main` commit whose `package.json` version is `X.Y.Z` (`git push --atomic origin main vX.Y.Z`). The release workflow refuses any other tag, builds and verifies the zip in a read-only job, then waits for an owner approval in the `release` environment before it publishes the zip, its provenance attestation, and `SHA256SUMS`.

## Development

Install [Bun](https://bun.sh) first. The scripts run WXT, Vitest, and `tsc` on Node, so Node must also be on your path.

- `bun run dev`: WXT dev mode with reload
- `bun run test`: Vitest suite (`lib/core` unit and property tests, popup runtime and component tests)
- `bun run lint`: ESLint, including the rules that keep `lib/core` free of IO
- `bun run typecheck`: TypeScript, strict mode
- `bun run verify`: typecheck, lint, and test in that order. `build`, `zip`, and `zip:store` run it first and stop on the first failure.
- `bun run zip`: build and zip the extension
- `bun scripts/parse-captures.ts <debug.json>`: run the invoice parser against real captured pages from the popup's debug export

`lib/core` holds the pure logic. It takes fetched pages, YNAB data, settings, and the date as plain data, and it returns proposals and messages as data. `lib/shell` and `entrypoints/` do every fetch, storage access, and clock read.

The fragile piece is `parseInvoice` in `lib/core/amazon.ts`: Amazon's invoice markup varies and changes. If parsing breaks, export the debug data from the popup (it includes the raw HTML of unparseable pages) and adjust the selectors and regexes there. The fixtures and tests in `lib/core/amazon.test.ts` are the place to pin the behavior.

## Privacy

Fully client-side: no backend, no analytics, no third parties. See [PRIVACY.md](PRIVACY.md).

## Disclaimer

We are not affiliated, associated, or in any way officially connected with YNAB or any of its subsidiaries or affiliates. Nor with Amazon. The extension automates reading pages from your own Amazon account; Amazon's markup can change at any time and break parsing. Review proposals before applying. Writes are limited to transaction memos and splits, but they are your budget's data.

## License

[MIT](LICENSE)
