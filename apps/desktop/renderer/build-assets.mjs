import { copyFile, mkdir } from 'node:fs/promises';
import { URL, fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const imageFiles = [
  'worldforge-autumn-study.webp',
  'reference-cover-1.webp',
  'reference-cover-2.webp',
  'reference-cover-3.webp',
  'worldforge-reference-rail.webp',
  'worldforge-reference-flame.webp',
  'worldforge-reference-avatar.webp',
  'study-roles.webp',
];

const styleFiles = [
  'base.css',
  'layout.css',
  'components/01-shell.css',
  'components/01-home-reference.css',
  'components/02-workspace.css',
  'components/03-dialogs.css',
  'components/04-features.css',
  'components/04-planning.css',
  'components/04-story-knowledge.css',
  'components/05-writing.css',
  'components/05-writing-refinement.css',
  'components/06-review.css',
  'components/07-reference-agent.css',
  'components/07-reference-skills.css',
  'components/07-reference-assets.css',
  'components/07-reference-projects.css',
  'components/08-study-pages.css',
  'components/09-author-workspace.css',
  'themes.css',
];

await mkdir(new URL('./dist/styles/components/', import.meta.url), { recursive: true });
await mkdir(new URL('./dist/assets/', import.meta.url), { recursive: true });
await Promise.all([
  ...imageFiles.map((fileName) =>
    copyFile(
      new URL(`./src/assets/${fileName}`, import.meta.url),
      new URL(`./dist/assets/${fileName}`, import.meta.url),
    ),
  ),
  copyFile(
    new URL('./src/index.html', import.meta.url),
    new URL('./dist/index.html', import.meta.url),
  ),
  ...styleFiles.map((fileName) =>
    copyFile(
      new URL(`./src/styles/${fileName}`, import.meta.url),
      new URL(`./dist/styles/${fileName}`, import.meta.url),
    ),
  ),
]);

await build({
  entryPoints: [fileURLToPath(new URL('./src/react-entry.tsx', import.meta.url))],
  outfile: fileURLToPath(new URL('./dist/index.js', import.meta.url)),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2023',
  sourcemap: false,
  logLevel: 'warning',
});
