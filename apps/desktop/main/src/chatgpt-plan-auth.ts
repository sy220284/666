import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify,
  type JsonWebKey,
} from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const TOKEN_ENDPOINT = ISSUER + '/api/accounts/oauth/token';
const REQUIRED_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = 'openid profile email offline_access resource.invoke ' + REQUIRED_SCOPE;
const CALLBACK = '/auth/callback';
const MAX_JSON_BYTES = 256 * 1024;

type PlanStatus = 'enabled' | 'disconnected' | 'consent_required';
export interface ChatGptProfile {
  readonly kind: 'chatgpt-plan-v1';
  readonly clientId: string;
  readonly subject: string;
  readonly email: string;
  readonly status: PlanStatus;
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly idToken: string | null;
  readonly expiresAt: number;
  readonly scopes: readonly string[];
}

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('CHATGPT_INVALID_RESPONSE');
  return value as RecordValue;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 32768)
    throw new Error('CHATGPT_INVALID_RESPONSE');
  return value;
}
function client(value: unknown): string {
  const id = text(value);
  if (!/^oaiapp_[A-Za-z0-9_-]{1,200}$/u.test(id)) throw new Error('CHATGPT_INVALID_CLIENT');
  return id;
}
function randomValue() {
  return randomBytes(32).toString('base64url');
}
function encodeForm(values: Record<string, string>) {
  return new URLSearchParams(values);
}
function tokensCleared(profile: ChatGptProfile): ChatGptProfile {
  return {
    ...profile,
    status: 'disconnected',
    accessToken: null,
    refreshToken: null,
    idToken: null,
    expiresAt: 0,
    scopes: [],
  };
}
export function parseChatGptProfile(value: string): ChatGptProfile {
  const raw = record(JSON.parse(value));
  if (
    raw.kind !== 'chatgpt-plan-v1' ||
    !['enabled', 'disconnected', 'consent_required'].includes(String(raw.status)) ||
    !Array.isArray(raw.scopes) ||
    !raw.scopes.every((s) => typeof s === 'string') ||
    typeof raw.expiresAt !== 'number' ||
    !Number.isFinite(raw.expiresAt)
  )
    throw new Error('CHATGPT_INVALID_PROFILE');
  const profile: ChatGptProfile = {
    kind: 'chatgpt-plan-v1',
    clientId: client(raw.clientId),
    subject: text(raw.subject),
    email: typeof raw.email === 'string' ? raw.email : '',
    status:
      raw.status === 'enabled'
        ? 'enabled'
        : raw.status === 'consent_required'
          ? 'consent_required'
          : 'disconnected',
    accessToken: raw.accessToken === null ? null : text(raw.accessToken),
    refreshToken: raw.refreshToken === null ? null : text(raw.refreshToken),
    idToken: raw.idToken === null ? null : text(raw.idToken),
    expiresAt: raw.expiresAt,
    scopes: raw.scopes as string[],
  };
  if (
    profile.status === 'enabled' &&
    (!profile.accessToken || !profile.refreshToken || !profile.scopes.includes(REQUIRED_SCOPE))
  ) {
    throw new Error('CHATGPT_PERMISSION_REQUIRED');
  }
  return profile;
}

class OAuthFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function jsonResponse(response: Response): Promise<RecordValue> {
  if (!response.body) throw new Error('CHATGPT_EMPTY_RESPONSE');
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Buffer[] = [];
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_JSON_BYTES) throw new Error('CHATGPT_RESPONSE_TOO_LARGE');
      chunks.push(Buffer.from(chunk.value));
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

async function jsonFetch(
  fetcher: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<RecordValue> {
  const response = await fetcher(url, {
    ...init,
    redirect: 'error',
    signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(20000)])
      : AbortSignal.timeout(20000),
  });
  const body = await jsonResponse(response);
  if (!response.ok) {
    const error = typeof body.error === 'string' ? body.error : 'CHATGPT_AUTH_FAILED';
    throw new OAuthFailure(/^[a-zA-Z0-9_]{1,100}$/u.test(error) ? error : 'CHATGPT_AUTH_FAILED');
  }
  return body;
}

