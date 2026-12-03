import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify as defaultClassify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));

export const TOPICS = new Set(["delivery", "pricing", "other"]);
export const MODEL_TIMEOUT_MS = 300;
const MAX_BODY_BYTES = 64 * 1024;

const MANUAL_REVIEW = Object.freeze({ status: "manual_review", topic: null, draft: null });
const INVALID_INPUT = Object.freeze({ status: "invalid_input" });

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Вход: JSON-объект с непустой строкой text. Иначе null.
export function parseInput(raw) {
  if (raw == null) return null;
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { text } = body;
  if (typeof text !== "string" || text.trim() === "") return null;
  return text;
}

// Проверка ответа модели: валидный JSON, тема из списка, непустой черновик.
// Результат AI проверяется здесь, а не на странице.
export function validateModelOutput(raw) {
  if (typeof raw !== "string") return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const { topic, draft } = data;
  if (typeof topic !== "string" || !TOPICS.has(topic)) return null;
  if (typeof draft !== "string" || draft.trim() === "") return null;
  return { topic, draft: draft.trim() };
}

// Вызов модели с жёстким лимитом: abort-сигнал для имитатора и гонка с таймером
// на случай, если провайдер сигнал не уважает.
export async function callModel(classify, text, timeoutMs = MODEL_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("model_timeout"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([classify(text, { signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function triage(raw, { classify = defaultClassify, timeoutMs = MODEL_TIMEOUT_MS, log = console } = {}) {
  const text = parseInput(raw);
  if (text === null) return { status: 400, body: INVALID_INPUT };

  let output;
  try {
    output = await callModel(classify, text, timeoutMs);
  } catch (err) {
    log.warn?.(`[triage] model failed: ${err?.message ?? err}`);
    return { status: 200, body: MANUAL_REVIEW };
  }

  const result = validateModelOutput(output);
  if (!result) {
    log.warn?.("[triage] model output rejected by validation");
    return { status: 200, body: MANUAL_REVIEW };
  }
  return { status: 200, body: { status: "ready", ...result } };
}

export function createApp(options = {}) {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      const raw = await readBody(request);
      const { status, body } = await triage(raw, options);
      json(response, status, body);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
}
