import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserReleaseVerifier,safeOriginalError,safeBrowserDiagnostic} from './browser-release.mjs';
import {requireCleanRelease,promoteLocal,confirmVisibleRelease} from './promote.mjs';
const originalFetch=globalThis.fetch;
globalThis.fetch=()=>{throw new Error('REAL_NETWORK_FORBIDDEN');};
after(()=>{globalThis.fetch=originalFetch;});
const sha='a'.repeat(40),origin='https://vision.feichuan.ltd';
const baselineId='11111111-1111-4111-8111-111111111111';
const shellCsp="default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const offline=()=>({site:'online',home:'unreachable',api:'unavailable',models:{face:'unknown',object:'unknown'},
  camera:'offline',checked_at:null,age_ms:null,stale:true});
function fixture(options={}){
  let clock=1700000000000,route;const handlers={};
  const state={launches:0,gotos:0,urls:[],prompts:0,contextClosed:0,browserClosed:0};
  const emitChallenge=()=>handlers.response?.({request:()=>({resourceType:()=>options.challengeKind||'fetch',redirectedFrom:()=>null}),
    url:()=>origin+(options.challengePath||'/_service/status'),status:()=>200,
    headerValue:async name=>{await Promise.resolve();return name==='cf-mitigated'?'challenge':'application/json';}});
  const page={
    on(name,handler){handlers[name]=handler;},
    async goto(url){
      state.gotos++;state.urls.push(url);
      if(options.gotoError)throw options.gotoError(state.gotos);
      if(options.autoChallenge)emitChallenge();
      if(options.serverRendered===true&&state.gotos===1){
        const rootRequest={url:()=>url,redirectedFrom:()=>null};
        const finalUrl=options.rootDirect?url:origin+'/login';
        const finalRequest={url:()=>finalUrl,redirectedFrom:()=>options.rootDirect?null:rootRequest};
        for(const resource of [
          ['script','/static/vendor/bootstrap.bundle.min.js','application/javascript'],
          ['script','/static/js/base.js','application/javascript'],
          ['stylesheet','/static/css/site.css','text/css'],
        ]){
          const [kind,path,media]=resource,body=new TextEncoder().encode('synthetic static body '+path);
          if(path===options.missingStatic)continue;
          handlers.response?.({request:()=>({resourceType:()=>kind,redirectedFrom:()=>null}),url:()=>origin+path,
            status:()=>path===options.badStatic?404:200,body:async()=>path===options.emptyStatic?new Uint8Array():body,
            headerValue:async name=>name==='content-type'?media:name==='content-length'?String(body.length):null});
        }
        const headers={'content-type':'text/html; charset=utf-8','x-class-release':options.old?'b'.repeat(40):sha,
          'x-class-app-profile':options.profileMarker===undefined?'server-rendered':options.profileMarker,
          'content-security-policy':"default-src 'self'",...options.root};
        return {status:()=>200,url:()=>options.rootUrl||finalUrl,request:()=>finalRequest,
          headerValue:async key=>headers[key]||null};
      }
      if(options.serverRendered===true&&state.gotos===2){
        const adminUrl=origin+'/admin',loginUrl=origin+'/login';
        const adminRequest={url:()=>adminUrl,redirectedFrom:()=>null};
        const loginRequest={url:()=>loginUrl,redirectedFrom:()=>adminRequest};
        const forbidden=options.adminMode==='forbidden';
        return {status:()=>forbidden?403:options.adminMode==='open'?200:200,
          url:()=>forbidden||options.adminMode==='open'?adminUrl:loginUrl,
          request:()=>forbidden||options.adminMode==='open'?adminRequest:loginRequest,
          headerValue:async name=>name==='content-type'?(forbidden?'application/json':'text/html'):
            name==='x-class-release'?sha:name==='x-class-app-profile'?'server-rendered':name==='content-security-policy'?"default-src 'self'":null};
      }
      for(const [kind,media] of [['script','application/javascript'],['stylesheet','text/css']]){
        const bytes=new TextEncoder().encode('synthetic local asset '+kind);
        handlers.response?.({request:()=>({resourceType:()=>kind,redirectedFrom:()=>null}),
          url:()=>origin+'/assets/'+kind,status:()=>options.assetFailure?404:200,
          body:async()=>options.emptyVueAsset?new Uint8Array():bytes,
          headerValue:async name=>name==='content-type'?media:name==='content-length'?String(bytes.length):null});
      }
      const headers={'content-type':'text/html; charset=utf-8','x-class-release':options.old?'b'.repeat(40):sha,
        'content-security-policy':"default-src 'self'",...options.root};
      return {status:()=>options.status||200,url:()=>options.redirectUrl||url,request:()=>({redirectedFrom:()=>options.redirected||null}),headerValue:async key=>headers[key]||null};
    },
    async waitForFunction(){if(options.empty)throw new Error('Empty app shell');},
    async evaluate(_fn,arg){
      if(arg?.kind==='gateway-error')return options.gatewayCode||'HOME_UNAVAILABLE';
      if(arg?.kind==='independent-shell')return options.shellContent||{public_shell:true,navigation:true,login:true};
      if(arg===undefined)return options.login||{form_id:'loginForm',username_field:true,password_field:true,password_type:'password',
        submit_control:true,heading:true,body_content:true,inline_scripts_nonce:true,
        static_paths:['/static/vendor/bootstrap.bundle.min.js','/static/js/base.js','/static/css/site.css']};
      if(options.pageErrorDuringStatus)handlers.pageerror?.(new Error('synthetic-status-pageerror'));
      if(options.statusError)throw options.statusError;return {status:200,media:'application/json',data:offline(),...options.service};
    },
  };
  const context={async route(_pattern,fn){route=fn;},async newPage(){return page;},
    async close(){state.contextClosed++;if(options.contextCloseError)throw options.contextCloseError;}};
  const chromium={async launch(config){
    state.launches++;assert.equal(config.headless,false);assert.equal(config.channel,'msedge');
    assert.equal(config.env.CLOUDFLARE_API_TOKEN,undefined);assert.equal(config.env.GH_TOKEN,undefined);
    assert.equal(config.ignoreHTTPSErrors,undefined);assert.equal(config.proxy,undefined);assert.equal(config.args,undefined);
    return {async newContext(config){assert.equal(config.userAgent,undefined);assert.equal(config.storageState,undefined);return context;},
      async close(){state.browserClosed++;if(options.browserCloseError)throw options.browserCloseError;}};
  }};
  const environment={PATH:'safe-path',CLOUDFLARE_API_TOKEN:'fake-cf',GH_TOKEN:'fake-gh'};
  if(Object.hasOwn(options,'profile'))environment.CLASS_RELEASE_BROWSER_PROFILE=options.profile;
  if(Object.hasOwn(options,'recoveryBaseline'))environment.CLASS_RELEASE_RECOVERY_BASELINE=options.recoveryBaseline;
  const verify=createBrowserReleaseVerifier({chromium,environment,
    now:()=>clock,sleep:async ms=>{clock+=ms;},timeoutMs:60000,intervalMs:20000,
    onDiagnostic:options.onDiagnostic,
    getOperatorState:options.getOperatorState,
    confirm:async request=>{state.prompts++;if(options.confirmError)throw options.confirmError;if(options.challengeDuringConfirm)emitChallenge();
      return options.confirm?options.confirm(request):options.confirmed!==false;}});
  return {state,verify,route:()=>route,advance:ms=>{clock+=ms;}};
}