async function secureWrite(filename: string, value: string): Promise<void> {
  const tmp = filename + '.tmp-' + randomUUID();
  try {
    await writeFile(tmp, value, { mode: 0o600, flag: 'wx' });
    await rename(tmp, filename);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function optionalRead(filename: string): Promise<string | null> {
  try {
    return await readFile(filename, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Official public-client OAuth, isolated in the desktop main process. */
export class ChatGptOAuth {
  #host: Promise<string> | null = null;
  constructor(
    private readonly directory: string,
    private readonly openBrowser: (url: string) => Promise<void>,
    private readonly fetcher: typeof fetch = globalThis.fetch,
  ) {}

  private hostId(): Promise<string> {
    this.#host ??= (async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const filename = path.join(this.directory, 'host-id');
      const current = await optionalRead(filename);
      if (current !== null) {
        if (!/^urn:uuid:[0-9a-f-]{36}$/u.test(current)) throw new Error('CHATGPT_INVALID_HOST');
        return current;
      }
      const value = 'urn:uuid:' + randomUUID();
      try {
        await writeFile(filename, value, { mode: 0o600, flag: 'wx' });
        return value;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const saved = await optionalRead(filename);
        if (!saved || !/^urn:uuid:[0-9a-f-]{36}$/u.test(saved))
          throw new Error('CHATGPT_INVALID_HOST', { cause: error });
        return saved;
      }
    })();
    return this.#host;
  }

  private token(values: Record<string, string>, signal?: AbortSignal) {
    return jsonFetch(this.fetcher, TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: encodeForm({ ...values, resource: RESOURCE }),
      ...(signal ? { signal } : {}),
    });
  }

  private async identity(idToken: string, clientId: string, nonce: string, signal?: AbortSignal) {
    const parts = idToken.split('.');
    if (parts.length !== 3 || parts.some((p) => !p || !/^[A-Za-z0-9_-]+$/u.test(p)))
      throw new Error('CHATGPT_INVALID_ID_TOKEN');
    const [h, p, s] = parts as [string, string, string];
    const header = record(JSON.parse(Buffer.from(h, 'base64url').toString('utf8')));
    const payload = record(JSON.parse(Buffer.from(p, 'base64url').toString('utf8')));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string')
      throw new Error('CHATGPT_INVALID_ID_TOKEN');
    const jwks = await jsonFetch(
      this.fetcher,
      ISSUER + '/.well-known/jwks.json',
      signal ? { signal } : undefined,
    );
    const keys = Array.isArray(jwks.keys) ? jwks.keys.map(record) : [];
    const candidates = keys.filter(
      (k) =>
        k.kid === header.kid &&
        k.kty === 'RSA' &&
        (k.alg === undefined || k.alg === 'RS256') &&
        (k.use === undefined || k.use === 'sig'),
    );
    if (
      candidates.length !== 1 ||
      !verify(
        'RSA-SHA256',
        Buffer.from(h + '.' + p),
        createPublicKey({ key: candidates[0] as JsonWebKey, format: 'jwk' }),
        Buffer.from(s, 'base64url'),
      )
    )
      throw new Error('CHATGPT_INVALID_ID_SIGNATURE');
    const now = Math.floor(Date.now() / 1000);
    const aud = payload.aud;
    const audienceValid =
      aud === clientId ||
      (Array.isArray(aud) &&
        aud.includes(clientId) &&
        (aud.length === 1 || payload.azp === clientId));
    if (
      payload.iss !== ISSUER ||
      !audienceValid ||
      (payload.azp !== undefined && payload.azp !== clientId) ||
      typeof payload.exp !== 'number' ||
      payload.exp <= now ||
      (typeof payload.nbf === 'number' && payload.nbf > now) ||
      payload.nonce !== nonce
    )
      throw new Error('CHATGPT_INVALID_ID_CLAIMS');
    return {
      subject: text(payload.sub),
      email: typeof payload.email === 'string' ? payload.email.slice(0, 320) : '',
    };
  }

  private fromTokens(
    body: RecordValue,
    identity: Pick<ChatGptProfile, 'clientId' | 'subject' | 'email'>,
    idToken: string | null,
    previousScopes?: readonly string[],
  ): ChatGptProfile {
    if (body.token_type !== 'Bearer' && body.token_type !== 'bearer')
      throw new Error('CHATGPT_INVALID_TOKEN_TYPE');
    if (typeof body.expires_in !== 'number' || body.expires_in <= 0 || body.expires_in > 86400)
      throw new Error('CHATGPT_INVALID_EXPIRY');
    const scopes =
      typeof body.scope === 'string'
        ? body.scope.split(/\s+/u).filter(Boolean)
        : [...(previousScopes ?? [])];
    const enabled =
      scopes.includes(REQUIRED_SCOPE) &&
      scopes.includes('resource.invoke') &&
      scopes.includes('offline_access');
    const accessToken = text(body.access_token);
    const refreshToken = typeof body.refresh_token === 'string' ? text(body.refresh_token) : null;
    if (enabled && !refreshToken) throw new Error('CHATGPT_REFRESH_MISSING');
    return {
      kind: 'chatgpt-plan-v1',
      ...identity,
      status: enabled ? 'enabled' : 'consent_required',
      accessToken,
      refreshToken,
      idToken,
      expiresAt: Date.now() + body.expires_in * 1000,
      scopes,
    };
  }

  async signIn(
    providerId: string,
    previous?: ChatGptProfile,
    signal?: AbortSignal,
  ): Promise<ChatGptProfile> {
    const checkCancelled = () => {
      if (signal?.aborted) throw new Error('CHATGPT_SIGNIN_CANCELLED');
    };
    checkCancelled();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(providerId))
      throw new Error('CHATGPT_INVALID_PROVIDER');
    const host = await this.hostId();
    const registrationPath = path.join(this.directory, providerId + '.client');
    const saved = await optionalRead(registrationPath);
    const existing = previous?.clientId ?? (saved === null ? null : client(saved));
    checkCancelled();
    const state = randomValue(),
      nonce = randomValue(),
      verifier = randomBytes(64).toString('base64url');
    let redirectUri = '';
    let resolveCallback!: (value: URLSearchParams) => void;
    const callbackResult = new Promise<URLSearchParams>((resolve) => {
      resolveCallback = resolve;
    });
    let consumed = false;
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      let url: URL;
      try {
        url = new URL(req.url ?? '/', redirectUri);
      } catch {
        res.writeHead(400);
        res.end('Invalid sign-in callback.');
        return;
      }
      if (
        req.method !== 'GET' ||
        req.headers.host !== new URL(redirectUri).host ||
        url.pathname !== CALLBACK ||
        url.searchParams.getAll('state').length !== 1 ||
        url.searchParams.get('state') !== state ||
        consumed ||
        signal?.aborted
      ) {
        res.writeHead(400);
        res.end('Invalid sign-in callback.');
        return;
      }
      consumed = true;
      res.end('请返回创世工坊完成登录。');
      resolveCallback(url.searchParams);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('CHATGPT_CALLBACK_UNAVAILABLE');
    }
    redirectUri = `http://127.0.0.1:${address.port}${CALLBACK}`;
    const auth = new URL(ISSUER + '/api/accounts/authorize');
    auth.search = encodeForm({
      client_id: existing ?? 'dynamic_agent_client',
      ...(existing ? {} : { agent_name_hint: 'WorldForge 创世工坊' }),
      ext_agent_host_id: host,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPES,
      resource: RESOURCE,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      ...(previous?.idToken ? { id_token_hint: previous.idToken } : {}),
      ...(previous?.email ? { login_hint: previous.email } : {}),
      ...(previous?.status === 'consent_required' ? { prompt: 'consent' } : {}),
    }).toString();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectCancelled: (() => void) | undefined;
    try {
      checkCancelled();
      const cancelled = new Promise<never>((_resolve, reject) => {
        rejectCancelled = () => reject(new Error('CHATGPT_SIGNIN_CANCELLED'));
        signal?.addEventListener('abort', rejectCancelled, { once: true });
      });
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('CHATGPT_SIGNIN_TIMEOUT')), 600000);
      });
      const callback = await Promise.race([
        timeout,
        cancelled,
        Promise.all([callbackResult, this.openBrowser(auth.href)]).then(([value]) => value),
      ]);
      checkCancelled();
      if (callback.has('error')) throw new Error('CHATGPT_SIGNIN_DECLINED');
      if (callback.getAll('code').length !== 1 || callback.getAll('client_id').length > 1)
        throw new Error('CHATGPT_INVALID_CALLBACK');
      const issued = callback.get('client_id'),
        clientId = existing ?? client(issued);
      if (issued !== null && issued !== clientId) throw new Error('CHATGPT_CLIENT_MISMATCH');
      await secureWrite(registrationPath, clientId);
      checkCancelled();
      const body = await this.token(
        {
          grant_type: 'authorization_code',
          client_id: clientId,
          code: text(callback.get('code')),
          code_verifier: verifier,
          redirect_uri: redirectUri,
        },
        signal,
      );
      checkCancelled();
      const idToken = text(body.id_token),
        identity = await this.identity(idToken, clientId, nonce, signal);
      checkCancelled();
      if (previous && previous.subject !== identity.subject)
        throw new Error('CHATGPT_ACCOUNT_MISMATCH');
      return this.fromTokens(body, { clientId, ...identity }, idToken);
    } catch (error) {
      checkCancelled();
      throw error;
    } finally {
      if (rejectCancelled) signal?.removeEventListener('abort', rejectCancelled);
      clearTimeout(timer);
      server.closeAllConnections();
      server.close();
    }
  }

  async refresh(profile: ChatGptProfile): Promise<ChatGptProfile> {
    if (profile.status !== 'enabled' || !profile.refreshToken)
      throw new Error('CHATGPT_PERMISSION_REQUIRED');
    try {
      const body = await this.token({
        grant_type: 'refresh_token',
        client_id: profile.clientId,
        refresh_token: profile.refreshToken,
      });
      // The existing verified account identity remains authoritative on renewal.
      return this.fromTokens(
        body,
        { clientId: profile.clientId, subject: profile.subject, email: profile.email },
        profile.idToken,
        profile.scopes,
      );
    } catch (error) {
      if (
        error instanceof OAuthFailure &&
        [
          'invalid_grant',
          'invalid_refresh_token',
          'token_expired',
          'refresh_token_expired',
          'refresh_token_invalidated',
          'refresh_token_reused',
        ].includes(error.code)
      )
        return tokensCleared(profile);
      throw error;
    }
  }

  async signOut(profile: ChatGptProfile): Promise<{ profile: ChatGptProfile; revoked: boolean }> {
    let revoked = !profile.refreshToken;
    if (profile.refreshToken) {
      try {
        const discovery = await jsonFetch(
          this.fetcher,
          ISSUER + '/.well-known/openid-configuration',
        );
        const endpoint = new URL(text(discovery.revocation_endpoint));
        if (
          discovery.issuer !== ISSUER ||
          endpoint.origin !== ISSUER ||
          endpoint.username ||
          endpoint.password ||
          endpoint.hash
        )
          throw new Error('CHATGPT_INVALID_REVOCATION_ENDPOINT');
        for (let attempt = 0; attempt < 2 && !revoked; attempt++) {
          try {
            const result = await this.fetcher(endpoint, {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: encodeForm({
                token: profile.refreshToken,
                token_type_hint: 'refresh_token',
                client_id: profile.clientId,
              }),
              redirect: 'error',
              signal: AbortSignal.timeout(10000),
            });
            revoked = result.status === 200;
            await result.body?.cancel();
            if (result.status < 500) break;
          } catch {
            /* Retry once while refresh token remains available. */
          }
          if (!revoked) await new Promise((resolve) => setTimeout(resolve, 500));
        }
      } catch {
        /* Local tokens must still be removed. */
      }
    }
    return { profile: tokensCleared(profile), revoked };
  }
}
