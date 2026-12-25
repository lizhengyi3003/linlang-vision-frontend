import {validStatus} from './release-safety.mjs';

const ORIGIN='https://vision.feichuan.ltd';
const SHA=/^[a-f0-9]{40}$/;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const STATIC_BODY_LIMIT=2*1024*1024;
const STATIC_BODY_TOTAL_LIMIT=4*1024*1024;
export const OPERATOR_CONFIRMATION_TIMEOUT_MS=15*60*1000;
const browserCodes=new Set(['UNCLASSIFIED','BROWSER_CHALLENGE_REJECTED','BROWSER_ROOT_NOT_VERIFIED',
  'BROWSER_STATUS_NOT_VERIFIED','BROWSER_TARGET_REJECTED','BROWSER_CHECK_TIMEOUT',
  'BROWSER_RESPONSE_TIMEOUT','BROWSER_RESPONSE_NOT_VERIFIED','BROWSER_PAGE_SCRIPT_ERROR',
  'BROWSER_ASSETS_NOT_VERIFIED','BROWSER_CHECK_FAILED','BROWSER_OPERATOR_REJECTED',
  'BROWSER_PROFILE_INVALID','BROWSER_PROFILE_MISMATCH','BROWSER_SERVER_RENDERED_NOT_VERIFIED',
  'BROWSER_SHELL_NOT_VERIFIED','BROWSER_RECOVERY_BASELINE_INVALID',
  'AGENT_APPROVAL_INVALID','AGENT_APPROVAL_MODE_INVALID','AGENT_APPROVAL_CONFIGURATION_INVALID',
  'AGENT_APPROVAL_CAPABILITY_MISSING','AGENT_APPROVAL_PIN_MISMATCH','AGENT_APPROVAL_ALREADY_USED',
  'AGENT_APPROVAL_CANCELLED','AGENT_APPROVAL_TIMEOUT','AGENT_APPROVAL_EXPIRED_OR_FOREIGN',
  'AGENT_APPROVAL_TARGET_MISMATCH','AGENT_APPROVAL_BAD_SIGNATURE','AGENT_APPROVAL_REJECTED',
  'AGENT_NATIVE_CONFIGURATION_INVALID','AGENT_NATIVE_REQUEST_FAILED','AGENT_NATIVE_MAIN_MOVED',
  'AGENT_NATIVE_TARGET_CHANGED','AGENT_NATIVE_SECRET_NAMES_MISSING','AGENT_REVIEW_MUST_NOT_PROMPT',
  'AGENT_REVIEW_BROWSER_FAILED']);
const errorTypes=new Set(['Error','TypeError','RangeError','SyntaxError','ReferenceError','URIError',
  'EvalError','TimeoutError','AbortError','DOMException','PublishFailure','LocalReceiptError','UnknownError']);
const networkCodes=new Set(['ERR_CONNECTION_CLOSED','ERR_CONNECTION_RESET','ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_TIMED_OUT','ERR_TIMED_OUT','ERR_NAME_NOT_RESOLVED','ERR_INTERNET_DISCONNECTED',
  'ERR_ABORTED','ERR_FAILED','ERR_CERT_AUTHORITY_INVALID','ERR_CERT_DATE_INVALID']);
const stages=new Set(['target','launch','context','route','page','response-drain','navigation',
  'root-response','dom-ready','assets','status-probe','operator-confirm','post-confirm-recheck',
  'retry-wait','close','context-close','browser-close','complete']);
const operatorStates=new Set(['not_reached','prompted','confirmed','rejected','input_timeout','input_failed']);
const kinds=new Set(['progress','attempt-failure','failure','success','cleanup-error']);
const own=(value,key)=>{
  try {const property=Object.getOwnPropertyDescriptor(value||{},key);return property && 'value' in property?property.value:undefined;}
  catch {return undefined;}
};
const count=value=>Number.isSafeInteger(value)&&value>=0&&value<=3600000;
const textMatches=(pattern,value)=>typeof value==='string'&&pattern.test(value);

