import { randomUUID } from 'node:crypto';
import { strToU8, zipSync, type Zippable } from 'fflate';
import type { ExportBlockRow } from './import-export-model.js';

function xml(text: string) {
  return Array.from(text, (character) => {
    const point = character.codePointAt(0)!;
    if (
      (point >= 0xd800 && point <= 0xdfff) ||
      (point < 32 && ![9, 10, 13].includes(point)) ||
      point === 65534 ||
      point === 65535
    )
      return '�';
    return character;
  })
    .join('')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function page(title: string, body: string) {
  return strToU8(`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head><title>${xml(title)}</title></head><body>${body}</body></html>`);
}

export function renderEpub(
  versions: readonly { readonly chapterTitle: string; readonly blocks: ExportBlockRow[] }[],
  title: string,
) {
  const entries: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`<?xml version="1.0" encoding="utf-8"?>
 <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`),
  };
  const contents: string[] = [];
  const manifest: string[] = [];
  const spine: string[] = [];
  for (const [index, version] of versions.entries()) {
    const id = 'chapter-' + (index + 1);
    const name = id + '.xhtml';
    const label = xml(version.chapterTitle);
    contents.push(`<li><a href="${name}">${label}</a></li>`);
    manifest.push(`<item id="${id}" href="${name}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="${id}"/>`);
    const body = version.blocks
      .map((block) => {
        if (block.blockType === 'separator') return '<hr/>';
        const tag = block.blockType === 'heading' ? 'h2' : 'p';
        return `<${tag}>${xml(block.text).replace(/\r\n?|\n/gu, '<br/>')}</${tag}>`;
      })
      .join('\n');
    entries[name] = page(version.chapterTitle, '<h1>' + label + '</h1>' + body);
  }
  entries['nav.xhtml'] = page(
    '目录',
    '<nav epub:type="toc"><h1>目录</h1><ol>' + contents.join('') + '</ol></nav>',
  );
  entries['book.opf'] = strToU8(`<?xml version="1.0" encoding="utf-8"?>
 <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
 <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
 <dc:identifier id="uid">urn:uuid:${randomUUID()}</dc:identifier><dc:title>${xml(title)}</dc:title><dc:language>zh-CN</dc:language>
 <meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta></metadata>
 <manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${manifest.join('')}</manifest>
 <spine>${spine.join('')}</spine></package>`);
  return Buffer.from(zipSync(entries));
}
