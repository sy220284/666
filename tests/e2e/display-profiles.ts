import { readFileSync } from 'node:fs';

export type ViewportProfile = {
  id: string;
  tier: 'mainstream' | 'mid-high' | 'high-dpi';
  width: number;
  height: number;
};

const matrix = JSON.parse(readFileSync('docs/process/PLATFORM_EXPERIENCE_MATRIX.json', 'utf8')) as {
  scenario: { viewports: ViewportProfile[] };
};
export const VIEWPORTS = matrix.scenario.viewports;
