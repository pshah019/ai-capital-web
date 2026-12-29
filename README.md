# ai-capital-web

Market research dashboard, live as **Ricky-AI-builder-hub** at https://ai-capital-web.vercel.app.

Static single-page front end, Vercel serverless API, Supabase Postgres, and versioned JSON datasets built from SEC filings. No framework, bundler, or npm dependencies.

- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Local development](#local-development)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [API reference](#api-reference)
- [Database](#database)
- [Data pipelines](#data-pipelines)
- [Forking](#forking)
- [Known limitations](#known-limitations)

## Architecture

```mermaid
flowchart LR
  SEC[SEC EDGAR] -->|browser scripts, manual| JSON[(JSON datasets in repo)]
  YF[Yahoo Finance] -->|GitHub Action| JSON
  JSON -->|raw.githubusercontent.com| UI[index.html]
  RSS[RSS feeds] --> API[Vercel functions /api]
  YF --> API
  API <--> DB[(Supabase Postgres)]
  CRON[pg_cron] -->|/api/news?refresh=1| API
  API --> UI
  EC[earnings-calendar-2026] -->|iframe and raw source| UI
```

| Layer | Technology |
| --- | --- |
| Front end | Vanilla HTML, CSS, and JS in one file; D3 7.9 from cdnjs |
| API | Vercel Node.js functions, ES modules |
| Database | Supabase Postgres over PostgREST, row level security on |
| Jobs | GitHub Actions (Node 20), Supabase `pg_cron` + `pg_net` |

Design decisions:

- **Datasets are read from GitHub at runtime, not from the deployment.** Data commits go live without a rebuild, and `vercel-ignore.sh` skips the build when only data files changed.
- **The database is optional.** Without a key, news is served straight from the feeds and scans still run. Only news history, saved runs, and watchlists are lost.
- **The browser never holds a Supabase key.** All database access goes through `/api`.
- **News writes are incremental.** Each source keeps a watermark in `news_meta`, so only new headlines are sent to the database.

## Repository layout

```text
index.html               Front end: markup, styles, logic, map data, FDA calendar data
api/
  _sb.js                 Supabase client, body and symbol parsing (not a route)
  news.js                Headlines and economic calendar
  quotes.js              Price performance for the maps
  stocks.js              Stock Research scan
  watchlists.js          Watchlists and saved runs
scripts/
  f13-browser.js         13F build, run on sec.gov
  f13.mjs                Node version of the 13F build (SEC returns 403 to GitHub runners)
  ret-holdings-browser.js  N-PORT fund holdings build, run on sec.gov
  ret.mjs                Retirement prices and attribution
  risk-lib.js            Risk factor parsing and diffing
  riskdiff-run.js        Thesis Check runner, needs risk-lib.js
  riskdiff-browser.js    risk-lib.js and riskdiff-run.js in one file
*.json                   Generated datasets, see Data pipelines
schema_news.sql          News tables, policies, and cron job
schema_stocks.sql        Scan and watchlist tables and policies
vercel.json              Function limits and ignore command
```

Unused, left from removed tabs: `hype.json`, `hype-history.json`, `scripts/hype.mjs`, `scripts/warn.mjs`, `.github/workflows/hype.yml`, `.github/workflows/warn-probe.yml`. `hype.yml` still runs on a schedule.

## Local development

Requires Node 20+, the [Vercel CLI](https://vercel.com/docs/cli), and a Vercel account.

```bash
git clone https://github.com/pshah019/ai-capital-web.git
cd ai-capital-web
vercel link
vercel dev
```

There is no install or build step. For database features, put the variables below in `.env.local`. The repo has no `.gitignore`, so add one covering `.env*` and `.vercel` before you commit.

Tabs can be opened by hash, for example `/#news`, `/#bigmoney`, `/#retire`, `/#changes`, or `/#stocks`.

There are no automated tests. To syntax check the server code:

```bash
for f in api/*.js scripts/*.mjs; do node --check "$f"; done
```

Local pages still load JSON datasets from `main` on GitHub. To test local dataset changes, temporarily point the fetch URLs in `index.html` at the local files.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `SUPABASE_URL` | For any deployment other than the original | Project URL. **Defaults to the original project if unset.** |
| `SUPABASE_ANON_KEY` | For database features | Anon or publishable key. `SUPABASE_KEY` also works. |

Do not use the service role key. The API relies on row level security.

## Deployment

Vercel deploys every push to `main`, except commits that only change the data files listed in `vercel-ignore.sh`. `api/news.js` and `api/quotes.js` have a 15 second limit, set in `vercel.json`.

To roll back code, promote an earlier deployment in Vercel. To roll back data, revert the data commit; a Vercel rollback does not affect datasets.

## API reference

All responses are JSON with an `ok` boolean. Upstream and database errors usually return HTTP 200 with `ok: false`, or with fallback data, so check `ok` and not only the status code. No endpoint requires authentication.

### `GET /api/news`

| Parameter | Description |
| --- | --- |
| `hours` | Lookback window. Default 48, max 168. |
| `since` | Epoch ms. Returns items stored after this time. |
| `q` | Searches the last 7 days. All words must match; quotes make a phrase. Uses up to 6 terms. |
| `refresh=1` | Requests a feed pull, at most one every 20 seconds |
| `limit=1` | With `refresh=1`, returns only the pull status |
| `cal=1` | Returns this week's economic calendar instead of news |

```json
{
  "ok": true,
  "stored": true,
  "now": 1798500000000,
  "hours": 48,
  "items": [
    { "id": "CNBC:abc123", "src": "CNBC", "title": "...", "link": "https://...", "t": 1798499000000, "f": 1798499100000, "hot": false, "snip": "..." }
  ],
  "pulled": null
}
```

`t` is publish time and `f` is fetch time. `stored: false` means the response came straight from the feeds. Sources are `FJ`, `IL`, `CNBC`, `PRN`, and `BW`.

### `GET /api/quotes?s=NVDA,MSFT`

Up to 40 symbols. Cached for 4 minutes in memory and 5 minutes at the edge.

Returns `{ ok, asof, q, missing }`, where `q` maps each symbol to:

| Field | Meaning |
| --- | --- |
| `p`, `cur` | Price and currency |
| `d1`, `w1`, `m1`, `ytd` | Percent change over 1, 5, and 21 sessions, and year to date |
| `av` | Average daily volume, 63 sessions |
| `t`, `src` | Price time and source |

### `GET /api/stocks?symbols=AAPL,MSFT`

Up to 60 symbols. Returns `{ ok, runAt, list, rows, configured, saved, previous }`. Rows include price, prior week and month highs, 52-week high, year-to-date change, first traded price, and category.

| Parameter | Description |
| --- | --- |
| `list` | List name. Default `Default`. |
| `save=1` | Stores the run in `stock_research_runs` |

### `/api/watchlists`

| Request | Action |
| --- | --- |
| `GET` | List watchlists |
| `GET ?runs=1` | Latest 40 runs. Add `&list=NAME` to filter or `&id=ID` for one full run. |
| `POST {name, symbols, notes}` | Create or overwrite by name. Up to 60 symbols. |
| `DELETE ?name=NAME` | Delete by name |

## Database

Run `schema_news.sql` and `schema_stocks.sql` once each in the Supabase SQL editor.

| Table | Purpose |
| --- | --- |
| `news_items` | Headlines, kept 7 days |
| `news_meta` | Pull times and per-source watermarks |
| `stock_research_runs` | Saved scans |
| `stock_watchlists` | Watchlists, unique by name |

`schema_news.sql` also schedules `ai-news-refresh`, which calls the production URL every 5 minutes. The live schedule may differ from the file; check with `select * from cron.job;`.

## Data pipelines

| Output | Source | Runner | Schedule |
| --- | --- | --- | --- |
| `ret.json`, `ret-history.json` | Yahoo Finance, `ret-holdings.json`, `f13.json` | `ret.yml` | Mon/Wed/Fri 21:45 UTC |
| `f13.json` | SEC 13F-HR | `f13-browser.js` | Quarterly, manual |
| `ret-holdings.json` | SEC N-PORT | `ret-holdings-browser.js` | Quarterly, manual |
| `riskdiff.json`, `riskcache.json` | SEC 10-K and 10-Q | `riskdiff-browser.js` | Manual |
| `f13-notes.json`, `ret-notes.json` | Written commentary | None | Manual |

GitHub cron runs in UTC, so Pacific run times shift by an hour with daylight saving.

### Running a browser script

The SEC blocks GitHub's servers, so these run in a normal browser:

1. Open https://www.sec.gov and the developer console.
2. Paste in the script and run it.
3. Watch the progress variable until `stage` is `done`. If `err` is set, the run failed.
4. Copy the output into the matching file and commit it to `main`.

| Script | Progress | Output |
| --- | --- | --- |
| `f13-browser.js` | `window.__P` | `window.__OUT` → `f13.json` |
| `ret-holdings-browser.js` | `window.__P` | `window.__RH` → `ret-holdings.json` |
| `riskdiff-browser.js` | `window.__RP` | `window.__RD` → `riskdiff.json`, `window.__RC` → `riskcache.json` |

In Chrome, `copy(window.__OUT)` puts the output on the clipboard. For Thesis Check, set `window.__RLIMIT = 5` first to test on five companies, or `window.__RONLY = ['AAPL']` to redo specific tickers. Do not commit the output of an `__RLIMIT` run, since it only contains those companies.

Update `ret-holdings.json` before `riskdiff.json`; Thesis Check takes its company list from it.

## Forking

1. Keep the fork public. The front end reads datasets from public GitHub URLs.
2. Replace `pshah019/ai-capital-web` in `index.html`, `scripts/riskdiff-run.js`, and `scripts/riskdiff-browser.js`.
3. Replace `ai-capital-web.vercel.app` in `schema_news.sql` **before running it**, and in the user agent in `api/news.js`.
4. Create a Supabase project and run both schema files.
5. Import the repo into Vercel and set both environment variables.
6. Enable GitHub Actions, and disable `Hype Check refresh`.
7. Optional: fork [earnings-calendar-2026](https://github.com/pshah019/earnings-calendar-2026) and replace its URLs in `index.html`.

Find what is left to change:

```bash
grep -rnE "pshah019|ai-capital-web\.vercel|earnings-calendar-2026|ihlggfdwbhgechoqvrri" --include=*.{html,js,mjs,sql} .
```

## Known limitations

- No user accounts. Watchlists and saved runs are shared by all visitors.
- Prices come from unofficial Yahoo Finance endpoints, with Stooq as a fallback, and can break or be rate limited.
- FDA calendar entries and prices are a static snapshot in `index.html`.
- The front end parses the source of `earnings-calendar-2026`, so format changes there can break this site.
- Third-party data has its own terms. Review them before redistribution or commercial use.

## License

No license has been granted. All rights reserved by the owner.

## Disclaimer

Not financial advice, investment advice, or legal advice. Just opinions and thoughts.