// This is intentionally not an Error serializer: no raw message, stack, URL,
// headers, body, input, environment or arbitrary properties cross the boundary.
export function safeOriginalError(error){
  const name=own(error,'name')??own(error,'type');
  let type=errorTypes.has(name)?name:'UnknownError';
  if(type==='UnknownError'){
    try {for(const Ctor of [TypeError,RangeError,SyntaxError,ReferenceError,URIError,EvalError,Error]){
      if(error instanceof Ctor){type=Ctor.name;break;}}}catch{}
  }
  const code=own(error,'code');
  const result={type,code:browserCodes.has(code)?code:'UNCLASSIFIED',message_saved:false,stack_saved:false};
  const message=own(error,'message');
  if(typeof message==='string'){
    const bounded=message.slice(0,4096),network=/\bnet::(ERR_[A-Z_]+)\b/.exec(bounded)?.[1];
    if(networkCodes.has(network))result.network_code=network;
    const marker=/\b(STATUS_TIMEOUT|STATUS_BYTE_LIMIT)\b/.exec(bounded)?.[1];
    if(marker)result.status_marker=marker;
  }
  const networkCode=own(error,'network_code'),statusMarker=own(error,'status_marker');
  if(networkCodes.has(networkCode))result.network_code=networkCode;
  if(['STATUS_TIMEOUT','STATUS_BYTE_LIMIT'].includes(statusMarker))result.status_marker=statusMarker;
  const stack=own(error,'stack');
  const frame=typeof stack==='string'?/cloudflare[\\/]((?:promote|publish|browser-release)\.mjs):(\d{1,6}):(\d{1,6})/.exec(stack.slice(0,8192)):null;
  const prior=own(error,'project_frame');
  const priorFile=own(prior,'file'),priorLine=own(prior,'line'),priorColumn=own(prior,'column');
  if(frame)result.project_frame={file:'cloudflare/'+frame[1],line:Number(frame[2]),column:Number(frame[3])};
  else if(['cloudflare/promote.mjs','cloudflare/publish.mjs','cloudflare/browser-release.mjs'].includes(priorFile)
    &&count(priorLine)&&count(priorColumn))result.project_frame={file:priorFile,line:priorLine,column:priorColumn};
  return result;
}

