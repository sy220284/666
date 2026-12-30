import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatGptOAuth } from '../../apps/desktop/main/src/chatgpt-plan-auth.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const issuer = 'https://auth.openai.com';
const clientId = 'oaiapp_fixture';
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
function jwt(nonce: string, subject = 'fixture-user') {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({
      iss: issuer,
      aud: clientId,
      sub: subject,
      nonce,
      exp: Math.floor(Date.now() / 1000) + 3600,
      email: 'writer@example.invalid',
    }),
  ).toString('base64url');
  const signed = head + '.' + body;
  return signed + '.' + sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url');
}
async function fixture({ badNonce = false, deny = false, noPermission = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'wf-auth-'));
  directories.push(root);
  let authorize: URL | undefined;
  const requests: { url: string; body: URLSearchParams }[] = [];
  const service = new ChatGptOAuth(
    root,
    async (href) => {
      authorize = new URL(href);
      const callback = new URL(authorize.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', authorize.searchParams.get('state')!);
      if (deny) callback.searchParams.set('error', 'access_denied');
      else {
        callback.searchParams.set('code', 'test-code');
        callback.searchParams.set('client_id', clientId);
      }
      await fetch(callback);
    },
    async (input, init) => {
      const url = String(input);
      const body = new URLSearchParams(String(init?.body ?? ''));
      requests.push({ url, body });
      if (url.endsWith('/.well-known/jwks.json'))
        return Response.json({
          keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256' }],
        });
      if (url.endsWith('/.well-known/openid-configuration'))
        return Response.json({
          issuer,
          revocation_endpoint: issuer + '/api/accounts/oauth/revoke',
        });
      if (url.endsWith('/revoke')) return new Response('', { status: 200 });
      if (body.get('grant_type') === 'refresh_token')
        return Response.json({
          access_token: 'new-fake',
          refresh_token: 'new-refresh',
          expires_in: 3600,
          token_type: 'Bearer',
          scope,
        });
      return Response.json({
        access_token: 'fake-access',
        refresh_token: 'fake-refresh',
        id_token: jwt(badNonce ? 'wrong' : authorize!.searchParams.get('nonce')!),
        expires_in: 3600,
        token_type: 'Bearer',
        scope: noPermission ? 'openid email profile' : scope,
      });
    },
  );
  return { service, requests, authorization: () => authorize! };
}
describe('official ChatGPT plan authorization', () => {
  it('creates one stable host, uses state/nonce/PKCE and reuses issued client', async () => {
    const { service, requests, authorization } = await fixture();
    const profile = await service.signIn('chatgpt-plan-test');
    const a = authorization(),
      grant = requests.find((r) => r.body.get('grant_type') === 'authorization_code')!;
    expect(a.origin).toBe(issuer);
    expect(a.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(a.searchParams.get('scope')).toContain('chatgpt.tokens.use.direct');
    expect(grant.body.get('client_id')).toBe(clientId);
    expect(createHash('sha256').update(grant.body.get('code_verifier')!).digest('base64url')).toBe(
      a.searchParams.get('code_challenge'),
    );
    expect(profile).toMatchObject({
      clientId,
      subject: 'fixture-user',
      email: 'writer@example.invalid',
      accessToken: 'fake-access',
      status: 'enabled',
    });
    await service.signIn('chatgpt-plan-test', profile);
    expect(authorization().searchParams.get('client_id')).toBe(clientId);
    expect(authorization().searchParams.get('ext_agent_host_id')).toBe(
      a.searchParams.get('ext_agent_host_id'),
    );
    expect(authorization().searchParams.get('state')).not.toBe(a.searchParams.get('state'));
    const refreshed = await service.refresh(profile);
    expect(refreshed).toMatchObject({ accessToken: 'new-fake', refreshToken: 'new-refresh' });
    expect(await service.signOut(refreshed)).toMatchObject({
      profile: {
        clientId,
        subject: 'fixture-user',
        status: 'disconnected',
        accessToken: null,
        refreshToken: null,
        idToken: null,
      },
      revoked: true,
    });
  });
  it('rejects a signed ID token for the wrong nonce', async () => {
    const { service } = await fixture({ badNonce: true });
    await expect(service.signIn('chatgpt-plan-test')).rejects.toThrow();
  });
  it('does not exchange denied OAuth', async () => {
    const { service, requests } = await fixture({ deny: true });
    await expect(service.signIn('chatgpt-plan-test')).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });
  it('keeps identity but does not enable inference without granted permission', async () => {
    const { service } = await fixture({ noPermission: true });
    const profile = await service.signIn('chatgpt-plan-test');
    expect(profile.status).toBe('consent_required');
  });
});
