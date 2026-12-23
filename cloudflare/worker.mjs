export const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const MAX_HEALTH_BYTES = 4096;
const SERVER_RENDERED_PROFILE = 'server-rendered';
const MODEL_STATES = new Set(['ready', 'loading', 'error']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SHELL_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' wss://vision.feichuan.ltd; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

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
    .filter(item => /^(?:port_session|smuggling_session)=/.test(item)).join('; ');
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
    if (!/^(?:port_session|smuggling_session)=/i.test(cookie) || /;\s*domain=/i.test(cookie)) continue;
    headers.append('Set-Cookie', /;\s*secure(?:;|$)/i.test(cookie) ? cookie : `${cookie}; Secure`);
  }
  return headers;
}

async function readBoundedHealthJson(response) {
  if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) throw new Error('health_unavailable');
  const reader = response.body.getReader();
  let text = '', count = 0;
  const decoder = new TextDecoder();
  try {
    while (true) {
      const {done, value} = await reader.read(); if (done) break;
      count += value.byteLength; if (count > MAX_HEALTH_BYTES) throw new Error('health_invalid');
      text += decoder.decode(value, {stream: true});
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(text + decoder.decode());
}

function publicModelState(ready) {
  return ready === true ? 'ready' : ready === false ? 'error' : 'unknown';
}

async function readHealth(response, serverRendered) {
  const data = await readBoundedHealthJson(response);
  if (serverRendered) {
    return {
      api: data.status === 'ok' ? 'ready' : typeof data.status === 'string' ? 'unavailable' : 'unknown',
      models: {
        face: publicModelState(data.models?.yunet?.ready),
        object: publicModelState(data.models?.modes?.static_image?.ready),
      },
      camera: ['online', 'offline'].includes(data.camera) ? data.camera : 'unknown',
    };
  }
  if (data.api !== 'ready' || !data.models) throw new Error('health_invalid');
  return {
    api: 'ready',
    models: Object.fromEntries(['face', 'object'].map(name => [name, MODEL_STATES.has(data.models[name]) ? data.models[name] : 'unknown'])),
    camera: ['online', 'offline'].includes(data.camera) ? data.camera : 'unknown',
  };
}

function isServerRenderedProfile(env) {
  return env.ORIGIN_APP_PROFILE === SERVER_RENDERED_PROFILE;
}

function isServerRenderedPath(path) {
  return path === '/' || path === '/login' || namespace(path, 'admin')
    || path === '/big-screen' || namespace(path, 'static');
}

function isShellNavigation(request, path) {
  if (!['GET','HEAD'].includes(request.method) || namespace(path,'static')
    || !isServerRenderedPath(path) || !request.headers.get('Accept')?.toLowerCase().includes('text/html')) return false;
  try { return !decodeURIComponent(path).split('/').at(-1).includes('.'); }
  catch { return false; }
}

async function localAssets(request, env, shell = false) {
  if (!['GET','HEAD'].includes(request.method)) return failure('METHOD_NOT_ALLOWED','静态页面仅支持 GET 或 HEAD',405);
  if (!/^[a-f0-9]{40}$/.test(env.FRONTEND_RELEASE || '') || typeof env.ASSETS?.fetch !== 'function') {
    return failure('STATIC_SHELL_UNAVAILABLE','本次发布的静态页面不可用');
  }
  let response;
  try {
    // The binding bypasses the Worker. Fetch / because HTML handling can redirect
    // /index.html back to /. Do not forward query, cookies or conditional headers.
    const url = new URL(shell ? '/' : new URL(request.url).pathname, env.PUBLIC_ORIGIN);
    response = await env.ASSETS.fetch(new Request(url, {method:request.method,
      headers:{Accept:shell ? 'text/html' : '*/*'}, signal:request.signal}));
    const html = (response.headers.get('Content-Type') || '').toLowerCase().split(';')[0] === 'text/html';
    if (response.status !== 200 || html !== shell || response.headers.has('cf-mitigated')) {
      await response.body?.cancel();
      return failure(response.status === 404 || !shell && html ? 'NOT_FOUND' : 'STATIC_SHELL_UNAVAILABLE',
        '没有可用的本地页面或资源',response.status === 404 || !shell && html ? 404 : 503);
    }
    const headers = secureHeaders(response.headers);
    headers.delete('Set-Cookie');
    headers.set('Content-Security-Policy',SHELL_CSP);
    headers.set('Permissions-Policy','camera=(self), microphone=(), geolocation=()');
    headers.set('X-Class-Release',env.FRONTEND_RELEASE);
    headers.set('X-Class-App-Profile','vue');
    if (shell) headers.set('X-Class-Fallback','origin-unavailable');
    return new Response(request.method === 'HEAD' ? null : response.body,{status:200,headers});
  } catch {
    try { await response?.body?.cancel(); } catch { /* Already consumed. */ }
    return failure('STATIC_SHELL_UNAVAILABLE','本次发布的静态页面不可用');
  }
}

function hasSafeNonceCsp(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8192) return false;
  const directives = new Map();
  for (const raw of value.split(';')) {
    const parts = raw.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    const name = parts.shift().toLowerCase();
    if (!/^[a-z-]+$/.test(name) || directives.has(name)) return false;
    directives.set(name, parts.map(item => item.toLowerCase()));
  }
  for (const name of ['script-src', 'script-src-elem', 'script-src-attr']) {
    const sources = directives.get(name) || [];
    if (sources.some(source => source === "'unsafe-inline'" || source === "'unsafe-eval'")) return false;
  }
  const effective = directives.get('script-src-elem') || directives.get('script-src') || directives.get('default-src') || [];
  return effective.some(source => /^'nonce-[a-z0-9+/_=-]{16,128}'$/i.test(source));
}

