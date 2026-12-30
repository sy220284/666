import {
  modelParameterSupport,
  officialProviderHost,
  type GenerationRequest,
  type ProviderConfig,
} from '@worldforge/contracts';

/**
 * Official service-specific request parameters. Do not assume a third party
 * compatible endpoint supports features solely because its model name matches.
 */
export function usesOpenAiCompletionLimit(config: ProviderConfig, model: string): boolean {
  return (
    config.protocol === 'openai_compatible' &&
    officialProviderHost(config.baseUrl) === 'api.openai.com' &&
    /^gpt-6(?:[.-]|$)/u.test(model)
  );
}

function usesKimiCompletionLimit(config: ProviderConfig, model: string): boolean {
  return (
    config.protocol === 'openai_compatible' &&
    officialProviderHost(config.baseUrl) === 'api.moonshot.cn' &&
    /^kimi-k3(?:[.-]|$)/u.test(model)
  );
}

export function omitsSampling(config: ProviderConfig, model: string): boolean {
  return modelParameterSupport({ ...config, model }).temperatureMax === null;
}

export function connectionProbeBudget(config: ProviderConfig): number {
  const host = officialProviderHost(config.baseUrl);
  return usesOpenAiCompletionLimit(config, config.model) ||
    omitsSampling(config, config.model) ||
    [
      'api.deepseek.com',
      'generativelanguage.googleapis.com',
      'dashscope.aliyuncs.com',
      'open.bigmodel.cn',
    ].includes(host)
    ? 1024
    : 16;
}

/** Direct DeepSeek and GLM Chat Completions support JSON object, not strict JSON Schema. */
function usesJsonObject(config: ProviderConfig, model: string): boolean {
  const host = officialProviderHost(config.baseUrl);
  return (
    (host === 'api.deepseek.com' && /^(?:deepseek-flash|deepseek-v4-pro)(?:-|$)/u.test(model)) ||
    (host === 'open.bigmodel.cn' && /^glm-5\.[34](?:-|$)/u.test(model))
  );
}

export function supportsNativeSchemaProbe(config: ProviderConfig): boolean {
  return !usesJsonObject(config, config.model);
}

export function openAiRequestBody(
  config: ProviderConfig,
  generation: GenerationRequest,
  stream: boolean,
) {
  const host = officialProviderHost(config.baseUrl);
  const model = generation.model;
  const latestOpenAi = usesOpenAiCompletionLimit(config, model);
  const latestKimi = usesKimiCompletionLimit(config, model);
  const jsonObject = usesJsonObject(config, model);
  const schema = generation.structuredOutput;
  // JSON-object mode only guarantees JSON syntax. The production parser still
  // validates the complete output against its existing strict domain schema.
  const system =
    schema && jsonObject
      ? `${generation.systemPrompt}\n仅输出符合以下 JSON Schema 的 JSON 对象，不输出其他内容：\n${JSON.stringify(schema.schema)}`
      : generation.systemPrompt;
  return {
    model,
    messages: [{ role: 'system', content: system }, ...generation.messages],
    ...(latestOpenAi
      ? {
          max_completion_tokens: generation.maxOutputTokens,
          reasoning_effort:
            generation.reasoningEffort ?? (/^gpt-6\.1-terra(?:-|$)/u.test(model) ? 'none' : 'low'),
          store: false,
        }
      : latestKimi
        ? { max_completion_tokens: generation.maxOutputTokens, reasoning_effort: 'low' }
        : { max_tokens: generation.maxOutputTokens }),
    ...(host === 'generativelanguage.googleapis.com' && /^gemini-(?:4-|helium)/u.test(model)
      ? { reasoning_effort: 'low' }
      : {}),
    ...(!omitsSampling(config, model) && generation.temperature !== undefined
      ? { temperature: generation.temperature }
      : {}),
    // Explicit non-thinking mode leaves the modest output budget for prose and
    // JSON. Native reasoning capabilities are not silently introduced.
    ...(jsonObject && host === 'api.deepseek.com' ? { thinking: { type: 'disabled' } } : {}),
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(schema
      ? {
          response_format: jsonObject
            ? { type: 'json_object' }
            : {
                type: 'json_schema',
                json_schema: { name: schema.name, strict: true, schema: schema.schema },
              },
        }
      : {}),
  };
}

/** The native effort field stays inside output_config alongside JSON formatting. */
export function anthropicOutputConfig(
  config: ProviderConfig,
  generation: GenerationRequest,
  structured: boolean,
) {
  const effort = generation.reasoningEffort;
  const supported =
    effort &&
    modelParameterSupport({ ...config, model: generation.model }).reasoningEfforts.includes(effort);
  const schema = structured ? generation.structuredOutput : undefined;
  return supported || schema
    ? {
        output_config: {
          ...(supported ? { effort } : {}),
          ...(schema ? { format: { type: 'json_schema', schema: schema.schema } } : {}),
        },
      }
    : {};
}
