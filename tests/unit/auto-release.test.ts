import { describe, expect, it } from 'vitest';
import { stableIncrease, requestRelease } from '../../scripts/auto-release.mjs';

describe('verified stable releases', () => {
  it.each([
    ['1.1.0', '1.2.0', true],
    ['1.2.0', '1.2.0', false],
    ['1.9.0', '1.10.0', true],
    ['2.0.0', '1.9.9', false],
    ['1.2.0-rc.1', '1.2.0', true],
    ['1.2.0', '1.3.0-beta', false],
    ['1.2.0', '1.3.0+dev', false],
  ] as const)('%s to %s', (from, to, allowed) => expect(stableIncrease(from, to)).toBe(allowed));

  function check(main = 'abc', state = 'success', tag = false, pending = false) {
    const calls: string[][] = [];
    const result = requestRelease('abc', (...args: string[]) => {
      if (args[1] === 'rev-parse') return 'abc';
      if (args[1] === 'show')
        return JSON.stringify({ version: args[2]?.includes('^') ? '1.1.0' : '1.2.0' });
      if (args[1] === 'workflow') {
        calls.push(args);
        return '';
      }
      if (args[2]?.endsWith('/main')) return JSON.stringify({ object: { sha: main } });
      if (args[2]?.endsWith('/status'))
        return JSON.stringify({
          statuses: [
            { context: 'main-verification', state },
            ...(pending ? [{ context: 'release-1.2.0', state: 'pending' }] : []),
          ],
        });
      return JSON.stringify(tag ? [{ ref: 'refs/tags/v1.2.0' }] : []);
    });
    return { calls, result };
  }
  it('pins the stable dispatch to verified main', () => {
    expect(check().calls).toEqual([
      [
        'gh',
        'workflow',
        'run',
        'release.yml',
        '--ref',
        'main',
        '-f',
        'version=1.2.0',
        '-f',
        'release_kind=stable',
        '-f',
        'expected_sha=abc',
      ],
    ]);
  });
  it('blocks stale, unverified and duplicate dispatches', () => {
    expect(check('new').calls).toHaveLength(0);
    expect(() => check('abc', 'failure')).toThrow('Missing main verification');
    expect(check('abc', 'success', true).calls).toHaveLength(0);
    expect(check('abc', 'success', false, true).calls).toHaveLength(0);
  });
});
