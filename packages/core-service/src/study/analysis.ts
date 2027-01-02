import { createHash } from 'node:crypto';
import { StudyAnalysisSchema, type StudyReport } from '@worldforge/contracts';
export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export const batchSize = 10000;
export function sample(text: string, part: number) {
  const start = (part - 1) * batchSize;
  const boundary = (n: number) => (n > 0 && /[\uDC00-\uDFFF]/u.test(text[n] ?? '') ? n - 1 : n);
  return {
    start: boundary(start),
    body: text.slice(boundary(start), boundary(start + batchSize)),
    more: start + batchSize < text.length,
  };
}
export function verifyFindings(text: string, raw: unknown, start: number) {
  const parsed = StudyAnalysisSchema.parse(raw);
  return parsed.findings.flatMap((item) => {
    const at = text.indexOf(item.quote);
    return at < 0 || text.indexOf(item.quote, at + 1) !== -1
      ? []
      : [{ ...item, offset: at + start }];
  });
}
const signals = [
  ['转折', '但是|然而|没想到|却|忽然|竟然', '核对转折前后是谁做出了选择，以及选择带来的新代价。'],
  ['因果', '因为|因此|于是|为了|导致|只好', '先呈现压力及限制，再以人物行动改变结果。'],
  ['伏笔线索', '似乎|隐约|谜|秘密|不知为何|记得', '追踪细节再次出现时是否改变了含义。'],
  ['时间线', '翌日|次日|年前|后来|当年|第二天|从前', '区分叙述顺序和事件顺序，标明回忆的起止。'],
  ['情绪变化', '笑|哭|怒|颤|怕|惊|松了口气', '通过行动或感官变化让读者察觉情绪转折。'],
  ['人物关系', '朋友|敌人|背叛|相信|答应|拒绝', '对照人物选择前后的信任和利益变化。'],
] as const;
const serialSignals = [
  ['期待与兑现', '终于|果然|原来|成功|赢了', '对照先前承诺、付出的代价和真实结果。'],
  ['期待建立', '发誓|迟早|一定要|总有一天', '标出读者期待的具体结果和阻碍。'],
  ['压力升级', '逼近|绝境|包围|倒计时|来不及', '观察压力是否使原来的选择失效。'],
  ['认知反转', '真相|竟是|恍然|原来如此', '对照旧认知、信息差与揭示后的行动。'],
  ['兑现余波', '从此|此后|代价|后果|再也', '观察阶段兑现是否改变人物关系或下一步目标。'],
  ['能力与限制', '能力|升级|只能|代价|获得|解锁', '核对能力的限制能否形成下一轮阻力。'],
] as const;
export function metrics(text: string) {
  const count = (r: RegExp) => text.match(r)?.length ?? 0;
  const length = text.length;
  const dialogue = (text.match(/“[^”]*”/gu) ?? []).join('').length;
  return {
    length,
    dialogue: Math.round((100 * dialogue) / Math.max(1, length)),
    turns: count(/然而|没想到|却|忽然|竟然/gu),
    suspense: count(/[?？]/gu),
    emotion: count(/[喜笑乐暖欢幸]/gu) - count(/[泪悲痛恨怒惧怕哭]/gu),
  };
}
export function observe(
  text: string,
  commercial: boolean,
  ordinal: number,
  mode: StudyReport['mode'],
  start: number,
  lastPart = true,
) {
  const found: StudyReport['findings'] = [];
  function mark(angle: string, index: number, mechanism: string) {
    if (index < 0 || text.length < 2) return;
    const pos = Math.min(Math.max(index - 12, 0), Math.max(0, text.length - 40));
    const at = pos > 0 && /[\uDC00-\uDFFF]/u.test(text[pos]!) ? pos - 1 : pos;
    const excerpt = text.slice(at, at + (/[\uDC00-\uDFFF]/u.test(text[at + 40] ?? '') ? 41 : 40));

    found.push({
      angle,
      offset: start + at,
      quote: excerpt,
      observation: '本地文本标记，需结合上下文核对。',
      mechanism,
      risk: '关键词不证明叙事效果。',
      variation: '',
    });
  }
  if (mode === '深度') {
    mark(
      '人物选择',
      text.search(/决定|拒绝|答应|宁愿|发誓|选择/u),
      '比较人物面临的备选行动和实际选择，记录代价。',
    );
    mark(
      '世界规则',
      text.search(/禁止|必须|规定|法则|不能|代价/u),
      '检验规则是否通过人物行动和后果显现。',
    );
    mark('文风与对白', text.search(/“|「/u), '比较说话人的措辞、身份及未明说的目的。');
    if (commercial) {
      mark(
        '读者承诺',
        text.search(/总有一天|一定要|迟早|只要|必须/u),
        '追踪承诺如何建立、延迟或兑现。',
      );
      mark(
        '长线成长',
        text.search(/突破|境界|晋升|任务|目标|下一步/u),
        '核对阶段回报是否带来新的限制和行动方向。',
      );
    }
  }
  if (mode === '扫榜') {
    mark('标题与简介', 0, '核对标题传递的身份、处境和简介中的差异化承诺。');
  } else {
    mark(
      commercial && ordinal <= 3 && !start ? '开篇承诺' : '段落起点',
      0,
      '识别起始状态、目标与眼前阻力。',
    );
    for (const [angle, pattern, mechanism] of [...signals, ...(commercial ? serialSignals : [])]) {
      mark(angle, text.search(new RegExp(pattern, 'u')), mechanism);
      if (mode === '快速' && found.length >= 2) break;
    }
    mark(
      commercial && lastPart ? '章末追读' : '段落收束',
      text.length - 1,
      '核对本段产生的变化，区分完成收束和未决后果。',
    );
  }
  return found;
}
