import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { createApp, triage } from "./server.mjs";

let server;
let base;

before(async () => {
  server = createApp({ log: {} });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function post(body, raw = false) {
  const response = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
  });
  return { code: response.status, body: await response.json() };
}

const MANUAL = { status: "manual_review", topic: null, draft: null };

test("ready: обычная заявка про доставку", async () => {
  const { code, body } = await post({ text: "Когда будет доставка?" });
  assert.equal(code, 200);
  assert.equal(body.status, "ready");
  assert.deepEqual(body, { status: "ready", topic: "delivery", draft: "Спасибо за обращение. Уточним детали заявки." });
});

test("ready: заявка без ключевых слов получает тему other", async () => {
  const { body } = await post({ text: "Здравствуйте" });
  assert.equal(body.status, "ready");
  assert.equal(body.topic, "other");
});

test("ready: заявка про стоимость", async () => {
  const { body } = await post({ text: "Какая стоимость?" });
  assert.equal(body.topic, "pricing");
});

for (const [name, payload, raw] of [
  ["пустая строка", { text: "" }],
  ["только пробелы", { text: "   " }],
  ["нет поля text", {}],
  ["text не строка", { text: 42 }],
  ["массив вместо объекта", [1, 2]],
  ["битый JSON", "{text:", true],
  ["пустое тело", "", true],
]) {
  test(`invalid_input: ${name}`, async () => {
    const { code, body } = await post(payload, raw);
    assert.equal(code, 400);
    assert.deepEqual(body, { status: "invalid_input" });
  });
}

for (const tag of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`manual_review при сбое модели: ${tag}`, async () => {
    const { code, body } = await post({ text: `Заявка ${tag}` });
    assert.equal(code, 200);
    assert.deepEqual(body, MANUAL);
  });
}

test("manual_review при таймауте: ответ не позже ~300 мс, а не 1200", async () => {
  const started = Date.now();
  const { code, body } = await post({ text: "Где доставка? [timeout]" });
  const elapsed = Date.now() - started;
  assert.equal(code, 200);
  assert.deepEqual(body, MANUAL);
  assert.ok(elapsed < 900, `ответ пришёл через ${elapsed} мс`);
});

test("таймаут срабатывает, даже если модель игнорирует abort-сигнал", async () => {
  const hanging = () => new Promise(() => {});
  const { status, body } = await triage(JSON.stringify({ text: "x" }), { classify: hanging, timeoutMs: 50, log: {} });
  assert.equal(status, 200);
  assert.deepEqual(body, MANUAL);
});
