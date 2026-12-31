/**
 * Health check for TradingIceberg CoinDCX Mumbai Relay (Vercel bom1 / Node standalone).
 */
export default function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
    return;
  }
  const secretLen = String(process.env.COINDCX_RELAY_SECRET || '').trim().length;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    JSON.stringify({
      ok: true,
      service: 'tradingiceberg-coindcx-relay',
      region: process.env.VERCEL_REGION || process.env.RELAY_REGION || 'bom1',
      secretConfigured: secretLen >= 16,
    }),
  );
}
