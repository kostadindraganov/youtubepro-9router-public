import { ProviderError } from "./provider-errors";

/**
 * Minimal OpenAI-compatible client for a 9Router gateway.
 *
 * Configuration is environment-only and server-side:
 * - NINEROUTER_BASE_URL: e.g. https://9router.example.ts.net/v1
 * - NINEROUTER_API_KEY: bearer key, never returned to the browser or logged
 * - NINEROUTER_TEXT_MODEL: chat combo/model name (default "YouTubePro")
 * - NINEROUTER_IMAGE_MODEL: image combo/model name (default "Image")
 */
export interface NineRouterConfig {
  baseUrl: string;
  apiKey: string;
  textModel: string;
  imageModel: string;
  configured: boolean;
}

export const DEFAULT_NINEROUTER_TEXT_MODEL = "YouTubePro";
export const DEFAULT_NINEROUTER_IMAGE_MODEL = "Image";

const DEFAULT_CHAT_TIMEOUT_MS = 120_000;
const DEFAULT_IMAGE_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TOKENS = 8_192;
const MAX_IMAGE_DOWNLOAD_BYTES = 12 * 1024 * 1024;

export function getNineRouterConfig(
  env: NodeJS.ProcessEnv = process.env,
): NineRouterConfig {
  const baseUrl = (env.NINEROUTER_BASE_URL || "").trim().replace(/\/+$/, "");
  const apiKey = (env.NINEROUTER_API_KEY || "").trim();
  return {
    baseUrl,
    apiKey,
    textModel: (env.NINEROUTER_TEXT_MODEL || "").trim() || DEFAULT_NINEROUTER_TEXT_MODEL,
    imageModel: (env.NINEROUTER_IMAGE_MODEL || "").trim() || DEFAULT_NINEROUTER_IMAGE_MODEL,
    configured: Boolean(baseUrl && apiKey),
  };
}

/** Logs configuration state and model names only. Never logs the key or URL. */
export function logNineRouterConfig(config: NineRouterConfig = getNineRouterConfig()): void {
  if (config.configured) {
    console.log(
      `9Router configured (text model: ${config.textModel}, image model: ${config.imageModel}).`,
    );
  } else {
    console.warn(
      "Warning: 9Router is not configured. Set NINEROUTER_BASE_URL and "
      + "NINEROUTER_API_KEY in the server environment. AI features will not work.",
    );
  }
}

export interface NineRouterClientOptions {
  config?: NineRouterConfig;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxTokens?: number;
}

function requireConfigured(config: NineRouterConfig): void {
  if (!config.configured) {
    throw new ProviderError({
      message: "9Router is not configured. Set NINEROUTER_BASE_URL and NINEROUTER_API_KEY in the server environment.",
      category: "missing_key",
      code: "NINEROUTER_NOT_CONFIGURED",
      status: 503,
      retryable: false,
    });
  }
}

function sanitizeDetail(text: string, apiKey: string): string {
  const withoutKey = apiKey ? text.split(apiKey).join("[redacted]") : text;
  return withoutKey.replace(/\s+/g, " ").trim().slice(0, 300);
}

async function providerHttpError(
  response: Response,
  config: NineRouterConfig,
): Promise<ProviderError> {
  let detail = "";
  try {
    const body = await response.text();
    try {
      const parsed = JSON.parse(body) as {
        error?: { message?: unknown } | string;
        message?: unknown;
      };
      const raw = typeof parsed.error === "string"
        ? parsed.error
        : parsed.error?.message ?? parsed.message;
      if (typeof raw === "string") detail = sanitizeDetail(raw, config.apiKey);
    } catch {
      detail = sanitizeDetail(body, config.apiKey);
    }
  } catch {
    detail = "";
  }

  const category = response.status === 401 || response.status === 403
    ? "invalid_key"
    : response.status === 429
      ? "quota"
      : response.status >= 500
        ? "provider_server"
        : "unknown";
  return new ProviderError({
    message: `9Router request failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}`,
    category,
    code: `NINEROUTER_HTTP_${response.status}`,
    status: category === "invalid_key" ? 401 : category === "quota" ? 429 : 502,
    retryable: category === "quota" || category === "provider_server",
  });
}

