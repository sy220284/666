import type { ImportPlanBlock, ImportPlanChapter } from '@worldforge/contracts';

function flushParagraph(lines: string[], blocks: ImportPlanBlock[]): void {
  const text = lines.join('\n').trim();
  lines.length = 0;
  if (text) blocks.push({ blockType: 'paragraph', text });
}

function nonEmptyBlocks(blocks: ImportPlanBlock[]): ImportPlanBlock[] {
  const filtered = blocks.filter(
    (block) => block.blockType === 'separator' || block.text.trim().length > 0,
  );
  return filtered.length > 0 ? filtered : [{ blockType: 'paragraph', text: '' }];
}

export function parseMarkdown(
  text: string,
  fallbackTitle: string,
  idFactory: () => string,
): ImportPlanChapter[] {
  const chapters: ImportPlanChapter[] = [];
  let title = fallbackTitle;
  let blocks: ImportPlanBlock[] = [];
  const paragraph: string[] = [];
  let sawChapter = false;
  const commit = (): void => {
    flushParagraph(paragraph, blocks);
    const normalized = nonEmptyBlocks(blocks);
    if (normalized.some((block) => block.blockType === 'separator' || block.text.trim())) {
      chapters.push({ planChapterId: idFactory(), title, blocks: normalized });
    }
    blocks = [];
  };
  for (const rawLine of text.split('\n')) {
    const chapter = rawLine.match(/^#\s+(.+)$/u);
    if (chapter) {
      if (sawChapter || blocks.length > 0 || paragraph.length > 0) commit();
      title = chapter[1]!.trim().slice(0, 240) || fallbackTitle;
      sawChapter = true;
      continue;
    }
    const heading = rawLine.match(/^#{2,6}\s+(.+)$/u);
    if (heading) {
      flushParagraph(paragraph, blocks);
      blocks.push({ blockType: 'heading', text: heading[1]!.trim() });
      continue;
    }
    if (/^\s*(?:---|\*\*\*)\s*$/u.test(rawLine)) {
      flushParagraph(paragraph, blocks);
      blocks.push({ blockType: 'separator', text: '' });
      continue;
    }
    if (rawLine.trim() === '') flushParagraph(paragraph, blocks);
    else paragraph.push(rawLine);
  }
  commit();
  return chapters;
}

export function parseTxt(
  text: string,
  fallbackTitle: string,
  idFactory: () => string,
): ImportPlanChapter[] {
  const lines = text.split('\n');
  const markers = lines.some((line) => /^===\s*.+?\s*===$/u.test(line));
  if (!markers) {
    const blocks: ImportPlanBlock[] = [];
    const paragraph: string[] = [];
    for (const line of lines) {
      if (line.trim() === '') flushParagraph(paragraph, blocks);
      else paragraph.push(line);
    }
    flushParagraph(paragraph, blocks);
    return [{ planChapterId: idFactory(), title: fallbackTitle, blocks: nonEmptyBlocks(blocks) }];
  }
  const chapters: ImportPlanChapter[] = [];
  let title = fallbackTitle;
  let blocks: ImportPlanBlock[] = [];
  const paragraph: string[] = [];
  const commit = (): void => {
    flushParagraph(paragraph, blocks);
    const normalized = nonEmptyBlocks(blocks);
    if (normalized.some((block) => block.blockType === 'separator' || block.text.trim())) {
      chapters.push({ planChapterId: idFactory(), title, blocks: normalized });
    }
    blocks = [];
  };
  for (const line of lines) {
    const marker = line.match(/^===\s*(.+?)\s*===$/u);
    if (marker) {
      if (blocks.length > 0 || paragraph.length > 0) commit();
      title = marker[1]!.trim().slice(0, 240) || fallbackTitle;
    } else if (line.trim() === '') flushParagraph(paragraph, blocks);
    else paragraph.push(line);
  }
  commit();
  return chapters;
}