test('independent shell browser explicitly verifies healthy Jinja and complete offline Vue without inventing backend readiness',async()=>{
  const jinja=fixture({profile:'server-rendered-shell',serverRendered:true});
  assert.equal((await jinja.verify({origin,sha,purpose:'independent-review'})).verified,true);
  const f=fixture({profile:'server-rendered-shell',root:{'x-class-app-profile':'vue','x-class-fallback':'origin-unavailable','content-security-policy':shellCsp}});
  const result=await f.verify({origin,sha,purpose:'independent-review'});
  assert.equal(result.verified,true);assert.equal(result.home,'unreachable');assert.equal(result.api,'unavailable');
  assert.equal(result.site_profile,'vue-fallback');assert.equal(result.backend_ready,false);
  assert.deepEqual(result.shell_checks,{public_shell:true,navigation:true,login:true});
  assert.equal(result.review_checks.no_page_error,true);assert.equal(f.state.prompts,0);
});

test('independent shell browser rejects unmarked, unsafe, incomplete or falsely healthy fallback',async()=>{
  const root={'x-class-app-profile':'vue','x-class-fallback':'origin-unavailable','content-security-policy':shellCsp};
  for(const options of [{root:{...root,'x-class-fallback':''}},{root:{...root,'content-security-policy':"script-src 'unsafe-inline'"}},
    {shellContent:{public_shell:true,navigation:false,login:true}},{service:{data:{...offline(),home:'reachable',api:'ready'}}},
    {assetFailure:true},{emptyVueAsset:true},{old:true},{pageErrorDuringStatus:true},{autoChallenge:true}]){
    const f=fixture({profile:'server-rendered-shell',root,...options});
    await assert.rejects(f.verify({origin,sha,purpose:'independent-review'}));assert.equal(f.state.prompts,0);
  }
  const normal=fixture({profile:'server-rendered',root});
  await assert.rejects(normal.verify({origin,sha,purpose:'preflight'}));
});

