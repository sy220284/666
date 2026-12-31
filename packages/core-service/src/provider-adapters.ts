import type { GenerationRequest, ProviderConfig, ProviderEvent } from '@worldforge/contracts';
import {
  GenerationRequestSchema,
  ProviderEventSchema,
  ProviderModelIdSchema,
  modelParameterSupport,
} from '@worldforge/contracts';

import { estimateConstraintTokens } from '@worldforge/domain';
import { ProviderRuntimeError } from './provider-errors.js';
import { assertGenerationContextFits } from './generation-limits.js';
import {
  anthropicOutputConfig,
  connectionProbeBudget,
  omitsSampling,
  openAiRequestBody,
  supportsNativeSchemaProbe,
} from './provider-request-parameters.js';

export interface ProviderModelList {
  readonly status: 'available' | 'unsupported';
  readonly models: readonly string[];
  readonly complete: boolean;
  readonly displayNames?: Readonly<Record<string, string>>;
}

export interface ProviderAdapterProbeResult {
  readonly modelList: 'verified' | 'unsupported';
  readonly actualModel: string;
  readonly streaming: boolean;
  readonly structuredOutput: boolean;
  readonly tokenUsageAvailable: boolean;
  readonly warnings: readonly string[];
}

export interface AIProvider {
  readonly protocol: ProviderProtocol;
  listModels(signal?: AbortSignal): Promise<ProviderModelList>;
  testConnection(signal?: AbortSignal): Promise<ProviderAdapterProbeResult>;
  generate(request: GenerationRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;
}

export interface ProviderAdapterDependencies {
  readonly fetch?: typeof fetch;
}

type ProviderProtocol = ProviderConfig['protocol'];
type JsonRecord = Record<string, unknown>;

function object(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function endpoint(baseUrl: string, relative: string): URL {
  const normalized = new URL(baseUrl);
  normalized.search = '';
  normalized.hash = '';
  if (!normalized.pathname.endsWith('/')) normalized.pathname += '/';
  return new URL(relative, normalized);
}

function mapHttpError(status: number): ProviderRuntimeError {
  if (status === 401 || status === 403) {
    return new ProviderRuntimeError('AI_AUTH_FAILED_004', 'Provider authentication failed.', false);
  }
  if (status === 429) {
    return new ProviderRuntimeError(
      'AI_RATE_LIMITED_005',
      'The Provider rate limit was reached.',
      true,
    );
  }
  if (status === 408 || status === 504) {
    return new ProviderRuntimeError(
      'AI_REQUEST_TIMEOUT_006',
      'The Provider request timed out.',
      true,
    );
  }
  if (status >= 500) {
    return new ProviderRuntimeError(
      'AI_CONNECTION_FAILED_003',
      'The Provider is temporarily unavailable.',
      true,
    );
  }
  return new ProviderRuntimeError(
    'AI_CONNECTION_FAILED_003',
    'The Provider rejected the request.',
    false,
  );
}

interface ProviderResponseLease {
  readonly response: Response;
  readonly signal: AbortSignal;
  readonly cancelled: () => boolean;
  readonly timedOut: () => boolean;
  readonly release: () => void;
}

function cancelledError(): ProviderRuntimeError {
  return new ProviderRuntimeError(
    'COMMON_CANCELLED_004',
    'The Provider request was cancelled.',
    false,
  );
}

function timeoutError(): ProviderRuntimeError {
  return new ProviderRuntimeError(
    'AI_REQUEST_TIMEOUT_006',
    'The Provider request timed out.',
    true,
  );
}

function deadlineError(lease: ProviderResponseLease): ProviderRuntimeError | null {
  if (lease.cancelled()) return cancelledError();
  if (lease.timedOut()) return timeoutError();
  return null;
}

async function request(
  fetchImplementation: typeof fetch,
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  userSignal?: AbortSignal,
): Promise<ProviderResponseLease> {
  if (userSignal?.aborted) throw cancelledError();
  const controller = new AbortController();
  let cancelled = false;
  let timedOut = false;
  let released = false;
  const onAbort = (): void => {
    cancelled = true;
    controller.abort();
  };
  userSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const release = (): void => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    userSignal?.removeEventListener('abort', onAbort);
  };
  try {
    const response = await fetchImplementation(url, {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      try {
        await response.body?.cancel();
      } finally {
        release();
      }
      throw new ProviderRuntimeError(
        'AI_ENDPOINT_UNSAFE_013',
        'Provider redirects are blocked unless an adapter explicitly approves them.',
        false,
      );
    }
    return {
      response,
      signal: controller.signal,
      cancelled: () => cancelled,
      timedOut: () => timedOut,
      release,
    };
  } catch (error) {
    release();
    if (error instanceof ProviderRuntimeError) throw error;
    if (cancelled) throw cancelledError();
    if (timedOut) throw timeoutError();
    throw new ProviderRuntimeError(
      'AI_CONNECTION_FAILED_003',
      'The Provider could not be reached.',
      true,
    );
  }
}

async function discard(lease: ProviderResponseLease): Promise<void> {
  try {
    await lease.response.body?.cancel();
  } catch {
    // The body may already be closed by the runtime.
  } finally {
    lease.release();
  }
}

async function requireJson(lease: ProviderResponseLease): Promise<unknown> {
  if (!lease.response.ok) {
    const error = mapHttpError(lease.response.status);
    await discard(lease);
    throw error;
  }
  try {
    const value = await lease.response.text();
    return JSON.parse(value) as unknown;
  } catch (error) {
    const deadline = deadlineError(lease);
    if (deadline) throw deadline;
    if (error instanceof ProviderRuntimeError) throw error;
    throw new ProviderRuntimeError(
      'AI_OUTPUT_INVALID_008',
      'The Provider returned invalid JSON.',
      false,
    );
  } finally {
    lease.release();
  }
}

async function* sseData(lease: ProviderResponseLease): AsyncGenerator<string> {
  if (!lease.response.ok) {
    const error = mapHttpError(lease.response.status);
    await discard(lease);
    throw error;
  }
  if (!lease.response.body) {
    lease.release();
    throw new ProviderRuntimeError(
      'AI_STREAM_INTERRUPTED_009',
      'The Provider stream was empty.',
      true,
    );
  }
  const reader = lease.response.body.getReader();
  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  lease.signal.addEventListener('abort', onAbort, { once: true });
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (lease.signal.aborted) throw deadlineError(lease)!;
      const chunk = await reader.read();
      if (chunk.done) {
        const deadline = deadlineError(lease);
        if (deadline) throw deadline;
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/u);
      buffer = events.pop()!;
      for (const event of events) {
        const data = event
          .split(/\r?\n/u)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data) yield data;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const data = buffer
        .split(/\r?\n/u)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data) yield data;
    }
  } catch (error) {
    const deadline = deadlineError(lease);
    if (deadline) throw deadline;
    if (error instanceof ProviderRuntimeError) throw error;
    throw new ProviderRuntimeError(
      'AI_STREAM_INTERRUPTED_009',
      'The Provider stream was interrupted.',
      true,
    );
  } finally {
    lease.signal.removeEventListener('abort', onAbort);
    // Returning early (including a local budget stop) must close the upstream
    // stream, not merely release the reader while the remote keeps producing.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
    lease.release();
  }
}

