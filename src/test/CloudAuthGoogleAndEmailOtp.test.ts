// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type { D1DatabaseLike, D1PreparedStatementLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { SqliteAppStore } from '../../electron/storage/sqlite-app-store';

function createRealSqliteD1Mock(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  const mig1 = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0001_init.sql'),
    'utf-8',
  );
  const mig2 = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0002_ohlc_hot_buffer.sql'),
    'utf-8',
  );
  const mig3 = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0003_auth_otp_and_oauth.sql'),
    'utf-8',
  );
  raw.exec(mig1);
  raw.exec(mig2);
  raw.exec(mig3);

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      let bound: unknown[] = [];
      const stmtObj: D1PreparedStatementLike = {
        bind(...values: unknown[]) {
          bound = values;
          return stmtObj;
        },
        async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
          const row = raw.prepare(query).get(...(bound as never[])) as Record<string, unknown> | undefined;
          if (!row) return null;
          if (colName) return (row[colName] as T) ?? null;
          return row as T;
        },
        async all<T = Record<string, unknown>>() {
          const results = raw.prepare(query).all(...(bound as never[])) as T[];
          return { results, success: true };
        },
        async run() {
          const info = raw.prepare(query).run(...(bound as never[]));
          return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        },
      };
      return stmtObj;
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const results: T[] = [];
      for (const s of statements) {
        results.push((await s.run()) as T);
      }
      return results;
    },
  };
  return { db, raw };
}

const WORKER_ORIGIN = 'https://insiderview-cloud-sync.insiderview-app.workers.dev';