test('degraded baseline is an explicit exact-deployment observation and never a verified page or approval',async()=>{
  for(const purpose of ['preflight','rollback']){
    const f=fixture({profile:'server-rendered-shell',recoveryBaseline:baselineId,status:503,root:{'content-type':'application/json'}});
    const result=await f.verify({origin,sha,purpose,previousDeploymentId:baselineId});
    assert.equal(result.verified,false);assert.equal(result.operator_confirmed,false);assert.equal(result.review_checks,undefined);
    assert.deepEqual(result.baseline_observation,{kind:'origin-unavailable',deployment_id:baselineId,expected_release:sha,
      root_status:503,gateway_code:'HOME_UNAVAILABLE',status_json:true,no_challenge:true,no_page_error:true,release_header_verified:false});
    assert.equal(result.home,'unreachable');assert.equal(result.api,'unavailable');assert.equal(f.state.prompts,0);
  }
});

test('degraded baseline never permits ordinary profiles, promotion, foreign targets, auth, challenge or script errors',async()=>{
  for(const options of [{profile:'server-rendered'},{recoveryBaseline:undefined},{gatewayCode:'ORIGIN_AUTH_ERROR'},
    {status:401},{redirected:true},{autoChallenge:true},{pageErrorDuringStatus:true},
    {service:{data:{...offline(),home:'reachable',api:'ready'}}}]){
    const f=fixture({profile:'server-rendered-shell',recoveryBaseline:baselineId,status:503,root:{'content-type':'application/json'},...options});
    await assert.rejects(f.verify({origin,sha,purpose:'preflight',previousDeploymentId:baselineId}));
  }
  for(const purpose of ['promotion','independent-review']){
    const f=fixture({profile:'server-rendered-shell',recoveryBaseline:baselineId,status:503,root:{'content-type':'application/json'}});
    await assert.rejects(f.verify({origin,sha,purpose,previousDeploymentId:baselineId}));assert.equal(f.state.prompts,0);
  }
  const wrong=fixture({profile:'server-rendered-shell',recoveryBaseline:baselineId,status:503});
  await assert.rejects(wrong.verify({origin,sha,purpose:'preflight',previousDeploymentId:'22222222-2222-4222-8222-222222222222'}));
});

test('independent shell observations reject getters and boxed recovery identity without executing hooks',async()=>{
  let hooks=0;const hostile={get public_shell(){hooks++;throw new Error('synthetic-private-shell');}},boxed=new String(baselineId);
  boxed.toJSON=()=>{hooks++;throw new Error('synthetic-private-identity');};
  const root={'x-class-app-profile':'vue','x-class-fallback':'origin-unavailable','content-security-policy':shellCsp};
  const f=fixture({profile:'server-rendered-shell',root,shellContent:hostile});
  await assert.rejects(f.verify({origin,sha,purpose:'independent-review'}));
  const bad=fixture({profile:'server-rendered-shell',recoveryBaseline:boxed});
  await assert.rejects(bad.verify({origin,sha,purpose:'preflight',previousDeploymentId:baselineId}));
  assert.equal(hooks,0);assert.equal(bad.state.launches,0);
});

