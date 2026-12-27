import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker, {namespace, originHeaders} from './worker.mjs';
import * as entry from './worker.mjs';

const UPLOAD_LIMIT_BYTES = 64 * 1024 * 1024;

test('the Worker entry exports only handlers and callable helpers', () => {
  assert.equal(typeof entry.default.fetch, 'function');
  for (const [name, value] of Object.entries(entry)) {
    if (name !== 'default') assert.equal(typeof value, 'function', name);
  }
});

const env = {PUBLIC_ORIGIN:'https://vision.feichuan.ltd', ORIGIN_URL:'https://origin-vision.feichuan.ltd',
  CF_ACCESS_CLIENT_ID:'fixture-id', CF_ACCESS_CLIENT_SECRET:'fixture-secret'};
const serverRenderedEnv = {...env, ORIGIN_APP_PROFILE:'server-rendered', FRONTEND_RELEASE:'a'.repeat(40)};
const nonceCsp = "default-src 'self'; script-src 'self' 'nonce-AbCdEf0123456789+/=='; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const shellHtml = '<!doctype html><html><head><link rel="stylesheet" href="/assets/app-fixture.css"></head><body><div id="app"></div><script type="module" src="/assets/app-fixture.js"></script></body></html>';
function shellFixture(upstream = async () => { throw new Error('origin offline'); }) {
  const calls = {origin:[], assets:[]};
  const local = {...serverRenderedEnv, ASSETS:{async fetch(request) {
    calls.assets.push(request);
    const path = new URL(request.url).pathname;
    if (path === '/') return new Response(request.method === 'HEAD' ? null : shellHtml,
      {headers:{'Content-Type':'text/html; charset=utf-8','Set-Cookie':'other=never-export'}});
    if (path === '/assets/app-fixture.js' || path === '/assets/app-fixture.css') {
      return new Response(path.endsWith('.js') ? 'export const ready=true;' : 'body{color:teal}',
        {headers:{'Content-Type':path.endsWith('.js')?'text/javascript':'text/css'}});
    }
    return new Response('missing', {status:404});
  }}};
  const fetch = async (url, options) => { calls.origin.push({url:String(url),options}); return upstream(url,options); };
  const request = (path='/', init={}) => new Request(`${env.PUBLIC_ORIGIN}${path}`,
    {...init,headers:{Accept:'text/html',...init.headers}});
  return {local,calls,fetch,request};
}

test('independent shell cold navigation survives origin loss and its JS/CSS remain local', async () => {
  const f=shellFixture(), original=globalThis.fetch;
  globalThis.fetch=f.fetch;
  try {
    const response=await worker.fetch(f.request('/?return=private-value',{headers:{
      Cookie:'smuggling_session=private-session',Authorization:'Bearer private-token',
      'If-None-Match':'private-cache','CF-Access-Client-Secret':'spoofed',
    }}),f.local);
    assert.equal(response.status,200);
    assert.equal(await response.text(),shellHtml);
    assert.equal(response.headers.get('X-Class-Release'),serverRenderedEnv.FRONTEND_RELEASE);
    assert.equal(response.headers.get('X-Class-App-Profile'),'vue');
    assert.equal(response.headers.get('X-Class-Fallback'),'origin-unavailable');
    assert.equal(response.headers.get('Cache-Control'),'no-store, no-transform');
    assert.match(response.headers.get('Content-Security-Policy'),/script-src 'self'/);
    assert.equal(response.headers.has('Set-Cookie'),false);
    assert.equal(f.calls.assets[0].url,env.PUBLIC_ORIGIN+'/');
    assert.deepEqual([...f.calls.assets[0].headers.keys()],['accept']);
    for(const path of ['/assets/app-fixture.js','/assets/app-fixture.css']) {
      const asset=await worker.fetch(new Request(env.PUBLIC_ORIGIN+path),f.local);
      assert.equal(asset.status,200);assert.doesNotMatch(asset.headers.get('Content-Type'),/html/);
    }
    assert.equal(f.calls.origin.length,1);
  } finally {globalThis.fetch=original;}
});

