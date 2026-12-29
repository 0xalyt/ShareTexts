# Signaling worker deploy (production)

Client changes under `worker/` only affect production after `wrangler deploy`.
GitHub Actions job **Deploy worker** runs on every `main` push that touches `worker/`,
but only when the repo variable **`CLOUDFLARE_DEPLOY_ENABLED`** is set to `1` and
`CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` secrets exist.

Until that switch is on, merge worker fixes to `main` and deploy manually:

```bash
cd worker
npx wrangler deploy
```

Verify device portraits after deploy:

```bash
curl -sS -o NUL -w "%{http_code}\n" "https://sharetext-signaling.alighttt.workers.dev/api/device-image?model=Redmi%209%20Activ&kind=phone"
```

The Vite app proxies `/api/device-image` to the worker in production builds.