test('15-minute confirmation: the human gets the full budget independently of the machine deadline',async()=>{
  let offered,preparationDelayed=false;const f=fixture({onDiagnostic:d=>{if(d.stage==='page'&&!preparationDelayed){preparationDelayed=true;f.advance(45000);}},
    confirm:async request=>{offered=request.timeoutMs;f.advance(11*60000);return true;}});
  const result=await f.verify({origin,sha});
  assert.equal(offered,15*60000);assert.ok(offered>10*60000);
  assert.equal(result.verified,true);assert.equal(result.operator_confirmed,true);
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,2);
});

test('15-minute confirmation: rejection after eleven minutes stays one rejection, not machine timeout',async()=>{
  const f=fixture({confirm:async()=>{f.advance(11*60000);return false;}});
  await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.code,'BROWSER_OPERATOR_REJECTED');assert.equal(error.browserDiagnostic.operator_state,'rejected');
    assert.equal(error.browserDiagnostic.deadline_exhausted,false);return true;
  });
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,1);
});

test('15-minute confirmation: actual helper timeout remains separate from the machine budget',async()=>{
  const f=fixture({getOperatorState:()=> 'input_timeout',confirm:async request=>{
    f.advance(request.timeoutMs);const error=new Error('synthetic-input-abort');error.name='AbortError';throw error;
  }});
  await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.browserDiagnostic.operator_state,'input_timeout');
    assert.equal(error.browserDiagnostic.deadline_exhausted,false);return true;
  });
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,1);
});

test('15-minute confirmation: final machine checks retain a short finite budget after long review',async()=>{
  const options={confirm:async()=>{f.advance(14*60000);options.gotoError=()=>{f.advance(60001);return new Error('synthetic-post-confirm-network-failure');};return true;}};
  const f=fixture(options);
  await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.browserDiagnostic.after_confirmation,true);
    assert.equal(error.browserDiagnostic.operator_state,'confirmed');assert.equal(error.browserDiagnostic.deadline_exhausted,true);return true;
  });
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,2);
});

test('15-minute confirmation: challenge remains sticky across an eleven-minute human review',async()=>{
  const f=fixture({challengeDuringConfirm:true,confirm:async()=>{f.advance(11*60000);return true;}});
  await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.code,'BROWSER_CHALLENGE_REJECTED');assert.equal(error.browserDiagnostic.challenge_seen,true);return true;
  });
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,1);
});

