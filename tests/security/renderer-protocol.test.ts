import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createRendererAssetResponse,
  RENDERER_DOCUMENT_URL,
  RENDERER_SCHEMES,
  resolveRendererAsset,
} from '../../apps/desktop/main/src/renderer-protocol.js';

describe('packaged renderer protocol', () => {
  let rendererRoot: string;

  beforeEach(async () => {
    rendererRoot = await mkdtemp(path.join(tmpdir(), 'worldforge-renderer-protocol-'));
    await writeFile(path.join(rendererRoot, 'index.html'), '<h1>WorldForge</h1>', 'utf8');
    await writeFile(path.join(rendererRoot, 'index.js'), 'globalThis.ready = true;', 'utf8');
  });

  afterEach(async () => {
    await rm(rendererRoot, { recursive: true, force: true });
  });

  it('registers a standard secure scheme without CSP, worker, CORS or extension bypasses', () => {
    expect(RENDERER_SCHEMES).toEqual([
      {
        scheme: 'worldforge-app',
        privileges: {
          standard: true,
          secure: true,
          bypassCSP: false,
          allowServiceWorkers: false,
          supportFetchAPI: false,
          corsEnabled: false,
          stream: false,
          codeCache: true,
          allowExtensions: false,
        },
      },
    ]);
  });

  it('serves only allowlisted renderer assets with nosniff content types', async () => {
    expect(resolveRendererAsset(RENDERER_DOCUMENT_URL, rendererRoot)).toBe(
      path.join(rendererRoot, 'index.html'),
    );
    const html = await createRendererAssetResponse(RENDERER_DOCUMENT_URL, rendererRoot);
    expect(html.status).toBe(200);
    expect(html.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(html.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await html.text()).toBe('<h1>WorldForge</h1>');

    const script = await createRendererAssetResponse(
      'worldforge-app://renderer/index.js',
      rendererRoot,
    );
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
  });

  it('serves the bundled study illustration as a local WebP without expanding the asset allowlist', async () => {
    const asset = 'assets/worldforge-autumn-study.webp';
    const illustration = await readFile(
      new URL(
        '../../apps/desktop/renderer/src/assets/worldforge-autumn-study.webp',
        import.meta.url,
      ),
    );
    await mkdir(path.join(rendererRoot, 'assets'));
    await writeFile(path.join(rendererRoot, asset), illustration);
    await writeFile(path.join(rendererRoot, 'other.webp'), illustration);
    const url = 'worldforge-app://renderer/' + asset;
    expect(resolveRendererAsset(url, rendererRoot)).toBe(path.join(rendererRoot, asset));
    const response = await createRendererAssetResponse(url, rendererRoot);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/webp');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(illustration);
    expect(resolveRendererAsset('worldforge-app://renderer/other.webp', rendererRoot)).toBeNull();
  });

  it('serves only the additional bundled reference decorations', async () => {
    const names = [
      'reference-cover-1.webp',
      'reference-cover-2.webp',
      'reference-cover-3.webp',
      'worldforge-reference-rail.webp',
      'worldforge-reference-flame.webp',
      'worldforge-reference-avatar.webp',
      'study-roles.webp',
    ];
    await mkdir(path.join(rendererRoot, 'assets'));
    for (const name of names) {
      const content = Buffer.from('RIFF test WebP');
      await writeFile(path.join(rendererRoot, 'assets', name), content);
      const url = 'worldforge-app://renderer/assets/' + name;
      const response = await createRendererAssetResponse(url, rendererRoot);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/webp');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(content);
    }
    expect(
      resolveRendererAsset('worldforge-app://renderer/assets/reference-cover-4.webp', rendererRoot),
    ).toBeNull();
    expect(
      resolveRendererAsset('worldforge-app://renderer/assets/unrelated.webp', rendererRoot),
    ).toBeNull();
  });

  it('rejects foreign hosts, unsupported files, traversal and missing assets', async () => {
    for (const url of [
      'https://renderer/index.html',
      'worldforge-app://foreign/index.html',
      'worldforge-app://renderer/secrets.json',
      'worldforge-app://renderer/%2e%2e%2fsecret.js',
      'worldforge-app://renderer/',
    ]) {
      expect(resolveRendererAsset(url, rendererRoot)).toBeNull();
      expect((await createRendererAssetResponse(url, rendererRoot)).status).toBe(404);
    }
    expect(
      (await createRendererAssetResponse('worldforge-app://renderer/missing.js', rendererRoot))
        .status,
    ).toBe(404);
  });
});
