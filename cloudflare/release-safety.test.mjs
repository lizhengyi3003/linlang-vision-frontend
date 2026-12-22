import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {isCurrentMain, verifyPublicRelease, probePublicStatus, verifyServerRenderedRelease} from './release-safety.mjs';

// A forgotten fetch mock must fail locally, never use the real network.
const originalFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('Real network is disabled in release-safety tests'); };
after(() => { globalThis.fetch = originalFetch; });
const repository = 'lizhengyi3003/linlang-vision-frontend';
const origin = 'https://vision.feichuan.ltd';
const sha = 'a'.repeat(40), newer = 'b'.repeat(40), token = 'fictional-github-token';
const ref = tip => ({ref: 'refs/heads/main', object: {type: 'commit', sha: tip}});
const status = () => ({site: 'online', home: 'unreachable', api: 'unavailable', models: {face: 'unknown', object: 'unknown'}, camera: 'offline', checked_at: 1000, age_ms: 0, stale: false});
const json = (value, options = {}) => new Response(JSON.stringify(value), {headers: {'Content-Type': 'application/json'}, ...options});
const html = (release = sha, extra = {}) => new Response('<!doctype html><title>Fixture</title>', {headers: {'Content-Type': 'text/html; charset=utf-8', 'X-Class-Release': release, 'Content-Security-Policy': "default-src 'self'", ...extra}});
const isStatus = url => url.endsWith('/_service/status');
const check = (fetchImpl, options = {}) => verifyPublicRelease({origin, sha, fetchImpl, timeoutMs: 120, intervalMs: 1, ...options});

