import {
  modelParameterSupport,
  type GenerationRequest,
  type LongformAiSettings,
  type ProviderConfig,
} from '@worldforge/contracts';
import { outputLimit } from './generation-limits.js';
import { ProviderRuntimeError } from './provider-errors.js';

export type TaskGenerationParameters = NonNullable<
  LongformAiSettings['taskRoutes'][number]['parameters']
>;

export function resolveTaskGenerationParameters(
  provider: ProviderConfig,
  parameters: TaskGenerationParameters | undefined,
  automaticOutputTokens: number,
): Pick<
  GenerationRequest,
  'maxOutputTokens' | 'temperature' | 'reasoningEffort' | 'localOutputTokenLimit'
> {
  const support = modelParameterSupport(provider);
  if (
    parameters?.temperature !== undefined &&
    (support.temperatureMax === null || parameters.temperature > support.temperatureMax)
  ) {
    throw new ProviderRuntimeError(
      'AI_MODEL_UNSUPPORTED_010',
      '当前连接不支持所选温度，请在长篇创作设置中改为自动。',
    );
  }
  if (
    parameters?.reasoningEffort !== undefined &&
    !support.reasoningEfforts.includes(parameters.reasoningEffort)
  ) {
    throw new ProviderRuntimeError(
      'AI_MODEL_UNSUPPORTED_010',
      '当前连接不支持所选思考强度，请在长篇创作设置中改为自动。',
    );
  }
  const maxOutputTokens = outputLimit(parameters?.maxOutputTokens ?? automaticOutputTokens);
  return {
    maxOutputTokens,
    ...(parameters?.temperature === undefined ? {} : { temperature: parameters.temperature }),
    ...(parameters?.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: parameters.reasoningEffort }),
    ...(support.outputBudget === 'local_estimate' && parameters?.maxOutputTokens !== undefined
      ? { localOutputTokenLimit: maxOutputTokens }
      : {}),
  };
}