export function safeBrowserDiagnostic(value){
  const clean={};
  for(const [key,allowed] of [['kind',kinds],['stage',stages],['operator_state',operatorStates]]){
    const item=own(value,key);if(allowed.has(item))clean[key]=item;}
  const purpose=own(value,'purpose'),release=own(value,'release'),code=own(value,'code');
  if(['preflight','promotion','rollback','independent-review'].includes(purpose))clean.purpose=purpose;
  if(textMatches(SHA,release))clean.release=release;
  if(browserCodes.has(code))clean.code=code;
  for(const key of ['generation','retry_count','elapsed_ms']){const item=own(value,key);if(count(item))clean[key]=item;}
  for(const key of ['deadline_exhausted','challenge_seen','after_confirmation','diagnostic_delivery_failed']){
    const item=own(value,key);if(typeof item==='boolean')clean[key]=item;}
  if(own(value,'original'))clean.original=safeOriginalError(own(value,'original'));
  for(const key of ['first_failure','last_failure']){
    const failure=own(value,key);
    if(failure){clean[key]={original:safeOriginalError(own(failure,'original'))};
      const stage=own(failure,'stage'),generation=own(failure,'generation');
      if(stages.has(stage))clean[key].stage=stage;
      if(count(generation))clean[key].generation=generation;}
  }
  const observed=own(value,'observed');
  if(observed){
    clean.observed={};
    for(const key of ['root_status','status_status']){const item=own(observed,key);if(Number.isInteger(item)&&item>=100&&item<=599)clean.observed[key]=item;}
    for(const key of ['root_release_matches','root_csp_present','root_redirected']){const item=own(observed,key);if(typeof item==='boolean')clean.observed[key]=item;}
    for(const key of ['asset_count','asset_failures','page_error_count']){const item=own(observed,key);if(count(item))clean.observed[key]=item;}
    for(const key of ['root_media','status_media']){const item=own(observed,key);if(['html','json','other'].includes(item))clean.observed[key]=item;}
  }
  return clean;
}
const safeEnvironment=source=>{
  const names=['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','LOCALAPPDATA',
    'APPDATA','USERPROFILE','PROGRAMFILES','PROGRAMFILES(X86)','ProgramFiles','ProgramFiles(x86)',
    'COMSPEC','PATHEXT','HOMEDRIVE','HOMEPATH','LANG','LC_ALL','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'];
  return Object.fromEntries(names.filter(key=>typeof source[key]==='string').map(key=>[key,source[key]]));
};
function fail(code){const error=new Error(code);error.code=code;throw error;}
function checkRoot(value,sha) {
  if(value.challenge==='challenge') fail('BROWSER_CHALLENGE_REJECTED');
  if(value.status!==200 || value.media!=='text/html' || value.release!==sha
    || !value.csp || value.redirected || value.url!==ORIGIN+'/?release_probe='+sha) fail('BROWSER_ROOT_NOT_VERIFIED');
}
function checkServerRenderedRoot(value,sha) {
  if(value.challenge==='challenge')fail('BROWSER_CHALLENGE_REJECTED');
  let url;try{url=new URL(value.url);}catch{fail('BROWSER_SERVER_RENDERED_NOT_VERIFIED');}
  const locationOk=url.origin===ORIGIN&&['/','/login'].includes(url.pathname)
    &&(!value.redirected||requestRedirectedFrom(value.request,'/'));
  const queryOk=url.pathname==='/login'||url.search==='?release_probe='+sha;
  if(value.status!==200||value.media!=='text/html'||value.release!==sha||value.profile!=='server-rendered'
    ||!value.csp||!locationOk||!queryOk)fail('BROWSER_SERVER_RENDERED_NOT_VERIFIED');
}
function requestRedirectedFrom(request,path){
  try{
    let current=request;
    for(let depth=0;depth<10;depth++){
      const previous=current?.redirectedFrom?.();if(!previous)return false;
      const url=new URL(previous.url());if(url.origin===ORIGIN&&url.pathname===path)return true;
      current=previous;
    }
  }catch{}
  return false;
}
function checkStatus(value) {
  if(value?.challenge==='challenge') fail('BROWSER_CHALLENGE_REJECTED');
  if(value?.status!==200 || !textMatches(/^application\/(?:[\w.-]+\+)?json(?:;|$)/i,value.media)
    || !validStatus(value.data)) fail('BROWSER_STATUS_NOT_VERIFIED');
  return {home:value.data.home,api:value.data.api,models:{face:value.data.models.face,object:value.data.models.object},
    camera:value.data.camera,checked_at:value.data.checked_at,age_ms:value.data.age_ms,stale:value.data.stale};
}
function configuredBrowserProfile(environment){
  let descriptor;try{descriptor=Object.getOwnPropertyDescriptor(environment,'CLASS_RELEASE_BROWSER_PROFILE');}
  catch{fail('BROWSER_PROFILE_INVALID');}
  if(!descriptor)return 'vue';
  if(!('value'in descriptor)||!['vue','server-rendered','server-rendered-shell'].includes(descriptor.value))fail('BROWSER_PROFILE_INVALID');
  return descriptor.value;
}
function selectBrowserProfile(configured,purpose,marker,fallback){
  // Hybrid acceptance is explicit. A Vue response cannot masquerade as the
  // server-rendered application, and legacy/default profiles stay unchanged.
  if(fallback!==null&&fallback!==undefined&&configured!=='server-rendered-shell')fail('BROWSER_PROFILE_MISMATCH');
  if(configured==='server-rendered-shell'){
    if(marker==='vue'&&fallback==='origin-unavailable')return 'vue-fallback';
    if(fallback!==null&&fallback!==undefined)fail('BROWSER_PROFILE_MISMATCH');
    configured='server-rendered';
  }
  if(configured==='server-rendered'){
    if(purpose==='preflight'||purpose==='rollback'){
      if(marker===undefined||marker===null||marker==='vue')return 'vue';
      if(marker==='server-rendered')return 'server-rendered';
      fail('BROWSER_PROFILE_MISMATCH');
    }
    if(marker!=='server-rendered')fail('BROWSER_PROFILE_MISMATCH');
    return 'server-rendered';
  }
  if(marker==='server-rendered')fail('BROWSER_PROFILE_MISMATCH');
  if(marker!==undefined&&marker!==null&&marker!=='vue')fail('BROWSER_PROFILE_MISMATCH');
  return 'vue';
}
function safeShellCsp(value){
  if(typeof value!=='string'||value.length>8192)return false;
  const directives=new Map();
  for(const raw of value.split(';')){
    const parts=raw.trim().split(/\s+/);if(!parts[0])continue;
    const key=parts.shift().toLowerCase();if(directives.has(key))return false;directives.set(key,parts.join(' '));
  }
  return directives.get('script-src')==="'self'"&&!directives.has('script-src-elem')&&!directives.has('script-src-attr')
    &&['object-src','base-uri','frame-ancestors'].every(key=>directives.get(key)==="'none'");
}
function verifyLoginContent(value){
  return value?.form_id==='loginForm'&&value.username_field===true&&value.password_field===true
    &&value.password_type==='password'&&value.submit_control===true&&value.heading===true&&value.body_content===true
    &&value.static_paths?.includes('/static/vendor/bootstrap.bundle.min.js')
    &&value.static_paths?.includes('/static/js/base.js')
    &&value.static_paths?.some(path=>typeof path==='string'&&path.startsWith('/static/')&&path.endsWith('.css'));
}
function verifyServerStatic(checks){
  const relevant=checks.filter(item=>item.expected);
  const valid=item=>item.valid===true;
  if(!relevant.length||relevant.some(item=>!valid(item)))fail('BROWSER_ASSETS_NOT_VERIFIED');
  for(const path of ['/static/vendor/bootstrap.bundle.min.js','/static/js/base.js']){
    if(!relevant.some(item=>item.path===path&&item.kind==='script'&&valid(item)))fail('BROWSER_ASSETS_NOT_VERIFIED');
  }
  if(!relevant.some(item=>item.kind==='stylesheet'&&item.path.startsWith('/static/')&&item.path.endsWith('.css')&&valid(item)))
    fail('BROWSER_ASSETS_NOT_VERIFIED');
}

