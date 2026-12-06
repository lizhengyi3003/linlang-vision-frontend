import {validStatus} from './release-safety.mjs';

const ORIGIN='https://vision.feichuan.ltd';
const SHA=/^[a-f0-9]{40}$/;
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
function checkStatus(value) {
  if(value?.challenge==='challenge') fail('BROWSER_CHALLENGE_REJECTED');
  if(value?.status!==200 || !/^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(value.media||'')
    || !validStatus(value.data)) fail('BROWSER_STATUS_NOT_VERIFIED');
  return {home:value.data.home,api:value.data.api,models:{face:value.data.models.face,object:value.data.models.object},
    camera:value.data.camera,checked_at:value.data.checked_at,age_ms:value.data.age_ms,stale:value.data.stale};
}

// Ordinary installed Edge, visible and fresh. No fingerprint/UA/proxy/TLS
// overrides, retained profile, cookie access, clearance transfer or solver.
// Only static resources and the public independent status endpoint are read.
export function createBrowserReleaseVerifier({chromium,confirm,environment=process.env,
  timeoutMs=90000,intervalMs=3000,now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms))}) {
  if(typeof chromium?.launch!=='function' || typeof confirm!=='function'
    || !Number.isFinite(timeoutMs) || timeoutMs<=0 || !Number.isFinite(intervalMs) || intervalMs<=0) throw new TypeError('Invalid browser verifier');
  return async function verify({origin,sha,purpose='promotion'}) {
    if(origin!==ORIGIN || !SHA.test(sha||'') || !['promotion','rollback','preflight'].includes(purpose)) fail('BROWSER_TARGET_REJECTED');
    let browser,context,page,challengeSeen=false,pageErrors=0;
    let assetChecks=[],generation=0,headerFailure=false;
    const responseChecks=new Set();
    const deadline=now()+timeoutMs;
    const rootUrl=ORIGIN+'/?release_probe='+sha;
    const remaining=()=>Math.max(1,Math.min(20000,deadline-now()));
    try {
      browser=await chromium.launch({channel:'msedge',headless:false,env:safeEnvironment(environment)});
      context=await browser.newContext({serviceWorkers:'block',viewport:{width:1365,height:900}});
      await context.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(challengeSeen) {await route.abort('blockedbyclient');return;}
        if(url.origin!==ORIGIN || !['GET','HEAD'].includes(request.method())
          || /^\/(api|ws)(\/|$)/.test(url.pathname)) {await route.abort('blockedbyclient');return;}
        await route.continue();
      });
      page=await context.newPage();
      page.on('pageerror',()=>{pageErrors++;});
      page.on('response',response=>{
        const observedGeneration=generation;
        const observation=(async()=>{
          // Observe mitigation on every response before classifying assets.
          const challenge=await response.headerValue('cf-mitigated');
          if(challenge==='challenge'){challengeSeen=true;return;}
          const request=response.request(),kind=request.resourceType();
          const resource=new URL(response.url());
          if(!['script','stylesheet'].includes(kind) || resource.origin!==ORIGIN || !resource.pathname.startsWith('/assets/'))return;
          const type=await response.headerValue('content-type')||'';
          const valid=response.status()===200 && !request.redirectedFrom()
            && (kind==='stylesheet'?/^text\/css(?:;|$)/i.test(type):/^(?:application|text)\/(?:javascript|ecmascript)(?:;|$)/i.test(type));
          if(observedGeneration===generation)assetChecks.push(valid);
        })().catch(()=>{headerFailure=true;});
        responseChecks.add(observation);
        observation.then(()=>responseChecks.delete(observation));
      });
      async function drainResponses(){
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
        await drainResponses();
        generation++;assetChecks=[];
        const response=await page.goto(rootUrl,{waitUntil:'commit',timeout:remaining()});
        if(!response) fail('BROWSER_ROOT_NOT_VERIFIED');
        const mitigation=await response.headerValue('cf-mitigated');
        if(mitigation==='challenge') challengeSeen=true;
        checkRoot({status:response.status(),media:(await response.headerValue('content-type')||'').split(';')[0].trim().toLowerCase(),
          release:await response.headerValue('x-class-release'),csp:Boolean((await response.headerValue('content-security-policy'))?.trim()),
          challenge:mitigation,url:response.url(),redirected:Boolean(response.request().redirectedFrom())},sha);
        if(challengeSeen) fail('BROWSER_CHALLENGE_REJECTED');
        await page.waitForFunction(()=>{const app=document.querySelector('#app');return Boolean(app?.__vue_app__ && app.innerText?.trim().length>15
          && document.querySelector('script[type=module][src]') && [...document.querySelectorAll('link[rel=stylesheet]')].length>0
          && [...document.querySelectorAll('link[rel=stylesheet]')].every(link=>Boolean(link.sheet)));},
          null,{timeout:remaining()});
        if(pageErrors) fail('BROWSER_PAGE_SCRIPT_ERROR');
        await drainResponses();
        const loaded=assetChecks;
        if(challengeSeen)fail('BROWSER_CHALLENGE_REJECTED');
        if(loaded.length<2 || loaded.some(success=>success!==true))fail('BROWSER_ASSETS_NOT_VERIFIED');
        const value=await page.evaluate(async statusUrl=>{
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
        await drainResponses();
        return checkStatus(value);
      }
      let health,last='BROWSER_CHECK_TIMEOUT';
      while(now()<deadline) {
        try {health=await inspect();break;}
        catch(error) {
          if(error?.code==='BROWSER_CHALLENGE_REJECTED' || challengeSeen) fail('BROWSER_CHALLENGE_REJECTED');
          last=error?.code||'BROWSER_CHECK_FAILED';
          await sleep(Math.min(intervalMs,Math.max(0,deadline-now())));
        }
      }
      if(!health) fail(last);
      if(purpose==='promotion') {
        // Only a trusted local interactive operator can approve this visible
        // page. This is a human confirmation, not browser attestation.
        const reviewBudget=Math.min(60000,deadline-now()-10000);
        if(reviewBudget<=0) fail('BROWSER_CHECK_TIMEOUT');
        if(await confirm({release:sha,origin:ORIGIN,health,timeoutMs:reviewBudget})!==true) fail('BROWSER_OPERATOR_REJECTED');
        // Human review must not bless data captured before a long prompt.
        health=await inspect();
      }
      const result={verified:true,release:sha,...health,verification_method:'visible-edge-browser',
        operator_confirmed:purpose==='promotion',confirmed_at:new Date(now()).toISOString()};
      await drainResponses();
      await context.close();context=null;
      await drainResponses();
      return result;
    } catch(error) {
      const code=/^BROWSER_[A-Z_]+$/.test(error?.code||'')?error.code:'BROWSER_CHECK_FAILED';
      const safe=new Error(code);safe.code=code;throw safe;
    } finally {
      try {await context?.close();} catch {}
      try {await browser?.close();} catch {}
    }
  };
}
