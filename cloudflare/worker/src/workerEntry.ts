/**
 * Cloudflare Worker Production Entrypoint (Wrangler `main`)
 *
 * Re-exports the stateless HTTP/Cron handler from `./index` alongside the
 * SQLite Durable Object class `UserAlertEngineDO` (keeping `./index` free of
 * `cloudflare:workers` imports so Node.js Vitest suites test `handleWorkerRequest` directly).
 */

export { default } from './index';
export { UserAlertEngineDO } from './alertEngineDO';
