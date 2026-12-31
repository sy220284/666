import type { CSSProperties } from 'react';

const paths = {
  home: 'M3 10 12 3l9 7M5 9v11h5v-6h4v6h5V9',
  plan: 'M7 4h14M7 10h14M7 16h14M3 4h.01M3 10h.01M3 16h.01M7 21h8',
  write: 'm15 4 5 5M4 20l4-1 12-12a2 2 0 0 0-5-5L3 14l1 6ZM4 20h16',
  canon: 'M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Zm0 0v15',
  check: 'm8 12 3 3 5-6M7 3H4v18h16V3h-3M8 3h8v3H8V3Z',
  settings:
    'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3Zm6 9a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
  book: 'M5 3h14v18H6a3 3 0 0 1 0-6h13M5 3v12M9 7h6',
  search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  research: 'M4 5h6l2 3h8v12H4V5Zm4 7h8m-8 4h5',
  history: 'M3 3v5h5M3 8a9 9 0 1 1 0 8M12 7v5l3 2',
  export: 'M12 3v12m-4-4 4 4 4-4M4 14v7h16v-7',
  lightbulb: 'M9 18h6M10 21h4M8 14a7 7 0 1 1 8 0l-1 2H9l-1-2Z',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  flame: 'M13 2c2 6-4 7-4 11 0 2 2 3 3 2 2-1 2-3 2-5 5 3 7 9 2 12H9C1 17 5 8 8 6c-1 4 1 4 2 2l3-6Z',
  folder: 'M3 5h7l2 3h9v12H3V5Z',
  plus: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M6 18 18 6',
  chevron: 'm9 5 7 7-7 7',
  sparkle: 'm12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3 3-7Z',
  shield: 'M12 2 3 6v6c0 5 5 8 9 10 4-2 9-5 9-10V6l-9-4Zm-4 10 3 3 5-6',
  bell: 'M6 8a6 6 0 0 1 12 0v5l3 5H3l3-5V8Zm4 13h4M12 2v1',
  agents: 'M9 5a3 3 0 1 1 6 0l3 2-1 3 4 4-2 4-4-1-3 4-3-4-4 1-2-4 4-4-1-3 3-2Zm0 6 3 3 3-3m-3 3v4',
  skills:
    'M12 12c-8-1-9-8-5-9 4-1 6 6 5 9Zm0 0c1-8 8-9 9-5 1 4-6 6-9 5Zm0 0c8 1 9 8 5 9-4 1-6-6-5-9Zm0 0c-1 8-8 9-9 5-1-4 6-6 9-5Z',
  tasks: 'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',
  menu: 'M4 6h16M4 12h16M4 18h16',
  help: 'M9 9a3 3 0 1 1 5 2c-1 1-2 1-2 3m0 3h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
} as const;

export type WorkbenchIconName = keyof typeof paths;

/** 装饰图标的名称由旁边的文字提供，避免辅助技术重复朗读。 */
export function WorkbenchIcon({
  name,
  className,
  style,
}: {
  readonly name: WorkbenchIconName;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className ? `workbench-icon ${className}` : 'workbench-icon'}
      fill="none"
      focusable="false"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.6"
      style={style}
      viewBox="0 0 24 24"
    >
      <path d={paths[name]} />
    </svg>
  );
}
