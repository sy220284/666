import type { GenerationRequest, ProviderConfig } from '@worldforge/contracts';
import { estimateConstraintTokens } from '@worldforge/domain';

import { ProviderRuntimeError } from './provider-errors.js';

// Only the search hint is shortened. The prompt keeps the full instruction.
export function retrievalHint(value: string): string {
  const normalized = value.trim().replace(/\s+/gu, ' ');
  return normalized
    .slice(0, 500)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd();
}

export function outputLimit(tokens: number): number {
  return Math.min(1_000_000, Math.max(512, Math.ceil(tokens)));
}

const inputTokenSafetyFactor = 1.15;
const providerFramingTokens = 128;

function configuredContextWindow(provider: ProviderConfig): number | undefined {
  return provider.protocol === 'custom' ? undefined : provider.options.contextWindowTokens;
}

// Reserve output and the mandatory task payload first. Only the existing constraint
// builder's optional sources may be trimmed. Unknown model capacity retains its
// previous budget rather than pretending to know a remote tokenizer.
export function generationConstraintBudget(
  provider: ProviderConfig,
  requestedOutputTokens: number,
  taskPayload: unknown,
  parameters?: { readonly maxOutputTokens?: number | undefined },
): { readonly maxInputTokens?: number; readonly safetyMarginTokens?: number } {
  return constraintBudgetForCapacity(
    configuredContextWindow(provider),
    parameters?.maxOutputTokens ?? requestedOutputTokens,
    taskPayload,
  );
}

export function constraintBudgetForCapacity(
  capacity: number | undefined,
  requestedOutputTokens: number,
  taskPayload: unknown,
) {
  if (capacity === undefined) return {};
  const usableInput = Math.floor(
    (capacity - outputLimit(requestedOutputTokens) - providerFramingTokens) /
      inputTokenSafetyFactor,
  );
  const reservedTask = estimateConstraintTokens(JSON.stringify(taskPayload) ?? '') + 2_048;
  const remaining = Math.min(262_144, usableInput - reservedTask);
  if (remaining < 512) {
    throw new ProviderRuntimeError(
      'AI_CONTEXT_OVERFLOW_007',
      'The configured model cannot fit the required task content and requested output.',
    );
  }
  return {
    maxInputTokens: remaining,
    safetyMarginTokens: Math.min(2_048, Math.floor(remaining / 4)),
  };
}

// The serialized prompt includes instructions, all messages and structured-output
// schema. Check the real outbound request before any project text leaves the device.
export function assertGenerationContextFits(
  provider: ProviderConfig,
  request: GenerationRequest,
): void {
  const capacity = configuredContextWindow(provider);
  if (capacity === undefined) return;
  const inputTokens =
    estimateConstraintTokens(request.systemPrompt) +
    request.messages.reduce(
      (sum, message) => sum + estimateConstraintTokens(message.content) + 8,
      0,
    ) +
    (request.structuredOutput
      ? estimateConstraintTokens(JSON.stringify(request.structuredOutput))
      : 0);
  // Provider tokenizers vary; leave headroom rather than silently truncating the author's text.
  const estimatedTotal =
    Math.ceil(inputTokens * inputTokenSafetyFactor) +
    request.maxOutputTokens +
    providerFramingTokens;
  if (estimatedTotal > capacity) {
    throw new ProviderRuntimeError(
      'AI_CONTEXT_OVERFLOW_007',
      'The assembled request exceeds the configured model context capacity.',
    );
  }
}
