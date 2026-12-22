const { app, BrowserWindow, shell, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const OLLAMA = 'http://127.0.0.1:11434';
const COMFY = 'http://127.0.0.1:8188';

// The Windows client can point these endpoints at the Mac that hosts Ollama.
// Only the trusted Electron main process performs network requests.

function remoteConfig(payload = {}) {
  const raw = String(payload.serverUrl || '').trim();
  const token = String(payload.accessToken || '').trim();
  if (!raw) return null;
  let url;
  try { url = new URL(raw); } catch { throw new Error('نشانی سرور برمودا معتبر نیست.'); }
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if ((!['https:', 'http:'].includes(url.protocol)) || (url.protocol !== 'https:' && !localHttp) || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('نشانی سرور باید HTTPS معتبر باشد؛ HTTP فقط برای localhost مجاز است.');
  }
  if (token.length < 48) throw new Error('کد دسترسی سرور وارد نشده یا معتبر نیست.');
  return { base: url.origin, token };
}

async function callRemote(payload, route, body, timeoutMs = 30000) {
  const config = remoteConfig(payload);
  if (!config) throw new Error('نشانی سرور برمودا تنظیم نشده است.');
  const options = { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/json', 'ngrok-skip-browser-warning': '1' } };
  if (body !== undefined) options.body = JSON.stringify(body);
  const response = await fetchWithTimeout(`${config.base}${route}`, options, timeoutMs);
  return readJson(response);
}

function serviceBase(value, fallback, label) {
  const raw = String(value || fallback).trim();
  let url;
  try { url = new URL(raw); } catch { throw new Error(`نشانی ${label} معتبر نیست.`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`نشانی ${label} باید HTTP یا HTTPS معتبر و بدون اطلاعات ورود باشد.`);
  }
  if (url.pathname !== '/' && url.pathname !== '') throw new Error(`نشانی ${label} نباید مسیر اضافی داشته باشد.`);
  return url.origin;
}

function serviceEndpoints(payload = {}) {
  return {
    ollama: serviceBase(payload.ollamaUrl, OLLAMA, 'Ollama'),
    comfy: serviceBase(payload.comfyUrl, COMFY, 'ComfyUI')
  };
}
const MODEL_NAMES = {
  hi: 'bermooda-hi',
  code: 'bermooda-code',
  ask: 'bermooda-ask'
};
const MODEL_INSTALL_HINTS = {
  hi: 'در پوشه scripts فایل setup-macos.sh یا setup-windows.ps1 را اجرا کن تا موتور محلی برمودا نصب شود.',
  code: 'برای نصب موتور کدنویسی، اسکریپت راه‌اندازی محلی را اجرا کن؛ مدل پایه Qwen2.5-Coder 1.5B حدود ۱ گیگابایت است.',
  ask: 'برای نصب برمودا اَسک، اسکریپت راه‌اندازی محلی را اجرا کن؛ این موتور از مدل پایه Qwen3 استفاده می‌کند.'
};

async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(response) {
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`پاسخ سرویس محلی JSON معتبر نبود (HTTP ${response.status}).`); }
  if (!response.ok || data.error) {
    const detail = data.error || data.message || `HTTP ${response.status}`;
    throw new Error(String(detail));
  }
  return data;
}

async function getOllamaTags(base = OLLAMA) {
  const response = await fetchWithTimeout(`${base}/api/tags`, {}, 8000);
  return readJson(response);
}

