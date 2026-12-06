export const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const MODEL_STATES = new Set(['ready', 'loading', 'error']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function namespace(path, name) {
  return path === `/${name}` || path.startsWith(`/${name}/`);
}

export function secureHeaders(source) {
  const headers = new Headers(source);
  headers.set('Cache-Control', 'no-store, no-transform');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Strict-Transport-Security', 'max-age=31536000');
  for (const name of ['server', 'connection', 'keep-alive', 'transfer-encoding', 'cf-access-jwt-assertion']) headers.delete(name);
  return headers;
}

export function failure(code, detail, status = 503) {
  const headers = secureHeaders({'Content-Type': 'application/json; charset=utf-8'});
  return new Response(JSON.stringify({code, detail}), {status, headers});
}

export function originHeaders(request, env) {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    const lower = name.toLowerCase();
    if (lower === 'host' || lower === 'forwarded' || lower.startsWith('x-forwarded-') || lower.startsWith('cf-access-') || lower === 'proxy-authorization') headers.delete(name);
  }
  const cookie = (headers.get('Cookie') || '').split(';').map(item => item.trim())
    .filter(item => item.startsWith('port_session=')).join('; ');
  cookie ? headers.set('Cookie', cookie) : headers.delete('Cookie');
  headers.set('CF-Access-Client-Id', env.CF_ACCESS_CLIENT_ID);
  headers.set('CF-Access-Client-Secret', env.CF_ACCESS_CLIENT_SECRET);
  headers.set('X-Forwarded-Proto', 'https');
  headers.set('X-Forwarded-Host', new URL(env.PUBLIC_ORIGIN).host);
  return headers;
}

export function responseHeaders(response) {
  const cookies = response.headers.getSetCookie ? response.headers.getSetCookie()
    : response.headers.getAll('Set-Cookie');
  const headers = secureHeaders(response.headers);
  headers.delete('Set-Cookie');
  for (const cookie of cookies) {
    if (!/^port_session=/i.test(cookie) || /;\s*domain=/i.test(cookie)) continue;
    headers.append('Set-Cookie', /;\s*secure(?:;|$)/i.test(cookie) ? cookie : `${cookie}; Secure`);
  }
  return headers;
}

async function readHealth(response) {
  if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) throw new Error('health_unavailable');
  const reader = response.body.getReader();
  let text = '', count = 0;
  const decoder = new TextDecoder();
  try {
    while (true) {
      const {done, value} = await reader.read(); if (done) break;
      count += value.byteLength; if (count > 4096) throw new Error('health_invalid');
      text += decoder.decode(value, {stream: true});
    }
  } finally { await reader.cancel().catch(() => {}); }
  const data = JSON.parse(text + decoder.decode());
  if (data.api !== 'ready' || !data.models) throw new Error('health_invalid');
  return {
    api: 'ready',
    models: Object.fromEntries(['face', 'object'].map(name => [name, MODEL_STATES.has(data.models[name]) ? data.models[name] : 'unknown'])),
    camera: ['online', 'offline'].includes(data.camera) ? data.camera : 'unknown',
  };
}

async function status(request, env) {
  const cache = caches.default;
  const key = new Request(`${env.PUBLIC_ORIGIN}/_service/.edge-health-v1`);
  let data;
  const cached = await cache.match(key);
  if (cached) data = await cached.json();
  if (!data || Date.now() - data.checked_at * 1000 > 5000) {
    const now = Date.now() / 1000;
    try {
      const headers = originHeaders(new Request(request.url), env);
      headers.delete('Cookie'); headers.delete('Origin');
      const response = await fetch(`${env.ORIGIN_URL}/_internal/health`, {
        headers, redirect: 'manual', signal: AbortSignal.timeout(2000), cache: 'no-store',
      });
      data = {site: 'online', home: 'reachable', ...await readHealth(response), checked_at: now};
    } catch {
      data = {site: 'online', home: 'unreachable', api: 'unavailable',
        models: {face: 'unknown', object: 'unknown'}, camera: 'unknown', checked_at: now};
    }
    // Only public health metadata is cached, at this colo. Concurrent cold
    // misses may probe separately; there is no claim of a global lock/DO.
    await cache.put(key, new Response(JSON.stringify(data), {
      headers: {'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=5'},
    }));
  }
  const age = Math.max(0, Math.round(Date.now() - data.checked_at * 1000));
  return new Response(JSON.stringify({...data, age_ms: age, stale: age > 6000}), {
    headers: secureHeaders({'Content-Type': 'application/json; charset=utf-8'}),
  });
}

