import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const renderer = 'apps/desktop/renderer/src/';
const source = (path: string): string => readFileSync(`${renderer}${path}`, 'utf8');

describe('规划与人物世界新版界面契约', () => {
  it('规划入口按任务导航到真实区域，并保留简明和完整模式', () => {
    const page = source('features/planning/planning-workbench.tsx');
    expect(page).toContain('aria-label="规划页面导航"');
    expect(page).toContain('href="#planning-core"');
    expect(page).toContain('href="#planning-inspiration"');
    expect(page).toContain("props.disclosureMode === 'professional'");
    expect(page.indexOf('<PlanningModeWorkbench')).toBeLessThan(page.indexOf('<IdeaCapsulePanel'));
    expect(source('features/planning/brief/beginner-planning-questions.tsx')).toContain(
      'id="planning-core"',
    );
    expect(source('features/planning/brief/project-brief-editor.tsx')).toContain(
      'id="planning-core"',
    );
    expect(source('features/planning/professional-planning-workbench.tsx')).toContain(
      'id="planning-outline"',
    );
    expect(source('features/planning/scenes/scene-beat-panel.tsx')).toContain(
      'id="planning-scenes"',
    );
    expect(source('features/planning/idea-capsule-panel.tsx')).toContain(
      'id="planning-inspiration"',
    );
  });

  it('人物世界五个入口保留原有动作标记并说明当前功能', () => {
    const page = source('features/canon/canon-core-workbench.tsx');
    expect(page).toContain('className="feature-tabs canon-section-navigation"');
    expect(page).toContain('aria-describedby="canon-section-description"');
    expect(page).toContain('id="canon-section-description"');
    for (const marker of [
      'open-continuity',
      'open-narrative-planning',
      'open-story-knowledge',
      'open-state-proposals',
    ]) {
      expect(page).toContain(marker);
    }
    expect(page).toContain('confirmRegisteredUnsavedChanges');
  });

  it('伏笔筛选控件具有独立可访问名称，不依赖占位提示', () => {
    const page = source('features/canon/narrative-planning-panel.tsx');
    expect(page).toContain('aria-label="搜索伏笔、弧光或节点"');
    expect(page).toContain('aria-label="参考章节"');
  });

  it('规划和人物世界布局具备窄容器重排与减少动画模式', () => {
    for (const stylesheet of ['04-planning.css', '04-story-knowledge.css']) {
      const css = source(`styles/components/${stylesheet}`);
      expect(css).toContain('min-width: 0');
      expect(css).toContain('@container');
      expect(css).toContain('prefers-reduced-motion: reduce');
      expect(css).not.toMatch(/transition:\s*all/);
    }
  });

  it('灵感转换和人物事实保留确认步骤与写入限制', () => {
    const ideas = source('features/planning/idea-capsule-panel.tsx');
    expect(ideas).toContain('data-idea-conversion-preview');
    expect(ideas).toContain('确认转换');
    expect(ideas).toContain('disabled={readOnly || pendingAction !== null}');
    const canon = source('features/canon/entity-canon-panel.tsx');
    expect(canon).toContain('data-canon-fact-form');
    expect(canon).toContain('disabled={readOnly || command.pending}');
    expect(canon).toContain('confirmEditorDiscard');
  });
});
