import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {namespace, originHeaders, MAX_REQUEST_BYTES} from './worker.mjs';

const env = {PUBLIC_ORIGIN:'https://vision.feichuan.ltd', ORIGIN_URL:'https://origin-vision.feichuan.ltd',
  CF_ACCESS_CLIENT_ID:'fixture-id', CF_ACCESS_CLIENT_SECRET:'fixture-secret'};

test('namespace matching never treats /apix as /api', () => {
  assert.equal(namespace('/api', 'api'), true);
  assert.equal(namespace('/api/me', 'api'), true);
  assert.equal(namespace('/apix', 'api'), false);
});
test('origin receives only the fixed credentials, session cookie and trusted scheme', () => {
  const headers = originHeaders(new Request(`${env.PUBLIC_ORIGIN}/api/me`, {headers:{
    'CF-Access-Client-Secret':'attacker', 'X-Forwarded-Proto':'http', Forwarded:'host=attacker',
    Cookie:'CF_Authorization=privileged; port_session=fixture-session; other=secret',
  }}), env);
  assert.equal(headers.get('CF-Access-Client-Secret'), 'fixture-secret');
  assert.equal(headers.get('Cookie'), 'port_session=fixture-session');
  assert.equal(headers.get('Forwarded'), null);
  assert.equal(headers.get('X-Forwarded-Proto'), 'https');
});
test('missing assets, internal paths and namespace roots are not SPA pages', async () => {
  for (const path of ['/assets/missing.js','/_internal/health','/_service']) {
    const response = await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}${path}`), env);
    assert.equal(response.status, 404);
    assert.match(response.headers.get('Content-Type'), /application\/json/);
  }
});
test('wrong Origin and declared oversized uploads never reach the upstream', async () => {
  const wrong = await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/api/chat`, {method:'POST',headers:{Origin:'https://evil.example'}}), env);
  assert.equal(wrong.status, 403);
  const large = await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/api/subjects/1/photos/batch`, {
    method:'POST',headers:{Origin:env.PUBLIC_ORIGIN,'Content-Length':String(MAX_REQUEST_BYTES+1)},
  }),env);
  assert.equal(large.status, 413);
});
test('an offline origin yields one structured error and no write retries', async () => {
  const original = globalThis.fetch; let calls=0;
  globalThis.fetch=async()=>{calls++; throw new Error('offline')};
  try {
    const response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/api/chat`, {method:'POST',headers:{Origin:env.PUBLIC_ORIGIN}}),env);
    assert.equal(response.status,503);
    assert.equal((await response.json()).code,'HOME_UNAVAILABLE');
    assert.equal(calls,1);
  } finally {globalThis.fetch=original}
});
test('application JSON 503 stays an application error; CF HTML becomes a gateway error', async () => {
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async()=>new Response('{"detail":"model unavailable"}',{status:503,headers:{'Content-Type':'application/json'}});
    let response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/api/chat`),env);
    assert.deepEqual(await response.json(),{detail:'model unavailable'});
    globalThis.fetch=async()=>new Response('<html>tunnel offline</html>',{status:530,headers:{'Content-Type':'text/html'}});
    response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/api/me`),env);
    assert.equal((await response.json()).code,'HOME_UNAVAILABLE');
  } finally {globalThis.fetch=original}
});

test('public status caches only bounded health metadata and removes visitor identity', async () => {
  const original = globalThis.fetch, originalCaches = globalThis.caches;
  let saved, probes = 0;
  globalThis.caches = {default:{match:async()=>saved?.clone(),put:async(_key,value)=>{saved=value}}};
  globalThis.fetch = async (url, options) => {
    probes++;
    assert.equal(String(url), `${env.ORIGIN_URL}/_internal/health`);
    assert.equal(options.headers.get('Cookie'), null);
    return Response.json({api:'ready',models:{face:'ready',object:'loading'},camera:'offline',private:'must not escape'});
  };
  try {
    for (let index=0;index<2;index++) {
      const response = await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/_service/status`,{headers:{Cookie:'port_session=private'}}),env);
      const status = await response.json();
      assert.equal(status.home,'reachable'); assert.equal(status.models.object,'loading');
      assert.equal(status.private,undefined); assert.equal(response.headers.get('Cache-Control'),'no-store, no-transform');
    }
    assert.equal(probes,1);
  } finally {globalThis.fetch=original;globalThis.caches=originalCaches}
});

test('SSE is delivered before the stream ends and cancellation reaches upstream', async () => {
  const original = globalThis.fetch; let cancelled=false;
  globalThis.fetch=async()=>new Response(new ReadableStream({
    start(controller){controller.enqueue(new TextEncoder().encode('data: {}\n\n'))},
    cancel(){cancelled=true},
  }),{headers:{'Content-Type':'text/event-stream'}});
  try {
    const response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/api/events/live`),env);
    const reader=response.body.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value),'data: {}\n\n');
    await reader.cancel(); assert.equal(cancelled,true);
  } finally {globalThis.fetch=original}
});
