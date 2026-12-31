const homeGlyphPaths = {
  feather: 'M21 3C12 2 5 7 5 15l-3 6m3-6c7 2 14-4 16-12ZM5 15l9-8m-5 5 1-5m2 2 5-1',
  layers: 'm2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5',
  team: 'M9 5a3 3 0 1 0 6 0 3 3 0 0 0-6 0Zm-6 4a2 2 0 1 0 4 0 2 2 0 0 0-4 0Zm14 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM6 21v-5a6 6 0 0 1 12 0v5H6Zm-4-2v-5a3 3 0 0 1 4-2m12 0a3 3 0 0 1 4 2v5',
  network:
    'M10 4a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM3 19a2 2 0 1 0 4 0 2 2 0 0 0-4 0Zm14 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM10 14a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM11 6l-5 11m7-11 5 11M12 6v6m-5 6 3-3m4 0 3 3',
  flower:
    'M12 12c-8-2-4-12 0-10 4 2 2 6 0 10Zm0 0c2-8 12-4 10 0-2 4-6 2-10 0Zm0 0c8 2 4 12 0 10-4-2-2-6 0-10Zm0 0c-2 8-12 4-10 0 2-4 6-2 10 0Zm0 0L5 5m7 7 7-7m-7 7 7 7m-7-7-7 7',
  film: 'M3 3h18v18H3V3Zm4 0v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4M7 12h10',
  fan: 'M12 19 2 10a13 13 0 0 1 20 0l-10 9Zm0 0L7 5m5 14V3m0 16 5-14M9 20l3 2 3-2',
  waves: 'M2 5c4-7 11 7 20 0M2 12c4-7 11 7 20 0M2 19c4-7 11 7 20 0',
  star: 'm12 4 2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5ZM3 2v4M1 4h4m15 13v5m-2-2h4M22 2v4m-2-2h4',
  bolt: 'm13 2-9 12h7l-1 8 10-13h-7l1-7Z',
  bars: 'M3 14h3v8H3v-8Zm7-5h3v13h-3V9Zm7-6h3v19h-3V3ZM3 8l6-4 6 1 6-4',
  broom: 'm17 2-7 12m-1-1 6 4c-3 6-7 7-12 3l6-7Zm-2 4-1 5m4-4-1 5m4-4-1 3',
} as const;

export type HomeGlyphName = keyof typeof homeGlyphPaths;

export function HomeGlyph({ name }: { readonly name: HomeGlyphName }) {
  return (
    <svg
      className="workbench-icon"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={homeGlyphPaths[name]} />
    </svg>
  );
}