async function postJson(
  path: string,
  payload: unknown,
  options: NineRouterClientOptions,
  defaultTimeoutMs: number,
): Promise<unknown> {
  const config = options.config ?? getNineRouterConfig();
  requireConfigured(config);
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;

  let response: Response;
  try {
    response = await fetchFn(`${config.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const isTimeout = name === "TimeoutError" || name === "AbortError";
    throw new ProviderError({
      message: isTimeout
        ? `9Router request timed out after ${Math.round(timeoutMs / 1000)} seconds.`
        : "9Router could not be reached from the server.",
      category: isTimeout ? "timeout" : "network",
      code: isTimeout ? "NINEROUTER_TIMEOUT" : "NINEROUTER_NETWORK",
      status: isTimeout ? 504 : 502,
      retryable: true,
      cause: error,
    });
  }

  if (!response.ok) throw await providerHttpError(response, config);

  try {
    return await response.json();
  } catch (error) {
    throw new ProviderError({
      message: "9Router returned a non-JSON response.",
      category: "invalid_response",
      code: "NINEROUTER_INVALID_RESPONSE",
      status: 502,
      retryable: false,
      cause: error,
    });
  }
}

function extractChatContent(payload: unknown): string {
  const choices = (payload as { choices?: unknown })?.choices;
  const message = Array.isArray(choices)
    ? (choices[0] as { message?: { content?: unknown } } | undefined)?.message
    : undefined;
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    // Some OpenAI-compatible providers return content as typed parts.
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        const text = (part as { text?: unknown })?.text;
        return typeof text === "string" ? text : "";
      })
      .join("");
  }
  return "";
}

/**
 * One chat completion. Free-tier models may emit reasoning text before the
 * answer or wrap JSON in markdown fences; callers that need JSON should use
 * generateJson, which extracts and validates defensively.
 */
export async function chatCompletion(
  prompt: string,
  options: NineRouterClientOptions & { json?: boolean } = {},
): Promise<string> {
  const config = options.config ?? getNineRouterConfig();
  const payload = await postJson(
    "/chat/completions",
    {
      model: config.textModel,
      messages: [
        {
          role: "system",
          content: options.json
            ? "Return exactly one valid JSON value and nothing else. No markdown fences, no commentary, no reasoning."
            : "Follow the user's instructions exactly. Return only the requested content, with no reasoning or commentary.",
        },
        { role: "user", content: prompt },
      ],
      max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      temperature: 0.5,
    },
    options,
    DEFAULT_CHAT_TIMEOUT_MS,
  );

  const text = extractChatContent(payload).trim();
  if (!text) {
    throw new ProviderError({
      message: "9Router returned an empty response.",
      category: "invalid_response",
      code: "NINEROUTER_EMPTY_RESPONSE",
      status: 502,
      retryable: true,
    });
  }
  return text;
}

/**
 * Extracts the JSON value from model output: strips markdown fences and any
 * reasoning/commentary before the first { or [ and after its closing bracket.
 * The extracted text is still parsed and schema-validated by the caller, so
 * this never turns invalid output into accepted output.
 */
export function extractJsonText(text: string): string {
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const objectStart = unfenced.indexOf("{");
  const arrayStart = unfenced.indexOf("[");
  const starts = [objectStart, arrayStart].filter((index) => index >= 0);
  if (starts.length === 0) return unfenced;
  const start = Math.min(...starts);
  const closing = unfenced[start] === "{" ? "}" : "]";
  const end = unfenced.lastIndexOf(closing);
  return end > start ? unfenced.slice(start, end + 1) : unfenced.slice(start);
}

/**
 * Chat completion that must parse and validate as JSON. On a parse or
 * validation failure it retries exactly once with a corrective instruction,
 * then surfaces the validation error. HTTP/network/timeout errors are not
 * retried here; they surface immediately as clear provider errors.
 */
export async function generateJson<T>(
  prompt: string,
  parse: (text: string) => T,
  options: NineRouterClientOptions = {},
): Promise<T> {
  let validationError = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const effectivePrompt = attempt === 0
      ? prompt
      : `${prompt}\n\nYour previous response failed validation: ${validationError}. `
        + "Return a corrected strict JSON value only: no markdown fences, no commentary, "
        + "no reasoning, and no truncated output.";
    const text = await chatCompletion(effectivePrompt, { ...options, json: true });
    try {
      return parse(extractJsonText(text));
    } catch (error) {
      if (error instanceof ProviderError && error.category !== "invalid_response") {
        throw error;
      }
      validationError = (error instanceof Error ? error.message : "Invalid model response")
        .slice(0, 500);
      if (attempt === 1) throw error;
    }
  }
  throw new Error(`Invalid model response after one repair attempt: ${validationError}`);
}

export interface GeneratedImage {
  /** data:image/...;base64,... URL, matching the existing thumbnail contract. */
  imageData: string;
  model: string;
}

async function imageUrlToDataUrl(
  url: string,
  options: NineRouterClientOptions,
): Promise<string> {
  const fetchFn = options.fetchFn ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(url, {
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ProviderError({
      message: "9Router returned an image URL that could not be downloaded.",
      category: "network",
      code: "NINEROUTER_IMAGE_DOWNLOAD_FAILED",
      status: 502,
      retryable: true,
      cause: error,
    });
  }
  if (!response.ok) {
    throw new ProviderError({
      message: `9Router image download failed (HTTP ${response.status}).`,
      category: "provider_server",
      code: "NINEROUTER_IMAGE_DOWNLOAD_FAILED",
      status: 502,
      retryable: true,
    });
  }
  const mimeType = (response.headers.get("content-type") || "image/png")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!mimeType.startsWith("image/")) {
    throw new ProviderError({
      message: "9Router image URL did not return an image.",
      category: "invalid_response",
      code: "NINEROUTER_IMAGE_INVALID_RESPONSE",
      status: 502,
      retryable: false,
    });
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_DOWNLOAD_BYTES) {
    throw new ProviderError({
      message: "9Router returned an image with an unsupported size.",
      category: "invalid_response",
      code: "NINEROUTER_IMAGE_INVALID_RESPONSE",
      status: 502,
      retryable: false,
    });
  }
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

/**
 * Image generation via the OpenAI-compatible /images/generations endpoint.
 * Handles both b64_json and url responses, always returning a data URL.
 * Reference-image input is not part of this endpoint shape; callers must
 * reject references explicitly instead of silently ignoring them.
 */
export async function generateImage(
  prompt: string,
  options: NineRouterClientOptions = {},
): Promise<GeneratedImage> {
  const config = options.config ?? getNineRouterConfig();
  const payload = await postJson(
    "/images/generations",
    {
      model: config.imageModel,
      prompt,
      n: 1,
    },
    options,
    DEFAULT_IMAGE_TIMEOUT_MS,
  );

  const data = (payload as { data?: unknown })?.data;
  const first = Array.isArray(data)
    ? data[0] as { b64_json?: unknown; url?: unknown } | undefined
    : undefined;

  if (typeof first?.b64_json === "string" && first.b64_json.trim()) {
    return {
      imageData: `data:image/png;base64,${first.b64_json.trim()}`,
      model: config.imageModel,
    };
  }
  if (typeof first?.url === "string" && first.url.trim()) {
    return {
      imageData: await imageUrlToDataUrl(first.url.trim(), options),
      model: config.imageModel,
    };
  }
  throw new ProviderError({
    message: "9Router returned an invalid response without image data.",
    category: "invalid_response",
    code: "NINEROUTER_IMAGE_INVALID_RESPONSE",
    status: 502,
    retryable: false,
  });
}