test('15-minute confirmation: the total machine-human-final ceiling never resets at completion',async()=>{
  let preparationDelayed=false;const f=fixture({
    onDiagnostic:d=>{if(d.stage==='page'&&!preparationDelayed){preparationDelayed=true;f.advance(59000);}
      if(d.stage==='complete')f.advance(65000);},
    confirm:async()=>{f.advance(15*60000);return true;},
  });
  await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.code,'BROWSER_CHECK_TIMEOUT');assert.equal(error.browserDiagnostic.stage,'complete');
    assert.equal(error.browserDiagnostic.deadline_exhausted,true);assert.equal(error.browserDiagnostic.operator_state,'confirmed');return true;
  });
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,2);
});
test('visible installed Edge requires explicit human confirmation and accepts HOME offline',async()=>{
  const f=fixture();const result=await f.verify({origin,sha});
  assert.equal(result.verified,true);assert.equal(result.home,'unreachable');assert.equal(result.operator_confirmed,true);
  assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,2);assert.equal(f.state.contextClosed,1);assert.equal(f.state.browserClosed,1);
});
test('server-rendered profile verifies release-bound login, same-origin static bodies, protected admin and bounded status',async()=>{
  for(const adminMode of ['redirect','forbidden']){
    const f=fixture({profile:'server-rendered',serverRendered:true,adminMode});
    const result=await f.verify({origin,sha,purpose:'independent-review'});
    assert.equal(result.verified,true);assert.deepEqual(result.server_rendered_checks,
      {login_form:true,admin_protected:true,static_assets:true});
    assert.deepEqual(result.review_checks,{root_200:true,release_header:true,status_json:true,assets:true,no_challenge:true,no_page_error:true});
    assert.deepEqual(f.state.urls,[origin+'/?release_probe='+sha,origin+'/admin']);assert.equal(f.state.prompts,0);
  }
  const direct=fixture({profile:'server-rendered',serverRendered:true,rootDirect:true});
  const directResult=await direct.verify({origin,sha,purpose:'preflight'});
  assert.equal(directResult.server_rendered_checks.login_form,true);assert.equal(direct.state.urls[0],origin+'/?release_probe='+sha);
});
test('server-rendered profile remains opt-in and old Vue preflight/rollback use the unchanged verifier',async()=>{
  for(const purpose of ['preflight','rollback']){
    const f=fixture({profile:'server-rendered'}); // legacy Vue response has no profile marker
    const result=await f.verify({origin,sha,purpose});
    assert.equal(result.verified,true);assert.equal(result.server_rendered_checks,undefined);assert.equal(f.state.prompts,0);
  }
  const vue=fixture();const result=await vue.verify({origin,sha,purpose:'preflight'});
  assert.equal(result.verified,true);assert.equal(result.server_rendered_checks,undefined);
});
test('browser profile option and response marker fail closed when invalid or mismatched',async()=>{
  for(const profile of ['', 'Server-rendered','vue ']){
    const f=fixture({profile});await assert.rejects(f.verify({origin,sha}),error=>error.code==='BROWSER_PROFILE_INVALID');
    assert.equal(f.state.launches,0);
  }
  const newAppUnderVue=fixture({serverRendered:true});
  await assert.rejects(newAppUnderVue.verify({origin,sha}),error=>error.code==='BROWSER_PROFILE_MISMATCH');
  assert.equal(newAppUnderVue.state.prompts,0);
  const oldAppUnderPromotion=fixture({profile:'server-rendered'});
  await assert.rejects(oldAppUnderPromotion.verify({origin,sha}),error=>error.code==='BROWSER_PROFILE_MISMATCH');
});
test('server-rendered profile rejects wrong release, incomplete form, missing/empty static bodies and open admin',async()=>{
  for(const options of [
    {old:true},{login:{form_id:'loginForm',username_field:false,password_field:true,password_type:'password',submit_control:true,
      heading:true,body_content:true,inline_scripts_nonce:true,static_paths:['/static/vendor/bootstrap.bundle.min.js','/static/js/base.js','/static/css/site.css']}},
    {missingStatic:'/static/js/base.js'},{emptyStatic:'/static/css/site.css'},{badStatic:'/static/vendor/bootstrap.bundle.min.js'},
    {adminMode:'open'},{root:{'content-security-policy':''}},{rootUrl:'https://other.invalid/login'},
    {login:{form_id:'loginForm',username_field:true,password_field:true,password_type:'password',submit_control:true,
      heading:true,body_content:true,inline_scripts_nonce:false,static_paths:['/static/vendor/bootstrap.bundle.min.js','/static/js/base.js','/static/css/site.css']}},
    {service:{data:{...offline(),api:'unrecognized'}}},
  ]){
    const f=fixture({profile:'server-rendered',serverRendered:true,...options});
    await assert.rejects(f.verify({origin,sha,purpose:'independent-review'}));
  }
});
test('server-rendered profile keeps challenge sticky and rejects page errors during status',async()=>{
  const challenged=fixture({profile:'server-rendered',serverRendered:true,autoChallenge:true});
  await assert.rejects(challenged.verify({origin,sha,purpose:'independent-review'}),error=>error.code==='BROWSER_CHALLENGE_REJECTED');
  const pageError=fixture({profile:'server-rendered',serverRendered:true,pageErrorDuringStatus:true});
  await assert.rejects(pageError.verify({origin,sha,purpose:'independent-review'}),error=>error.code==='BROWSER_PAGE_SCRIPT_ERROR');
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

test('first and last observed browser errors keep safe stages and deadline facts without changing retries',async()=>{
  const events=[];
  const f=fixture({gotoError:count=>count===1?new TypeError('net::ERR_CONNECTION_CLOSED https://secret.invalid/?token=unsafe'):new SyntaxError('unsafe-header-body-env'),
    onDiagnostic:value=>events.push(value)});
  await assert.rejects(f.verify({origin,sha}),error=>{
    const d=error.browserDiagnostic;
    assert.equal(d.stage,'navigation');assert.equal(d.deadline_exhausted,true);assert.equal(d.retry_count,3);
    assert.equal(d.first_failure.original.type,'TypeError');assert.equal(d.first_failure.original.network_code,'ERR_CONNECTION_CLOSED');
    assert.equal(d.last_failure.original.type,'SyntaxError');assert.equal(d.operator_state,'not_reached');
    assert.equal(d.after_confirmation,false);return true;
  });
  assert.equal(f.state.gotos,3);assert.equal(f.state.prompts,0);
  assert.doesNotMatch(JSON.stringify(events),/secret\.invalid|unsafe|token=|https:/);
});

test('an actual post-confirm failure stays distinct from operator rejection or deadline exhaustion',async()=>{
  const events=[];const f=fixture({onDiagnostic:value=>events.push(value)});
  // The fixture's normal second inspection is preserved; a synthetic status
  // observation injects the existing all-response challenge failure path.
  const challenged=fixture({challengeDuringConfirm:true,onDiagnostic:value=>events.push(value)});
  await assert.rejects(challenged.verify({origin,sha}),error=>{
    const d=error.browserDiagnostic;assert.equal(d.operator_state,'confirmed');assert.equal(d.after_confirmation,true);
    assert.equal(d.deadline_exhausted,false);assert.equal(d.challenge_seen,true);return true;
  });
  const rejected=fixture({confirmed:false});
  await assert.rejects(rejected.verify({origin,sha}),error=>{
    assert.equal(error.browserDiagnostic.operator_state,'rejected');assert.equal(error.browserDiagnostic.deadline_exhausted,false);return true;});
  assert.equal(f.state.launches,0);
});

test('cleanup diagnostics cannot overwrite the first genuine error and observer rejection is contained',async()=>{
  const events=[];const f=fixture({confirmError:new TypeError('operator-input-secret'),browserCloseError:new Error('cleanup-secret'),
    onDiagnostic:value=>events.push(value)});
  await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.browserDiagnostic.stage,'operator-confirm');assert.equal(error.browserDiagnostic.original.type,'TypeError');return true;});
  assert.ok(events.some(v=>v.kind==='cleanup-error'&&v.stage==='browser-close'));
  assert.doesNotMatch(JSON.stringify(events),/input-secret|cleanup-secret/);
  for(const onDiagnostic of [()=>{throw new Error('observer-secret');},()=>Promise.reject(new Error('observer-secret'))]){
    const success=fixture({onDiagnostic});const result=await success.verify({origin,sha});
    assert.equal(result.verified,true);assert.equal(result.diagnostic_delivery_failed,true);
    assert.equal(success.state.gotos,2);assert.equal(success.state.prompts,1);
  }
});

