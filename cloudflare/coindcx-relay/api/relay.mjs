import crypto from 'node:crypto';
import https from 'node:https';

const COINDCX_HOST = 'api.coindcx.com';
const ALLOWED_PATH_RE = /^\/exchange\/v1\/[A-Za-z0-9_/-]+$/;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
const MAX_CLOCK_SKEW_MS = 30_000;
const UPSTREAM_TIMEOUT_MS = 12_000;

export const config = {
  api: {
    bodyParser: false,
  },
};

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function readRawBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_REQUEST_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function verifyRelayHmac(secret, timestampStr, sigHex, rawBody) {
  const ts = Number(timestampStr);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MAX_CLOCK_SKEW_MS) {
    return false;
  }
  if (!HEX64_RE.test(sigHex)) return false;
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${timestampStr}.${rawBody}`, 'utf8')
    .digest('hex');
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(sigHex.toLowerCase(), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function dispatchToCoinDcx({ method, path, apiKey, signature, body }) {
  return new Promise((resolve, reject) => {
    const bodyBuf = Buffer.from(body, 'utf8');
    const req = https.request(
      {
        hostname: COINDCX_HOST,
        port: 443,
        path,
        method,
        timeout: UPSTREAM_TIMEOUT_MS,
        headers: {
          Host: COINDCX_HOST,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Content-Length': String(bodyBuf.length),
          'X-AUTH-APIKEY': apiKey,
          'X-AUTH-SIGNATURE': signature,
          'User-Agent': 'TradingIceberg/1.0',
        },
      },
      (upRes) => {
        const chunks = [];
        let total = 0;
        upRes.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > MAX_UPSTREAM_BYTES) {
            upRes.destroy();
            reject(new Error('CoinDCX upstream response exceeded 2 MB safety limit.'));
            return;
          }
          chunks.push(buf);
        });
        upRes.on('end', () => {
          resolve({
            status: upRes.statusCode || 502,
            contentType: upRes.headers['content-type'] || 'application/json; charset=utf-8',
            cfMitigated: upRes.headers['cf-mitigated'] || '',
            body: Buffer.concat(chunks),
          });
        });
        upRes.on('error', reject);
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('CoinDCX upstream request timed out.'));
    });
    req.on('error', reject);
    req.write(bodyBuf);
    req.end();
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  const secret = String(process.env.COINDCX_RELAY_SECRET || '').trim();
  if (secret.length < 16) {
    sendJson(res, 503, { ok: false, error: 'Relay secret not configured.' });
    return;
  }

  let rawBody = '';
  try {
    rawBody = await readRawBody(req);
  } catch (err) {
    const tooLarge = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE';
    sendJson(res, tooLarge ? 413 : 400, {
      ok: false,
      error: tooLarge ? 'Payload too large.' : 'Invalid request stream.',
    });
    return;
  }

  const tsHeader = String(req.headers['x-relay-timestamp'] || '').trim();
  const sigHeader = String(req.headers['x-relay-signature'] || '').trim();
  if (!verifyRelayHmac(secret, tsHeader, sigHeader, rawBody)) {
    sendJson(res, 401, { ok: false, error: 'Unauthorized relay request.' });
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Invalid JSON payload.' });
    return;
  }

  const method = String(parsed?.method || '').toUpperCase();
  const path = String(parsed?.path || '').trim();
  const apiKey = String(parsed?.apiKey || '').trim();
  const signature = String(parsed?.signature || '').trim();
  const body = typeof parsed?.body === 'string' ? parsed.body : '';

  if (method !== 'POST' && method !== 'GET') {
    sendJson(res, 400, { ok: false, error: 'Unsupported method.' });
    return;
  }
  if (!ALLOWED_PATH_RE.test(path) || path.includes('..')) {
    sendJson(res, 400, { ok: false, error: 'Disallowed CoinDCX endpoint path.' });
    return;
  }
  if (!apiKey || /[\r\n]/.test(apiKey) || !HEX64_RE.test(signature)) {
    sendJson(res, 400, { ok: false, error: 'Invalid CoinDCX auth headers.' });
    return;
  }
  if (!body || body.length > MAX_REQUEST_BYTES) {
    sendJson(res, 400, { ok: false, error: 'Invalid CoinDCX body.' });
    return;
  }

  try {
    const upstream = await dispatchToCoinDcx({ method, path, apiKey, signature, body });
    res.statusCode = upstream.status;
    res.setHeader('Content-Type', upstream.contentType);
    res.setHeader('Cache-Control', 'no-store');
    if (upstream.cfMitigated) {
      res.setHeader('X-Upstream-Cf-Mitigated', String(upstream.cfMitigated));
    }
    res.end(upstream.body);
  } catch (err) {
    sendJson(res, 502, {
      ok: false,
      error: err instanceof Error ? err.message : 'CoinDCX upstream error.',
    });
  }
}