function connectionRequest(config: ProviderConfig, structuredOutput = false): GenerationRequest {
  return GenerationRequestSchema.parse({
    runId: '550e8400-e29b-41d4-a716-446655440000',
    model: config.model,
    systemPrompt: 'WorldForge connection test.',
    messages: [{ role: 'user', content: structuredOutput ? 'Return {"ok":true}.' : 'Reply OK.' }],
    maxOutputTokens: connectionProbeBudget(config),
    temperature: 0,
    ...(structuredOutput
      ? {
          structuredOutput: {
            name: 'worldforge_connection_test',
            schema: {
              type: 'object',
              properties: { ok: { type: 'boolean' } },
              required: ['ok'],
              additionalProperties: false,
            },
          },
        }
      : {}),
    metadata: {
      taskType: 'validate',
      promptId: 'provider.connection-test',
      promptVersion: 1,
      constraintHash: '0'.repeat(64),
    },
  });
}

abstract class BaseProvider implements AIProvider {
  abstract readonly protocol: ProviderProtocol;
  protected readonly config: ProviderConfig;
  protected readonly credential: string | null;
  protected readonly fetchImplementation: typeof fetch;

  constructor(
    config: ProviderConfig,
    credential: string | null,
    dependencies: ProviderAdapterDependencies,
  ) {
    this.config = config;
    this.credential = credential;
    this.fetchImplementation = dependencies.fetch ?? globalThis.fetch;
  }

