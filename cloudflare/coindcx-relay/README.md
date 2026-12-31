# TradingIceberg CoinDCX Mumbai Relay (`bom1`)

Stateless, zero-dependency HTTPS relay for forwarding already-signed CoinDCX private API requests from Cloudflare Workers (`api.tradingiceberg.com`) via Mumbai (`bom1` / AWS India), avoiding Cloudflare AS13335 WAF blocks so CoinDCX works 24/7 across **Windows Desktop, Web (`app.tradingiceberg.com`), and Android Mobile** for all users.

## Security Guarantees
- **Zero stored secrets:** User API Secrets stay encrypted in Cloudflare D1 (`AES-256-GCM`) and are **never** sent to this relay. Only pre-signed `{ method, path, apiKey, signature, body }` requests are forwarded.
- **Replay-proof authentication:** Every request must carry `X-Relay-Timestamp` (within ±30s) and `X-Relay-Signature` (`HMAC-SHA256` verified with `crypto.timingSafeEqual`).
- **SSRF-proof allowlist:** Strictly hardcodes `https://api.coindcx.com` and only permits `/exchange/v1/*` paths.

## 2-Minute Free Deploy on Vercel Mumbai (`bom1`, ₹0/month, No Credit Card)
1. Generate a 64-char random secret (PowerShell):
   ```powershell
   -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
   ```
2. Deploy `cloudflare/coindcx-relay` on Vercel (CLI or GitHub import):
   - In Vercel Project Settings → **Environment Variables**, add:
     - `COINDCX_RELAY_SECRET` = `<your 64-char hex secret>`
   - Redeploy / deploy (`vercel.json` pins region to **`bom1` Mumbai** automatically).
   - Verify health: `https://<your-project>.vercel.app/api/health` → `{"ok":true,"region":"bom1","secretConfigured":true}`.
3. Connect Cloudflare Worker (`cloudflare/worker`) to the relay:
   ```powershell
   cd e:\Insiderview-Desktop\cloudflare\worker
   npx wrangler secret put COINDCX_RELAY_URL
   # Paste: https://<your-project>.vercel.app/api/relay
   npx wrangler secret put COINDCX_RELAY_SECRET
   # Paste: <same 64-char hex secret>
   ```

## Later Option: Move to Static-IP Mumbai VM (Oracle Free / AWS Lightsail)
Run the exact same folder on any Ubuntu 24.04 Mumbai VM behind Caddy HTTPS:
```bash
COINDCX_RELAY_SECRET="<same-secret>" PORT=8799 HOST=127.0.0.1 node server.mjs
```
Then update `COINDCX_RELAY_URL` on Cloudflare Worker — zero code changes required!
