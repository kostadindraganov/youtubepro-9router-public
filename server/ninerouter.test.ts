import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ProviderError } from "./provider-errors";
import {
  chatCompletion,
  extractJsonText,
  generateImage,
  generateJson,
  getNineRouterConfig,
  type NineRouterConfig,
} from "./ninerouter";

const config: NineRouterConfig = {
  baseUrl: "https://9router.example.test/v1",
  apiKey: "test-key-not-a-real-secret",
  textModel: "YouTubePro",
  imageModel: "Image",
  configured: true,
};

function chatResponse(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function fetchReturning(...responses: Response[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchFn = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    if (!next) throw new Error("Unexpected extra fetch call");
    return next;
  }) as typeof fetch;
  return { calls, fetchFn };
}

describe("9Router configuration", () => {
  test("defaults models and requires base URL plus key", () => {
    const empty = getNineRouterConfig({});
    assert.equal(empty.textModel, "YouTubePro");
    assert.equal(empty.imageModel, "Image");
    assert.equal(empty.configured, false);

    const full = getNineRouterConfig({
      NINEROUTER_BASE_URL: "https://9router.example.test/v1/",
      NINEROUTER_API_KEY: "k",
    });
    assert.equal(full.baseUrl, "https://9router.example.test/v1");
    assert.equal(full.configured, true);
  });

  test("unconfigured client fails clearly without calling fetch", async () => {
    const { calls, fetchFn } = fetchReturning();
    await assert.rejects(
      chatCompletion("hello", {
        config: { ...config, apiKey: "", configured: false },
        fetchFn,
      }),
      (error: unknown) => error instanceof ProviderError
        && error.code === "NINEROUTER_NOT_CONFIGURED"
        && error.category === "missing_key",
    );
    assert.equal(calls.length, 0);
  });
});

describe("9Router chat JSON generation", () => {
  test("posts to /chat/completions with bearer key and parses strict JSON", async () => {
    const { calls, fetchFn } = fetchReturning(chatResponse('{"titles":["One"]}'));
    const result = await generateJson(
      "Return titles",
      (text) => JSON.parse(text) as { titles: string[] },
      { config, fetchFn },
    );
    assert.deepEqual(result, { titles: ["One"] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://9router.example.test/v1/chat/completions");
    const headers = calls[0].init?.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${config.apiKey}`);
    const body = JSON.parse(String(calls[0].init?.body)) as {
      model: string;
      max_tokens: number;
    };
    assert.equal(body.model, "YouTubePro");
    assert.ok(body.max_tokens >= 4096);
  });

  test("strips markdown fences and reasoning preamble before parsing", async () => {
    const fenced = "```json\n{\"ok\":true}\n```";
    const { fetchFn } = fetchReturning(chatResponse(fenced));
    const result = await generateJson(
      "Return ok",
      (text) => JSON.parse(text) as { ok: boolean },
      { config, fetchFn },
    );
    assert.deepEqual(result, { ok: true });
    assert.equal(extractJsonText('Thinking aloud... {"a":1} done'), '{"a":1}');
    assert.equal(extractJsonText('```json\n[1,2]\n```'), "[1,2]");
  });

  test("retries exactly once after a parse failure, then succeeds", async () => {
    const { calls, fetchFn } = fetchReturning(
      chatResponse("not json at all"),
      chatResponse('{"ok":true}'),
    );
    const result = await generateJson(
      "Return ok",
      (text) => JSON.parse(text) as { ok: boolean },
      { config, fetchFn },
    );
    assert.deepEqual(result, { ok: true });
    assert.equal(calls.length, 2);
    const retryBody = JSON.parse(String(calls[1].init?.body)) as {
      messages: Array<{ content: string }>;
    };
    assert.match(retryBody.messages[1].content, /previous response failed validation/i);
  });

  test("surfaces validation failure after the single retry", async () => {
    const { calls, fetchFn } = fetchReturning(
      chatResponse('{"wrong":1}'),
      chatResponse('{"wrong":2}'),
    );
    await assert.rejects(
      generateJson(
        "Return ok",
        (text) => {
          const parsed = JSON.parse(text) as { ok?: boolean };
          if (!parsed.ok) throw new Error("ok is required");
          return parsed;
        },
        { config, fetchFn },
      ),
      /ok is required/,
    );
    assert.equal(calls.length, 2);
  });

  test("HTTP error is a clear provider error and never leaks the key", async () => {
    const { calls, fetchFn } = fetchReturning(new Response(
      JSON.stringify({ error: { message: `bad key ${config.apiKey}` } }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    ));
    await assert.rejects(
      generateJson("Return ok", (text) => JSON.parse(text), { config, fetchFn }),
      (error: unknown) => error instanceof ProviderError
        && error.code === "NINEROUTER_HTTP_401"
        && error.category === "invalid_key"
        && !error.message.includes(config.apiKey),
    );
    assert.equal(calls.length, 1);
  });
});

describe("9Router image generation", () => {
  test("returns a data URL from b64_json", async () => {
    const { calls, fetchFn } = fetchReturning(new Response(
      JSON.stringify({ data: [{ b64_json: "aGVsbG8=" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    const result = await generateImage("a thumbnail", { config, fetchFn });
    assert.equal(result.imageData, "data:image/png;base64,aGVsbG8=");
    assert.equal(result.model, "Image");
    assert.equal(calls[0].url, "https://9router.example.test/v1/images/generations");
    const body = JSON.parse(String(calls[0].init?.body)) as { model: string };
    assert.equal(body.model, "Image");
  });

  test("downloads a url response server-side into a data URL", async () => {
    const { fetchFn } = fetchReturning(
      new Response(
        JSON.stringify({ data: [{ url: "https://images.example.test/thumb.jpg" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      }),
    );
    const result = await generateImage("a thumbnail", { config, fetchFn });
    assert.equal(result.imageData, "data:image/jpeg;base64,AQID");
  });

  test("rejects an image response without image data", async () => {
    const { fetchFn } = fetchReturning(new Response(
      JSON.stringify({ data: [{}] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    await assert.rejects(
      generateImage("a thumbnail", { config, fetchFn }),
      (error: unknown) => error instanceof ProviderError
        && error.code === "NINEROUTER_IMAGE_INVALID_RESPONSE",
    );
  });
});
