import {performance} from 'node:perf_hooks';

const REPOSITORY = 'lizhengyi3003/linlang-vision-frontend';
const MAIN_REF = `https://api.github.com/repos/${REPOSITORY}/git/ref/heads/main`;
const PUBLIC_ORIGIN = 'https://vision.feichuan.ltd';
const FETCH_TIMEOUT_MS = 10000;
const STATUS_LIMIT = 4096;
const MODEL_STATES = ['ready', 'loading', 'error', 'unknown'];

class SafetyError extends Error {
  constructor(message) { super(message); this.name = 'ReleaseSafetyError'; }
}
function normalizeSha(sha) {
  if (typeof sha !== 'string' || !/^[a-f\d]{40}$/i.test(sha)) throw new TypeError('Expected a 40-hex release SHA');
  return sha.toLowerCase();
}
function requireFetch(fetchImpl) {
  if (typeof fetchImpl !== 'function') throw new TypeError('Expected a fetch implementation');
}
function cancelBody(response) {
  try { Promise.resolve(response?.body?.cancel()).catch(() => {}); } catch { /* A reader may own the stream. */ }
}
function checkResponse(response, expectedUrl, allowLoginRedirect = false) {
  if (!response || !Number.isInteger(response.status) || typeof response.headers?.get !== 'function') throw new SafetyError('Invalid HTTP response');
  if (response.redirected || (response.url && response.url !== expectedUrl)) throw new SafetyError('Unexpected response URL');
  if (response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge') {
    throw Object.assign(new SafetyError('Cloudflare challenge is not a healthy release'), {code:'PUBLIC_CHALLENGE'});
  }
  if (allowLoginRedirect && [301,302,303,307,308].includes(response.status)) {
    const location = response.headers.get('location');
    if (location && new URL(location, expectedUrl).href === PUBLIC_ORIGIN + '/login') return;
    throw new SafetyError('Unexpected login redirect');
  }
  if (response.status !== 200) throw new SafetyError('Expected HTTP 200');
}
function mediaType(response) { return (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(); }
function isJson(response) { return /^application\/(?:[\w.-]+\+)?json$/.test(mediaType(response)); }

// One deadline covers headers and body, even for a mock/transport that ignores
// AbortSignal. Late responses have their bodies cancelled rather than leaked.
async function requestWithin(fetchImpl, url, options, deadline, consume) {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new SafetyError('Request deadline exceeded');
  const controller = new AbortController();
  let response, timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SafetyError('Request timed out'));
    }, Math.min(FETCH_TIMEOUT_MS, remaining));
  });
  const operation = Promise.resolve().then(() => fetchImpl(url, {
    ...options, method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: controller.signal,
  })).then(value => {
    response = value;
    if (controller.signal.aborted) { cancelBody(response); throw new SafetyError('Request timed out'); }
    return consume(response, controller.signal);
  });
  try {
    const value = await Promise.race([operation, expired]);
    if (performance.now() >= deadline) throw new SafetyError('Request deadline exceeded');
    return value;
  } catch (error) {
    // Do not relay transport messages/bodies which could contain Authorization.
    if (error instanceof SafetyError) throw error;
    throw new SafetyError('HTTP request or response processing failed');
  } finally {
    clearTimeout(timer);
    cancelBody(response);
  }
}

async function boundedText(response, signal, limit) {
  const declared = response.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limit) throw new SafetyError('Response exceeds size limit');
  if (typeof response.body?.getReader !== 'function') throw new SafetyError('Missing response stream');
  const reader = response.body.getReader();
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* Cleanup must not exceed the request budget. */ }
  };
  signal.addEventListener('abort', cancel, {once: true});
  try {
    if (signal.aborted) throw new SafetyError('Request timed out');
    const chunks = [];
    let bytes = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (signal.aborted) throw new SafetyError('Request timed out');
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new SafetyError('Invalid byte stream');
      bytes += value.byteLength;
      if (bytes > limit) throw new SafetyError('Response exceeds size limit');
      chunks.push(value);
    }
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder('utf-8', {fatal: true}).decode(data);
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    try { reader.releaseLock(); } catch { /* A timed-out read can still be pending. */ }
  }
}
async function boundedJson(response, signal, limit) {
  if (!isJson(response)) throw new SafetyError('Expected a JSON response');
  const body = await boundedText(response, signal, limit);
  try { return JSON.parse(body); }
  catch { throw new SafetyError('Invalid JSON response'); }
}

