import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserReleaseVerifier} from './browser-release.mjs';
import {requireCleanRelease,promoteLocal} from './promote.mjs';
const originalFetch=globalThis.fetch;
globalThis.fetch=()=>{throw new Error('REAL_NETWORK_FORBIDDEN');};
after(()=>{globalThis.fetch=originalFetch;});
const sha='a'.repeat(40),origin='https://vision.feichuan.ltd';
const offline=()=>({site:'online',home:'unreachable',api:'unavailable',models:{face:'unknown',object:'unknown'},
  camera:'offline',checked_at:null,age_ms:null,stale:true});
function fixture(options={}){
  let clock=1700000000000,route;const handlers={};
  const state={launches:0,gotos:0,prompts:0,contextClosed:0,browserClosed:0};
  const emitChallenge=()=>handlers.response?.({request:()=>({resourceType:()=>options.challengeKind||'fetch',redirectedFrom:()=>null}),
    url:()=>origin+(options.challengePath||'/_service/status'),status:()=>200,
    headerValue:async name=>{await Promise.resolve();return name==='cf-mitigated'?'challenge':'application/json';}});
  const page={
    on(name,handler){handlers[name]=handler;},
    async goto(url){
      state.gotos++;
      if(options.autoChallenge)emitChallenge();
      for(const [kind,media] of [['script','application/javascript'],['stylesheet','text/css']]){
        handlers.response?.({request:()=>({resourceType:()=>kind,redirectedFrom:()=>null}),
          url:()=>origin+'/assets/'+kind,status:()=>options.assetFailure?404:200,
          headerValue:async name=>name==='content-type'?media:null});
      }
      const headers={'content-type':'text/html; charset=utf-8','x-class-release':options.old?'b'.repeat(40):sha,
        'content-security-policy':"default-src 'self'",...options.root};
      return {status:()=>options.status||200,url:()=>options.redirectUrl||url,request:()=>({redirectedFrom:()=>options.redirected||null}),headerValue:async key=>headers[key]||null};
    },
    async waitForFunction(){if(options.empty)throw new Error('Empty app shell');},
    async evaluate(){return {status:200,media:'application/json',data:offline(),...options.service};},
  };
  const context={async route(_pattern,fn){route=fn;},async newPage(){return page;},
    async close(){state.contextClosed++;}};
  const chromium={async launch(config){
    state.launches++;assert.equal(config.headless,false);assert.equal(config.channel,'msedge');
    assert.equal(config.env.CLOUDFLARE_API_TOKEN,undefined);assert.equal(config.env.GH_TOKEN,undefined);
    assert.equal(config.ignoreHTTPSErrors,undefined);assert.equal(config.proxy,undefined);assert.equal(config.args,undefined);
    return {async newContext(config){assert.equal(config.userAgent,undefined);assert.equal(config.storageState,undefined);return context;},
      async close(){state.browserClosed++;}};
  }};
  const verify=createBrowserReleaseVerifier({chromium,environment:{PATH:'safe-path',CLOUDFLARE_API_TOKEN:'fake-cf',GH_TOKEN:'fake-gh'},
    now:()=>clock,sleep:async ms=>{clock+=ms;},timeoutMs:60000,intervalMs:20000,
    confirm:async()=>{state.prompts++;if(options.challengeDuringConfirm)emitChallenge();return options.confirmed!==false;}});
  return {state,verify,route:()=>route};
}
test('visible installed Edge requires explicit human confirmation and accepts HOME offline',async()=>{
  const f=fixture();const result=await f.verify({origin,sha});
  assert.equal(result.verified,true);assert.equal(result.home,'unreachable');assert.equal(result.operator_confirmed,true);
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,2);assert.equal(f.state.contextClosed,1);assert.equal(f.state.browserClosed,1);
});
test('challenge headers are rejected even if HTTP 200 has correct-looking release headers',async()=>{
  for(const options of [{root:{'cf-mitigated':'challenge'}},{service:{challenge:'challenge'}}]){
    const f=fixture(options);await assert.rejects(f.verify({origin,sha}),/BROWSER_CHALLENGE_REJECTED/);
    assert.equal(f.state.prompts,0);assert.equal(f.state.contextClosed,1);
  }
});
test('wrong release, bad status protocol, empty shell and operator rejection never verify',async()=>{
  for(const options of [{old:true},{status:403},{empty:true},{assetFailure:true},{redirected:true},{service:{media:'text/html'}},
    {service:{data:{site:'online'}}},{confirmed:false}]){
    const f=fixture(options);await assert.rejects(f.verify({origin,sha}));
  }
});
test('restored releases are checked without asking the user to reapprove a rejected candidate',async()=>{
  const f=fixture({confirmed:false});const value=await f.verify({origin,sha,purpose:'rollback'});
  assert.equal(value.verified,true);assert.equal(value.operator_confirmed,false);assert.equal(f.state.prompts,0);
});
test('browser route never posts business writes or fetches foreign origins',async()=>{
  const f=fixture();await f.verify({origin,sha});
  for(const [url,method,expected] of [[origin+'/api/chat','POST','abort'],[origin+'/api/me','GET','abort'],
    ['https://other.invalid/','GET','abort'],[origin+'/assets/main.js','GET','continue']]){
    let action;await f.route()({request:()=>({url:()=>url,method:()=>method}),
      abort:async()=>{action='abort';},continue:async()=>{action='continue';}});
    assert.equal(action,expected);
  }
});
test('local controller refuses noninteractive or CI contexts before loading any candidate',async()=>{
  let loaded=false;
  await assert.rejects(promoteLocal({env:{CI:'true'},input:{isTTY:true},output:{isTTY:true},
    load:async()=>{loaded=true;}}),/LOCAL_INTERACTIVE_BROWSER_REQUIRED/);
  await assert.rejects(promoteLocal({env:{},input:{isTTY:false},output:{isTTY:true},
    load:async()=>{loaded=true;}}),/LOCAL_INTERACTIVE_BROWSER_REQUIRED/);
  assert.equal(loaded,false);
});
test('local controller rejects wrong source SHA, mixed WIP and wrong origin',()=>{
  const git=(head,status='',remote='https://github.com/lizhengyi3003/linlang-vision-frontend.git')=>(...args)=>
    args[0]==='rev-parse'?head:args[0]==='status'?status:remote;
  assert.doesNotThrow(()=>requireCleanRelease(sha,{git:git(sha)}));
  for(const get of [git('b'.repeat(40)),git(sha,' M src/App.vue'),git(sha,'','https://training.invalid/repo')]){
    assert.throws(()=>requireCleanRelease(sha,{git:get}),/LOCAL_CHECKOUT_NOT_EXACT_CLEAN_RELEASE/);
  }
});


test('automatic fetch, favicon, image and font challenges are observed before filtering assets',async()=>{
  for(const [kind,path] of [['fetch','/_service/status'],['image','/favicon.ico'],['image','/assets/icon.png'],['font','/assets/font.woff2']]){
    const f=fixture({autoChallenge:true,challengeKind:kind,challengePath:path});
    await assert.rejects(f.verify({origin,sha}),/BROWSER_CHALLENGE_REJECTED/);assert.equal(f.state.prompts,0);
  }
});
test('a challenge arriving during human review cannot be hidden by a later normal explicit probe',async()=>{
  const f=fixture({challengeDuringConfirm:true});await assert.rejects(f.verify({origin,sha}),/BROWSER_CHALLENGE_REJECTED/);
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,1);assert.equal(f.state.contextClosed,1);
});