test('safe diagnostic formatters reject arbitrary codes, getters, raw error reports and input fields',()=>{
  const error=new Error('synthetic-token query body env');error.code='BROWSER_synthetic-token';
  // Node's lazy stack accessor is intentionally not invoked by the formatter.
  Object.defineProperty(error,'stack',{value:'synthetic-token\nat cloudflare/browser-release.mjs:200:7'});
  const value=safeBrowserDiagnostic({kind:'failure',stage:'navigation',original:error,code:error.code,
    first_failure:{stage:'navigation',original:error},url:'https://secret.invalid',body:'secret',
    get observed(){throw new Error('getter-must-not-run');}});
  assert.deepEqual(safeOriginalError(error).project_frame,{file:'cloudflare/browser-release.mjs',line:200,column:7});
  const serialized=JSON.stringify(value);assert.doesNotMatch(serialized,/synthetic|secret|https:|input|body|env/);
  assert.equal(value.original.code,'UNCLASSIFIED');assert.equal(value.original.message_saved,false);
});

test('P2-2 browser release validation rejects boxed and coercible values without executing hooks',()=>{
  let hooks=0;const boxed=new String(sha);boxed.toJSON=()=>{hooks++;return {token:'synthetic-browser-secret'};};
  const hostile={get [Symbol.toPrimitive](){hooks++;throw new Error('synthetic-coercion-secret');}};
  assert.doesNotThrow(()=>{
    for(const release of [boxed,hostile,Symbol('synthetic-symbol-secret'),
      {get toString(){hooks++;throw new Error('synthetic-toString-secret');}},
      {get toJSON(){hooks++;throw new Error('synthetic-toJSON-secret');}}]){
      const clean=safeBrowserDiagnostic({release,kind:'failure',stage:'navigation'});
      assert.equal(clean.release,undefined);assert.doesNotMatch(JSON.stringify(clean),/synthetic-/);
    }
  });assert.equal(hooks,0);
});

