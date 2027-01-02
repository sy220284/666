import type { RendererBridgeAdapter } from '../bridge/renderer-bridge-adapter.js';

// The mounted workbench owns its own refresh so it can pause during author decisions.
const openProjects = new WeakMap<RendererBridgeAdapter, string>();
export function registerStudyWindow(bridge: RendererBridgeAdapter, projectId: string) {
  openProjects.set(bridge, projectId);
  return () => {
    if (openProjects.get(bridge) === projectId) openProjects.delete(bridge);
  };
}
export async function refreshOutsideStudy(bridge: RendererBridgeAdapter, projectId: string) {
  if (openProjects.get(bridge) === projectId) return;
  await bridge.research.study({ projectId, action: { type: 'refresh' } });
}
