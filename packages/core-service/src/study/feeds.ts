import { StudySnapshotSchema, type StudyEntry, type StudyFeed } from '@worldforge/contracts';
import { createBoundedProviderFetch } from '../provider-adapter-runtime.js';

const feeds: Record<StudyFeed, string> = {
  七猫大热: 'https://www.qimao.com/paihang/',
  番茄阅读: 'https://fanqienovel.com/rank',
  番茄新书: 'https://fanqienovel.com/rank/1_1',
  起点新书: 'https://m.qidian.com/rank/',
  起点畅销: 'https://m.qidian.com/rank/hotsales/',
  晋江新晋作者: 'https://m.jjwxc.net/rank/naturalmore/29',
};
const clean = (html: string) =>
  html
    .replace(/<[^>]*>/gu, '')
    .replaceAll('&amp;', '&')
    .replaceAll('&nbsp;', ' ')
    .trim();
function fanqie(source: string, html: string, details = new Map<string, string>()) {
  const rows: StudyEntry[] = [];
  for (const [i, block] of html
    .split(/<div\s+class=["']rank-book-item["']\s*>/iu)
    .slice(1, 101)
    .entries()) {
    const link = block.match(
      /class=["']title["'][^>]*>\s*<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/iu,
    );
    if (!link?.[1]) continue;
    const url = new URL(link[1], source);
    if (url.origin !== new URL(source).origin || !/^\/page\/\d+$/u.test(url.pathname)) continue;
    const rawTitle = clean(link[2] ?? '');
    const title = details.get(url.pathname) ?? rawTitle;
    const author = clean(
      block.match(/class=["']author["'][^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/iu)?.[1] ?? '',
    );
    const intro = clean(block.match(/class=["']desc abstract[^>]*>([\s\S]*?)<\/div>/iu)?.[1] ?? '');
    if (!title || /[\ue000-\uf8ff]/u.test(title)) continue;
    const heat = clean(
      block.match(/class=["']book-item-footer["'][^>]*>([\s\S]*?)<\/div>/iu)?.[1] ?? '',
    ).match(/在读\s*([\d]+(?:\.\d+)?)\s*(万?)/u);
    rows.push({
      rank: Number(block.match(/book-item-index[^>]*>\s*<h1>(\d+)/iu)?.[1] ?? i + 1),
      title,
      author: /[\ue000-\uf8ff]/u.test(author) ? '未标注' : author || '未标注',
      genre: '',
      tags: '',
      level: '',
      words: null,
      published: null,
      intro: /[\ue000-\uf8ff]/u.test(intro) ? '' : intro.slice(0, 3000),
      metric: '在读',
      value: heat ? Number(heat[1]) * (heat[2] ? 10000 : 1) : null,
      url: url.origin + url.pathname,
    });
  }
  return rows;
}
export function parseFeed(
  feed: StudyFeed,
  html: string,
  date: string,
  details = new Map<string, string>(),
) {
  const source = feeds[feed],
    jj = feed === '晋江新晋作者';
  if (feed === '七猫大热') {
    const entries: StudyEntry[] = [];
    const paths = new Set<string>();
    for (const a of html.matchAll(/<a\b[^>]*?href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/giu)) {
      if (!a[1]?.includes('/shuku/')) continue;
      const url = new URL(a[1], source);
      const title = clean(a[2] ?? '');
      if (
        url.origin !== new URL(source).origin ||
        !/^\/shuku\/\d+\/?$/u.test(url.pathname) ||
        paths.has(url.pathname) ||
        !title ||
        /^(?:\d+|立即阅读|最近更新.*)$/u.test(title)
      )
        continue;
      paths.add(url.pathname);
      entries.push({
        rank: entries.length + 1,
        title,
        author: '未标注',
        url: url.origin + url.pathname,
        genre: '',
        intro: '',
        metric: '',
        level: '',
        tags: '',
        published: null,
        words: null,
        value: null,
      });
      if (entries.length >= 100) break;
    }
    return StudySnapshotSchema.parse({
      kind: 'snapshot',
      platform: '七猫',
      channel: '男频',
      list: '大热榜',
      date,
      source,
      entries,
    });
  }
  if (feed.startsWith('番茄'))
    return StudySnapshotSchema.parse({
      kind: 'snapshot',
      platform: '番茄',
      channel: '综合',
      list: feed.slice(2) + '榜',
      source,
      date,
      entries: fanqie(source, html, details),
    });
  const entries: StudyEntry[] = [];
  const seen = new Set<string>();
  for (const fragment of html.split(/<a\s/iu).slice(1)) {
    const link = fragment.split('</a>', 1)[0] ?? '';
    const href = link.match(/href=["']([^"']+)["']/iu)?.[1];
    if (!href || !(jj ? /^\/book2\/\d+/u : /\/book\/\d+/u).test(href)) continue;
    const url = new URL(href, source);
    if (url.origin !== new URL(source).origin || seen.has(url.pathname)) continue;
    const header = link.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/iu);
    const position = header?.[0].match(/(新书榜|畅销榜)第(\d+)位/u);
    if (!jj && position?.[1] !== feed.slice(2) + '榜') continue;
    const title = clean(jj ? link.slice(link.indexOf('>') + 1) : (header?.[1] ?? ''));
    if (!title) continue;
    const parts = clean(link.match(/<p[^>]*subtitle[^>]*>([\s\S]*?)<\/p>/iu)?.[1] ?? '')
      .split('·')
      .map((x) => x.trim());
    const heat = parts[2] ?? '';
    const numeric = heat.match(/^(\d+(?:\.\d+)?)(万?)([^\d万.].*)$/u);
    entries.push({
      rank: jj ? entries.length + 1 : Number(position?.[2]),
      title,
      author: parts[0] || '未标注',
      genre: parts[1] ?? '',
      tags: '',
      level: '',
      words: null,
      intro: '',
      published: null,
      metric: numeric?.[3] ?? heat,
      value: numeric ? Number(numeric[1]) * (numeric[2] ? 10000 : 1) : null,
      url: url.origin + url.pathname,
    });
    seen.add(url.pathname);
    if (entries.length === 100) break;
  }
  return StudySnapshotSchema.parse({
    kind: 'snapshot',
    platform: jj ? '晋江' : '起点',
    channel: jj ? '女频' : '男频',
    list: feed.slice(2) + '榜',
    source,
    date,
    entries,
  });
}
export async function fetchBoard(feed: StudyFeed) {
  const bounded = createBoundedProviderFetch(fetch, 4 * 1024 * 1024);
  const signal = AbortSignal.timeout(15000);
  const get = async (url: string) => {
    const response = await bounded(url, { redirect: 'error', credentials: 'omit', signal });
    if (!response.ok) throw new Error('Ranking page unavailable');
    return response.text();
  };
  const html = await get(feeds[feed]);
  const details = new Map<string, string>();
  if (feed.startsWith('番茄') && /[\ue000-\uf8ff]/u.test(html)) {
    // A public book page can have a readable title even when the list uses icon fonts.
    const paths = Array.from(
      new Set(
        Array.from(
          html.matchAll(/href=["'](?:https:\/\/fanqienovel\.com)?(\/page\/\d+)["']/gu),
          (m) => m[1]!,
        ),
      ),
    ).slice(0, 5);
    const results = await Promise.allSettled(
      paths.map(async (path) => {
        const page = await get('https://fanqienovel.com' + path);
        const title = clean(page.match(/<title[^>]*>([^<]+)<\/title>/iu)?.[1] ?? '').split(
          '完整版在线免费阅读_',
        );
        if (title.length === 2 && title[0] && title[0].length <= 240) details.set(path, title[0]);
      }),
    );
    if (
      results.length &&
      results.every((r) => r.status === 'rejected') &&
      !fanqie(feeds[feed], html).length
    )
      throw new Error('Public titles unavailable');
  }
  return parseFeed(
    feed,
    html,
    new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10),
    details,
  );
}