async function localStatus(payload = {}) {
  if (String(payload.serverUrl || '').trim()) return callRemote(payload, '/api/status', undefined, 15000);
  const endpoints = serviceEndpoints(payload);
  let ollama = { connected: false, models: [], required: {} };
  let comfy = { connected: false };
  try {
    const data = await getOllamaTags(endpoints.ollama);
    const models = (data.models || []).map(m => m.name || m.model).filter(Boolean);
    const has = name => models.some(m => m === name || m.startsWith(`${name}:`));
    ollama = {
      connected: true,
      models,
      required: {
        hi: has(MODEL_NAMES.hi),
        code: has(MODEL_NAMES.code),
        ask: has(MODEL_NAMES.ask)
      }
    };
  } catch (error) {
    ollama.error = 'Ollama در حال اجرا نیست یا نصب نشده است.';
  }
  try {
    const response = await fetchWithTimeout(`${endpoints.comfy}/system_stats`, {}, 5000);
    if (response.ok) {
      const data = await response.json();
      comfy = { connected: true, device: data.system?.device_name || 'ComfyUI' };
    }
  } catch {
    comfy.error = 'ComfyUI در حال اجرا نیست یا نصب نشده است.';
  }
  return { ollama, comfy };
}

function validateHistory(history, engine) {
  if (!Array.isArray(history)) throw new Error('ساختار سابقه گفتگو معتبر نیست.');
  return history
    .filter(m => m && !m.error && m.model === engine && ['user', 'assistant'].includes(m.role))
    .slice(-16)
    .map(m => ({ role: m.role, content: String(m.text || '').slice(0, 30000) }));
}

async function localChat(payload) {
  if (String(payload?.serverUrl || '').trim()) return callRemote(payload, '/api/chat', { engine: payload.engine, history: payload.history, askOptions: payload.askOptions || {} }, 300000);
  const endpoints = serviceEndpoints(payload);
  const engine = String(payload?.engine || '');
  if (!Object.hasOwn(MODEL_NAMES, engine)) throw new Error('موتور درخواستی معتبر نیست.');
  const model = MODEL_NAMES[engine];
  const tags = await getOllamaTags(endpoints.ollama);
  const installed = (tags.models || []).some(m => (m.name || m.model) === model || (m.name || m.model || '').startsWith(`${model}:`));
  if (!installed) throw new Error(`مدل ${model} نصب نشده است. ${MODEL_INSTALL_HINTS[engine]}`);

  const history = validateHistory(payload.history, engine);
  const system = engine === 'ask'
    ? require('./www/core.js').buildAskSystem(payload.askOptions || {})
    : require('./www/core.js').SYSTEM_PROMPTS[engine];
  const messages = [{ role: 'system', content: system }, ...history];
  const response = await fetchWithTimeout(`${endpoints.ollama}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      think: false,
      keep_alive: '30s',
      options: { temperature: engine === 'ask' ? 0.3 : engine === 'code' ? 0.1 : 0.45, top_p: 0.8, repeat_penalty: 1.12, repeat_last_n: 128, num_ctx: 4096, num_predict: engine === 'code' ? 1400 : 900 }
    })
  }, 240000);
  const data = await readJson(response);
  const text = data.message?.content;
  if (!text || typeof text !== 'string') throw new Error('مدل محلی پاسخ متنی معتبری برنگرداند.');
  return { text, model, done: true };
}

async function translateImagePrompt(prompt, ollamaBase = OLLAMA) {
  try {
    const tags = await getOllamaTags(ollamaBase);
    const available = (tags.models || []).some(m => (m.name || m.model) === MODEL_NAMES.hi);
    if (!available) return prompt;
    const response = await fetchWithTimeout(`${ollamaBase}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL_NAMES.hi,
        stream: false,
        think: false,
        keep_alive: '30s',
        messages: [
          { role: 'system', content: 'Translate the user\'s visual idea into one concise, detailed English text-to-image prompt. Do not answer the request, do not add commentary, and do not invent text or logos.' },
          { role: 'user', content: prompt }
        ],
        options: { temperature: 0.25, num_ctx: 2048 }
      })
    }, 45000);
    const data = await readJson(response);
    return data.message?.content?.trim() || prompt;
  } catch {
    return prompt;
  }
}