test('main ref is fixed, token stays on GitHub, and an advancing main makes old CI false', async () => {
  let tip = sha;
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    assert.equal(url, `https://api.github.com/repos/${repository}/git/ref/heads/main`);
    assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'manual'); assert.equal(init.credentials, 'omit');
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${token}`);
    return json(ref(tip));
  };
  assert.equal(await isCurrentMain({repository, sha, token, fetchImpl}), true);
  tip = newer;
  assert.equal(await isCurrentMain({repository, sha, token, fetchImpl}), false);
  assert.equal(await isCurrentMain({repository, sha: newer.toUpperCase(), token, fetchImpl}), true);
  assert.equal(calls.length, 3);
});

test('invalid repository, SHA, token, origin and timing fail before fetch', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error('Must not fetch'); };
  for (const args of [{repository: 'other/repo'}, {sha: 'bad'}, {token: 'bad\r\nvalue'}]) await assert.rejects(isCurrentMain({repository, sha, token, fetchImpl, ...args}), TypeError);
  for (const args of [{origin: 'http://vision.feichuan.ltd'}, {origin: `${origin}/`}, {origin: `${origin}.evil.invalid`}, {sha: 'bad'}, {timeoutMs: 0}, {intervalMs: Infinity}]) await assert.rejects(check(fetchImpl, args), TypeError);
  assert.equal(calls, 0);
});

test('main ref protocol, redirects and network errors throw without leaking token', async t => {
  const cases = [
    () => new Response(null, {status: 302, headers: {Location: 'https://unapproved.invalid'}}),
    () => new Response('<html>not json</html>', {headers: {'Content-Type': 'text/html'}}),
    () => json({object: {sha: 'invalid'}}),
    () => json({...ref(sha), ref: 'refs/heads/other'}),
    () => new Response('{', {headers: {'Content-Type': 'application/json'}}),
    () => { throw new Error(`Transport must not expose ${token}`); },
  ];
  for (const [index, make] of cases.entries()) await t.test(String(index), async () => {
    let calls = 0;
    await assert.rejects(isCurrentMain({repository, sha, token, fetchImpl: async () => { calls++; return make(); }}), error => !error.message.includes(token));
    assert.equal(calls, 1);
  });
});

test('public release verifies with HOME offline and sends only credential-free GETs', async () => {
  const calls = []; let htmlCancelled = false;
  const body = new ReadableStream({start(controller) {controller.enqueue(new TextEncoder().encode('unused HTML'));}, cancel() {htmlCancelled = true;}});
  const result = await check(async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'GET'); assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'manual'); assert.equal(init.cache, 'no-store');
    assert.equal(new Headers(init.headers).has('authorization'), false); assert.equal(new Headers(init.headers).has('cookie'), false);
    if (isStatus(url)) return json(status());
    assert.equal(url, `${origin}/?release_probe=${sha}`);
    return new Response(body, {headers: {'Content-Type': 'text/html', 'X-Class-Release': sha, 'Content-Security-Policy': "default-src 'self'"}});
  });
  assert.equal(result.verified, true); assert.equal(result.release, sha); assert.equal(result.home, 'unreachable'); assert.equal(result.api, 'unavailable');
  assert.equal(htmlCancelled, true); assert.equal(calls.length, 2);
});

test('valid unknown/stale status does not pretend HOME must be healthy', async () => {
  const value = {...status(), home: 'unknown', api: 'unknown', camera: 'unknown', models: {face: 'loading', object: 'error'}, checked_at: null, age_ms: null, stale: true};
  assert.equal((await check(async url => isStatus(url) ? json(value) : html())).verified, true);
});

test('old release retries until the expected public SHA becomes observable', async () => {
  let pages = 0, statuses = 0;
  const result = await check(async url => {
    if (isStatus(url)) {statuses++; return json(status());}
    return html(++pages < 3 ? newer : sha);
  });
  assert.equal(result.verified, true); assert.equal(pages, 3); assert.equal(statuses, 1);
});

test('old SHA, non-HTML, missing CSP, HTTP errors and redirects cannot verify', async t => {
  const cases = {
    old: () => html(newer),
    nonHtml: () => json({}),
    csp: () => html(sha, {'Content-Security-Policy': ''}),
    http: () => new Response(null, {status: 503}),
    redirect: () => new Response(null, {status: 301, headers: {Location: 'https://unapproved.invalid'}}),
    unexpectedUrl: () => {const response = html(); Object.defineProperty(response, 'url', {value: 'https://unapproved.invalid/'}); return response;},
  };
  for (const [name, make] of Object.entries(cases)) await t.test(name, async () => {
    let statuses = 0;
    await assert.rejects(check(async url => {if (isStatus(url)) statuses++; return make();}, {timeoutMs: 18}), /deadline exceeded/);
    assert.equal(statuses, 0);
  });
});

test('non-JSON, malformed/schema-invalid status and status redirects fail closed', async t => {
  const cases = {
    html: () => new Response('<html>edge</html>', {headers: {'Content-Type': 'text/html'}}),
    invalidJson: () => new Response('{', {headers: {'Content-Type': 'application/json'}}),
    array: () => json([]),
    site: () => json({...status(), site: 'offline'}),
    home: () => json({...status(), home: 'maybe'}),
    api: () => json({...status(), api: 'broken'}),
    models: () => json({...status(), models: {face: 'ready', object: 'invalid'}}),
    camera: () => json({...status(), camera: 'ready'}),
    missingTimestamp: () => {const value = status(); delete value.checked_at; return json(value);},
    negativeAge: () => json({...status(), age_ms: -1}),
    stale: () => json({...status(), stale: 'yes'}),
    redirect: () => new Response(null, {status: 302}),
  };
  for (const [name, make] of Object.entries(cases)) await t.test(name, () => assert.rejects(check(async url => isStatus(url) ? make() : html(), {timeoutMs: 18}), /deadline exceeded/));
});

test('status is bounded to 4KiB in bytes, including chunked bodies, and cancels overflow', async () => {
  let cancelled = 0;
  await assert.rejects(probePublicStatus({origin,fetchImpl:async () => {
    const body = new ReadableStream({start(controller) {controller.enqueue(new TextEncoder().encode(JSON.stringify({...status(), padding: '汉'.repeat(1500)})));}, cancel() {cancelled++;}});
    return new Response(body, {headers: {'Content-Type': 'application/json'}});
  }}), /size limit/);
  assert.ok(cancelled > 0);
});

test('oversize Content-Length is rejected without opening a reader', async () => {
  let reads = 0, cancelled = 0;
  await assert.rejects(probePublicStatus({origin,fetchImpl:async () => ({
    status: 200, headers: new Headers({'Content-Type': 'application/json', 'Content-Length': '4097'}),
    body: {getReader() {reads++; throw new Error('Must not read');}, cancel() {cancelled++;}},
  })}), /size limit/);
  assert.equal(reads, 0); assert.ok(cancelled > 0);
});

test('network failures retry only read-only probes and may recover within the deadline', async () => {
  let failures = 0;
  const result = await check(async (url, init) => {
    assert.equal(init.method, 'GET');
    if (!isStatus(url) && failures++ < 2) throw new Error('Simulated network error');
    return isStatus(url) ? json(status()) : html();
  });
  assert.equal(result.verified, true); assert.equal(failures, 3);
});

test('hung fetch cannot exceed the total budget even when it ignores abort', async () => {
  const started = performance.now(), signals = [];
  await assert.rejects(check((_url, init) => {signals.push(init.signal); return new Promise(() => {});}, {timeoutMs: 20}), /deadline exceeded/);
  assert.ok(performance.now() - started < 500); assert.ok(signals.length > 0); assert.ok(signals.every(signal => signal.aborted));
});

test('hung status body is cancelled and shares the same total deadline', async () => {
  let cancelled = 0;
  const started = performance.now();
  await assert.rejects(check(async url => isStatus(url) ? {
    status: 200, headers: new Headers({'Content-Type': 'application/json'}),
    body: {getReader: () => ({read: () => new Promise(() => {}), cancel() {cancelled++;}, releaseLock() {}}), cancel() {}},
  } : html(), {timeoutMs: 20}), /deadline exceeded/);
  assert.ok(performance.now() - started < 500); assert.ok(cancelled > 0);
});

test('a response arriving after the deadline is cancelled rather than consumed', async () => {
  let cancelled = 0;
  await assert.rejects(check(() => new Promise(resolve => setTimeout(() => resolve({body: {cancel() {cancelled++;}}}), 40)), {timeoutMs: 12}), /deadline exceeded/);
  await new Promise(resolve => setTimeout(resolve, 55));
  assert.ok(cancelled > 0);
});


test('challenge markers reject even a release-looking HTTP 200 page', async()=>{
  const sha='a'.repeat(40);
  await assert.rejects(verifyPublicRelease({origin:'https://vision.feichuan.ltd',sha,timeoutMs:20,intervalMs:2,
    fetchImpl:async()=>new Response('<html>challenge</html>',{headers:{'content-type':'text/html',
      'x-class-release':sha,'content-security-policy':"default-src 'self'",'cf-mitigated':'challenge'}})}),/challenge/i);
});

const pageHeaders = {'x-class-release':sha, 'x-class-app-profile':'server-rendered'};
const nonce = '0123456789abcdef';
const loginBody = [
  '<form id="loginForm"><input id="username"><input id="password" type="password"><button type="submit"></button></form>',
  '<link href="/static/vendor/bootstrap.min.css"><link href="/static/css/base.css">',
  '<script nonce="0123456789abcdef" src="/static/js/base.js"></script>',
  '<script nonce="0123456789abcdef" src="/static/vendor/bootstrap.bundle.min.js"></script>',
].join('');
function login(body=loginBody, headers={}) {
  return new Response(body, {headers:{
    ...pageHeaders, 'content-type':'text/html; charset=utf-8', 'content-security-policy':"script-src 'self' 'nonce-"+nonce+"'", ...headers,
  }});
}
function redirect(location='/login', headers={}) {
  return new Response(null, {status:302,headers:{...pageHeaders,location,...headers}});
}
const service = () => ({...status(),home:'reachable',api:'ready'});
function serverFetch(overrides = {}, requests = []) {
  return async (url, init) => {
    const {origin:host,pathname:path}=new URL(url);
    requests.push(path);
    assert.equal(host,origin); assert.equal(init.method,'GET');
    assert.equal(init.redirect,'manual'); assert.equal(init.credentials,'omit'); assert.equal(init.cache,'no-store');
    assert.deepEqual([...new Headers(init.headers).keys()],['accept']);
    if (overrides[path]) return overrides[path](init);
    if (path === '/') return redirect();
    if (path === '/login') return login();
    if (path === '/_service/status') return json(service());
    if (path === '/api/health') return json({status:'ok',models:{modes:{static_image:{ready:false}}}});
    assert.ok(path.startsWith('/static/'));
    return new Response('asset',{headers:{...pageHeaders,'content-type':path.endsWith('.css')?'text/css':'application/javascript'}});
  };
}
function checkSite(overrides, requests, options={}) {
  return verifyServerRenderedRelease({origin, sha, fetchImpl:serverFetch(overrides,requests),
    timeoutMs:1000, intervalMs:1000, ...options});
}

test('server-rendered release checks a direct login or one same-origin redirect and tolerates offline peripherals',async()=>{
  for (const root of [()=>login(),()=>redirect(origin+'/login'),()=>redirect()]) {
    const requests=[];
    const result=await checkSite({'/':root},requests);
    assert.equal(result.release,sha);assert.equal(result.verified,true);
    assert.equal(result.static_files,4);assert.equal(requests.length,8);
    assert.equal(new Set(requests).size,8);
  }
});

test('only matching root and login responses with nonce CSP and referenced resources qualify',async t=>{
  const cases = [
    ['foreign redirect','/',()=>redirect('https://other.invalid/login')],
    ['different path','/',()=>redirect('/admin')],
    ['stale redirect','/',()=>redirect('/login',{'x-class-release':newer})],
    ['missing profile','/',()=>redirect('/login',{'x-class-app-profile':''})],
    ['wrong root HTML','/',()=>login('<h1>offline</h1>')],
    ['second redirect','/login',()=>redirect()],
    ['wrong release','/login',()=>login(loginBody,{'x-class-release':newer})],
    ['wrong profile','/login',()=>login(loginBody,{'x-class-app-profile':'vue'})],
    ['missing password','/login',()=>login(loginBody.replace('id="password"','id="other"'))],
    ['missing JS','/login',()=>login(loginBody.replace('/static/js/base.js',''))],
    ['nonce mismatch','/login',()=>login(loginBody.replaceAll(nonce,'abcdef0123456789'))],
    ['unsafe script','/login',()=>login(loginBody,{'content-security-policy':"script-src 'nonce-"+nonce+"' 'unsafe-inline'"})],
    ['oversized document','/login',()=>login(loginBody,{'content-length':'262145'})],
  ];
  for (const [name,path,handler] of cases) await t.test(name, async()=>{
    const requests=[];
    await assert.rejects(checkSite({[path]:handler},requests),{code:path==='/'?'PUBLIC_ROOT_FAILED':'PUBLIC_LOGIN_FAILED'});
    assert.deepEqual(requests,path==='/'?['/']:['/','/login']);
  });
});

test('asset content, public status and backend health must independently pass',async t=>{
  const css = '/static/css/base.css', js = '/static/js/base.js';
  const asset = (content,extra={})=>new Response(content,{headers:{...pageHeaders,'content-type':'text/css',...extra}});
  const cases = [
    ['missing CSS',css,()=>new Response(null,{status:404})],
    ['asset redirect',js,()=>redirect()],
    ['HTML posing as CSS',css,()=>asset('  <html>error</html>')],
    ['empty CSS',css,()=>asset('')],
    ['wrong JS media',js,()=>asset('css')],
    ['wrong release',css,()=>asset('body{}',{'x-class-release':newer})],
    ['oversize CSS',css,()=>asset('x'.repeat(1024*1024+1))],
    ['unavailable status','/_service/status',()=>json(status())],
    ['stale status','/_service/status',()=>json({...service(),stale:true})],
    ['old status','/_service/status',()=>json({...service(),age_ms:6001})],
    ['bad backend','/api/health',()=>json({status:'error'})],
    ['oversize backend','/api/health',()=>json({status:'ok',text:'x'.repeat(4096)})],
    ['bad backend media','/api/health',()=>login()],
    ['backend exception','/api/health',()=>{throw new Error('sensitive diagnostic');}],
  ];
  for (const [name,path,handler] of cases) await t.test(name,async()=>{
    const code=path=== '/api/health'?'PUBLIC_HEALTH_FAILED':path==='/_service/status'?'PUBLIC_STATUS_FAILED':'PUBLIC_STATIC_FAILED';
    await assert.rejects(checkSite({[path]:handler},[]),error=>error.code===code&&!error.message.includes('sensitive'));
  });
});

test('a challenge in a parallel probe stops retries even when an earlier static check failed',async()=>{
  const requests=[];
  await assert.rejects(checkSite({
    '/static/css/base.css':()=>new Response(null,{status:503}),
    '/api/health':()=>new Response('challenge',{headers:{'cf-mitigated':'challenge'}}),
  },requests,{intervalMs:1}),{code:'PUBLIC_CHALLENGE'});
  assert.equal(requests.length,8);
});

test('read propagation is bounded, challenges are terminal, hung bodies are cancelled',async()=>{
  const requests=[];
  let tries=0;
  const result=await checkSite({'/':()=>++tries<3?redirect('/login',{'x-class-release':newer}):redirect()},requests,{intervalMs:1});
  assert.equal(result.verified,true);assert.equal(tries,3);
  tries=0;
  await assert.rejects(checkSite({'/':()=>{tries++;return redirect('/wrong');}},[],{intervalMs:1}),{code:'PUBLIC_ROOT_FAILED'});
  assert.equal(tries,3);
  tries=0;
  await assert.rejects(checkSite({'/':()=>{tries++;return login(loginBody,{'cf-mitigated':'challenge'});}},[],{intervalMs:1}),
    {code:'PUBLIC_CHALLENGE'});
  assert.equal(tries,1);
  let cancelled=false;
  await assert.rejects(checkSite({'/login':()=>login(new ReadableStream({cancel(){cancelled=true;}}))},[],{timeoutMs:50}),
    {code:'PUBLIC_LOGIN_FAILED'});
  assert.equal(cancelled,true);
});