export function validStatus(value) {
  const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  return record(value) && value.site === 'online'
    && ['reachable', 'unreachable', 'unknown'].includes(value.home)
    && ['ready', 'unavailable', 'unknown'].includes(value.api)
    && record(value.models) && MODEL_STATES.includes(value.models.face) && MODEL_STATES.includes(value.models.object)
    && ['online', 'offline', 'unknown'].includes(value.camera)
    && (value.checked_at === null || (typeof value.checked_at === 'number' && Number.isFinite(value.checked_at)))
    && (value.age_ms === null || (typeof value.age_ms === 'number' && Number.isFinite(value.age_ms) && value.age_ms >= 0))
    && typeof value.stale === 'boolean';
}

/** Check once immediately before a publish/rollback decision; this is not a lock. */
export async function isCurrentMain({repository, sha, token, fetchImpl = fetch}) {
  if (repository !== REPOSITORY) throw new TypeError('Repository is not approved');
  const release = normalizeSha(sha);
  if (typeof token !== 'string' || !token || /\s|[\x00-\x1f\x7f]/.test(token)) throw new TypeError('Expected a GitHub token');
  requireFetch(fetchImpl);
  return requestWithin(fetchImpl, MAIN_REF, {
    headers: {Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'class-release-safety'},
  }, performance.now() + FETCH_TIMEOUT_MS, async (response, signal) => {
    checkResponse(response, MAIN_REF);
    const data = await boundedJson(response, signal, 16384);
    if ((data?.ref !== undefined && data.ref !== 'refs/heads/main')
      || !data?.object || (data.object.type !== undefined && data.object.type !== 'commit')
      || typeof data.object.sha !== 'string' || !/^[a-f\d]{40}$/i.test(data.object.sha)) throw new SafetyError('Invalid GitHub main ref');
    return data.object.sha.toLowerCase() === release;
  });
}

/** A single status probe: identical parser/cleanup to the release retry loop.
 * Exported so byte-limit assertions need not race a tiny wall-clock budget.
 */
export async function probePublicStatus({origin,fetchImpl=fetch,deadline=performance.now()+FETCH_TIMEOUT_MS}) {
  if(origin!==PUBLIC_ORIGIN) throw new TypeError('Public origin is not approved');
  requireFetch(fetchImpl);
  const statusUrl=PUBLIC_ORIGIN+'/_service/status';
  return requestWithin(fetchImpl,statusUrl,{headers:{Accept:'application/json'}},deadline,async(response,signal)=>{
    checkResponse(response,statusUrl);
    const data=await boundedJson(response,signal,STATUS_LIMIT);
    if(!validStatus(data))throw new SafetyError('Invalid public service status schema');
    return data;
  });
}

/** Verify the public static release and the independent status contract.
 * HOME unavailable/unknown and stale status remain valid website states.
 * This checks release observability, not model health or HOME recovery.
 */
export async function verifyPublicRelease({origin, sha, fetchImpl = fetch, timeoutMs = 90000, intervalMs = 3000}) {
  if (origin !== PUBLIC_ORIGIN) throw new TypeError('Public origin is not approved');
  const release = normalizeSha(sha);
  requireFetch(fetchImpl);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isFinite(intervalMs) || intervalMs <= 0) throw new TypeError('Timeout and interval must be positive finite milliseconds');
  const deadline = performance.now() + timeoutMs;
  const htmlUrl = `${PUBLIC_ORIGIN}/?release_probe=${release}`;
  let lastFailure = 'No complete verification';
  while (performance.now() < deadline) {
    try {
      await requestWithin(fetchImpl, htmlUrl, {headers: {Accept: 'text/html'}}, deadline, response => {
        checkResponse(response, htmlUrl);
        if (mediaType(response) !== 'text/html') throw new SafetyError('Expected HTML release page');
        if (response.headers.get('x-class-release') !== release) throw new SafetyError('Public release SHA does not match');
        if (!response.headers.get('content-security-policy')?.trim()) throw new SafetyError('Missing public content security policy');
      });
      const status = await probePublicStatus({origin:PUBLIC_ORIGIN,fetchImpl,deadline});
      return {verified: true, release, home: status.home, api: status.api, models: {...status.models}, camera: status.camera, checked_at: status.checked_at, age_ms: status.age_ms, stale: status.stale};
    } catch (error) {
      lastFailure = error instanceof SafetyError ? error.message : 'Public verification failed';
    }
    const remaining = deadline - performance.now();
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, remaining)));
  }
  throw new SafetyError(`Public release verification deadline exceeded: ${lastFailure}`);
}

// These are the four resources used by server-ui/templates/base.html.
// Never follow a redirect or use arbitrary URLs extracted from a response.
const loginAssets = [
  '/static/vendor/bootstrap.min.css', '/static/css/base.css',
  '/static/vendor/bootstrap.bundle.min.js', '/static/js/base.js',
];

