import {createRequire} from 'node:module';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {execFileSync} from 'node:child_process';
import {mkdir,open,unlink} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {loadCandidateFromRun,REPOSITORY} from './candidate.mjs';
import {createBrowserReleaseVerifier} from './browser-release.mjs';
import {publishFrontend} from './publish.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export function requireCleanRelease(sha,{git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']})}={}) {
  if(!/^[a-f0-9]{40}$/.test(sha||'')) throw new Error('LOCAL_RELEASE_SHA_REQUIRED');
  try {
    if(git('rev-parse','HEAD').trim()!==sha || git('status','--porcelain','--untracked-files=normal').trim()
      || !/^https:\/\/github\.com\/lizhengyi3003\/linlang-vision-frontend(?:\.git)?$/.test(git('remote','get-url','origin').trim()))
      throw new Error('LOCAL_CHECKOUT_NOT_EXACT_CLEAN_RELEASE');
  } catch {throw new Error('LOCAL_CHECKOUT_NOT_EXACT_CLEAN_RELEASE');}
}
export async function promoteLocal({env=process.env,input=stdin,output=stdout,
  load=loadCandidateFromRun,checkCheckout=requireCleanRelease,loadChromium}={}) {
  if(env.CI==='true' || env.GITHUB_ACTIONS==='true' || !input.isTTY || !output.isTTY) throw new Error('LOCAL_INTERACTIVE_BROWSER_REQUIRED');
  const selected=await load({runId:env.PREPARED_RUN_ID,token:env.GH_TOKEN});
  checkCheckout(selected.candidate.release);
  const directory=join(env.LOCALAPPDATA||join(homedir(),'.local','share'),'ClassVision','release-control');
  await mkdir(directory,{recursive:true,mode:0o700});
  const lockPath=join(directory,'frontend-promotion.lock');
  let lock,journal;
  try {
    try {lock=await open(lockPath,'wx',0o600);} catch {throw new Error('LOCAL_PROMOTION_LOCKED_INSPECT_BEFORE_REMOVING');}
    const receipt=join(directory,'promotion-'+Date.now()+'-'+randomUUID()+'.jsonl');
    journal=await open(receipt,'wx',0o600);
    let active=null;
    const record=async value=>{
      await journal.write(JSON.stringify(value)+'\n');await journal.sync();
      if(value.phase==='native-active'){
        active=value;output.write('Pending browser confirmation: deployment '+value.deployment_id+' version '+value.version_id+'\n');
      }
    };
    await record({phase:'verified-github-candidate',...selected.provenance,candidate:selected.candidate});
    output.write('Prepared SHA: '+selected.candidate.release+'\nNative version: '+selected.candidate.version_id+
      '\nPrepared artifact digest: '+selected.provenance.artifact_digest+'\nSource dist digest: '+selected.candidate.source_dist.artifact_digest+'\nPrevious deployment: '+selected.candidate.previous.deployment_id+'\nReceipt: '+receipt+'\n');
    const require=createRequire(import.meta.url);
    const chromium=loadChromium?await loadChromium():require(env.BROWSER_PLAYWRIGHT_MODULE||'@playwright/test').chromium;
    const releaseCheck=createBrowserReleaseVerifier({chromium,environment:env,confirm:async({release,timeoutMs})=>{
      if(!active || active.release!==release || active.version_id!==selected.candidate.version_id)return false;
      output.write('Confirming native deployment '+active.deployment_id+'; prepared artifact '+selected.provenance.artifact_digest+'\n');
      const terminal=createInterface({input,output});
      try {
        const answer=await terminal.question('Confirm the visible site is correct, not a challenge/error page.\nType CONFIRM '+release+': ',
          {signal:AbortSignal.timeout(timeoutMs)});
        return answer==='CONFIRM '+release;
      } finally {terminal.close();}
    }});
    // This entrypoint always injects the real browser verifier. It has no
    // HTTP fallback, skip-confirm option, cookie input or public callback.
    const result=await publishFrontend({operation:'promote',candidate:selected.candidate,releaseCheck,
      env:{...env,GITHUB_REPOSITORY:REPOSITORY,RELEASE_SHA:selected.candidate.release},onSnapshot:record});
    if(result.status!=='verified') {await record({phase:'not-published',result});throw new Error('LOCAL_PROMOTION_SKIPPED');}
    await record({phase:'complete',result});output.write(JSON.stringify(result)+'\n');
    return {result,receipt};
  } finally {
    try {await journal?.close();} catch {}
    if(lock){await lock.close();await unlink(lockPath);}
  }
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {await promoteLocal();}
  catch(error) {
    console.error(/^[A-Z_]+$/.test(error?.message||'')?error.message:'LOCAL_PROMOTION_FAILED');
    if(error?.report) console.error(JSON.stringify(error.report));
    process.exitCode=1;
  }
}
