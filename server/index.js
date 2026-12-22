#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Core = require('../www/core.js');

const HOST = '127.0.0.1';
const PORT = Number(process.env.BERMOODA_PORT || 8787);
const OLLAMA = 'http://127.0.0.1:11434';
const COMFY = 'http://127.0.0.1:8188';
const MODELS = { hi: 'bermooda-hi', code: 'bermooda-code', ask: 'bermooda-ask' };
const TOKEN_FILE = process.env.BERMOODA_TOKEN_FILE || path.join(process.env.HOME || process.cwd(), '.bermooda', 'access-token');

function loadToken() {
  const token = String(process.env.BERMOODA_ACCESS_TOKEN || (fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8') : '')).trim();
  if (token.length < 48) throw new Error(`کد دسترسی معتبر پیدا نشد. فایل را بساز: ${TOKEN_FILE}`);
  return token;
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && aa.length > 0 && crypto.timingSafeEqual(aa, bb);
}
function json(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer'
  });
  res.end(body);
}
async function jsonWithKeepAlive(res, work) {
  // Whitespace is valid JSON. Small periodic chunks keep an HTTP tunnel alive
  // while a local model is generating a long answer or image.
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-accel-buffering': 'no'
  });
  res.write(' ');
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) res.write(' ');
  }, 12000);
  try { res.end(JSON.stringify(await work())); }
  catch (error) { res.end(JSON.stringify({ error: error.message || 'خطای داخلی سرور برمودا.' })); }
  finally { clearInterval(heartbeat); }
}
function readBody(req, max = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > max) {
        reject(Object.assign(new Error('حجم درخواست بیش از حد مجاز است.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('بدنه درخواست JSON معتبر نیست.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
async function fetchJson(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; }
    catch { throw new Error(`پاسخ سرویس محلی معتبر نبود (HTTP ${response.status}).`); }
    if (!response.ok) throw new Error(String(data.error || data.message || `HTTP ${response.status}`));
    return data;
  } finally { clearTimeout(timer); }
}
async function ollamaStatus() {
  const data = await fetchJson(`${OLLAMA}/api/tags`, {}, 8000);
  const models = (data.models || []).map(m => m.name || m.model).filter(Boolean);
  const has = name => models.some(m => m === name || m.startsWith(`${name}:`));
  return { connected: true, models, required: { hi: has(MODELS.hi), code: has(MODELS.code), ask: has(MODELS.ask) } };
}
async function comfyStatus() {
  try {
    const data = await fetchJson(`${COMFY}/system_stats`, {}, 5000);
    return { connected: true, device: data.system?.device_name || 'ComfyUI' };
  } catch { return { connected: false, error: 'ComfyUI نصب یا اجرا نشده است؛ موتورهای متنی همچنان قابل استفاده‌اند.' }; }
}
async function chat(payload) {
  const engine = String(payload.engine || '');
  if (!Object.hasOwn(MODELS, engine)) throw new Error('موتور درخواستی معتبر نیست.');
  const history = Array.isArray(payload.history) ? payload.history.slice(-16) : [];
  const messages = Core.buildLocalMessages(engine, history, payload.askOptions || {});
  const options = {
    temperature: engine === 'ask' ? 0.3 : engine === 'code' ? 0.1 : 0.45,
    top_p: 0.8,
    repeat_penalty: 1.12,
    repeat_last_n: 128,
    num_ctx: 4096,
    num_predict: engine === 'code' ? 1400 : 900
  };
  const result = await fetchJson(`${OLLAMA}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODELS[engine], messages, stream: false, think: false, keep_alive: '30s', options })
  }, 300000);
  const text = result.message?.content;
  if (!text || typeof text !== 'string') throw new Error('مدل محلی پاسخ متنی معتبری نداد.');
  return { text, model: MODELS[engine], done: true };
}
async function translatePrompt(prompt) {
  try {
    const result = await fetchJson(`${OLLAMA}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODELS.hi, messages: [
        { role: 'system', content: 'Translate the visual idea into one concise, detailed English text-to-image prompt. Return only the prompt.' },
        { role: 'user', content: prompt }
      ], stream: false, think: false, options: { temperature: 0.2, num_ctx: 2048, num_predict: 180 } })
    }, 45000);
    return result.message?.content?.trim() || prompt;
  } catch { return prompt; }
}
function createWorkflow(prompt) {
  const workflowPath = path.join(__dirname, '..', 'local', 'image', 'workflow-api.json');
  const workflow = JSON.parse(fs.readFileSync(workflowPath, 'utf8'));
  workflow['2'].inputs.text = prompt;
  workflow['5'].inputs.seed = crypto.randomInt(1, 2 ** 31 - 1);
  return workflow;
}
async function generateImage(payload) {
  const prompt = String(payload.prompt || '').trim();
  if (!prompt || prompt.length > 3000) throw new Error('توضیح تصویر باید بین ۱ تا ۳۰۰۰ نویسه باشد.');
  const visualPrompt = await translatePrompt(prompt);
  const started = await fetchJson(`${COMFY}/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: createWorkflow(visualPrompt), client_id: 'bermooda-server' })
  }, 15000);
  if (!started.prompt_id) throw new Error('ComfyUI درخواست تصویر را نپذیرفت.');
  let outputs = null;
  for (let i = 0; i < 360; i++) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const hist = await fetchJson(`${COMFY}/history/${encodeURIComponent(started.prompt_id)}`, {}, 8000).catch(() => null);
    const entry = hist?.[started.prompt_id];
    if (entry?.status?.status_str === 'error') throw new Error('ComfyUI هنگام ساخت تصویر خطا داد.');
    if (entry?.outputs) { outputs = entry.outputs; break; }
  }
  if (!outputs) throw new Error('ساخت تصویر بیش از ۶ دقیقه طول کشید.');
  const images = Object.values(outputs).flatMap(v => v.images || []);
  if (!images.length) throw new Error('ComfyUI تصویری تولید نکرد.');
  const image = images[0];
  const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || '', type: image.type || 'output' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let bytes;
  try {
    const response = await fetch(`${COMFY}/view?${query}`, { signal: controller.signal });
    if (!response.ok) throw new Error(`دریافت تصویر ناموفق بود (HTTP ${response.status}).`);
    bytes = Buffer.from(await response.arrayBuffer());
  } finally { clearTimeout(timer); }
  if (bytes.length > 12 * 1024 * 1024) throw new Error('حجم تصویر بیش از ۱۲ مگابایت است.');
  const mime = /\.jpe?g$/i.test(image.filename) ? 'image/jpeg' : 'image/png';
  return { image: `data:${mime};base64,${bytes.toString('base64')}`, text: 'تصویر با موتور محلی برمودا ساخته شد.', model: 'ComfyUI / Stable Diffusion 1.5' };
}

function createServer(options = {}) {
  const token = options.token || loadToken();
  const limits = new Map();
  const active = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, service: 'Bermooda AI' });

    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!safeEqual(auth, token)) return json(res, 401, { error: 'کد دسترسی برمودا نادرست است.' });

    const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || 'unknown').slice(0, 100);
    const now = Date.now();
    const bucket = limits.get(ip) || { start: now, count: 0 };
    if (now - bucket.start > 60_000) { bucket.start = now; bucket.count = 0; }
    bucket.count += 1; limits.set(ip, bucket);
    if (bucket.count > 30) return json(res, 429, { error: 'تعداد درخواست‌ها زیاد است؛ یک دقیقه بعد دوباره تلاش کن.' });
    const running = active.get(ip) || 0;
    if (running >= 2) return json(res, 429, { error: 'دو درخواست هم‌زمان برای این اتصال در حال اجراست؛ کمی صبر کن.' });
    active.set(ip, running + 1);
    try {
      if (req.method === 'GET' && url.pathname === '/api/status') {
        let ollama;
        try { ollama = await ollamaStatus(); }
        catch { ollama = { connected: false, models: [], required: {}, error: 'Ollama روی مک در دسترس نیست.' }; }
        const comfy = await comfyStatus();
        return json(res, 200, { ollama, comfy, server: 'Bermooda Mac Host' });
      }
      if (req.method !== 'POST') return json(res, 404, { error: 'مسیر پیدا نشد.' });
      const payload = await readBody(req, 256 * 1024);
      if (url.pathname === '/api/chat') { await jsonWithKeepAlive(res, () => chat(payload)); return; }
      if (url.pathname === '/api/image') { await jsonWithKeepAlive(res, () => generateImage(payload)); return; }
      return json(res, 404, { error: 'مسیر پیدا نشد.' });
    } catch (error) {
      const status = Number(error.status) || (error.name === 'AbortError' ? 504 : 500);
      return json(res, status, { error: error.message || 'خطای داخلی سرور برمودا.' });
    } finally {
      const count = active.get(ip) || 1;
      if (count <= 1) active.delete(ip); else active.set(ip, count - 1);
    }
  });
  return server;
}

if (require.main === module) {
  try {
    const server = createServer();
    server.listen(PORT, HOST, () => process.stdout.write(`Bermooda AI backend listening on http://${HOST}:${PORT}\n`));
    process.on('SIGINT', () => server.close(() => process.exit(0)));
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
  } catch (error) {
    process.stderr.write(`Bermooda server startup failed: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { createServer, safeEqual };
