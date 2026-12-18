/**
 * AiBridgeService (M6-a) — routes AI traffic to the Python service with an
 * explicit, observable fallback matrix (docs/migration/11 §5):
 *
 *   timeout / network / 503 not_configured -> local DeepSeek fallback,
 *       result labelled source="local-fallback", degraded=true;
 *   401 invalid_service_token -> THROW (config error must be visible, no
 *       silent downgrade with a wrong token);
 *   422 validation error -> THROW (caller bug, no fallback);
 *   502 model_error -> return null so the caller uses the same template
 *       path as a missing AI_API_KEY.
 *
 * AI_BACKEND=local (default) keeps today's behavior exactly: delegate to
 * DeepSeekClient. Consumers are migrated in M6-b under a separate Owner
 * decision; this module alone is a no-op for the running system.
 */

import { DeepSeekClient, ChatCompletionError } from '../study/deepseek-client';
import { AiBridgeClient, AiBridgeError } from './ai-bridge-client';
import type { BridgeChatData, BridgeChatInput, BridgeRagSearchInput } from './ai-bridge-client';

export type AiBridgeBackend = 'local' | 'python';
export type AiBridgeSource = 'python' | 'local' | 'local-fallback';

export interface AiBridgeUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface AiBridgeChatResult {
  content: string;
  model: string;
  /** OBSERVED when the provider reports usage; null otherwise (never faked to 0). */
  usage: AiBridgeUsage | null;
  source: AiBridgeSource;
  degraded: boolean;
  requestId?: string;
  /** Present when the provider requested tool calls (Agent tool-calling). */
  toolCalls?: Array<{ id?: string; name: string; arguments: string }>;
}

export interface AiBridgeFallbackEvent {
  endpoint: string;
  reason: string;
  degraded: boolean;
  at: number;
}

export interface AiBridgeServiceOptions {
  backend: AiBridgeBackend;
  /** Required when backend === 'python'. */
  bridge?: AiBridgeClient;
  /** Local DeepSeek transport; optional so python mode can run without a fallback key. */
  localClient?: DeepSeekClient | null;
  /** Observability hook for fallback events (metrics/log wiring stays with the consumer). */
  onFallback?: (event: AiBridgeFallbackEvent) => void;
}

export class AiBridgeService {
  readonly backend: AiBridgeBackend;
  private readonly bridge?: AiBridgeClient;
  private readonly localClient?: DeepSeekClient | null;
  private readonly onFallback?: (event: AiBridgeFallbackEvent) => void;

  constructor(options: AiBridgeServiceOptions) {
    this.backend = options.backend;
    if (options.backend === 'python' && !options.bridge) {
      throw new Error('AiBridgeService backend=python requires an AiBridgeClient');
    }
    this.bridge = options.bridge;
    this.localClient = options.localClient ?? null;
    this.onFallback = options.onFallback;
  }

  /**
   * Chat completion across the bridge. Returns null ONLY for the 502
   * model_error path (caller renders the template answer, same as an absent
   * AI_API_KEY). Auth/validation errors throw; transport errors fall back.
   */
  async chatCompletions(input: BridgeChatInput): Promise<AiBridgeChatResult | null> {
    if (this.backend === 'local') {
      return this.completeLocally(input, 'local');
    }

    try {
      const { data, requestId } = await this.bridge!.chatCompletions(input);
      return {
        content: data.content,
        model: data.model,
        usage: data.usage ?? null,
        source: 'python',
        degraded: false,
        requestId,
        ...(data.toolCalls ? { toolCalls: data.toolCalls } : {}),
      };
    } catch (error) {
      const fallback = this.classifyFallback(error);
      if (fallback.action === 'throw') throw error;
      if (fallback.action === 'template') return null;
      // action === 'fallback-local'
      if (!this.localClient) throw error;
      this.reportFallback('chat/completions', fallback.reason);
      return this.completeLocally(input, 'local-fallback', true, error instanceof AiBridgeError ? error.requestId : undefined);
    }
  }