  abstract testConnection(signal?: AbortSignal): Promise<ProviderAdapterProbeResult>;
  abstract generate(request: GenerationRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;

  protected abstract headers(): Record<string, string>;

  async listModels(signal?: AbortSignal): Promise<ProviderModelList> {
    const models = new Set<string>();
    const deadline = Date.now() + this.config.timeoutMs;
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    let complete = false;
    // Bound both pages and cumulative wall time. Only the configured base URL
    // is used: server-provided links are never followed.
    for (let page = 0; page < 5; page += 1) {
      const timeout = deadline - Date.now();
      if (timeout <= 0) throw timeoutError();
      const url = endpoint(this.config.baseUrl, 'models');
      if (cursor) url.searchParams.set('after_id', cursor);
      const response = await request(
        this.fetchImplementation,
        url,
        { method: 'GET', headers: this.headers() },
        timeout,
        signal,
      );
      if ([404, 405, 501].includes(response.response.status)) {
        await discard(response);
        return { status: 'unsupported', models: [], complete: false };
      }
      const body = object(await requireJson(response));
      for (const value of array(body?.data)) {
        const parsed = ProviderModelIdSchema.safeParse(object(value)?.id);
        // Never expose an echoed API key or arbitrary provider response.
        if (parsed.success && (!this.credential || !parsed.data.includes(this.credential))) {
          if (models.size >= 1000 && !models.has(parsed.data)) {
            return { status: 'available', models: [...models], complete: false };
          }
          models.add(parsed.data);
        }
      }
      if (body?.has_more !== true) {
        complete = true;
        break;
      }
      if (this.protocol !== 'anthropic') break;
      const lastId = ProviderModelIdSchema.safeParse(body.last_id);
      if (
        !lastId.success ||
        seenCursors.has(lastId.data) ||
        (this.credential && lastId.data.includes(this.credential))
      )
        break;
      cursor = lastId.data;
      seenCursors.add(cursor);
    }
    return models.size
      ? { status: 'available', models: [...models], complete }
      : { status: 'unsupported', models: [], complete: false };
  }

  protected async modelProbe(signal?: AbortSignal): Promise<'verified' | 'unsupported'> {
    const catalog = await this.listModels(signal);
    if (catalog.models.includes(this.config.model)) return 'verified';
    if (
      catalog.status === 'unsupported' ||
      !catalog.complete ||
      !ProviderModelIdSchema.safeParse(this.config.model).success
    )
      return 'unsupported';
    throw new ProviderRuntimeError(
      'AI_MODEL_UNSUPPORTED_010',
      'The configured model was not listed.',
      false,
    );
  }

  protected async collectStreaming(
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: boolean }> {
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      let text = '';
      let completed = false;
      let usage = false;
      for await (const event of this.generate(connectionRequest(this.config), controller.signal)) {
        if (event.type === 'delta') text += event.text;
        if (event.type === 'usage') usage = true;
        if (event.type === 'completed') completed = true;
      }
      if (!completed || !text.trim()) {
        throw new ProviderRuntimeError(
          'AI_STREAM_INTERRUPTED_009',
          'The Provider did not complete the streaming probe.',
          true,
        );
      }
      return { text, usage };
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }
}

class OpenAiCompatibleProvider extends BaseProvider {
  readonly protocol = 'openai_compatible' as const;

