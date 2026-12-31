import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Entity, StoryKnowledgeProjection } from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';

type Person = Pick<Entity, 'name' | 'aliases' | 'id'>;
type Card = Extract<StoryKnowledgeProjection, { view: 'character_card' }>;
const knowledge = {
  knows: '知道',
  believes: '相信',
  suspects: '怀疑',
  misunderstands: '误解',
  unknown: '不知情',
};

export function peopleAt(people: readonly Person[], text: string, offset: number) {
  let width = 0;
  const matches = new Set<Person>();
  for (const person of people) {
    for (const name of [person.name, ...person.aliases]) {
      if (!name || name.length < width) continue;
      const start = text.indexOf(name, Math.max(0, offset - name.length + 1));
      if (start < 0 || start > offset) continue;
      if (name.length > width) matches.clear();
      width = name.length;
      matches.add(person);
    }
  }
  return Array.from(matches);
}

function pointedText(x: number, y: number) {
  const caret = document.caretPositionFromPoint(x, y);
  const node = caret?.offsetNode;
  if (!caret || !(node instanceof Text)) return null;
  const range = document.createRange();
  for (const offset of [caret.offset, caret.offset - 1]) {
    if (offset < 0 || offset >= node.length) continue;
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    const box = range.getBoundingClientRect();
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
      return { text: node.data, offset };
  }
  return null;
}

interface Props {
  readonly bridge: RendererBridgeAdapter;
  readonly host: RefObject<HTMLDivElement | null>;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly projectId: string;
  readonly onNavigate: (target: AuthorNavigationTarget) => void;
}
export function CharacterPeek({
  bridge,
  host,
  chapterId,
  chapterTitle,
  projectId,
  onNavigate,
}: Props) {
  const dismiss = useRef<number | undefined>(undefined);
  const popup = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState<{ people: Person[]; left: boolean } | null>(null);
  const [id, setId] = useState('');
  const [card, setCard] = useState<Card | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let active = true;
    let timer: number | undefined;
    let sequence = 0;
    let catalog: Person[] | undefined;
    const close = () => {
      sequence++;
      window.clearTimeout(timer);
      window.clearTimeout(dismiss.current);
      setSelection(null);
      setId('');
      setCard(null);
    };
    const leave = () => {
      sequence++;
      window.clearTimeout(timer);
      window.clearTimeout(dismiss.current);
      dismiss.current = window.setTimeout(close, 500);
    };
    const stay = () => window.clearTimeout(dismiss.current);
    const move = (event: MouseEvent) => {
      window.clearTimeout(timer);
      const ticket = ++sequence;
      if (event.buttons || ('pointerType' in event && event.pointerType === 'touch')) return;
      const { clientX: x, clientY: y } = event;
      timer = window.setTimeout(() => {
        const hit = pointedText(x, y);
        if (!hit) {
          leave();
          return;
        }
        const find = async () => {
          if (!catalog) {
            const result = await bridge.canon.list(
              { projectId, includeArchived: false },
              { mode: 'share', laneKey: 'peek-people:' + projectId },
            );
            if (result.state !== 'success') return;
            catalog = result.data.entities.filter(
              (entity) => entity.entityType === 'character' && entity.status === 'active',
            );
          }
          if (!active || ticket !== sequence || !element.matches(':hover')) return;
          const people = peopleAt(catalog, hit.text, hit.offset);
          if (!people.length) {
            leave();
            return;
          }
          stay();
          setSelection({ people, left: x > window.innerWidth / 2 });
          setId(people.length === 1 ? people[0]!.id : '');
        };
        void find().catch(close);
      }, 380);
    };
    const click = (event: MouseEvent) => {
      if (event.detail === 1 && window.getSelection()?.isCollapsed) move(event);
    };
    const outside = (event: Event) => {
      if (!popup.current?.contains(event.target as Node)) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || element.contains(event.target as Node)) close();
    };
    element.addEventListener('click', click);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerleave', leave);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('scroll', outside, true);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.clearTimeout(dismiss.current);
      element.removeEventListener('click', click);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerleave', leave);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('scroll', outside, true);
    };
  }, [bridge, host, projectId, chapterId]);
  useEffect(() => {
    if (!id) return;
    let active = true;
    setFailed(false);
    void bridge.storyKnowledge
      .project(
        { projectId, chapterId, characterId: id, view: 'character_card', limit: 50 },
        { mode: 'replace', laneKey: 'peek-card:' + projectId },
      )
      .then((result) => {
        if (!active) return;
        if (result.state === 'success' && result.data.view === 'character_card')
          setCard(result.data);
        else setFailed(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [bridge, chapterId, id, projectId]);
  if (!selection) return null;
  const current = card?.character.id === id ? card : null;
  return createPortal(
    <aside
      ref={popup}
      className="character-peek feature-card"
      aria-label="正文人物速览"
      data-character-peek
      data-left={selection.left}
      onPointerEnter={() => window.clearTimeout(dismiss.current)}
      onFocus={() => window.clearTimeout(dismiss.current)}
      onPointerLeave={() => {
        if (!popup.current?.contains(document.activeElement)) {
          dismiss.current = window.setTimeout(() => {
            setSelection(null);
            setId('');
          }, 500);
        }
      }}
    >
      <header className="row-between">
        <strong>{chapterTitle} · 人物速览</strong>
        <button
          type="button"
          onClick={() => {
            setSelection(null);
            setId('');
          }}
        >
          关闭
        </button>
      </header>
      {selection.people.length > 1 ? (
        <div>
          同名人物，请选择
          {selection.people.map((person) => (
            <button key={person.id} type="button" onClick={() => setId(person.id)}>
              {person.name} · {person.aliases.join('、') || person.id.slice(0, 6)}
            </button>
          ))}
        </div>
      ) : null}
      {current ? (
        <>
          <h3>{current.character.name}</h3>
          <p>{current.character.summary || '尚未填写人物简介'}</p>
          <strong>本章状态</strong>
          {current.states.length ? (
            current.states.map((state) => (
              <p key={state.id}>
                {state.key} · {display(state.value)}
              </p>
            ))
          ) : (
            <p>尚未记录状态</p>
          )}
          <strong>本章知情范围</strong>
          {current.knowledge?.length ? (
            current.knowledge.map((item) => (
              <p key={item.information}>
                {knowledge[item.status]} · {item.information}
                {item.sourceChapter ? <small> · 自{item.sourceChapter}</small> : null}
              </p>
            ))
          ) : (
            <p>尚未记录知情范围</p>
          )}
          {current.relationships.map((item) => (
            <p key={item.id}>
              {item.fromCharacterName} → {item.toCharacterName} · {item.label || item.category}
            </p>
          ))}
          <details>
            <summary>固定事实 · {current.facts.length}</summary>
            {current.facts.map((fact) => (
              <p key={fact.id}>
                {fact.key} · {display(fact.value)}
              </p>
            ))}
          </details>
          <button
            type="button"
            onClick={() => onNavigate({ type: 'entity', projectId, entityId: id, query: null })}
          >
            打开人物设定
          </button>
        </>
      ) : id ? (
        <p>{failed ? '人物卡暂时无法读取' : '正在读取人物卡…'}</p>
      ) : null}
    </aside>,
    document.body,
  );
}
function display(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}