function safeSameOriginRedirect(response, env) {
  if (!REDIRECT_STATUSES.has(response.status)) return false;
  const location = response.headers.get('Location');
  if (!location || location.length > 2048 || /[\u0000-\u001f\u007f]/.test(location)) return false;
  try {
    const target = new URL(location, env.PUBLIC_ORIGIN);
    const origin = new URL(env.PUBLIC_ORIGIN);
    return target.origin === origin.origin && target.username === '' && target.password === '';
  } catch { return false; }
}

async function status(request, env) {
  const cache = caches.default;
  const serverRendered = isServerRenderedProfile(env);
  const key = new Request(`${env.PUBLIC_ORIGIN}/_service/.edge-health-v1${serverRendered ? '-server-rendered' : ''}`);
  let data;
  const cached = await cache.match(key);
  if (cached) data = await cached.json();
  if (!data || Date.now() - data.checked_at * 1000 > 5000) {
    const now = Date.now() / 1000;
    try {
      const headers = originHeaders(new Request(request.url), env);
      headers.delete('Cookie'); headers.delete('Origin');
      const healthPath = serverRendered ? '/api/health' : '/_internal/health';
      const response = await fetch(`${env.ORIGIN_URL}${healthPath}`, {
        headers, redirect: 'manual', signal: AbortSignal.timeout(2000), cache: 'no-store',
      });
      data = {site: 'online', home: 'reachable', ...await readHealth(response, serverRendered), checked_at: now};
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
  const serverRendered = isServerRenderedProfile(env) && isServerRenderedPath(path);
  const shellNavigation = serverRendered && isShellNavigation(request,path);
  if (serverRendered && request.method !== 'GET' && request.method !== 'HEAD') {
    return failure('METHOD_NOT_ALLOWED', '页面和静态资源仅支持 GET 或 HEAD', 405);
  }
  const websocket = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
  if ((WRITE_METHODS.has(request.method) || websocket) && request.headers.get('Origin') !== env.PUBLIC_ORIGIN) {
    return failure('INVALID_ORIGIN', '请求来源无效', 403);
  }
  const declared = request.headers.get('Content-Length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_REQUEST_BYTES)) {
    return failure('REQUEST_TOO_LARGE', '单次请求不得超过 64 MiB（含上传封装）', 413);
  }
  const controller = new AbortController();
  let tooLarge = false, timedOut = false, originFailed = false;
  const isChat = path === '/api/chat' || path === '/api/agent/connection/test';
  const timeout = shellNavigation ? 2000 : isChat ? 110000 : /\/photos(?:\/batch)?$|\/attachments$/.test(path) ? 120000 : 20000;
  let rejectNavigation;
  const navigationDeadline = shellNavigation ? new Promise((_,reject) => { rejectNavigation = reject; }) : null;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); rejectNavigation?.(new Error('navigation_timeout')); }, timeout);
  const cancel = () => { controller.abort(); rejectNavigation?.(new Error('navigation_cancelled')); };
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
    if (request.signal.aborted) throw new Error('request_cancelled');
    const original = new URL(request.url);
    const upstream = new URL(env.ORIGIN_URL);
    upstream.pathname = original.pathname; upstream.search = original.search;
    const pending = fetch(upstream, {
      method: request.method, headers: originHeaders(request, env), body,
      redirect: 'manual', signal: controller.signal, cache: 'no-store', duplex: 'half',
    }).catch(error => { originFailed = true; throw error; });
    const checked = shellNavigation ? pending.then(response => {
      if (controller.signal.aborted) {
        Promise.resolve(response.body?.cancel()).catch(() => {});
        throw new Error('late_navigation_response');
      }
      return response;
    }) : pending;
    const response = await (shellNavigation ? Promise.race([checked,navigationDeadline]) : checked);
    const type = response.headers.get('Content-Type') || '';
    if (serverRendered && response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge') {
      await response.body?.cancel();
      const rejected = failure('ORIGIN_AUTH_ERROR','后端入口需要验证，请稍后重试');
      rejected.headers.set('cf-mitigated','challenge');
      return rejected;
    }
    const safePageRedirect = serverRendered && safeSameOriginRedirect(response, env);
    const unsafeServerRedirect = serverRendered && response.status >= 300 && response.status < 400 && !safePageRedirect;
    if (unsafeServerRedirect || ((response.status === 401 || response.status === 403 || response.status >= 300 && response.status < 400 && !safePageRedirect) && !type.includes('application/json'))) {
      await response.body?.cancel();
      return failure('ORIGIN_AUTH_ERROR', '后端入口暂时无法通过验证，请稍后重试');
    }
    if (shellNavigation && response.status >= 500) {
      await response.body?.cancel();
      return localAssets(request,env,true);
    }
    if (response.status >= 500 && !type.includes('application/json')) {
      await response.body?.cancel();
      return failure('HOME_UNAVAILABLE', 'HOME 服务当前不可达，网站静态页面仍可使用');
    }
    const headers = responseHeaders(response);
    if (serverRendered) {
      const release = env.FRONTEND_RELEASE;
      if (typeof release !== 'string' || !/^[a-f0-9]{40}$/.test(release)) {
        await response.body?.cancel();
        return failure('ORIGIN_RELEASE_UNAVAILABLE', '页面版本标记不可用');
      }
      if (type.toLowerCase().includes('text/html') && !safePageRedirect
          && !hasSafeNonceCsp(headers.get('Content-Security-Policy'))) {
        await response.body?.cancel();
        return failure('ORIGIN_CSP_UNAVAILABLE', '页面安全策略不可用', 502);
      }
      headers.set('X-Class-Release', release);
      headers.set('X-Class-App-Profile', SERVER_RENDERED_PROFILE);
    }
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
    if (shellNavigation && (originFailed || timedOut) && !request.signal.aborted) return localAssets(request,env,true);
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
    if (namespace(path,'assets') && env.ASSETS) return localAssets(request,env);
    if (isServerRenderedProfile(env) && isServerRenderedPath(path)) return proxy(request, env, path);
    return failure('NOT_FOUND', '没有此页面或资源', 404);
  },
};