  protected headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      ...(this.credential ? { authorization: `Bearer ${this.credential}` } : {}),
    };
  }

  private async nonStreamingProbe(structured: boolean, signal?: AbortSignal): Promise<boolean> {
    const requestBody = connectionRequest(this.config, structured);
    const response = await request(
      this.fetchImplementation,
      endpoint(this.config.baseUrl, 'chat/completions'),
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(openAiRequestBody(this.config, requestBody, false)),
      },
      this.config.timeoutMs,
      signal,
    );
    if (structured && [400, 404, 405, 422, 501].includes(response.response.status)) {
      await discard(response);
      return false;
    }
    const body = object(await requireJson(response));
    const first = object(array(body?.choices)[0]);
    const content = string(object(first?.message)?.content);
    if (!content?.trim()) {
      throw new ProviderRuntimeError(
        'AI_OUTPUT_INVALID_008',
        'The Provider returned no text.',
        false,
      );
    }
    if (!structured) return true;
    try {
      const value = object(JSON.parse(content));
      return value?.ok === true && Object.keys(value).length === 1;
    } catch {
      return false;
    }
  }

  async testConnection(signal?: AbortSignal): Promise<ProviderAdapterProbeResult> {
    const modelList = await this.modelProbe(signal);
    await this.nonStreamingProbe(false, signal);
    const streamed = await this.collectStreaming(signal);
    const structuredOutput =
      supportsNativeSchemaProbe(this.config) && (await this.nonStreamingProbe(true, signal));
    return {
      modelList,
      actualModel: this.config.model,
      streaming: true,
      structuredOutput,
      tokenUsageAvailable: streamed.usage,
      warnings: [
        ...(modelList === 'unsupported'
          ? ['该端点未提供可用的模型列表，已通过实际生成验证模型。']
          : []),
        ...(!structuredOutput
          ? [
              supportsNativeSchemaProbe(this.config)
                ? '该模型未通过JSON Schema结构化输出探测。'
                : '该服务使用普通JSON输出，生成结果仍需本地结构校验。',
            ]
          : []),
        ...(!streamed.usage ? ['该流未返回Token统计，后续将使用本地估算。'] : []),
      ],
    };
  }

  async *generate(
    requestValue: GenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<ProviderEvent> {
    const generation = GenerationRequestSchema.parse(requestValue);
    assertGenerationContextFits(this.config, generation);
    const response = await request(
      this.fetchImplementation,
      endpoint(this.config.baseUrl, 'chat/completions'),
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(openAiRequestBody(this.config, generation, true)),
      },
      this.config.timeoutMs,
      signal,
    );
    yield ProviderEventSchema.parse({ type: 'connected' });
    let completed = false;
    let finishReason: string | undefined;
    for await (const data of sseData(response)) {
      if (data === '[DONE]') {
        completed = true;
        yield ProviderEventSchema.parse({
          type: 'completed',
          ...(finishReason ? { finishReason } : {}),
        });
        break;
      }
      let payload: JsonRecord | null;
      try {
        payload = object(JSON.parse(data));
      } catch {
        throw new ProviderRuntimeError(
          'AI_OUTPUT_INVALID_008',
          'The Provider stream contained invalid JSON.',
          false,
        );
      }
      const choice = object(array(payload?.choices)[0]);
      const text = string(object(choice?.delta)?.content);
      if (text) yield ProviderEventSchema.parse({ type: 'delta', text });
      const usage = object(payload?.usage);
      const inputTokens = integer(usage?.prompt_tokens);
      const outputTokens = integer(usage?.completion_tokens);
      if (inputTokens !== undefined || outputTokens !== undefined) {
        yield ProviderEventSchema.parse({
          type: 'usage',
          ...(inputTokens === undefined ? {} : { inputTokens }),
          ...(outputTokens === undefined ? {} : { outputTokens }),
        });
      }
      if (choice?.finish_reason) finishReason = String(choice.finish_reason);
    }
    if (!completed && finishReason) {
      completed = true;
      yield ProviderEventSchema.parse({ type: 'completed', finishReason });
    }
    if (!completed) {
      throw new ProviderRuntimeError(
        'AI_STREAM_INTERRUPTED_009',
        'The Provider stream ended early.',
        true,
      );
    }
  }
}

/** The account-plan transport is deliberately separate from API-key Chat Completions. */
class ChatGptPlanProvider extends BaseProvider {
  readonly protocol = 'openai_compatible' as const;