describe('Cloud Auth — 6-Digit Email OTP & Direct Google OAuth 2.0 (PKCE)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('discovers provider config accurately and cleanly reports unconfigured secrets', async () => {
    const { db } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
    };

    const res = await handleWorkerRequest(new Request(`${WORKER_ORIGIN}/api/auth/providers`), env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      google: { enabled: boolean; callbackUrl: string };
      emailOtp: { enabled: boolean; provider: string; codeLength: number };
    };
    expect(data.ok).toBe(true);
    expect(data.google.enabled).toBe(false);
    expect(data.google.callbackUrl).toBe(`${WORKER_ORIGIN}/api/auth/google/callback`);
    expect(data.emailOtp.enabled).toBe(false);
    expect(data.emailOtp.provider).toBe('unconfigured');
    expect(data.emailOtp.codeLength).toBe(6);

    // Unconfigured OTP request returns 503 with explicit setup code
    const otpRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'trader@example.com' }),
      }),
      env,
    );
    expect(otpRes.status).toBe(503);
    const otpErr = (await otpRes.json()) as { code?: string };
    expect(otpErr.code).toBe('EMAIL_PROVIDER_NOT_CONFIGURED');
  });

  it('delivers 6-digit Email OTP via Resend, hashes in D1, enforces cooldown & brute-force lock, and verifies single-use JWT', async () => {
    const { db, raw } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
      RESEND_API_KEY: 're_test_mock_key',
      OTP_FROM_EMAIL: 'Insiderview <onboarding@resend.dev>',
    };

    let capturedCode = '';
    const mockFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input === 'https://api.resend.com/emails') {
        const body = JSON.parse(String(init?.body || '{}')) as { text?: string; to?: string[] };
        expect(body.to).toEqual(['vishal@insiderview.io']);
        const match = String(body.text || '').match(/\b(\d{6})\b/);
        capturedCode = match ? match[1] : '';
        return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${input}`);
    };

    // 1. Request OTP
    const reqRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'Vishal@Insiderview.io' }),
      }),
      env,
      mockFetch,
    );
    expect(reqRes.status).toBe(200);
    expect(capturedCode).toMatch(/^\d{6}$/);

    // Confirm D1 NEVER stored plaintext 6-digit OTP
    const storedRow = raw
      .prepare('SELECT code_hash, salt FROM email_otps WHERE email = ?')
      .get('vishal@insiderview.io') as { code_hash: string; salt: string };
    expect(storedRow.code_hash).not.toContain(capturedCode);
    expect(storedRow.code_hash.length).toBe(64);

    // 2. Immediate resend hits 30s cooldown (429)
    const cooldownRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vishal@insiderview.io' }),
      }),
      env,
      mockFetch,
    );
    expect(cooldownRes.status).toBe(429);

    // 3. Wrong OTP fails with 401 and tracks remaining attempts
    const badCode = capturedCode === '000000' ? '999999' : '000000';
    const badRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vishal@insiderview.io', code: badCode }),
      }),
      env,
    );
    expect(badRes.status).toBe(401);
    const badJson = (await badRes.json()) as { attemptsRemaining?: number };
    expect(badJson.attemptsRemaining).toBe(4);

    // 4. Correct OTP succeeds & issues JWT valid on /api/auth/me
    const verifyRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vishal@insiderview.io', code: capturedCode }),
      }),
      env,
    );
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as {
      ok: boolean;
      token: string;
      isNewUser: boolean;
      user: { id: string; email: string };
    };
    expect(verified.ok).toBe(true);
    expect(verified.isNewUser).toBe(true);
    expect(verified.user.email).toBe('vishal@insiderview.io');

    const meRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/me`, {
        headers: { Authorization: `Bearer ${verified.token}` },
      }),
      env,
    );
    expect(meRes.status).toBe(200);

    // 5. Replay of same OTP is rejected (single-use)
    const replayRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vishal@insiderview.io', code: capturedCode }),
      }),
      env,
    );
    expect(replayRes.status).toBe(400);
  });

  it('completes Google OAuth 2.0 PKCE flow end-to-end, links to existing email account, and enforces single-use poll', async () => {
    const { db, raw } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
      GOOGLE_CLIENT_ID: '12345.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'gsec_mock_secret',
    };

    // Pre-create an existing password user so we verify Google links cleanly to the SAME user ID!
    const regRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'pro.trader@gmail.com',
          password: 'StrongPassword!2026',
          displayName: 'Pro Trader',
        }),
      }),
      env,
    );
    const regJson = (await regRes.json()) as { user: { id: string } };
    const existingUserId = regJson.user.id;

    // 1. Init PKCE OAuth for Web PWA (verifies trusted origin allowlist)
    const initRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientType: 'web',
          returnOrigin: 'https://insiderview-web.pages.dev',
        }),
      }),
      env,
    );
    expect(initRes.status).toBe(200);
    const initData = (await initRes.json()) as { ok: boolean; state: string; authUrl: string };
    expect(initData.ok).toBe(true);
    expect(initData.authUrl).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(initData.authUrl).toContain('code_challenge_method=S256');

    // 2. Poll before callback -> pending
    const poll1 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(((await poll1.json()) as { status: string }).status).toBe('pending');

    // 3. Google callback with mocked token + userinfo endpoints
    const mockGoogleFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input === 'https://oauth2.googleapis.com/token') {
        expect(String(init?.body || '')).toContain('code_verifier=');
        return new Response(JSON.stringify({ access_token: 'ya29.mock_access_token' }), { status: 200 });
      }
      if (input === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-999',
            email: 'pro.trader@gmail.com',
            email_verified: true,
            name: 'Pro Trader Google',
            picture: 'https://lh3.googleusercontent.com/avatar.png',
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected Google fetch URL: ${input}`);
    };

    const cbRes = await handleWorkerRequest(
      new Request(
        `${WORKER_ORIGIN}/api/auth/google/callback?code=mock_auth_code&state=${encodeURIComponent(initData.state)}`,
      ),
      env,
      mockGoogleFetch,
    );
    expect(cbRes.status).toBe(200);
    const cbHtml = await cbRes.text();
    expect(cbHtml).toContain('Signed in to TradingIceberg');
    expect(cbHtml).toContain('https://insiderview-web.pages.dev');

    // 4. Poll after callback -> completed with linked existingUserId!
    const poll2 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(poll2.status).toBe(200);
    const poll2Json = (await poll2.json()) as {
      ok: boolean;
      status: string;
      token: string;
      user: { id: string; email: string };
    };
    expect(poll2Json.status).toBe('completed');
    expect(poll2Json.user.id).toBe(existingUserId);
    expect(poll2Json.user.email).toBe('pro.trader@gmail.com');

    // Confirm oauth_identities row linked cleanly
    const ident = raw
      .prepare("SELECT user_id FROM oauth_identities WHERE provider = 'google' AND provider_user_id = ?")
      .get('google-sub-999') as { user_id: string };
    expect(ident.user_id).toBe(existingUserId);

    // 5. Second poll MUST return 404 expired (single-use token consumption!)
    const poll3 = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(poll3.status).toBe(404);
  });

  it('persists verified cloud user session in local Electron SQLite with locked non-scrypt password marker', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-cloud-sqlite-'));
    tempDirs.push(dir);
    const store = new SqliteAppStore(path.join(dir, 'app_state.sqlite3'));
    store.open();
    try {
      const session = store.upsertCloudVerifiedUserSession({
        email: 'google.user@gmail.com',
        fullName: 'Google Trader',
        provider: 'GOOGLE',
        rememberMe: true,
      });
      expect(session.authenticated).toBe(true);
      expect(session.cloudSyncActive).toBe(true);
      expect(session.authProvider).toBe('GOOGLE');
      expect(typeof session.userSessionToken).toBe('string');

      // Session validates cleanly across restarts
      const validated = store.validateUserSession(String(session.userSessionToken));
      expect(validated).not.toBeNull();
      expect((validated!.payload.user as { email: string }).email).toBe('google.user@gmail.com');

      // Password login against cloud-only account MUST be rejected!
      const badPw = store.loginUser({
        email: 'google.user@gmail.com',
        password: 'AnyPassword!123',
      });
      expect(badPw.authenticated).toBe(false);
    } finally {
      store.close();
    }
  });

  it('resets password via 6-digit Email OTP in Cloudflare D1 AND Electron SQLite, revoking old sessions', async () => {
    const { db } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
      RESEND_API_KEY: 're_test_reset_key',
    };

    // 1. Register user with old password on Cloudflare Worker
    await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'reset.user@insiderview.io',
          password: 'OldPassword!2026',
          displayName: 'Reset Trader',
        }),
      }),
      env,
    );

    // 2. Request 6-digit reset OTP (purpose='reset')
    let resetCode = '';
    let capturedSubject = '';
    const mockFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (input === 'https://api.resend.com/emails') {
        const body = JSON.parse(String(init?.body || '{}')) as { subject?: string; text?: string };
        capturedSubject = String(body.subject || '');
        const match = String(body.text || '').match(/\b(\d{6})\b/);
        resetCode = match ? match[1] : '';
        return new Response(JSON.stringify({ id: 'email_reset_1' }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${input}`);
    };

    const reqRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'reset.user@insiderview.io', purpose: 'reset' }),
      }),
      env,
      mockFetch,
    );
    expect(reqRes.status).toBe(200);
    expect(capturedSubject).toContain('Reset your TradingIceberg password');
    expect(resetCode).toMatch(/^\d{6}$/);

    // 3. Reset password on Cloudflare D1
    const resetRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'reset.user@insiderview.io',
          code: resetCode,
          newPassword: 'BrandNewPass!2026',
        }),
      }),
      env,
    );
    expect(resetRes.status).toBe(200);
    const resetJson = (await resetRes.json()) as { ok: boolean; passwordReset: boolean; token: string };
    expect(resetJson.ok).toBe(true);
    expect(resetJson.passwordReset).toBe(true);

    // Old password rejected, new password accepted in Cloudflare D1!
    const oldLogin = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'reset.user@insiderview.io', password: 'OldPassword!2026' }),
      }),
      env,
    );
    expect(oldLogin.status).toBe(401);

    const newLogin = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'reset.user@insiderview.io', password: 'BrandNewPass!2026' }),
      }),
      env,
    );
    expect(newLogin.status).toBe(200);

    // 4. Verify local Electron SQLite reset revokes old sessions & accepts new password!
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-reset-sqlite-'));
    tempDirs.push(dir);
    const store = new SqliteAppStore(path.join(dir, 'app_state.sqlite3'));
    store.open();
    try {
      const reg = await store.registerUserAsync({
        fullName: 'Reset Trader',
        email: 'reset.user@insiderview.io',
        password: 'OldPassword!2026',
        confirmPassword: 'OldPassword!2026',
        acceptTerms: true,
        rememberMe: true,
      });
      const oldToken = String(reg.userSessionToken);
      expect(store.validateUserSession(oldToken)).not.toBeNull();

      const afterReset = await store.resetPasswordForVerifiedEmailAsync({
        email: 'reset.user@insiderview.io',
        newPassword: 'BrandNewPass!2026',
        rememberMe: true,
      });
      expect(afterReset.authenticated).toBe(true);
      expect(afterReset.passwordReset).toBe(true);
      // Old session revoked!
      expect(store.validateUserSession(oldToken)).toBeNull();
      // New session valid!
      expect(store.validateUserSession(String(afterReset.userSessionToken))).not.toBeNull();
      // Old password rejected, new password accepted!
      const badLocal = await store.loginUserAsync({
        email: 'reset.user@insiderview.io',
        password: 'OldPassword!2026',
      });
      expect(badLocal.authenticated).toBe(false);
      const okLocal = await store.loginUserAsync({
        email: 'reset.user@insiderview.io',
        password: 'BrandNewPass!2026',
      });
      expect(okLocal.authenticated).toBe(true);
    } finally {
      store.close();
    }
  });

  it('desktop Google OAuth issues >128-char stateless state, upserts D1 if init write failed, and renders auto-close HTML', async () => {
    const { db, raw } = createRealSqliteD1Mock();
    let failFirstInsert = true;
    const flakyDb: D1DatabaseLike = {
      prepare(query: string): D1PreparedStatementLike {
        const inner = db.prepare(query);
        if (failFirstInsert && query.includes('INSERT INTO oauth_pending_sessions') && query.includes("'pending'")) {
          const failingStmt: D1PreparedStatementLike = {
            bind(..._values: unknown[]) {
              return failingStmt;
            },
            first: inner.first,
            all: inner.all,
            async run() {
              failFirstInsert = false;
              throw new Error('Simulated transient D1 init write failure');
            },
          };
          return failingStmt;
        }
        return inner;
      },
      batch: db.batch.bind(db),
    };

    const env: WorkerEnv = {
      DB: flakyDb,
      JWT_SECRET: 'test-jwt-secret-super-secure-1234567890',
      JWT_ISSUER: 'insiderview-cloud',
      GOOGLE_CLIENT_ID: '12345.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'gsec_mock_secret',
    };

    // 1. Desktop init succeeds with stateless HMAC state (> 128 chars) even if D1 init insert failed
    const initRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientType: 'desktop' }),
      }),
      env,
    );
    expect(initRes.status).toBe(200);
    const initData = (await initRes.json()) as { ok: boolean; state: string; authUrl: string };
    expect(initData.ok).toBe(true);
    expect(initData.state.startsWith('iv2.')).toBe(true);
    expect(initData.state.length).toBeGreaterThan(150);

    // Confirm row did NOT exist after init failure
    const preRow = raw
      .prepare('SELECT state FROM oauth_pending_sessions WHERE state = ?')
      .get(initData.state);
    expect(preRow).toBeUndefined();

    // 2. Poll before callback still reports pending via stateless HMAC verification
    const pollPending = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(pollPending.status).toBe(200);
    expect(((await pollPending.json()) as { status: string }).status).toBe('pending');

    // 3. Callback renders desktop auto-close script & upserts completed row into D1
    const mockGoogleFetch = async (input: string): Promise<Response> => {
      if (input === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'ya29.desktop_mock' }), { status: 200 });
      }
      if (input === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-desktop-sub-777',
            email: 'desktop.trader@gmail.com',
            email_verified: true,
            name: 'Desktop Trader',
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${input}`);
    };

    const cbRes = await handleWorkerRequest(
      new Request(
        `${WORKER_ORIGIN}/api/auth/google/callback?code=desktop_code&state=${encodeURIComponent(initData.state)}`,
      ),
      env,
      mockGoogleFetch,
    );
    expect(cbRes.status).toBe(200);
    const cbHtml = await cbRes.text();
    expect(cbHtml).toContain('Signed in to TradingIceberg');
    expect(cbHtml).toContain('window.close()');
    expect(cbHtml).toContain('id="iv-close-btn"');

    // Verify D1 row was upserted as completed even though init INSERT had failed!
    const postRow = raw
      .prepare('SELECT status, token FROM oauth_pending_sessions WHERE state = ?')
      .get(initData.state) as { status: string; token: string } | undefined;
    expect(postRow?.status).toBe('completed');
    expect(Boolean(postRow?.token)).toBe(true);

    // 4. Poll returns completed cleanly
    const pollDone = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/google/poll?state=${encodeURIComponent(initData.state)}`),
      env,
    );
    expect(pollDone.status).toBe(200);
    const pollDoneJson = (await pollDone.json()) as { status: string; user: { email: string } };
    expect(pollDoneJson.status).toBe('completed');
    expect(pollDoneJson.user.email).toBe('desktop.trader@gmail.com');
  });

  it('routes Desktop CloudSyncClient.initGoogleOAuth through window.insiderview.auth.cloudFetch and formats network failures cleanly', async () => {
    const { CloudSyncClient } = await import('../services/cloudSyncClient');
    const prevWindow = (globalThis as { window?: unknown }).window;
    const cloudFetchSpy = vi.fn(async (_params: { url: string; method?: string }) => ({
      ok: true as const,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        ok: true,
        state: 'desktop_state_xyz',
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=desktop_state_xyz',
        expiresAtMs: Date.now() + 300_000,
      }),
    }));

    (globalThis as { window?: unknown }).window = {
      insiderview: {
        auth: {
          cloudFetch: cloudFetchSpy,
        },
      },
    };

    try {
      const desktopClient = new CloudSyncClient({
        initialState: { serverUrl: WORKER_ORIGIN },
      });
      const init = await desktopClient.initGoogleOAuth('desktop');
      expect(cloudFetchSpy).toHaveBeenCalledTimes(1);
      expect(cloudFetchSpy.mock.calls[0]?.[0]).toMatchObject({
        url: `${WORKER_ORIGIN}/api/auth/google/init`,
        method: 'POST',
      });
      expect(init.state).toBe('desktop_state_xyz');

      const failingWebClient = new CloudSyncClient({
        initialState: { serverUrl: WORKER_ORIGIN },
        fetchFn: async () => {
          throw new TypeError('Failed to fetch');
        },
      });
      await expect(failingWebClient.initGoogleOAuth('web')).rejects.toThrow(
        /Cannot reach Cloud Auth server/,
      );
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('supports First-Party .tradingiceberg.com SSO across tradingiceberg.com <-> app.tradingiceberg.com via Same-Tab Google Redirect + single-use handoff + HttpOnly cookie revocation', async () => {
    const { db } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-key-for-tradingiceberg-sso-256bit',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: 'https://tradingiceberg.com,https://www.tradingiceberg.com,https://app.tradingiceberg.com',
      GOOGLE_CLIENT_ID: 'ti-google-client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'ti-google-secret',
      GOOGLE_REDIRECT_URI: 'https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev/api/auth/google/callback',
      SSO_API_ORIGIN: 'https://api.tradingiceberg.com',
    };

    // 1. tradingiceberg.com initiates same-tab redirect Google OAuth
    const initRes = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/google/init', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://tradingiceberg.com',
        },
        body: JSON.stringify({
          clientType: 'web',
          flowMode: 'redirect',
          returnOrigin: 'https://tradingiceberg.com',
          nextUrl: 'https://app.tradingiceberg.com/',
        }),
      }),
      env,
    );
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get('Access-Control-Allow-Origin')).toBe('https://tradingiceberg.com');
    expect(initRes.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    const bindSetCookie = initRes.headers.get('Set-Cookie') || '';
    expect(bindSetCookie).toContain('ti_oauth_bind=');
    expect(bindSetCookie).toContain('HttpOnly');
    const bindCookiePair = bindSetCookie.split(';')[0];

    const initJson = (await initRes.json()) as { ok: boolean; state: string; authUrl: string };
    expect(initJson.ok).toBe(true);
    expect(initJson.authUrl).toContain(
      encodeURIComponent('https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev/api/auth/google/callback'),
    );

    // 1b. Redirect-mode OAuth state MUST be rejected on /api/auth/google/poll (never leaks credentials to poll cache)
    const pollRedirectRes = await handleWorkerRequest(
      new Request(
        `https://api.tradingiceberg.com/api/auth/google/poll?state=${encodeURIComponent(initJson.state)}`,
      ),
      env,
    );
    expect(pollRedirectRes.status).toBe(400);

    // 2. Google redirects to workers.dev callback -> bounces via single-use handoff code to api.tradingiceberg.com/api/auth/sso/complete
    const mockGoogleFetch = async (input: string): Promise<Response> => {
      if (input === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'goog_tok_sso_1' }), { status: 200 });
      }
      if (input === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-sso-99',
            email: 'sso.trader@tradingiceberg.com',
            email_verified: true,
            name: 'SSO Trader',
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${input}`);
    };

    const cbRes = await handleWorkerRequest(
      new Request(
        `https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev/api/auth/google/callback?code=g_code_1&state=${encodeURIComponent(initJson.state)}`,
      ),
      env,
      mockGoogleFetch,
    );
    expect(cbRes.status).toBe(302);
    const handoffUrl = cbRes.headers.get('Location') || '';
    expect(handoffUrl).toMatch(/^https:\/\/api\.tradingiceberg\.com\/api\/auth\/sso\/complete\?code=ivh1\./);

    // 3. api.tradingiceberg.com/api/auth/sso/complete with matching ti_oauth_bind stamps HttpOnly Domain=.tradingiceberg.com cookie
    const completeRes = await handleWorkerRequest(
      new Request(handoffUrl, {
        headers: { Cookie: bindCookiePair },
      }),
      env,
    );
    expect(completeRes.status).toBe(302);
    expect(completeRes.headers.get('Location')).toBe('https://app.tradingiceberg.com/');
    const setCookies =
      typeof completeRes.headers.getSetCookie === 'function'
        ? completeRes.headers.getSetCookie()
        : (completeRes.headers.get('Set-Cookie') || '').split(/,(?=\s*ti_)/);
    const ssoSetCookie = setCookies.find((c) => c.startsWith('ti_sso=')) || '';
    const clearedBindCookie = setCookies.find((c) => c.startsWith('ti_oauth_bind=')) || '';
    expect(ssoSetCookie).toContain('ti_sso=');
    expect(ssoSetCookie).toContain('Domain=.tradingiceberg.com');
    expect(ssoSetCookie).toContain('HttpOnly');
    expect(ssoSetCookie).toContain('Secure');
    expect(ssoSetCookie).toContain('SameSite=Lax');
    expect(clearedBindCookie).toContain('Max-Age=0');

    // Replay of the same one-time handoff code MUST be rejected globally via D1
    const replayRes = await handleWorkerRequest(
      new Request(handoffUrl, { headers: { Cookie: bindCookiePair } }),
      env,
    );
    expect(replayRes.status).toBe(302);
    expect(replayRes.headers.get('Location')).toContain('oauthError=');

    const cookiePair = ssoSetCookie.split(';')[0];
    const ssoRawJwt = cookiePair.slice('ti_sso='.length);

    // 3b. Scope separation: 30-day sso_cookie JWT MUST be rejected as Authorization: Bearer on API routes
    const bearerAbuseRes = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${ssoRawJwt}` },
      }),
      env,
    );
    expect(bearerAbuseRes.status).toBe(401);

    // 4. app.tradingiceberg.com hydrates live session directly from shared HttpOnly cookie (0 clicks!)
    const sessRes = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/sso/session', {
        method: 'GET',
        headers: {
          Origin: 'https://app.tradingiceberg.com',
          Cookie: cookiePair,
        },
      }),
      env,
    );
    expect(sessRes.status).toBe(200);
    expect(sessRes.headers.get('Access-Control-Allow-Origin')).toBe('https://app.tradingiceberg.com');
    expect(sessRes.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    const sessJson = (await sessRes.json()) as {
      ok: boolean;
      authenticated: boolean;
      token: string;
      user: { email: string; displayName: string };
      plan: string;
    };
    expect(sessJson.ok).toBe(true);
    expect(sessJson.authenticated).toBe(true);
    expect(sessJson.token.length).toBeGreaterThan(20);
    expect(sessJson.user.email).toBe('sso.trader@tradingiceberg.com');
    expect(sessJson.plan).toBe('Free');

    // 4b. Anti-Logout-CSRF: cross-site or unauthenticated POST /api/auth/logout MUST NOT emit Set-Cookie Max-Age=0
    const crossSiteLogout = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: '{}',
      }),
      env,
    );
    expect(crossSiteLogout.status).toBe(403);
    expect(crossSiteLogout.headers.get('Set-Cookie')).toBeNull();

    const unauthLogout = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'https://tradingiceberg.com',
          'Content-Type': 'application/json',
        },
        body: '{}',
      }),
      env,
    );
    expect(unauthLogout.status).toBe(401);
    expect(unauthLogout.headers.get('Set-Cookie')).toBeNull();

    // 5. Trusted first-party logout revokes ti_sso jti & clears cookie -> subsequent SSO check returns authenticated: false
    const logoutRes = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'https://tradingiceberg.com',
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: '{}',
      }),
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('Set-Cookie')).toContain('Max-Age=0');

    const postLogoutSess = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/sso/session', {
        method: 'GET',
        headers: {
          Origin: 'https://app.tradingiceberg.com',
          Cookie: cookiePair,
        },
      }),
      env,
    );
    const postLogoutJson = (await postLogoutSess.json()) as { ok: boolean; authenticated: boolean };
    expect(postLogoutJson.ok).toBe(true);
    expect(postLogoutJson.authenticated).toBe(false);
  });

  it('blocks Login-CSRF without ti_oauth_bind, fails closed on deleted SSO users, and accepts password_reset OTP alias', async () => {
    const { db, raw } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-key-for-tradingiceberg-sso-256bit',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: 'https://tradingiceberg.com,https://app.tradingiceberg.com',
      GOOGLE_CLIENT_ID: 'ti-google-client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'ti-google-secret',
      GOOGLE_REDIRECT_URI: 'https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev/api/auth/google/callback',
      SSO_API_ORIGIN: 'https://api.tradingiceberg.com',
    };

    const mockGoogleFetch = async (input: string): Promise<Response> => {
      if (input === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'goog_tok_sec_2' }), { status: 200 });
      }
      if (input === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-sec-101',
            email: 'victim.trader@tradingiceberg.com',
            email_verified: true,
            name: 'Victim Trader',
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${input}`);
    };

    // 1. Login-CSRF: redeeming handoff URL without initiating browser's ti_oauth_bind MUST be rejected
    const init1 = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/google/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://tradingiceberg.com' },
        body: JSON.stringify({ clientType: 'web', flowMode: 'redirect', returnOrigin: 'https://tradingiceberg.com' }),
      }),
      env,
    );
    const init1Json = (await init1.json()) as { state: string };
    const cb1 = await handleWorkerRequest(
      new Request(
        `https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev/api/auth/google/callback?code=c1&state=${encodeURIComponent(init1Json.state)}`,
      ),
      env,
      mockGoogleFetch,
    );
    const csrfComplete = await handleWorkerRequest(
      new Request(cb1.headers.get('Location') || ''),
      env,
    );
    expect(csrfComplete.status).toBe(302);
    expect(csrfComplete.headers.get('Location')).toContain('oauthError=');
    expect(csrfComplete.headers.get('Set-Cookie') || '').not.toContain('ti_sso=');

    // 2. Deleted user fail-closed: valid SSO cookie MUST be rejected + cleared once user row is deleted
    const init2 = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/google/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://tradingiceberg.com' },
        body: JSON.stringify({ clientType: 'web', flowMode: 'redirect', returnOrigin: 'https://tradingiceberg.com' }),
      }),
      env,
    );
    const bind2 = (init2.headers.get('Set-Cookie') || '').split(';')[0];
    const init2Json = (await init2.json()) as { state: string };
    const cb2 = await handleWorkerRequest(
      new Request(
        `https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev/api/auth/google/callback?code=c2&state=${encodeURIComponent(init2Json.state)}`,
      ),
      env,
      mockGoogleFetch,
    );
    const okComplete = await handleWorkerRequest(
      new Request(cb2.headers.get('Location') || '', { headers: { Cookie: bind2 } }),
      env,
    );
    expect(okComplete.headers.get('Location')).toBe('https://tradingiceberg.com/');
    const okCookies =
      typeof okComplete.headers.getSetCookie === 'function'
        ? okComplete.headers.getSetCookie()
        : (okComplete.headers.get('Set-Cookie') || '').split(/,(?=\s*ti_)/);
    const ssoPair = (okCookies.find((c) => c.startsWith('ti_sso=')) || '').split(';')[0];
    expect(ssoPair).toContain('ti_sso=');

    // Permanently delete the user from D1
    raw.prepare('DELETE FROM users WHERE email = ?').run('victim.trader@tradingiceberg.com');

    const deletedSessRes = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/sso/session', {
        method: 'GET',
        headers: { Origin: 'https://tradingiceberg.com', Cookie: ssoPair },
      }),
      env,
    );
    expect(deletedSessRes.status).toBe(200);
    const deletedSessJson = (await deletedSessRes.json()) as { ok: boolean; authenticated: boolean };
    expect(deletedSessJson.authenticated).toBe(false);
    expect(deletedSessRes.headers.get('Set-Cookie')).toContain('Max-Age=0');

    // 3. OTP request accepts legacy 'password_reset' alias cleanly and stores purpose = 'reset'
    const envWithResend: WorkerEnv = {
      ...env,
      RESEND_API_KEY: 're_test_alias_key',
      OTP_FROM_EMAIL: 'TradingIceberg <noreply@tradingiceberg.com>',
    };
    const mockResendFetch = async (): Promise<Response> =>
      new Response(JSON.stringify({ id: 'email_alias_123' }), { status: 200 });
    const otpAliasRes = await handleWorkerRequest(
      new Request('https://api.tradingiceberg.com/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alias.test@tradingiceberg.com', purpose: 'password_reset' }),
      }),
      envWithResend,
      mockResendFetch,
    );
    expect(otpAliasRes.status).toBe(200);
    const otpAliasJson = (await otpAliasRes.json()) as { ok: boolean };
    expect(otpAliasJson.ok).toBe(true);
    const otpRow = raw
      .prepare('SELECT purpose FROM email_otps WHERE email = ? ORDER BY created_at_ms DESC LIMIT 1')
      .get('alias.test@tradingiceberg.com') as { purpose: string } | undefined;
    expect(otpRow?.purpose).toBe('reset');
  });

  it('supports top-level GET /api/auth/google/start, preserves ti_oauth_bind across double-taps, and tolerates shadowed bind cookies', async () => {
    const { db } = createRealSqliteD1Mock();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-key-for-tradingiceberg-sso-256bit',
      JWT_ISSUER: 'insiderview-cloud',
      GOOGLE_CLIENT_ID: 'google-client-id-start-test.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'google-client-secret-start-test',
      GOOGLE_REDIRECT_URI: 'https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev/api/auth/google/callback',
      SSO_API_ORIGIN: 'https://api.tradingiceberg.com',
      ALLOWED_ORIGINS: 'https://tradingiceberg.com,https://app.tradingiceberg.com',
    };

    // 1. Top-level GET /api/auth/google/start redirects directly to Google and stamps Domain=.tradingiceberg.com; Path=/; Max-Age=900
    const start1 = await handleWorkerRequest(
      new Request(
        'https://api.tradingiceberg.com/api/auth/google/start?returnOrigin=https%3A%2F%2Ftradingiceberg.com&nextUrl=https%3A%2F%2Fapp.tradingiceberg.com%2F',
        { method: 'GET' },
      ),
      env,
    );
    expect(start1.status).toBe(302);
    const authUrl1 = start1.headers.get('Location') || '';
    expect(authUrl1).toContain('https://accounts.google.com/o/oauth2/v2/auth?');
    const start1Cookies =
      typeof (start1.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
        ? (start1.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
        : (start1.headers.get('Set-Cookie') || '').split(/,(?=\s*ti_)/);
    const primaryBindSet = start1Cookies.find((c) => c.includes('Max-Age=900')) || '';
    expect(primaryBindSet).toContain('ti_oauth_bind=');
    expect(primaryBindSet).toContain('Domain=.tradingiceberg.com');
    expect(primaryBindSet).toContain('Path=/');
    expect(primaryBindSet).toContain('HttpOnly');
    expect(primaryBindSet).toContain('Secure');
    const bindPair1 = primaryBindSet.split(';')[0];

    // 2. Double-tap in the SAME browser reuses the existing valid ti_oauth_bind nonce (never clobbers Tap 1!)
    const start2 = await handleWorkerRequest(
      new Request(
        'https://api.tradingiceberg.com/api/auth/google/start?returnOrigin=https%3A%2F%2Ftradingiceberg.com',
        { method: 'GET', headers: { Cookie: bindPair1 } },
      ),
      env,
    );
    expect(start2.status).toBe(302);
    const start2Cookies =
      typeof (start2.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
        ? (start2.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
        : (start2.headers.get('Set-Cookie') || '').split(/,(?=\s*ti_)/);
    const bindPair2 = (start2Cookies.find((c) => c.includes('Max-Age=900')) || '').split(';')[0];
    expect(bindPair2).toBe(bindPair1);

    // 3. Completing Tap 1's OAuth callback even when a stale shadowed ti_oauth_bind appears first in Cookie header succeeds!
    const state1 = new URL(authUrl1).searchParams.get('state') || '';
    const mockGoogleFetch = async (input: string): Promise<Response> => {
      if (input === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'goog_tok_start_1' }), { status: 200 });
      }
      if (input === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google_sub_mobile_fix_1',
            email: 'mobile.fix@tradingiceberg.com',
            email_verified: true,
            name: 'Mobile Fix Trader',
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const cbRes = await handleWorkerRequest(
      new Request(
        `https://tradingiceberg-cloud-sync.tradingiceberg.workers.dev/api/auth/google/callback?code=g_code_1&state=${encodeURIComponent(state1)}`,
      ),
      env,
      mockGoogleFetch,
    );
    expect(cbRes.status).toBe(302);
    const handoffUrl = cbRes.headers.get('Location') || '';
    expect(handoffUrl).toContain('https://api.tradingiceberg.com/api/auth/sso/complete?code=');

    const completeRes = await handleWorkerRequest(
      new Request(handoffUrl, {
        headers: { Cookie: `ti_oauth_bind=stale_old_cookie_value_1234567890; ${bindPair1}` },
      }),
      env,
    );
    expect(completeRes.status).toBe(302);
    expect(completeRes.headers.get('Location')).toBe('https://app.tradingiceberg.com/');
    expect(completeRes.headers.get('Set-Cookie') || '').toContain('ti_sso=');
  });
});