test('P2-4 actual helper abort reaches browser diagnosis as input_timeout before the overall deadline',async()=>{
  let actual='not_reached';const states=[],keepAlive=setTimeout(()=>{},50);
  const f=fixture({getOperatorState:()=>actual,confirm:()=>confirmVisibleRelease({release:sha,timeoutMs:2,input:{},output:{},
    observe:value=>{actual=value;states.push(value);},terminalFactory:()=>({close:()=>{},question:async(_,{signal})=>
      new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new TypeError('synthetic-abort-secret')),{once:true}))})})});
  try{await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.browserDiagnostic.operator_state,'input_timeout');assert.equal(error.browserDiagnostic.deadline_exhausted,false);
    assert.equal(error.browserDiagnostic.original.type,'TypeError');assert.equal(error.browserDiagnostic.after_confirmation,false);return true;});
    assert.deepEqual(states,['prompted','input_timeout']);assert.equal(f.state.prompts,1);assert.equal(f.state.gotos,1);
  }finally{clearTimeout(keepAlive);}
});

test('P2-4 helper bridge keeps ordinary input failures, rejections and confirmed post-check failures distinct',async()=>{
  for(const kind of ['input_failed','rejected','confirmed']){
    let actual='not_reached';const states=[];
    const f=fixture({getOperatorState:()=>actual,challengeDuringConfirm:kind==='confirmed',
      confirm:()=>confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},observe:value=>{actual=value;states.push(value);},
        terminalFactory:()=>({close:()=>{},question:async()=>{
          if(kind==='input_failed'){const error=new Error('synthetic-input-secret');error.name='AbortError';throw error;}
          return kind==='rejected'?'NO':'CONFIRM';}})})});
    await assert.rejects(f.verify({origin,sha}),error=>{
      assert.equal(error.browserDiagnostic.operator_state,kind);assert.equal(error.browserDiagnostic.after_confirmation,kind==='confirmed');
      assert.equal(error.browserDiagnostic.deadline_exhausted,false);assert.doesNotMatch(JSON.stringify(error.browserDiagnostic),/synthetic-input-secret/);return true;});
    assert.deepEqual(states,['prompted',kind]);assert.equal(f.state.prompts,1);
  }
});

test('P2-4 a broken observation bridge cannot replace the genuine input exception',async()=>{
  const f=fixture({confirmError:new TypeError('synthetic-primary-secret'),getOperatorState:()=>{throw new Error('synthetic-bridge-secret');}});
  await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.browserDiagnostic.original.type,'TypeError');assert.equal(error.browserDiagnostic.operator_state,'input_failed');
    assert.equal(error.browserDiagnostic.diagnostic_delivery_failed,true);
    assert.doesNotMatch(JSON.stringify(error.browserDiagnostic),/synthetic-(?:primary|bridge)-secret/);return true;});
});

test('P2-4 abort-like error names and properties cannot forge a trusted input timeout observation',async()=>{
  const primary=new Error('synthetic-unobserved-timeout');primary.name='AbortError';primary.operator_state='input_timeout';
  const f=fixture({confirmError:primary});
  await assert.rejects(f.verify({origin,sha}),error=>{
    assert.equal(error.browserDiagnostic.operator_state,'input_failed');assert.equal(error.browserDiagnostic.deadline_exhausted,false);return true;});
});