  protected headers(): Record<string, string> {
    if (
      !this.credential ||
      this.config.protocol !== 'openai_compatible' ||
      this.config.options.chatgptPlan !== 'enabled'
    ) {
      throw new ProviderRuntimeError(
        'AI_CREDENTIAL_MISSING_002',
        'ChatGPT plan authorization required.',
      );
    }
    return { 'content-type': 'application/json', authorization: `Bearer ${this.credential}` };
  }

  private async checkAdmission(lease: ProviderResponseLease): Promise<void> {
    if (lease.response.ok) return;
    const status = lease.response.status;
    let code: string | null = null;
    try {
      const value = object(JSON.parse(await lease.response.text()));
      code = string(object(value?.error)?.code);
    } catch {
      /* Admission errors may be non-JSON. */
    } finally {
      await discard(lease);
    }
    if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429) {
      throw new ProviderRuntimeError(
        'AI_RATE_LIMITED_005',
        'ChatGPT plan usage limit reached.',
        false,
      );
    }
    if (code === 'subscription_sharing_unsupported_capability') {
      throw new ProviderRuntimeError(
        'AI_MODEL_UNSUPPORTED_010',
        'ChatGPT plan does not support this request.',
        false,
      );
    }
    throw mapHttpError(status);
  }

  override async listModels(signal?: AbortSignal): Promise<ProviderModelList> {
    const lease = await request(
      this.fetchImplementation,
      endpoint(this.config.baseUrl, 'models'),
      { method: 'GET', headers: this.headers() },
      this.config.timeoutMs,
      signal,
    );
    await this.checkAdmission(lease);
    const body = object(await requireJson(lease));
    const models = new Set<string>();
    const labels: Record<string, string> = {};
    for (const raw of array(body?.models)) {
      const model = object(raw);
      const slug = ProviderModelIdSchema.safeParse(model?.slug);
      if (
        model?.visibility === 'list' &&
        slug.success &&
        !slug.data.includes(this.credential ?? '')
      ) {
        if (models.size === 1000 && !models.has(slug.data))
          return {
            status: 'available',
            models: [...models],
            displayNames: labels,
            complete: false,
          };
        models.add(slug.data);
        const label = string(model.display_name);
        if (label && label.length <= 256 && !label.includes(this.credential ?? ''))
          labels[slug.data] = label;
      }
    }
    return models.size
      ? { status: 'available', models: [...models], displayNames: labels, complete: true }
      : { status: 'unsupported', models: [], complete: false };
  }

  async testConnection(signal?: AbortSignal): Promise<ProviderAdapterProbeResult> {
    const modelList = await this.modelProbe(signal);
    const outcome = await this.collectStreaming(signal);
    // JSON is requested in the instruction and validated by the same local domain parser.
    return {
      modelList,
      actualModel: this.config.model,
      streaming: true,
      structuredOutput: false,
      tokenUsageAvailable: outcome.usage,
      warnings: ['结构化内容由本机校验。'],
    };
  }

  async *generate(
    requestValue: GenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<ProviderEvent> {
    const generation = GenerationRequestSchema.parse(requestValue);
    if (generation.model === 'chatgpt-model-pending') {
      throw new ProviderRuntimeError(
        'AI_MODEL_UNSUPPORTED_010',
        'Choose a model from the ChatGPT account catalog.',
      );
    }
    assertGenerationContextFits(this.config, generation);
    const instructions = generation.structuredOutput
      ? `${generation.systemPrompt}
仅输出符合此 JSON Schema 的 JSON，不添加代码围栏或其他文字：
${JSON.stringify(generation.structuredOutput.schema)}`
      : generation.systemPrompt;
    const lease = await request(
      this.fetchImplementation,
      endpoint(this.config.baseUrl, 'responses'),
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: generation.model,
          instructions,
          input: generation.messages,
          ...(generation.reasoningEffort &&
          modelParameterSupport({
            ...this.config,
            model: generation.model,
          }).reasoningEfforts.includes(generation.reasoningEffort)
            ? { reasoning: { effort: generation.reasoningEffort } }
            : {}),
          store: false,
          stream: true,
        }),
      },
      this.config.timeoutMs,
      signal,
    );
    await this.checkAdmission(lease);
    yield ProviderEventSchema.parse({ type: 'connected' });
    let outputEstimate = 8;
    let outputRemainder = '';
    for await (const data of sseData(lease)) {
      let value: JsonRecord | null;
      try {
        value = object(JSON.parse(data));
      } catch {
        throw new ProviderRuntimeError('AI_OUTPUT_INVALID_008', 'Invalid Responses stream event.');
      }
      if (value?.type === 'response.output_text.delta') {
        const text = string(value.delta);
        if (text) {
          yield ProviderEventSchema.parse({ type: 'delta', text });
          if (generation.localOutputTokenLimit !== undefined) {
            outputRemainder += text;
            while (outputRemainder.length >= 1024) {
              outputEstimate += estimateConstraintTokens(outputRemainder.slice(0, 1024)) - 8;
              outputRemainder = outputRemainder.slice(1024);
            }
            if (
              outputEstimate + estimateConstraintTokens(outputRemainder) - 8 >
              generation.localOutputTokenLimit
            ) {
              throw new ProviderRuntimeError(
                'AI_OUTPUT_BUDGET_REACHED_015',
                '已达到本机输出预算，本次输出未完成。',
                false,
              );
            }
          }
        }
      } else if (value?.type === 'response.completed') {
        const usage = object(object(value.response)?.usage);
        const inputTokens = integer(usage?.input_tokens);
        const outputTokens = integer(usage?.output_tokens);
        if (inputTokens !== undefined || outputTokens !== undefined) {
          yield ProviderEventSchema.parse({
            type: 'usage',
            ...(inputTokens === undefined ? {} : { inputTokens }),
            ...(outputTokens === undefined ? {} : { outputTokens }),
          });
        }
        yield ProviderEventSchema.parse({ type: 'completed' });
        return;
      } else if (
        value?.type === 'response.failed' ||
        value?.type === 'response.incomplete' ||
        value?.type === 'error'
      ) {
        const code = string(object(object(value.response)?.error)?.code) ?? string(value.code);
        if (code === 'subscription_sharing_usage_limit_exceeded') {
          throw new ProviderRuntimeError(
            'AI_RATE_LIMITED_005',
            'ChatGPT plan usage limit reached.',
            false,
          );
        }
        throw new ProviderRuntimeError(
          'AI_STREAM_INTERRUPTED_009',
          'ChatGPT plan response did not complete.',
          false,
        );
      }
    }
    throw new ProviderRuntimeError(
      'AI_STREAM_INTERRUPTED_009',
      'ChatGPT plan stream ended before completion.',
      false,
    );
  }
}

