/**
 * AiBridgeClient (M6-a) — HTTP client for the Python AI service.
 *
 * Mirrors the DeepSeekClient conventions (globalThis.fetch, AbortController
 * timeout, typed error kinds) so the NestJS side gains a second AI transport
 * without introducing axios. Auth uses the shared SERVICE_TOKEN; every request
 * carries X-Request-ID (caller-supplied to preserve the trace, or generated).
 *
 * Retry policy (docs/migration/06 §4): only idempotent endpoints (rag/search)
 * retry, ≤2 attempts with exponential backoff + jitter. chat/coach never
 * retry automatically (duplicate billing / duplicate generation).
 *
 * Envelope: every /api/v1/* response is { code, message, data, requestId }.
 * Non-envelope transports surface as AiBridgeError('invalid-response').
 */

export type AiBridgeErrorKind = 'timeout' | 'network' | 'http' | 'invalid-response';

export class AiBridgeError extends Error {
  readonly kind: AiBridgeErrorKind;
  readonly status?: number;
  /** Envelope code from the Python side (e.g. 503 not_configured). */
  readonly code?: number;
  readonly requestId?: string;
  readonly retryAfterMs?: number;

  constructor(kind: AiBridgeErrorKind, message: string, options: { status?: number; code?: number; requestId?: string; retryAfterMs?: number } = {}) {
    super(message);
    this.name = 'AiBridgeError';
    this.kind = kind;
    this.status = options.status;
    this.code = options.code;
    this.requestId = options.requestId;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export interface AiBridgeClientOptions {
  baseUrl: string;
  serviceToken: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  retry?: { maxRetries?: number; baseDelayMs?: number };
}

export interface BridgeChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Present on assistant messages that request tool calls. */
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  /** Present on tool-result messages; references the assistant tool_call id. */
  tool_call_id?: string;
}

export interface BridgeChatInput {
  messages: BridgeChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Ask the provider for a JSON object response (OpenAI response_format). */
  jsonMode?: boolean;
  /** OpenAI-compatible tool definitions; absent for plain chat. */
  tools?: Array<Record<string, unknown>>;
  idempotencyKey?: string;
  requestId?: string;
  budgetMs?: number;
}

export interface BridgeChatData {
  content: string;
  provider: string;
  model: string;
  finishReason: string;
  usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null } | null;
  costUsd: number | null;
  latencyMs: number;
  /** Present when the provider requested tool calls (Agent tool-calling). */
  toolCalls?: Array<{ id?: string; name: string; arguments: string }>;
}

export interface BridgeRagSearchInput {
  query: string;
  topK?: number;
  idempotencyKey?: string;
  requestId?: string;
  budgetMs?: number;
}

interface Envelope<T> {
  code: number;
  message: string;
  data: T | null;
  requestId: string;
  details?: { retryAfterMs?: number };
  retryAfterMs?: number;
}

const DEFAULT_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS ?? 25000);
const MAX_RETRIES = 2;
const BASE_DELAY_MS = 200;

export class AiBridgeClient {
  private readonly baseUrl: string;
  private readonly serviceToken: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;

  constructor(options: AiBridgeClientOptions) {
    if (!options.serviceToken) {
      throw new Error('AiBridgeClient requires a service token');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.serviceToken = options.serviceToken;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.maxRetries = options.retry?.maxRetries ?? MAX_RETRIES;
    this.baseDelayMs = options.retry?.baseDelayMs ?? BASE_DELAY_MS;
  }

  /** Model proxy (POST /api/v1/ai/chat/completions). Never retried automatically. */
  async chatCompletions(input: BridgeChatInput): Promise<{ data: BridgeChatData; requestId: string }> {
    return this.post('/api/v1/ai/chat/completions', {
      messages: input.messages,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.jsonMode ? { jsonMode: true } : {}),
      ...(input.tools ? { tools: input.tools } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    }, input.requestId, input.budgetMs);
  }

  /** Hybrid retrieval (POST /api/v1/rag/search). Idempotent: may retry ≤2 times. */
  async ragSearch(input: BridgeRagSearchInput): Promise<{ data: Record<string, unknown>; requestId: string }> {
    return this.postWithRetry('/api/v1/rag/search', {
      query: input.query,
      ...(input.topK !== undefined ? { topK: input.topK } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    }, input.requestId, input.budgetMs);
  }

  private async postWithRetry<T>(path: string, body: unknown, requestId?: string, budgetMs?: number): Promise<{ data: T; requestId: string }> {
    const deadline = Date.now() + (budgetMs ?? this.timeoutMs);
    let lastError: AiBridgeError | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new AiBridgeError('timeout', 'Python AI service request budget exhausted', { requestId });
      }
      if (attempt > 0) {
        const backoff = this.baseDelayMs * 2 ** (attempt - 1);
        const retryAfter = lastError?.retryAfterMs;
        const delay = retryAfter !== undefined ? Math.min(retryAfter, remaining) : Math.random() * Math.min(backoff, remaining);
        if (delay >= remaining) {
          throw new AiBridgeError('timeout', 'Python AI service retry delay exceeds request budget', { requestId });
        }
        await sleep(delay);
      }
      try {
        return await this.post<T>(path, body, requestId, Math.max(1, deadline - Date.now()));
      } catch (error) {
        const bridgeError = error instanceof AiBridgeError ? error : undefined;
        const transient =
          bridgeError !== undefined &&
          (bridgeError.kind === 'timeout' ||
            bridgeError.kind === 'network' ||
            (bridgeError.kind === 'http' && bridgeError.status !== undefined && (bridgeError.status >= 500 || bridgeError.status === 429)));
        if (!transient) throw error;
        lastError = bridgeError;
      }
    }
    throw lastError;
  }

  private async post<T>(path: string, body: unknown, requestId?: string, budgetMs?: number): Promise<{ data: T; requestId: string }> {
    const requestIds = requestId ?? crypto.randomUUID();
    const timeoutMs = Math.min(this.timeoutMs, budgetMs ?? this.timeoutMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.serviceToken}`,
          'x-request-id': requestIds,
          'x-timeout-ms': String(Math.max(1, Math.floor(timeoutMs))),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new AiBridgeError('timeout', `Python AI service timed out after ${timeoutMs}ms`, { requestId: requestIds });
      }
      throw new AiBridgeError('network', error instanceof Error ? error.message : String(error), { requestId: requestIds });
    } finally {
      clearTimeout(timer);
    }

    let envelope: Envelope<T> | null = null;
    try {
      envelope = (await response.json()) as Envelope<T>;
    } catch {
      envelope = null;
    }
    if (!response.ok || !envelope || typeof envelope.code !== 'number') {
      const detail = envelope?.message ?? `Python AI service responded with HTTP ${response.status}`;
      throw new AiBridgeError('http', detail, {
        status: response.status,
        code: envelope?.code,
        requestId: envelope?.requestId ?? requestIds,
        retryAfterMs: envelope?.details?.retryAfterMs ?? envelope?.retryAfterMs,
      });
    }
    if (envelope.code !== 0) {
      throw new AiBridgeError('http', envelope.message || 'Python AI service returned a business error', {
        status: response.status,
        code: envelope.code,
        requestId: envelope.requestId,
        retryAfterMs: envelope.details?.retryAfterMs ?? envelope.retryAfterMs,
      });
    }
    if (envelope.data === null || envelope.data === undefined) {
      throw new AiBridgeError('invalid-response', 'Python AI service returned an empty payload', { requestId: envelope.requestId });
    }
    return { data: envelope.data, requestId: envelope.requestId };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