function createWorkflow(prompt) {
  const workflowPath = path.join(__dirname, 'local', 'image', 'workflow-api.json');
  const workflow = JSON.parse(fs.readFileSync(workflowPath, 'utf8'));
  workflow['2'].inputs.text = prompt;
  workflow['5'].inputs.seed = crypto.randomInt(1, 2 ** 31 - 1);
  return workflow;
}

async function comfyGenerate(prompt, payload = {}) {
  const endpoints = serviceEndpoints(payload);
  const translated = await translateImagePrompt(prompt, endpoints.ollama);
  const workflow = createWorkflow(translated);
  const start = await fetchWithTimeout(`${endpoints.comfy}/prompt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: 'bermooda-desktop' })
  }, 15000);
  const started = await readJson(start);
  if (!started.prompt_id) throw new Error(started.error?.message || 'ComfyUI شناسه ساخت تصویر را برنگرداند.');

  let outputs = null;
  for (let i = 0; i < 360; i++) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const response = await fetchWithTimeout(`${endpoints.comfy}/history/${encodeURIComponent(started.prompt_id)}`, {}, 8000);
    if (!response.ok) continue;
    const history = await response.json();
    const entry = history[started.prompt_id];
    if (entry?.status?.status_str === 'error') throw new Error('ComfyUI هنگام ساخت تصویر خطا داد؛ مدل و workflow را بررسی کن.');
    if (entry?.outputs) { outputs = entry.outputs; break; }
  }
  if (!outputs) throw new Error('ساخت تصویر بیش از ۶ دقیقه طول کشید. وضعیت ComfyUI و توان سخت‌افزار را بررسی کن.');
  const images = Object.values(outputs).flatMap(item => item.images || []);
  if (!images.length) throw new Error('ComfyUI تصویری در خروجی ثبت نکرد.');
  const image = images[0];
  const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || '', type: image.type || 'output' });
  const imageResponse = await fetchWithTimeout(`${endpoints.comfy}/view?${query}`, {}, 30000);
  if (!imageResponse.ok) throw new Error(`دریافت تصویر از ComfyUI ناموفق بود (HTTP ${imageResponse.status}).`);
  const bytes = Buffer.from(await imageResponse.arrayBuffer());
  if (bytes.length > 12 * 1024 * 1024) throw new Error('حجم تصویر بیش از ۱۲ مگابایت است؛ اندازه خروجی را در workflow کمتر کن.');
  const mime = image.filename.toLowerCase().endsWith('.jpg') || image.filename.toLowerCase().endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
  return { image: `data:${mime};base64,${bytes.toString('base64')}`, text: 'تصویر با موتور محلی برمودا ساخته شد.', model: 'ComfyUI / Stable Diffusion 1.5' };
}

function assertTrustedSender(event) {
  const senderUrl = event.senderFrame?.url || '';
  if (!senderUrl.startsWith('file://')) throw new Error('درخواست محلی از مبدأ مجاز ارسال نشده است.');
}

ipcMain.handle('bermooda:local-status', async (event, payload) => {
  assertTrustedSender(event);
  return localStatus(payload || {});
});
ipcMain.handle('bermooda:local-chat', async (event, payload) => {
  assertTrustedSender(event);
  return localChat(payload);
});
ipcMain.handle('bermooda:local-image', async (event, payload) => {
  assertTrustedSender(event);
  const prompt = String(payload?.prompt || '').trim();
  if (!prompt) throw new Error('توضیح تصویر خالی است.');
  if (prompt.length > 3000) throw new Error('توضیح تصویر بیش از ۳۰۰۰ نویسه است.');
  if (String(payload?.serverUrl || '').trim()) return callRemote(payload, '/api/image', { prompt }, 420000);
  return comfyGenerate(prompt, payload || {});
});

function open() {
  const win = new BrowserWindow({
    width: 1160, height: 800, minWidth: 380, title: 'Bermooda', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  win.loadFile(path.join(__dirname, 'www', 'index.html'));
}

app.whenReady().then(() => {
  open();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) open(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
