import { z } from 'zod';

import {
  ProviderConfigIdSchema,
  ProviderConfigInputSchema,
  ProviderConfigSchema,
} from './app-data.js';
import { ProviderProtocolSchema } from './ai-output-protocol.js';
import { ErrorCodeSchema } from './error-codes.js';
import { TASK_PROTOCOL_VERSION } from './task-protocol.js';

export const PROVIDER_IPC_CHANNELS = {
  providerList: 'worldforge:provider:list',
  providerSave: 'worldforge:provider:save',
  providerRemove: 'worldforge:provider:remove',
  providerTestConnection: 'worldforge:provider:test-connection',
  providerListModels: 'worldforge:provider:list-models',
  providerCancelSignIn: 'worldforge:provider:cancel-sign-in',
} as const;

export const PROVIDER_COMMANDS = {
  providerList: 'ai.provider.list',
  providerSave: 'ai.provider.save',
  providerRemove: 'ai.provider.remove',
  providerTestConnection: 'ai.provider.testConnection',
  providerListModels: 'ai.provider.listModels',
  providerCancelSignIn: 'ai.provider.cancelSignIn',
} as const;

export const PROVIDER_CORE_OPERATIONS = {
  list: 'provider.config.list',
  get: 'provider.config.get',
  upsert: 'provider.config.upsert',
  remove: 'provider.config.remove',
  testConnection: 'provider.connection.test',
  listModels: 'provider.models.list',
} as const;

export const ProviderEndpointScopeSchema = z.enum(['loopback', 'lan', 'external']);
export const ProviderEndpointInfoSchema = z.strictObject({
  scope: ProviderEndpointScopeSchema,
  origin: z.string().min(1).max(2_048),
  secureTransport: z.boolean(),
  warnings: z.array(z.string().min(1).max(512)).max(16),
});

const [
  OpenAiCompatibleProviderConfigInputSchema,
  AnthropicProviderConfigInputSchema,
  CustomProviderConfigInputSchema,
] = ProviderConfigInputSchema.options;

const OpenAiCompatibleProviderEditableConfigSchema = OpenAiCompatibleProviderConfigInputSchema.omit(
  { credentialRef: true },
);
const AnthropicProviderEditableConfigSchema = AnthropicProviderConfigInputSchema.omit({
  credentialRef: true,
});
const CustomProviderEditableConfigSchema = CustomProviderConfigInputSchema.omit({
  credentialRef: true,
});

export const ProviderEditableConfigSchema = z.discriminatedUnion('protocol', [
  OpenAiCompatibleProviderEditableConfigSchema,
  AnthropicProviderEditableConfigSchema,
  CustomProviderEditableConfigSchema,
]);

export const ProviderCredentialChangeSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preserve') }),
  z.strictObject({ action: z.literal('remove') }),
  z.strictObject({ action: z.literal('chatgpt_sign_in'), attemptId: z.uuid().optional() }),
  z.strictObject({ action: z.literal('chatgpt_sign_out') }),
  z.strictObject({
    action: z.literal('replace'),
    credential: z.string().min(1).max(32_768),
  }),
]);

export const ProviderSaveInputSchema = z
  .strictObject({
    config: ProviderEditableConfigSchema,
    credential: ProviderCredentialChangeSchema,
  })
  .superRefine((input, context) => {
    const plan =
      input.config.protocol === 'openai_compatible' && Boolean(input.config.options.chatgptPlan);
    const action = input.credential.action;
    if (
      (plan &&
        (input.config.baseUrl !== 'https://api.openai.com/v1' ||
          action === 'replace' ||
          action === 'remove')) ||
      (!plan && (action === 'chatgpt_sign_in' || action === 'chatgpt_sign_out'))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['credential'],
        message: 'ChatGPT plan authentication must use its official account flow.',
      });
    }
    if (input.config.protocol === 'custom') {
      context.addIssue({
        code: 'custom',
        path: ['config', 'protocol'],
        message: 'Legacy custom providers are read-only and cannot be created or updated.',
      });
    }
  });