test('independent shell keeps deep navigation and HEAD local only during outages and recovers without stale content', async () => {
  let healthy=false;
  const f=shellFixture(async()=>healthy?new Response('<html>healthy Jinja</html>',{headers:{'Content-Type':'text/html','Content-Security-Policy':nonceCsp}}):Response.json({code:'HOME_UNAVAILABLE'},{status:503}));
  const original=globalThis.fetch;globalThis.fetch=f.fetch;
  try {
    for(const path of ['/','/login?next=%2Fadmin','/admin','/admin/users?filter=enabled','/big-screen']){
      const request=f.request(path),response=await worker.fetch(request,f.local);
      assert.equal(response.status,200);assert.equal(await response.text(),shellHtml);
      assert.equal(request.url,env.PUBLIC_ORIGIN+path);assert.equal(response.headers.get('Location'),null);
    }
    const head=await worker.fetch(f.request('/admin',{method:'HEAD'}),f.local);
    assert.equal(head.status,200);assert.equal(await head.text(),'');
    healthy=true;const recovered=await worker.fetch(f.request('/login'),f.local);
    assert.equal(await recovered.text(),'<html>healthy Jinja</html>');
    assert.equal(recovered.headers.get('X-Class-App-Profile'),'server-rendered');
    assert.equal(recovered.headers.get('X-Class-Fallback'),null);assert.equal(f.calls.assets.length,6);
  } finally {globalThis.fetch=original;}
});

test('independent shell accepts upstream HTML/JSON 5xx but never authentication, challenge, bad CSP or foreign redirect', async () => {
  const original=globalThis.fetch;
  try {
    for(const status of [500,502,503,504,530]){
      const f=shellFixture(async()=>new Response('unavailable',{status,headers:{'Content-Type':'text/html'}}));globalThis.fetch=f.fetch;
      assert.equal((await worker.fetch(f.request(),f.local)).status,200);assert.equal(f.calls.assets.length,1);
    }
    for(const make of [()=>Response.json({detail:'Unauthorized'},{status:401}),()=>Response.json({detail:'Forbidden'},{status:403}),
      ()=>new Response('challenge',{status:503,headers:{'cf-mitigated':'challenge'}}),
      ()=>new Response(null,{status:302,headers:{Location:'https://other.invalid/'}}),
      ()=>new Response('<html>unsafe</html>',{headers:{'Content-Type':'text/html'}})]){
      const f=shellFixture(async()=>make());globalThis.fetch=f.fetch;
      const response=await worker.fetch(f.request(),f.local);
      assert.notEqual(response.status,200);assert.equal(f.calls.assets.length,0);
    }
  } finally {globalThis.fetch=original;}
});

test('independent shell bounds navigation timeout even when origin ignores abort and discards its late response', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let finish,cancelled=0;const f=shellFixture(()=>new Promise(resolve=>{finish=resolve;})),original=globalThis.fetch;
  globalThis.fetch=f.fetch;
  try {
    const pending=worker.fetch(f.request(),f.local);t.mock.timers.tick(2001);
    const response=await pending;assert.equal(response.status,200);assert.equal(f.calls.origin.length,1);
    finish(new Response(new ReadableStream({cancel(){cancelled++;}})));
    await new Promise(resolve=>setImmediate(resolve));assert.equal(cancelled,1);
    assert.equal(f.calls.assets.length,1);
  } finally {globalThis.fetch=original;}
});

test('independent shell client cancellation never loads local content or retries the origin', async () => {
  const controller=new AbortController(),f=shellFixture(()=>new Promise(()=>{})),original=globalThis.fetch;globalThis.fetch=f.fetch;
  try {
    const pending=worker.fetch(f.request('/',{signal:controller.signal}),f.local);controller.abort();
    assert.equal((await pending).status,503);assert.equal(f.calls.assets.length,0);assert.equal(f.calls.origin.length,1);
  } finally {globalThis.fetch=original;}
});

