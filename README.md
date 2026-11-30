# MakerWorld Analytics

A static dashboard (GitHub Pages) for a MakerWorld creator profile, backed by a Cloudflare Worker that holds the api.sh key.

**Live:** https://yanai-lez.github.io/Makerworld-Dashboard/

## Structure

| Path | Purpose |
| --- | --- |
| `index.html` | The whole dashboard: overview, models, analytics, trends, insights, manual data and backup. |
| `analytics/`, `likes/` | Redirects to the homepage (old URLs). |
| `worker/src/index.js` | Cloudflare Worker: `/profile`, `/models`, `/likes`. Calls api.sh with the `API_KEY` secret. |
| `worker/wrangler.toml` | Worker name and public settings (no secrets). |
| `.github/workflows/deploy-worker.yml` | Deploys the Worker on push (needs `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `MW_API_KEY` secrets). |
| `tests/` | `worker.test.mjs` and `page.test.mjs`, using mocked API data. |
| `manifest.json`, `icon.svg` | Home-screen install metadata. |

## Data labels

- **Verified:** a value returned directly by api.sh.
- **Calculated:** derived from verified values (ratios, totals, gaps, averages).
- **Estimate:** a hypothesis, not proven.

## Credits and caching

- Each api.sh call costs one credit. Model lists cost one credit per page of 20 models, for each type (3D and laser).
- Results are cached in the Worker: profile for 10 minutes, models for 30 minutes.
- A forced refresh (`?refresh=1`) is honoured at most once every 2 minutes.
- There is no scheduled polling.

## Tests

```
npm install
npm test
```

## Setup

See the deployment notes in the repository history. Cloudflare Worker secret: `API_KEY`.
