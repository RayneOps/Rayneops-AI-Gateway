import type { ModelView } from "../../services/models.js";

/**
 * Provider adapter interface.
 *
 * All providers must implement this interface.
 * The Gateway routes requests through this interface without knowing provider specifics.
 */

export interface ProviderCapabilities {
  jsonObject?: boolean;
  chatCompletion: boolean;
  streaming: boolean;
  systemPrompt: boolean;
  conversationHistory: boolean;
  vision: boolean;
  audio: boolean;
  functionCalling: boolean;
}

export interface ProviderConfig {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  stream?: boolean;
  stop?: string | string[];
  systemPrompt?: string;
  json?: boolean;
  signal?: AbortSignal;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ChatMessageContent[];
  name?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
}

export interface ChatMessageContent {
  type: "text" | "image_url";
  text?: string;
  imageUrl?: { url: string; detail?: "low" | "high" | "auto" };
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatCompletionResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage?: TokenUsage;
  providerRequestId?: string;
}

export interface ChatCompletionChoice {
  index: number;
  message: ChatMessage;
  finishReason: "stop" | "length" | "tool_calls" | "content_filter" | "error";
}

export interface TokenUsage {
  cost?: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatCompletionStreamChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: StreamChoice[];
  usage?: TokenUsage;
}

export interface StreamChoice {
  index: number;
  delta: Partial<ChatMessage>;
  finishReason: "stop" | "length" | "tool_calls" | "content_filter" | "error" | null;
}

export interface ProviderError {
  code: string;
  message: string;
  category:
    "auth" | "rate_limit" | "invalid_request" | "server_error" | "timeout" | "unavailable" | "unknown";
  retryable: boolean;
  providerRequestId?: string;
  statusCode?: number;
}

export interface HealthCheckResult {
  available: boolean;
  latencyMs?: number;
  error?: ProviderError;
  checkedAt: Date;
}

export interface ProviderAdapter {
  readonly providerId: string;
  readonly providerName: string;
  readonly capabilities: ProviderCapabilities;
  readonly supportedModels: string[];

  initialize(config: ProviderConfig): Promise<void>;
  isConfigured(): boolean;

  chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse>;
  chatCompletionStream(request: ChatCompletionRequest): AsyncIterable<ChatCompletionStreamChunk>;

  healthCheck(): Promise<HealthCheckResult>;
  shutdown(): Promise<void>;
}

export interface ModelResolutionResult {
  model: ModelView;
  providerAdapter: ProviderAdapter;
}

export interface ProviderRegistry {
  register(adapter: ProviderAdapter): void;
  get(providerId: string): ProviderAdapter | undefined;
  getAll(): ProviderAdapter[];
  getEnabled(): ProviderAdapter[];
  resolveModel(alias: string): ModelResolutionResult | null;
}