test('independent shell excludes API, WS, SSE, writes, non-HTML requests and missing static paths', async () => {
  const f=shellFixture(),original=globalThis.fetch;globalThis.fetch=f.fetch;
  try {
    for(const [path,init] of [['/api/health',{}],['/api/chat',{method:'POST',headers:{Origin:env.PUBLIC_ORIGIN}}],
      ['/ws/office',{headers:{Origin:env.PUBLIC_ORIGIN,Upgrade:'websocket'}}],['/api/events',{headers:{Accept:'text/event-stream'}}],
      ['/static/missing.js',{}],['/admin/missing.css',{}],['/',{headers:{Accept:'application/json'}}],['/login',{method:'POST'}]]){
      const response=await worker.fetch(f.request(path,init),f.local);assert.notEqual(response.status,200);
      assert.match(response.headers.get('Content-Type'),/application\/json/);
    }
    assert.equal(f.calls.assets.length,0);
    for(const path of ['/assets/missing.js','/assets/missing.css']){
      const response=await worker.fetch(f.request(path),f.local);assert.equal(response.status,404);
      assert.doesNotMatch(await response.text(),/<html|id="app"/);
    }
    f.local.ASSETS.fetch=async()=>new Response(shellHtml,{headers:{'Content-Type':'text/html'}});
    assert.equal((await worker.fetch(f.request('/assets/missing.js'),f.local)).status,404);
  } finally {globalThis.fetch=original;}
});

test('independent shell missing, failed or challenged Assets stays unavailable without forwarding visitor data', async () => {
  const f=shellFixture(),original=globalThis.fetch;globalThis.fetch=f.fetch;
  try {
    for(const local of [{...f.local,ASSETS:undefined},{...f.local,FRONTEND_RELEASE:undefined},
      {...f.local,ASSETS:{fetch:async()=>new Response(shellHtml,{headers:{'Content-Type':'text/html','cf-mitigated':'challenge'}})}},
      {...f.local,ASSETS:{fetch:async()=>{throw new Error('unavailable');}}}]){
      assert.equal((await worker.fetch(f.request(),local)).status,503);
    }
  } finally {globalThis.fetch=original;}
});

test('namespace matching never treats /apix as /api', () => {
  assert.equal(namespace('/api', 'api'), true);
  assert.equal(namespace('/api/me', 'api'), true);
  assert.equal(namespace('/apix', 'api'), false);
});
test('metadata explicitly binds the server-rendered profile and runs the Worker first for its routes', async () => {
  const metadata=JSON.parse(await readFile(new URL('./metadata.json',import.meta.url),'utf8'));
  assert.equal(metadata.bindings.find(binding=>binding.name==='ORIGIN_APP_PROFILE')?.text,'server-rendered');
  const first=metadata.assets.config.run_worker_first;
  for(const route of ['/','/login','/admin','/admin/*','/big-screen','/static','/static/*','/api','/api/*','/ws','/ws/*','/_service','/_service/*']) {
    assert.equal(first.includes(route),true,`missing run_worker_first ${route}`);
  }
});
test('origin receives only the fixed credentials, session cookie and trusted scheme', () => {
  const headers = originHeaders(new Request(`${env.PUBLIC_ORIGIN}/api/me`, {headers:{
    'CF-Access-Client-Secret':'attacker', 'X-Forwarded-Proto':'http', Forwarded:'host=attacker',
    Cookie:'CF_Authorization=privileged; port_session=fixture-session; smuggling_session=fixture-smuggling; other=secret',
  }}), env);
  assert.equal(headers.get('CF-Access-Client-Secret'), 'fixture-secret');
  assert.equal(headers.get('Cookie'), 'port_session=fixture-session; smuggling_session=fixture-smuggling');
  assert.equal(headers.get('Forwarded'), null);
  assert.equal(headers.get('X-Forwarded-Proto'), 'https');
});

