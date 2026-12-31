import http from 'node:http';
import healthHandler from './api/health.mjs';
import relayHandler from './api/relay.mjs';

const PORT = Number(process.env.PORT || 8799);
const HOST = process.env.HOST || '127.0.0.1';

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/health' || urlPath === '/api/health') {
    healthHandler(req, res);
    return;
  }
  if (urlPath === '/relay' || urlPath === '/api/relay') {
    void relayHandler(req, res);
    return;
  }
  res.statusCode = 404;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ ok: false, error: 'Not found' }));
});

server.listen(PORT, HOST, () => {
  console.log(`[tradingiceberg-coindcx-relay] listening on http://${HOST}:${PORT}`);
});