async function proxy(request, env, path) {
  const websocket = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
  if ((WRITE_METHODS.has(request.method) || websocket) && request.headers.get('Origin') !== env.PUBLIC_ORIGIN) {
    return failure('INVALID_ORIGIN', '请求来源无效', 403);
  }
  const declared = request.headers.get('Content-Length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_REQUEST_BYTES)) {
    return failure('REQUEST_TOO_LARGE', '单次请求不得超过 64 MiB（含上传封装）', 413);
  }
  const controller = new AbortController();
  let tooLarge = false, timedOut = false;
  const isChat = path === '/api/chat' || path === '/api/agent/connection/test';
  const timeout = isChat ? 110000 : /\/photos(?:\/batch)?$|\/attachments$/.test(path) ? 120000 : 20000;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  const cancel = () => controller.abort();
  request.signal.addEventListener('abort', cancel, {once: true});
  let body = request.body;
  if (body) {
    let received = 0;
    body = body.pipeThrough(new TransformStream({transform(chunk, writer) {
      received += chunk.byteLength;
      if (received > MAX_REQUEST_BYTES) {
        tooLarge = true; controller.abort(); throw new Error('request_too_large');
      }
      writer.enqueue(chunk);
    }}));
  }
  try {
    const original = new URL(request.url);
    const upstream = new URL(env.ORIGIN_URL);
    upstream.pathname = original.pathname; upstream.search = original.search;
    const response = await fetch(upstream, {
      method: request.method, headers: originHeaders(request, env), body,
      redirect: 'manual', signal: controller.signal, cache: 'no-store', duplex: 'half',
    });
    const type = response.headers.get('Content-Type') || '';
    if ((response.status === 401 || response.status === 403 || response.status >= 300 && response.status < 400) && !type.includes('application/json')) {
      await response.body?.cancel();
      return failure('ORIGIN_AUTH_ERROR', '后端入口暂时无法通过验证，请稍后重试');
    }
    if (response.status >= 500 && !type.includes('application/json')) {
      await response.body?.cancel();
      return failure('HOME_UNAVAILABLE', 'HOME 服务当前不可达，网站静态页面仍可使用');
    }
    const headers = responseHeaders(response);
    if (response.status === 101 && response.webSocket) {
      return new Response(null, {status: 101, webSocket: response.webSocket, headers});
    }
    if (websocket && response.ok) {
      await response.body?.cancel();
      return failure('GATEWAY_PROTOCOL_ERROR', '摄像头连接未完成升级', 502);
    }
    if (type.includes('text/event-stream')) headers.set('X-Accel-Buffering', 'no');
    return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
  } catch {
    if (tooLarge) return failure('REQUEST_TOO_LARGE', '单次请求不得超过 64 MiB（含上传封装）', 413);
    if (timedOut) return failure('GATEWAY_TIMEOUT', '等待后端超时；写入结果可能未知，请核对后再操作', 504);
    return failure('HOME_UNAVAILABLE', 'HOME 服务当前不可达，请稍后再试');
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', cancel);
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/_service/status') {
      if (request.method !== 'GET') return failure('METHOD_NOT_ALLOWED', '仅支持 GET', 405);
      return status(request, env);
    }
    if (namespace(path, '_service')) return failure('NOT_FOUND', '没有此服务端点', 404);
    if (namespace(path, 'api') || namespace(path, 'ws')) return proxy(request, env, path);
    return failure('NOT_FOUND', '没有此页面或资源', 404);
  },
};