test('server-rendered profile proxies only explicit pages and static paths with a release marker', async () => {
  const original = globalThis.fetch; const seen=[];
  globalThis.fetch = async (url, options) => {
    seen.push({url:String(url), options});
    if (new URL(url).pathname === '/') return new Response(null,{status:302,headers:{Location:'/login'}});
    const headers = new Headers({'Content-Type':new URL(url).pathname.startsWith('/static/')?'text/javascript':'text/html',
      'Content-Security-Policy':nonceCsp});
    headers.append('Set-Cookie','port_session=legacy; Path=/; HttpOnly');
    headers.append('Set-Cookie','smuggling_session=current; Path=/; Secure; HttpOnly');
    headers.append('Set-Cookie','other_cookie=private; Path=/');
    headers.append('Set-Cookie','smuggling_session=domain-cookie; Domain=origin-vision.feichuan.ltd; Path=/');
    return new Response('server-rendered',{status:200,headers});
  };
  try {
    const root = await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/`),serverRenderedEnv);
    assert.equal(root.status,302); assert.equal(root.headers.get('Location'),'/login');
    assert.equal(root.headers.get('X-Class-Release'),'a'.repeat(40));
    const page = await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/admin/users`),serverRenderedEnv);
    assert.equal(page.status,200); assert.equal(page.headers.get('Content-Security-Policy'),nonceCsp);
    assert.equal(page.headers.get('X-Class-Release'),'a'.repeat(40));
    assert.equal(page.headers.get('X-Class-App-Profile'),'server-rendered');
    assert.deepEqual(page.headers.getSetCookie(),[
      'port_session=legacy; Path=/; HttpOnly; Secure',
      'smuggling_session=current; Path=/; Secure; HttpOnly',
    ]);
    const asset = await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/static/js/base.js`),serverRenderedEnv);
    assert.equal(asset.status,200); assert.equal(asset.headers.get('X-Class-Release'),'a'.repeat(40));
    const head = await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/login`,{method:'HEAD'}),serverRenderedEnv);
    assert.equal(head.status,200);
    assert.deepEqual(seen.map(item=>new URL(item.url).pathname),['/','/admin/users','/static/js/base.js','/login']);
    assert.equal(seen[3].options.method,'HEAD');
    assert.equal(seen.every(item=>item.options.headers.get('CF-Access-Client-Id')==='fixture-id'),true);
  } finally {globalThis.fetch=original}
});

test('server-rendered HTML fails closed without a safe nonce CSP or valid release binding', async () => {
  const original=globalThis.fetch;
  globalThis.fetch=async()=>new Response('<html>page</html>',{headers:{'Content-Type':'text/html','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'"}});
  try {
    let response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/login`),serverRenderedEnv);
    assert.equal(response.status,502); assert.equal((await response.json()).code,'ORIGIN_CSP_UNAVAILABLE');
    response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/login`),{...serverRenderedEnv,FRONTEND_RELEASE:undefined});
    assert.equal(response.status,503); assert.equal((await response.json()).code,'ORIGIN_RELEASE_UNAVAILABLE');
  } finally {globalThis.fetch=original}
});

test('server-rendered redirects must stay on the public origin', async () => {
  const original=globalThis.fetch;
  globalThis.fetch=async()=>new Response('{"redirect":"bad"}',{status:302,headers:{Location:'https://attacker.example/login','Content-Type':'application/json'}});
  try {
    const response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/`),serverRenderedEnv);
    assert.equal(response.status,503); assert.equal((await response.json()).code,'ORIGIN_AUTH_ERROR');
  } finally {globalThis.fetch=original}
});

test('server-rendered health maps bounded application health into the public schema', async () => {
  const originalFetch=globalThis.fetch, originalCaches=globalThis.caches;
  let saved,requested;
  globalThis.caches={default:{match:async()=>saved?.clone(),put:async(_key,value)=>{saved=value}}};
  globalThis.fetch=async(url,options)=>{
    requested={url:String(url),options};
    return Response.json({status:'ok',models:{yunet:{ready:true,file_path:'must-not-escape'},
      modes:{static_image:{ready:true},flow:{ready:false}}},private:'must-not-escape'});
  };
  try {
    const response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/_service/status`,{headers:{Cookie:'smuggling_session=private'}}),serverRenderedEnv);
    const data=await response.json();
    assert.equal(requested.url,`${env.ORIGIN_URL}/api/health`); assert.equal(requested.options.headers.get('Cookie'),null);
    assert.equal(data.api,'ready'); assert.equal(data.home,'reachable');
    assert.deepEqual(data.models,{face:'ready',object:'ready'}); assert.equal(data.camera,'unknown');
    assert.equal(data.private,undefined); assert.equal(JSON.stringify(data).includes('must-not-escape'),false);
  } finally {globalThis.fetch=originalFetch;globalThis.caches=originalCaches}
});

