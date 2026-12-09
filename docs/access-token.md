# Access token (protects api.sh credits)

The Worker URL is public (it is in the page source), so anyone could call it. To stop other people from spending api.sh credits:

- Everything that can call api.sh needs the `DASHBOARD_TOKEN` Worker secret in the `X-Dashboard-Token` header:
  `refresh=1`, a request that finds the cache empty, the full refresh, `/sync` and `/sync-comments`.
- Cached data can still be read by anyone and costs nothing. If nothing is cached, a request without the token gets
  `401 token_required` and never reaches api.sh.
- Fails closed: with no `DASHBOARD_TOKEN` secret configured, nobody can spend credits.
- The dashboard asks for the token once per browser and keeps it only in that browser's localStorage. It is not in the repository.
- To rotate it: set a new `DASHBOARD_TOKEN` secret in Cloudflare and enter it again in the dashboard.
