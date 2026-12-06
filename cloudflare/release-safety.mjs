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
function checkResponse(response, expectedUrl) {
  if (!response || !Number.isInteger(response.status) || typeof response.headers?.get !== 'function') throw new SafetyError('Invalid HTTP response');
  if (response.redirected || (response.status >= 300 && response.status < 400)) throw new SafetyError('Redirects are not allowed');
  if (response.url && response.url !== expectedUrl) throw new SafetyError('Unexpected response URL');
  if (response.headers.get('cf-mitigated') === 'challenge') throw new SafetyError('Cloudflare challenge is not a healthy release');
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

async function boundedJson(response, signal, limit) {
  if (!isJson(response)) throw new SafetyError('Expected a JSON response');
  const declared = response.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limit) throw new SafetyError('JSON response exceeds size limit');
  if (typeof response.body?.getReader !== 'function') throw new SafetyError('Missing JSON response stream');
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
      if (!(value instanceof Uint8Array)) throw new SafetyError('Invalid JSON byte stream');
      bytes += value.byteLength;
      if (bytes > limit) throw new SafetyError('JSON response exceeds size limit');
      chunks.push(value);
    }
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data)); }
    catch { throw new SafetyError('Invalid JSON response'); }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    try { reader.releaseLock(); } catch { /* A timed-out read can still be pending. */ }
  }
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
