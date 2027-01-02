import { randomUUID } from 'node:crypto';
import {
  GenerationRequestSchema,
  type ProviderConfig,
  type StudyReport,
} from '@worldforge/contracts';
import { studyPrompt } from '@worldforge/prompts';
import { createProviderAdapter } from '../provider-adapter-runtime.js';
import { ResearchServiceError } from '../research-service.js';
import { digest, verifyFindings } from './analysis.js';

export async function analyseText(
  config: ProviderConfig,
  credential: string | null,
  tokens: number,
  mode: StudyReport['mode'],
  commercial: boolean,
  focus: string,
  body: string,
  ordinal: number,
  start: number,
  usage?: (input: number, output: number) => void,
) {
  const bundle = studyPrompt(
    mode,
    commercial,
    focus,
    body,
    digest(JSON.stringify([mode, commercial, focus, body, ordinal])),
    ordinal,
  );
  const request = GenerationRequestSchema.parse({
    runId: randomUUID(),
    model: config.model,
    systemPrompt: bundle.system,
    messages: bundle.messages,
    structuredOutput: bundle.structuredOutput,
    metadata: bundle.metadata,
    maxOutputTokens: tokens,
  });
  const adapter = createProviderAdapter(config, credential);
  let text = '',
    complete = false;
  for await (const event of adapter.generate(request, AbortSignal.timeout(90000))) {
    if (
      event.type === 'usage' &&
      event.inputTokens !== undefined &&
      event.outputTokens !== undefined
    )
      usage?.(event.inputTokens, event.outputTokens);
    if (event.type === 'delta') text += event.text;
    if (text.length > 100000) throw new ResearchServiceError('RESEARCH_INVALID', 'Response limit');
    if (event.type === 'completed')
      complete = !['length', 'max_tokens', 'incomplete'].includes(event.finishReason ?? '');
  }
  if (!complete) throw new ResearchServiceError('RESEARCH_INVALID', 'Incomplete analysis');
  const findings = verifyFindings(body, JSON.parse(text), start);
  if (!findings.length) throw new ResearchServiceError('RESEARCH_INVALID', 'No verified evidence');
  return findings;
}