const providerSummaryFields = {
  credentialConfigured: z.boolean(),
  endpoint: ProviderEndpointInfoSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
} as const;
export const ProviderSummarySchema = z.discriminatedUnion('protocol', [
  OpenAiCompatibleProviderEditableConfigSchema.extend(providerSummaryFields),
  AnthropicProviderEditableConfigSchema.extend(providerSummaryFields),
  CustomProviderEditableConfigSchema.extend(providerSummaryFields),
]);

export const ProviderConnectionTestResultSchema = z.strictObject({
  providerId: ProviderConfigIdSchema,
  protocol: ProviderProtocolSchema,
  endpoint: ProviderEndpointInfoSchema,
  reachable: z.literal(true),
  authentication: z.enum(['not-required', 'verified']),
  modelList: z.enum(['verified', 'unsupported']),
  actualModel: z.string().min(1).max(512),
  streaming: z.boolean(),
  structuredOutput: z.boolean(),
  tokenUsageAvailable: z.boolean(),
  latencyMs: z.number().int().nonnegative().max(3_600_000),
  checkedAt: z.iso.datetime(),
  warnings: z.array(z.string().min(1).max(512)).max(32),
});

export const ProviderModelIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/:+@-]*$/u);
export const ProviderModelCatalogInputSchema = z.strictObject({
  providerId: ProviderConfigIdSchema,
  force: z.boolean(),
});
export const ProviderModelCatalogResultSchema = z
  .strictObject({
    providerId: ProviderConfigIdSchema,
    configUpdatedAt: z.iso.datetime(),
    status: z.enum(['available', 'unsupported']),
    models: z.array(ProviderModelIdSchema).max(1000),
    displayNames: z.record(ProviderModelIdSchema, z.string().min(1).max(256)).optional(),
    complete: z.boolean(),
    checkedAt: z.iso.datetime(),
  })
  .refine(
    (catalog) =>
      new Set(catalog.models).size === catalog.models.length &&
      Object.keys(catalog.displayNames ?? {}).every((id) => catalog.models.includes(id)) &&
      (catalog.status === 'available'
        ? catalog.models.length > 0
        : catalog.models.length === 0 && !catalog.complete),
    { message: 'The model catalog metadata is inconsistent.' },
  );

const commandEnvelope = {
  protocolVersion: z.literal(TASK_PROTOCOL_VERSION),
  requestId: z.uuid(),
  sentAt: z.iso.datetime(),
};

export const ProviderListCommandSchema = z.strictObject({
  ...commandEnvelope,
  command: z.literal(PROVIDER_COMMANDS.providerList),
  payload: z.strictObject({}),
});
export const ProviderSaveCommandSchema = z.strictObject({
  ...commandEnvelope,
  command: z.literal(PROVIDER_COMMANDS.providerSave),
  payload: ProviderSaveInputSchema,
});
export const ProviderRemoveCommandSchema = z.strictObject({
  ...commandEnvelope,
  command: z.literal(PROVIDER_COMMANDS.providerRemove),
  payload: z.strictObject({ providerId: ProviderConfigIdSchema }),
});
export const ProviderTestConnectionCommandSchema = z.strictObject({
  ...commandEnvelope,
  command: z.literal(PROVIDER_COMMANDS.providerTestConnection),
  payload: z.strictObject({ providerId: ProviderConfigIdSchema }),
});

export const ProviderCancelSignInCommandSchema = z.strictObject({
  ...commandEnvelope,
  command: z.literal(PROVIDER_COMMANDS.providerCancelSignIn),
  payload: z.strictObject({ providerId: ProviderConfigIdSchema, attemptId: z.uuid() }),
});
export const ProviderListModelsCommandSchema = z.strictObject({
  ...commandEnvelope,
  command: z.literal(PROVIDER_COMMANDS.providerListModels),
  payload: ProviderModelCatalogInputSchema,
});

const publicFailure = z.strictObject({
  ok: z.literal(false),
  requestId: z.uuid(),
  error: z.strictObject({
    code: ErrorCodeSchema,
    message: z.string().min(1).max(512),
    retryable: z.boolean(),
    userAction: z.string().min(1).max(512).optional(),
    diagnosticId: z.string().min(1).max(128).optional(),
  }),
});