test('oversized server-rendered health falls back without exposing payload', async () => {
  const originalFetch=globalThis.fetch, originalCaches=globalThis.caches;
  let saved;
  globalThis.caches={default:{match:async()=>saved?.clone(),put:async(_key,value)=>{saved=value}}};
  globalThis.fetch=async()=>new Response('x'.repeat(4097),{headers:{'Content-Type':'application/json'}});
  try {
    const response=await worker.fetch(new Request(`${env.PUBLIC_ORIGIN}/_service/status`),serverRenderedEnv);
    const data=await response.json();
    assert.equal(data.home,'unreachable'); assert.equal(data.api,'unavailable');
    assert.deepEqual(data.models,{face:'unknown',object:'unknown'});
  } finally {globalThis.fetch=originalFetch;globalThis.caches=originalCaches}
});

test('WebSocket 101 and its socket are forwarded through the existing origin', async () => {
  const originalFetch=globalThis.fetch, OriginalResponse=globalThis.Response;
  const socket={send(){},close(){}}; let forwarded;
  class EdgeResponse extends OriginalResponse {
    constructor(body,init={}) {
      if(init.status===101) return {status:101,webSocket:init.webSocket,headers:new Headers(init.headers)};
      super(body,init);
    }
  }
  globalThis.Response=EdgeResponse;
  globalThis.fetch=async(url,options)=>{
    forwarded={url:String(url),options};
    return {status:101,webSocket:socket,headers:new Headers({'Set-Cookie':'smuggling_session=s; Path=/; Secure'})};
  };
  try {
    const request={url:`${env.PUBLIC_ORIGIN}/ws/cameras/laptop/ingest`,method:'GET',
      headers:new Headers({Origin:env.PUBLIC_ORIGIN,Upgrade:'websocket',Cookie:'smuggling_session=ws; other=no'}),
      signal:new AbortController().signal,body:null};
    const response=await worker.fetch(request,env);
    assert.equal(response.status,101); assert.equal(response.webSocket,socket);
    assert.equal(new URL(forwarded.url).pathname,'/ws/cameras/laptop/ingest');
    assert.equal(forwarded.options.headers.get('Cookie'),'smuggling_session=ws');
    assert.equal(forwarded.options.headers.get('Origin'),env.PUBLIC_ORIGIN);
    assert.equal(forwarded.options.headers.has('token'),false);
  } finally {globalThis.fetch=originalFetch;globalThis.Response=OriginalResponse}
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
    method:'POST',headers:{Origin:env.PUBLIC_ORIGIN,'Content-Length':String(UPLOAD_LIMIT_BYTES+1)},
  }),env);
  assert.equal(large.status, 413);
});
test('an upload declared at the 64 MiB limit is forwarded once', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ok:true}); };
  try {
    const response = await worker.fetch(new Request(env.PUBLIC_ORIGIN + '/api/subjects/1/photos/batch', {
      method:'POST',headers:{Origin:env.PUBLIC_ORIGIN,'Content-Length':String(UPLOAD_LIMIT_BYTES)},
    }),env);
    assert.equal(response.status, 200);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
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