function checkLoginPage(html, csp) {
  const scripts = /(?:^|;)\s*script-src\s+([^;]+)/i.exec(csp)?.[1] || '';
  const nonce = /'nonce-([a-zA-Z0-9+/_=-]{16,128})'/.exec(scripts)?.[1];
  if (!nonce || /'unsafe-(?:inline|eval)'/i.test(scripts)
    || !html.includes('nonce="' + nonce + '"')
    || !/<form\b[^>]*\bid="loginForm"/i.test(html)
    || !/<input\b[^>]*\bid="username"/i.test(html)
    || !/<input\b(?=[^>]*\bid="password")(?=[^>]*\btype="password")/i.test(html)
    || !/<button\b[^>]*\btype="submit"/i.test(html)
    || !loginAssets.every(path => html.includes((path.endsWith('.css') ? 'href' : 'src') + '="' + path + '"'))) {
    throw new SafetyError('Invalid login page or script policy');
  }
}

async function checkServerSite({release, fetchImpl, deadline}) {
  // Map errors to fixed public labels. Do not log response bodies or request headers.
  async function probe(code, fn) {
    try { return await fn(); }
    catch (error) {
      if (error?.code === 'PUBLIC_CHALLENGE') throw error;
      throw Object.assign(new SafetyError(code), {code});
    }
  }
  function page(path, accept, consume) {
    const url = PUBLIC_ORIGIN + path;
    return requestWithin(fetchImpl, url, {headers:{Accept:accept}}, deadline, async (response, signal) => {
      checkResponse(response, url, path === '/');
      if (response.headers.get('x-class-release') !== release
        || response.headers.get('x-class-app-profile') !== 'server-rendered') {
        throw new SafetyError('Unexpected release or profile');
      }
      if (response.status === 200) await consume(response, signal);
    });
  }
  async function login(response, signal) {
    if (mediaType(response) !== 'text/html') throw new SafetyError('Expected HTML');
    checkLoginPage(await boundedText(response, signal, 256 * 1024), response.headers.get('content-security-policy'));
  }
  await probe('PUBLIC_ROOT_FAILED', () => page('/', 'text/html', login));
  await probe('PUBLIC_LOGIN_FAILED', () => page('/login', 'text/html', login));
  const checks = await Promise.allSettled([
    ...loginAssets.map(path => probe('PUBLIC_STATIC_FAILED', () => page(path, '*/*', async (response, signal) => {
      const type = mediaType(response);
      const valid = path.endsWith('.css') ? type === 'text/css' : /^(?:application|text)\/(?:javascript|ecmascript)$/.test(type);
      if (!valid || !/^[^<\s]/.test((await boundedText(response, signal, 1024 * 1024)).trimStart())) {
        throw new SafetyError('Invalid static resource');
      }
    }))),
    probe('PUBLIC_STATUS_FAILED', async () => {
      const status = await probePublicStatus({origin:PUBLIC_ORIGIN, fetchImpl, deadline});
      if (status.home !== 'reachable' || status.api !== 'ready' || status.stale
        || status.checked_at === null || status.age_ms === null || status.age_ms > 6000) {
        throw new SafetyError('Service unavailable or stale');
      }
    }),
    probe('PUBLIC_HEALTH_FAILED', () => {
      const url = PUBLIC_ORIGIN + '/api/health';
      return requestWithin(fetchImpl, url, {headers:{Accept:'application/json'}}, deadline, async (response, signal) => {
        checkResponse(response, url);
        const data = await boundedJson(response, signal, STATUS_LIMIT);
        if (data?.status !== 'ok') throw new SafetyError('Backend unavailable');
      });
    }),
  ]);
  // Drain outstanding reads before another attempt or an owned rollback.
  const failures = checks.filter(result => result.status === 'rejected');
  if (failures.length) throw (failures.find(result => result.reason.code === 'PUBLIC_CHALLENGE') ?? failures[0]).reason;
  return {verified:true, release, verification_method:'server-rendered-http', static_files:loginAssets.length,
    home:'reachable', api:'ready', backend:'ok'};
}

/** Bounded propagation wait. Only anonymous public GETs can be retried. */
export async function verifyServerRenderedRelease({origin, sha, fetchImpl = fetch, timeoutMs = 25000, intervalMs = 2500}) {
  if (origin !== PUBLIC_ORIGIN) throw new TypeError('Public origin is not approved');
  const release = normalizeSha(sha);
  requireFetch(fetchImpl);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new TypeError('Invalid timing budget');
  }
  const deadline = performance.now() + timeoutMs;
  for (let attempt = 1; ; attempt++) {
    try { return await checkServerSite({release, fetchImpl, deadline}); }
    catch (error) {
      if (attempt >= 3 || error.code === 'PUBLIC_CHALLENGE' || performance.now() + intervalMs >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
  }
}