function resultSchema<Data extends z.ZodType>(data: Data) {
  return z.union([
    z.strictObject({ ok: z.literal(true), requestId: z.uuid(), data }),
    publicFailure,
  ]);
}

export const ProviderListResultSchema = resultSchema(
  z.strictObject({ providers: z.array(ProviderSummarySchema) }),
);
export const ProviderCancelSignInResultSchema = resultSchema(
  z.strictObject({ cancelled: z.boolean() }),
);
export const ProviderSummaryResultSchema = resultSchema(ProviderSummarySchema);
export const ProviderRemoveResultSchema = resultSchema(z.strictObject({ removed: z.boolean() }));
export const ProviderConnectionTestResultEnvelopeSchema = resultSchema(
  ProviderConnectionTestResultSchema,
);

export const ProviderModelCatalogEnvelopeSchema = resultSchema(ProviderModelCatalogResultSchema);

export const CoreProviderOperationSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal(PROVIDER_CORE_OPERATIONS.list) }),
  z.strictObject({
    operation: z.literal(PROVIDER_CORE_OPERATIONS.get),
    providerId: ProviderConfigIdSchema,
  }),
  z.strictObject({
    operation: z.literal(PROVIDER_CORE_OPERATIONS.upsert),
    config: ProviderConfigInputSchema,
  }),
  z.strictObject({
    operation: z.literal(PROVIDER_CORE_OPERATIONS.remove),
    providerId: ProviderConfigIdSchema,
  }),
  z.strictObject({
    operation: z.literal(PROVIDER_CORE_OPERATIONS.listModels),
    config: ProviderConfigSchema,
    credential: z.string().min(1).max(32_768).nullable(),
  }),
  z.strictObject({
    operation: z.literal(PROVIDER_CORE_OPERATIONS.testConnection),
    config: ProviderConfigSchema,
    credential: z.string().min(1).max(32_768).nullable(),
  }),
]);

const coreSuccess = <Operation extends string, Data extends z.ZodType>(
  operation: Operation,
  data: Data,
) =>
  z.strictObject({
    ok: z.literal(true),
    operation: z.literal(operation),
    data,
  });

export const CoreProviderResultSchema = z.union([
  coreSuccess(
    PROVIDER_CORE_OPERATIONS.list,
    z.strictObject({ providers: z.array(ProviderSummarySchema) }),
  ),
  coreSuccess(
    PROVIDER_CORE_OPERATIONS.get,
    z.strictObject({ provider: ProviderConfigSchema.nullable() }),
  ),
  coreSuccess(PROVIDER_CORE_OPERATIONS.upsert, ProviderSummarySchema),
  coreSuccess(PROVIDER_CORE_OPERATIONS.remove, z.strictObject({ removed: z.boolean() })),
  coreSuccess(PROVIDER_CORE_OPERATIONS.testConnection, ProviderConnectionTestResultSchema),
  coreSuccess(PROVIDER_CORE_OPERATIONS.listModels, ProviderModelCatalogResultSchema),
  z.strictObject({
    ok: z.literal(false),
    operation: z.enum(PROVIDER_CORE_OPERATIONS),
    errorCode: ErrorCodeSchema,
  }),
]);

export type ProviderEndpointScope = z.infer<typeof ProviderEndpointScopeSchema>;
export type ProviderEndpointInfo = z.infer<typeof ProviderEndpointInfoSchema>;
export type ProviderEditableConfig = z.infer<typeof ProviderEditableConfigSchema>;
export type ProviderCredentialChange = z.infer<typeof ProviderCredentialChangeSchema>;
export type ProviderSaveInput = z.infer<typeof ProviderSaveInputSchema>;
export type ProviderSummary = z.infer<typeof ProviderSummarySchema>;
export type ProviderConnectionTestResult = z.infer<typeof ProviderConnectionTestResultSchema>;
export type ProviderModelCatalogInput = z.infer<typeof ProviderModelCatalogInputSchema>;
export type ProviderModelCatalogResult = z.infer<typeof ProviderModelCatalogResultSchema>;
export type CoreProviderOperation = z.infer<typeof CoreProviderOperationSchema>;
export type CoreProviderResult = z.infer<typeof CoreProviderResultSchema>;