class AnthropicProvider extends BaseProvider {
  readonly protocol = 'anthropic' as const;

  protected headers(): Record<string, string> {
    const version =
      (this.config.protocol === 'anthropic'
        ? string(this.config.options.anthropicVersion)
        : null) ?? '2023-06-01';
    return {
      'content-type': 'application/json',
      'anthropic-version': version,
      ...(this.credential ? { 'x-api-key': this.credential } : {}),
    };
  }

  private requestBody(generation: GenerationRequest, stream: boolean, structured: boolean) {
    return {
      model: generation.model,
      system: generation.systemPrompt,
      messages: generation.messages,
      max_tokens: generation.maxOutputTokens,
      ...(!omitsSampling(this.config, generation.model) && generation.temperature !== undefined
        ? { temperature: generation.temperature }
        : {}),
      stream,
      ...anthropicOutputConfig(this.config, generation, structured),
    };
  }

  private async nonStreamingProbe(structured: boolean, signal?: AbortSignal): Promise<boolean> {
    const generation = connectionRequest(this.config, structured);
    const response = await request(
      this.fetchImplementation,
      endpoint(this.config.baseUrl, 'messages'),
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(this.requestBody(generation, false, structured)),
      },
      this.config.timeoutMs,
      signal,
    );
    if (structured && [400, 404, 405, 422, 501].includes(response.response.status)) {
      await discard(response);
      return false;
    }
    const body = object(await requireJson(response));
    const content = array(body?.content)
      .map((item) => string(object(item)?.text))
      .filter((value): value is string => Boolean(value))
      .join('');
    if (!content.trim()) {
      throw new ProviderRuntimeError(
        'AI_OUTPUT_INVALID_008',
        'The Provider returned no text.',
        false,
      );
    }
    if (!structured) return true;
    try {
      const value = object(JSON.parse(content));
      return value?.ok === true && Object.keys(value).length === 1;
    } catch {
      return false;
    }
  }

  async testConnection(signal?: AbortSignal): Promise<ProviderAdapterProbeResult> {
    const modelList = await this.modelProbe(signal);
    await this.nonStreamingProbe(false, signal);
    const streamed = await this.collectStreaming(signal);
    const structuredOutput = await this.nonStreamingProbe(true, signal);
    return {
      modelList,
      actualModel: this.config.model,
      streaming: true,
      structuredOutput,
      tokenUsageAvailable: streamed.usage,
      warnings: [
        ...(modelList === 'unsupported'
          ? ['该端点未提供可用的模型列表，已通过实际生成验证模型。']
          : []),
        ...(!structuredOutput ? ['该模型未通过结构化输出探测。'] : []),
        ...(!streamed.usage ? ['该流未返回Token统计，后续将使用本地估算。'] : []),
      ],
    };
  }

  async *generate(
    requestValue: GenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<ProviderEvent> {
    const generation = GenerationRequestSchema.parse(requestValue);
    assertGenerationContextFits(this.config, generation);
    const response = await request(
      this.fetchImplementation,
      endpoint(this.config.baseUrl, 'messages'),
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(
          this.requestBody(generation, true, Boolean(generation.structuredOutput)),
        ),
      },
      this.config.timeoutMs,
      signal,
    );
    yield ProviderEventSchema.parse({ type: 'connected' });
    let completed = false;
    for await (const data of sseData(response)) {
      let payload: JsonRecord | null;
      try {
        payload = object(JSON.parse(data));
      } catch {
        throw new ProviderRuntimeError(
          'AI_OUTPUT_INVALID_008',
          'The Provider stream contained invalid JSON.',
          false,
        );
      }
      const type = string(payload?.type);
      if (type === 'content_block_delta') {
        const text = string(object(payload?.delta)?.text);
        if (text) yield ProviderEventSchema.parse({ type: 'delta', text });
      }
      if (type === 'message_start' || type === 'message_delta') {
        const usage = object(
          type === 'message_start' ? object(payload?.message)?.usage : payload?.usage,
        );
        const inputTokens = integer(usage?.input_tokens);
        const outputTokens = integer(usage?.output_tokens);
        if (inputTokens !== undefined || outputTokens !== undefined) {
          yield ProviderEventSchema.parse({
            type: 'usage',
            ...(inputTokens === undefined ? {} : { inputTokens }),
            ...(outputTokens === undefined ? {} : { outputTokens }),
          });
        }
      }
      if (type === 'message_stop') {
        completed = true;
        yield ProviderEventSchema.parse({ type: 'completed' });
      }
      if (type === 'error') throw mapHttpError(500);
    }
    if (!completed) {
      throw new ProviderRuntimeError(
        'AI_STREAM_INTERRUPTED_009',
        'The Provider stream ended early.',
        true,
      );
    }
  }
}

export function createProviderAdapter(
  config: ProviderConfig,
  credential: string | null,
  dependencies: ProviderAdapterDependencies = {},
): AIProvider {
  if (config.protocol === 'openai_compatible' && config.options.chatgptPlan) {
    if (config.baseUrl !== 'https://api.openai.com/v1') {
      throw new ProviderRuntimeError(
        'AI_ENDPOINT_UNSAFE_013',
        'ChatGPT plan requires the official Responses API.',
      );
    }
    return new ChatGptPlanProvider(config, credential, dependencies);
  }
  if (config.protocol === 'openai_compatible') {
    return new OpenAiCompatibleProvider(config, credential, dependencies);
  }
  if (config.protocol === 'anthropic') {
    return new AnthropicProvider(config, credential, dependencies);
  }
  throw new ProviderRuntimeError(
    'AI_MODEL_UNSUPPORTED_010',
    'No approved custom Provider adapter is registered.',
    false,
  );
}