  /** RAG search is python-mode only: the local path is the existing RagModule (M6-b wiring). */
  async ragSearch(input: BridgeRagSearchInput): Promise<Record<string, unknown>> {
    if (this.backend !== 'python' || !this.bridge) {
      throw new Error('AiBridgeService.ragSearch requires AI_BACKEND=python (local RAG lives in RagModule)');
    }
    const { data } = await this.bridge.ragSearch(input);
    return data;
  }

  private async completeLocally(
    input: BridgeChatInput,
    source: AiBridgeSource,
    degraded = false,
    requestId?: string,
  ): Promise<AiBridgeChatResult> {
    if (!this.localClient) {
      throw new Error('AiBridgeService has no local client configured (AI_API_KEY missing)');
    }
    const completion = await this.localClient.chatCompletions({
      messages: input.messages,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.jsonMode ? { jsonMode: true } : {}),
      ...(input.tools ? { tools: input.tools } : {}),
    });
    return {
      content: completion.content,
      model: completion.model,
      usage: completion.usage
        ? {
            promptTokens: completion.usage.prompt_tokens ?? null,
            completionTokens: completion.usage.completion_tokens ?? null,
            totalTokens: completion.usage.total_tokens ?? null,
          }
        : null,
      source,
      degraded,
      ...(requestId ? { requestId } : {}),
      ...(completion.toolCalls ? { toolCalls: completion.toolCalls } : {}),
    };
  }

  private classifyFallback(error: unknown): { action: 'throw' | 'template' | 'fallback-local'; reason: string } {
    if (error instanceof AiBridgeError) {
      if (error.status === 401) return { action: 'throw', reason: 'invalid_service_token' };
      if (error.status === 422) return { action: 'throw', reason: 'validation_error' };
      if (error.status === 502) return { action: 'template', reason: 'model_error' };
      if (error.kind === 'timeout') return { action: 'fallback-local', reason: 'timeout' };
      if (error.kind === 'network') return { action: 'fallback-local', reason: 'network' };
      if (error.status === 503) return { action: 'fallback-local', reason: 'not_configured' };
    }
    if (error instanceof ChatCompletionError) {
      // Local fallback itself failed: surface the local failure, never mask it.
      return { action: 'throw', reason: `local_fallback_failed:${error.kind}` };
    }
    return { action: 'throw', reason: 'unknown_error' };
  }

  private reportFallback(endpoint: string, reason: string): void {
    this.onFallback?.({ endpoint, reason, degraded: true, at: Date.now() });
  }
}

/**
 * Env factory (mirrors createAgentLlmFromEnv): returns null when no local
 * transport is configured, so consumers fall to the template path explicitly.
 * Throws in python mode when required env is missing — a misconfigured bridge
 * must fail loudly at startup, not degrade silently.
 */
export function createAiBridgeFromEnv(env: NodeJS.ProcessEnv = process.env): AiBridgeService | null {
  const backend = (env.AI_BACKEND ?? 'local').trim().toLowerCase();
  if (backend !== 'local' && backend !== 'python') {
    throw new Error(`AI_BACKEND must be "local" or "python", got "${backend}"`);
  }

  const apiKey = (env.AI_API_KEY ?? '').trim() || undefined;
  const localClient = apiKey ? new DeepSeekClient({ apiKey }) : null;

  if (backend === 'local') {
    if (!localClient) return null;
    return new AiBridgeService({ backend: 'local', localClient });
  }

  const baseUrl = (env.PYTHON_AI_BASE_URL ?? '').trim();
  const serviceToken = (env.SERVICE_TOKEN ?? '').trim();
  if (!baseUrl) throw new Error('AI_BACKEND=python requires PYTHON_AI_BASE_URL');
  if (!serviceToken) throw new Error('AI_BACKEND=python requires SERVICE_TOKEN');
  return new AiBridgeService({
    backend: 'python',
    bridge: new AiBridgeClient({ baseUrl, serviceToken }),
    localClient,
  });
}