// Ordinary installed Edge, visible and fresh. No fingerprint/UA/proxy/TLS
// overrides, retained profile, cookie access, clearance transfer or solver.
// Only static resources and the public independent status endpoint are read.
export function createBrowserReleaseVerifier({chromium,confirm,environment=process.env,
  timeoutMs=90000,intervalMs=3000,now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),onDiagnostic=()=>{},getOperatorState=()=>undefined}) {
  if(typeof chromium?.launch!=='function' || typeof confirm!=='function'
    || typeof onDiagnostic!=='function' || typeof getOperatorState!=='function'
    || !Number.isFinite(timeoutMs) || timeoutMs<=0 || !Number.isFinite(timeoutMs*2+OPERATOR_CONFIRMATION_TIMEOUT_MS)
    || !Number.isFinite(intervalMs) || intervalMs<=0) throw new TypeError('Invalid browser verifier');
  return async function verify({origin,sha,purpose='promotion',previousDeploymentId}) {
    if(origin!==ORIGIN || !textMatches(SHA,sha) || !['promotion','rollback','preflight','independent-review'].includes(purpose)) fail('BROWSER_TARGET_REJECTED');
    let browser,context,page,challengeSeen=false,pageErrors=0;
    let assetChecks=[],serverStaticChecks=[],serverStaticBytes=0,vueAssetBytes=0,generation=0,headerFailure=false,activeProfile='vue';
    let serverRenderedChecks=null,shellChecks=null;
    const responseChecks=new Set();
    const started=now();
    // The overall ceiling is fixed once. Machine checks before and after the
    // single human question each retain their own short budget; navigation
    // never inherits the fifteen-minute input allowance.
    const overallDeadline=started+(purpose==='promotion'?timeoutMs*2+OPERATOR_CONFIRMATION_TIMEOUT_MS:timeoutMs);
    let deadline=started+timeoutMs;
    let stage='launch',retryCount=0,firstFailure=null,lastFailure=null,loopExhausted=false;
    let operatorState='not_reached',afterConfirmation=false,diagnosticDeliveryFailed=false,observed={};
    const diagnostic=(kind,extra={})=>safeBrowserDiagnostic({kind,stage,purpose,release:sha,generation,
      retry_count:retryCount,elapsed_ms:Math.max(0,Math.floor(now()-started)),deadline_exhausted:now()>=deadline||now()>=overallDeadline,
      challenge_seen:challengeSeen,operator_state:operatorState,after_confirmation:afterConfirmation,
      diagnostic_delivery_failed:diagnosticDeliveryFailed,observed,...extra});
    const emit=(kind,extra={})=>{
      try {const pending=onDiagnostic(diagnostic(kind,extra));
        if(pending && typeof pending.then==='function'){diagnosticDeliveryFailed=true;Promise.resolve(pending).catch(()=>{});}}
      catch {diagnosticDeliveryFailed=true;}
    };
    const at=value=>{stage=value;emit('progress');};
    const rootUrl=ORIGIN+'/?release_probe='+sha;
    const remaining=()=>Math.max(1,Math.min(20000,deadline-now()));
    try {
      const requestedProfile=configuredBrowserProfile(environment);
      let recovery;try{recovery=Object.getOwnPropertyDescriptor(environment,'CLASS_RELEASE_RECOVERY_BASELINE');}
      catch{fail('BROWSER_RECOVERY_BASELINE_INVALID');}
      if(recovery&&(!('value'in recovery)||!textMatches(UUID,recovery.value)||requestedProfile!=='server-rendered-shell'))fail('BROWSER_RECOVERY_BASELINE_INVALID');
      if(previousDeploymentId!==undefined&&(!textMatches(UUID,previousDeploymentId)||previousDeploymentId!==recovery?.value))fail('BROWSER_RECOVERY_BASELINE_INVALID');
      const allowDegraded=Boolean(recovery&&previousDeploymentId===recovery.value&&['preflight','rollback'].includes(purpose));
      emit('progress');
      browser=await chromium.launch({channel:'msedge',headless:false,env:safeEnvironment(environment)});
      at('context');
      context=await browser.newContext({serviceWorkers:'block',viewport:{width:1365,height:900}});
      at('route');
      await context.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(challengeSeen) {await route.abort('blockedbyclient');return;}
        if(url.origin!==ORIGIN || !['GET','HEAD'].includes(request.method())
          || /^\/(api|ws)(\/|$)/.test(url.pathname)) {await route.abort('blockedbyclient');return;}
        await route.continue();
      });
      at('page');page=await context.newPage();
      page.on('pageerror',error=>{pageErrors++;emit('attempt-failure',{original:safeOriginalError(error)});});
      page.on('response',response=>{
        const observedGeneration=generation;
        const observation=(async()=>{
          // Observe mitigation on every response before classifying assets.
          const challenge=await response.headerValue('cf-mitigated');
          if(challenge==='challenge'){challengeSeen=true;return;}
          const request=response.request(),kind=request.resourceType();
          const resource=new URL(response.url());
          if(resource.origin!==ORIGIN)return;
          if(requestedProfile.startsWith('server-rendered')&&resource.pathname.startsWith('/static/')
            &&(resource.pathname==='/static/vendor/bootstrap.bundle.min.js'||resource.pathname==='/static/js/base.js'
              ||(kind==='stylesheet'&&resource.pathname.endsWith('.css')))){
            const expected=resource.pathname==='/static/vendor/bootstrap.bundle.min.js'
              ||resource.pathname==='/static/js/base.js'||resource.pathname.endsWith('.css');
            const type=await response.headerValue('content-type')||'';
            let valid=false,bytes=0;
            if(expected&&['script','stylesheet'].includes(kind)&&response.status()===200&&!request.redirectedFrom()
              &&(kind==='stylesheet'?/^text\/css(?:;|$)/i.test(type):/^(?:application|text)\/(?:javascript|ecmascript)(?:;|$)/i.test(type))){
              const length=await response.headerValue('content-length');
              if(length===null||!/^\d+$/.test(length)||Number(length)>STATIC_BODY_LIMIT)fail('BROWSER_ASSETS_NOT_VERIFIED');
              const body=await response.body();bytes=body?.byteLength??-1;
              valid=body instanceof Uint8Array&&bytes>0&&bytes<=STATIC_BODY_LIMIT
                &&serverStaticBytes+bytes<=STATIC_BODY_TOTAL_LIMIT;
              if(valid)serverStaticBytes+=bytes;
            }
            if(observedGeneration===generation)serverStaticChecks.push({path:resource.pathname,kind,expected,valid});
            return;
          }
          if(!['script','stylesheet'].includes(kind) || !resource.pathname.startsWith('/assets/'))return;
          const type=await response.headerValue('content-type')||'';
          let valid=response.status()===200 && !request.redirectedFrom()
            && (kind==='stylesheet'?/^text\/css(?:;|$)/i.test(type):/^(?:application|text)\/(?:javascript|ecmascript)(?:;|$)/i.test(type));
          if(valid&&requestedProfile==='server-rendered-shell'){
            const length=await response.headerValue('content-length');
            if(length===null||!/^\d+$/.test(length)||Number(length)>STATIC_BODY_LIMIT)fail('BROWSER_ASSETS_NOT_VERIFIED');
            const body=await response.body(),bytes=body?.byteLength??-1;
            valid=body instanceof Uint8Array&&bytes>0&&bytes<=STATIC_BODY_LIMIT&&vueAssetBytes+bytes<=STATIC_BODY_TOTAL_LIMIT;
            if(valid&&observedGeneration===generation)vueAssetBytes+=bytes;
          }
          if(observedGeneration===generation)assetChecks.push(valid);
        })().catch(error=>{headerFailure=true;emit('attempt-failure',{stage:'response-drain',original:safeOriginalError(error)});});
        responseChecks.add(observation);
        observation.then(()=>responseChecks.delete(observation));
      });
      async function drainResponses(){
        if(now()>=deadline||now()>=overallDeadline)fail('BROWSER_CHECK_TIMEOUT');
        while(responseChecks.size){
          if(now()>=deadline)fail('BROWSER_CHECK_TIMEOUT');
          let timer;
          try{await Promise.race([Promise.all([...responseChecks]),new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(new Error('BROWSER_RESPONSE_TIMEOUT')),remaining());
          })]);}finally{clearTimeout(timer);}
        }
        if(challengeSeen)fail('BROWSER_CHALLENGE_REJECTED');
        if(headerFailure)fail('BROWSER_RESPONSE_NOT_VERIFIED');
      }
      async function inspect() {
        if(now()>=deadline) fail('BROWSER_CHECK_TIMEOUT');
        at('response-drain');
        await drainResponses();
        generation++;assetChecks=[];serverStaticChecks=[];serverStaticBytes=0;vueAssetBytes=0;serverRenderedChecks=null;shellChecks=null;
        at('navigation');
        const response=await page.goto(rootUrl,{waitUntil:'commit',timeout:remaining()});
        if(!response) fail('BROWSER_ROOT_NOT_VERIFIED');
        at('root-response');
        const mitigation=await response.headerValue('cf-mitigated');
        if(mitigation==='challenge') challengeSeen=true;
        const rootResponse={status:response.status(),media:(await response.headerValue('content-type')||'').split(';')[0].trim().toLowerCase(),
          release:await response.headerValue('x-class-release'),profile:await response.headerValue('x-class-app-profile'),
          fallback:await response.headerValue('x-class-fallback'),cspText:await response.headerValue('content-security-policy'),
          csp:Boolean((await response.headerValue('content-security-policy'))?.trim()),
          challenge:mitigation,url:response.url(),redirected:Boolean(response.request().redirectedFrom()),request:response.request()};
        observed={root_status:rootResponse.status,root_media:rootResponse.media==='text/html'?'html':'other',
          root_release_matches:rootResponse.release===sha,root_csp_present:rootResponse.csp,root_redirected:rootResponse.redirected};
        if(allowDegraded&&[502,503,504,530].includes(rootResponse.status)&&rootResponse.media==='application/json'
          &&!rootResponse.redirected&&rootResponse.url===rootUrl&&(rootResponse.release===null||rootResponse.release===sha)){
          if(challengeSeen)fail('BROWSER_CHALLENGE_REJECTED');
          await page.waitForFunction(()=>document.readyState==='complete',null,{timeout:remaining()});
          const gatewayCode=await page.evaluate(()=>{
            const text=document.body?.textContent;if(typeof text!=='string'||text.length>4096)return null;
            try{const data=JSON.parse(text);return ['HOME_UNAVAILABLE','GATEWAY_TIMEOUT'].includes(data.code)?data.code:null;}catch{return null;}
          },{kind:'gateway-error'});
          if(!['HOME_UNAVAILABLE','GATEWAY_TIMEOUT'].includes(gatewayCode))fail('BROWSER_ROOT_NOT_VERIFIED');
          const health=await probeStatus();
          if(health.home!=='unreachable'||health.api!=='unavailable')fail('BROWSER_STATUS_NOT_VERIFIED');
          if(pageErrors!==0)fail('BROWSER_PAGE_SCRIPT_ERROR');
          // This observes a failed previous baseline. It verifies neither its
          // old HTML/release header nor a candidate, and cannot approve review.
          return {...health,baseline_observation:{kind:'origin-unavailable',deployment_id:previousDeploymentId,expected_release:sha,
            root_status:rootResponse.status,gateway_code:gatewayCode,status_json:true,no_challenge:true,no_page_error:true,release_header_verified:false}};
        }
        activeProfile=selectBrowserProfile(requestedProfile,purpose,rootResponse.profile,rootResponse.fallback);
        if(activeProfile==='server-rendered')checkServerRenderedRoot(rootResponse,sha);
        else checkRoot(rootResponse,sha);
        if(activeProfile==='vue-fallback'&&!safeShellCsp(rootResponse.cspText))fail('BROWSER_SHELL_NOT_VERIFIED');
        if(challengeSeen) fail('BROWSER_CHALLENGE_REJECTED');
        at('dom-ready');
        if(activeProfile==='server-rendered'){
          await page.waitForFunction(()=>{const form=document.querySelector('form#loginForm');return Boolean(form
            &&form.querySelector('input#username')&&form.querySelector('input#password[type="password"]')
            &&document.readyState==='complete');},
            null,{timeout:remaining()});
        }else{
          await page.waitForFunction(()=>{const app=document.querySelector('#app');return Boolean(app?.__vue_app__ && app.innerText?.trim().length>15
            && document.querySelector('script[type=module][src]') && [...document.querySelectorAll('link[rel=stylesheet]')].length>0
            && [...document.querySelectorAll('link[rel=stylesheet]')].every(link=>Boolean(link.sheet)));},
            null,{timeout:remaining()});
        }
        if(pageErrors) fail('BROWSER_PAGE_SCRIPT_ERROR');
        at('response-drain');
        await drainResponses();
        at('assets');
        const loaded=assetChecks;
        observed={...observed,asset_count:loaded.length,asset_failures:loaded.filter(value=>value!==true).length,page_error_count:pageErrors};
        if(challengeSeen)fail('BROWSER_CHALLENGE_REJECTED');
        if(activeProfile==='server-rendered'){
          verifyServerStatic(serverStaticChecks);
          const login=await page.evaluate(()=>{
            const form=document.querySelector('form#loginForm');
            const username=form?.querySelector('input#username');
            const password=form?.querySelector('input#password');
            const staticPaths=[...document.querySelectorAll('script[src],link[rel="stylesheet"][href]')]
              .map(node=>{try{return new URL(node.src||node.href,location.href).pathname;}catch{return '';}})
              .filter(path=>path.startsWith('/static/'));
            const inlineScripts=[...document.scripts].filter(script=>!script.src);
            return {form_id:form?.id,username_field:username?.id==='username',password_field:password?.id==='password',
              password_type:password?.type,submit_control:Boolean(form?.querySelector('button[type="submit"],input[type="submit"]')),
              heading:[...document.querySelectorAll('h1,h2,h3,h4')].some(node=>node.innerText?.trim().length>0),
              body_content:(document.body?.innerText||'').trim().length>15,inline_scripts_nonce:inlineScripts.every(script=>Boolean(script.nonce)),
              static_paths:staticPaths};
          });
          if(!verifyLoginContent(login)||login.inline_scripts_nonce!==true)fail('BROWSER_SERVER_RENDERED_NOT_VERIFIED');
          at('navigation');
          const admin=await page.goto(ORIGIN+'/admin',{waitUntil:'commit',timeout:remaining()});
          if(!admin)fail('BROWSER_SERVER_RENDERED_NOT_VERIFIED');
          const adminMitigation=await admin.headerValue('cf-mitigated');
          if(adminMitigation==='challenge')challengeSeen=true;
          const adminType=(await admin.headerValue('content-type')||'').split(';')[0].trim().toLowerCase();
          const adminUrl=new URL(admin.url());
          let adminProtected=admin.status()===403&&/^application\/json(?:;|$)/i.test(adminType)
            &&adminUrl.origin===ORIGIN&&adminUrl.pathname==='/admin';
          if(admin.status()===200&&adminType==='text/html'){
            const adminRelease=await admin.headerValue('x-class-release');
            const adminProfile=await admin.headerValue('x-class-app-profile');
            const adminCsp=Boolean((await admin.headerValue('content-security-policy'))?.trim());
            adminProtected=adminUrl.origin===ORIGIN&&adminUrl.pathname==='/login'&&adminRelease===sha
              &&adminProfile==='server-rendered'&&adminCsp&&requestRedirectedFrom(admin.request(),'/admin');
          }
          if(!adminProtected)fail('BROWSER_SERVER_RENDERED_NOT_VERIFIED');
          serverRenderedChecks={login_form:true,admin_protected:true,static_assets:true};
          await drainResponses();
        }else if(loaded.length<2 || loaded.some(success=>success!==true))fail('BROWSER_ASSETS_NOT_VERIFIED');
        if(activeProfile==='vue-fallback'){
          const shell=await page.evaluate(()=>({
            public_shell:Boolean(document.querySelector('#app > .shell .public-workspace'))
              &&document.querySelectorAll('#app [data-public-module]').length===12,
            navigation:Boolean(document.querySelector('#app .sidebar nav[aria-label="主菜单"] button')),
            login:Boolean(document.querySelector('#app input[type="password"]')),
          }),{kind:'independent-shell'});
          if(['public_shell','navigation','login'].some(key=>own(shell,key)!==true))fail('BROWSER_SHELL_NOT_VERIFIED');
          shellChecks={public_shell:true,navigation:true,login:true};
        }
        const health=await probeStatus();
        if(activeProfile==='vue-fallback'&&(health.home!=='unreachable'||health.api!=='unavailable'))fail('BROWSER_STATUS_NOT_VERIFIED');
        return health;
      }
      async function probeStatus(){
        at('status-probe');const value=await page.evaluate(async statusUrl=>{
          const controller=new AbortController();
          let reader,timer;
          const task=(async()=>{
            const response=await fetch(statusUrl,{method:'GET',cache:'no-store',redirect:'error',
              credentials:'same-origin',signal:controller.signal,headers:{Accept:'application/json'}});
            const answer={status:response.status,media:response.headers.get('content-type'),
              challenge:response.headers.get('cf-mitigated')};
            if(answer.challenge==='challenge' || response.status!==200) return answer;
            if(response.url!==statusUrl || !/^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(answer.media||'')) return answer;
            const length=response.headers.get('content-length');
            if(length!==null && /^\d+$/.test(length) && Number(length)>4096) throw new Error('STATUS_BYTE_LIMIT');
            reader=response.body.getReader();let count=0;const chunks=[];
            while(true) {
              const part=await reader.read();if(part.done)break;
              count+=part.value.byteLength;if(count>4096)throw new Error('STATUS_BYTE_LIMIT');
              chunks.push(part.value);
            }
            const bytes=new Uint8Array(count);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}
            answer.data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));return answer;
          })();
          try {return await Promise.race([task,new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('STATUS_TIMEOUT'));},10000);})]);}
          finally {
            clearTimeout(timer);
            try { Promise.resolve(reader?.cancel()).catch(()=>{}); } catch {}
          }
        },ORIGIN+'/_service/status');
        observed={...observed,status_status:value?.status,status_media:textMatches(/^application\/(?:[\w.-]+\+)?json(?:;|$)/i,value?.media)?'json':'other'};
        at('response-drain');
        await drainResponses();
        at('status-probe');
        return checkStatus(value);
      }
      let health,last='BROWSER_CHECK_TIMEOUT';
      while(now()<deadline) {
        try {health=await inspect();break;}
        catch(error) {
          const item={stage,generation,original:safeOriginalError(error)};
          firstFailure??=item;lastFailure=item;retryCount++;
          emit('attempt-failure',{original:item.original});
          if(error?.code==='BROWSER_CHALLENGE_REJECTED' || challengeSeen) fail('BROWSER_CHALLENGE_REJECTED');
          if(error?.code==='BROWSER_PROFILE_INVALID'||error?.code==='BROWSER_PROFILE_MISMATCH')fail(error.code);
          last=error?.code||'BROWSER_CHECK_FAILED';
          at('retry-wait');
          await sleep(Math.min(intervalMs,Math.max(0,deadline-now())));
        }
      }
      if(!health){loopExhausted=true;fail(last);}
      if(purpose==='promotion') {
        // Only a trusted local interactive operator can approve this visible
        // page. This is a human confirmation, not browser attestation.
        const reviewBudget=OPERATOR_CONFIRMATION_TIMEOUT_MS;
        if(now()>=deadline) fail('BROWSER_CHECK_TIMEOUT');
        deadline=Math.min(overallDeadline,now()+reviewBudget);
        at('operator-confirm');operatorState='prompted';emit('progress');
        let accepted;
        try {accepted=await confirm({release:sha,origin:ORIGIN,health,timeoutMs:reviewBudget});}
        catch(error){
          // Only the trusted local helper observes its actual input signal.
          // An AbortError name or elapsed total budget is not that evidence.
          let actual;try{actual=getOperatorState();}catch{diagnosticDeliveryFailed=true;}
          operatorState=actual==='input_timeout'?'input_timeout':'input_failed';throw error;
        } finally {
          // One transition to the final machine phase, never a retry/reset of
          // the immutable overall ceiling. The helper owns its full input timer.
          deadline=Math.min(overallDeadline,now()+timeoutMs);
        }
        if(accepted!==true){operatorState='rejected';fail('BROWSER_OPERATOR_REJECTED');}
        operatorState='confirmed';afterConfirmation=true;emit('progress');
        // Human review must not bless data captured before a long prompt.
        at('post-confirm-recheck');
        health=await inspect();
      }
      await drainResponses();
      at('close');
      await context.close();context=null;
      await drainResponses();
      at('complete');
      if(now()>=deadline||now()>=overallDeadline)fail('BROWSER_CHECK_TIMEOUT');
      if(purpose==='independent-review'){
        observed={...observed,page_error_count:pageErrors};
        if(pageErrors!==0)fail('BROWSER_PAGE_SCRIPT_ERROR');
      }
      if((activeProfile==='server-rendered'||activeProfile==='vue-fallback'||health.baseline_observation)&&pageErrors!==0)fail('BROWSER_PAGE_SCRIPT_ERROR');
      if(health.baseline_observation){
        emit('success');
        return {verified:false,release:sha,...health,verification_method:'visible-edge-browser',operator_confirmed:false,
          diagnostic_delivery_failed:diagnosticDeliveryFailed};
      }
      const result={verified:true,release:sha,...health,verification_method:'visible-edge-browser',
        operator_confirmed:purpose==='promotion',confirmed_at:new Date(now()).toISOString()};
      if(purpose==='independent-review')result.review_checks={root_200:true,release_header:true,
        status_json:true,assets:true,no_challenge:true,no_page_error:pageErrors===0};
      if(serverRenderedChecks)result.server_rendered_checks=serverRenderedChecks;
      if(shellChecks){result.shell_checks=shellChecks;result.site_profile='vue-fallback';result.backend_ready=false;}
      emit('success');
      result.diagnostic_delivery_failed=diagnosticDeliveryFailed;
      return result;
    } catch(error) {
      const code=browserCodes.has(error?.code)&&error.code!=='UNCLASSIFIED'?error.code:'BROWSER_CHECK_FAILED';
      const detail=diagnostic('failure',{stage:loopExhausted&&lastFailure?lastFailure.stage:stage,
        code,original:safeOriginalError(error),first_failure:firstFailure,last_failure:lastFailure});
      emit('failure',detail);
      detail.diagnostic_delivery_failed=diagnosticDeliveryFailed;
      const safe=new Error(code);safe.code=code;safe.browserDiagnostic=detail;throw safe;
    } finally {
      try {await context?.close();} catch(error){emit('cleanup-error',{stage:'context-close',original:safeOriginalError(error)});}
      try {await browser?.close();} catch(error){emit('cleanup-error',{stage:'browser-close',original:safeOriginalError(error)});}
    }
  };
}
