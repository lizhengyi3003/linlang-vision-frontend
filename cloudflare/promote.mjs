import {createRequire} from 'node:module';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs/promises';
import {constants,lstatSync,realpathSync} from 'node:fs';
import {dirname,join,resolve,win32,isAbsolute,parse} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {types as utilTypes} from 'node:util';
import {loadCandidateFromRun,REPOSITORY} from './candidate.mjs';
import {createBrowserReleaseVerifier,safeBrowserDiagnostic,OPERATOR_CONFIRMATION_TIMEOUT_MS} from './browser-release.mjs';
import {publishFrontend,safeCause,safePublishReport} from './publish.mjs';

const SHA=/^[a-f0-9]{40}$/,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const CONFIRMATION_KEYWORD='CONFIRM';
const own=(v,k)=>{try{const d=Object.getOwnPropertyDescriptor(v||{},k);return d&&'value'in d?d.value:undefined;}catch{return undefined;}};
const textMatches=(pattern,value)=>typeof value==='string'&&pattern.test(value);
const ownItems=(value,limit)=>{const result=[],length=own(value,'length');
  if(Array.isArray(value)&&Number.isSafeInteger(length)&&length>=0)for(let index=0;index<Math.min(length,limit);index++)result.push(own(value,`${index}`));return result;};
const primitiveId=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)?value:
  Number.isSafeInteger(value)&&value>0?`${value}`:undefined;
export const RECEIPT_LIMITS=Object.freeze({recordBytes:16384,journalBytes:262144,terminalReserve:65536,progressRecords:512,summaryBytes:32768,errorCodes:8});
const receiptCodes=new Set(['LOCAL_RECEIPT_INIT_FAILED','LOCAL_RECEIPT_PATH_UNTRUSTED','LOCAL_RECEIPT_ACL_UNVERIFIABLE',
  'LOCAL_RECEIPT_IO_FAILED','LOCAL_RECEIPT_BUDGET_EXCEEDED','LOCAL_RECEIPT_FORMAT_FAILED',
  'LOCAL_RECEIPT_CLOSE_FAILED','LOCAL_RECEIPT_SUMMARY_FAILED','LOCAL_RECEIPT_OBSERVER_FAILED','LOCAL_RECEIPT_OUTPUT_FAILED']);
const operatorStates=new Set(['not_reached','prompted','confirmed','rejected','input_timeout','input_failed']);

const confirmationStages=new Set(['interface-initializing','question-initialized','answer-returned','input-timeout','input-failed','unavailable']);
const confirmationTypes=new Set(['string','undefined','null','boolean','number','bigint','symbol','object','function']);
const confirmationLineLimit=4096,confirmationElapsedLimit=OPERATOR_CONFIRMATION_TIMEOUT_MS;
const intrinsicPromiseThen=Promise.prototype.then;
export function safeConfirmationDiagnostic(value){
  if(value===null||typeof value!=='object'||utilTypes.isProxy(value)||Array.isArray(value))return undefined;
  const stage=own(value,'stage');if(typeof stage!=='string'||!confirmationStages.has(stage))return undefined;
  const clean={schema:1,stage},type=own(value,'input_type');
  if(typeof type==='string'&&confirmationTypes.has(type))clean.input_type=type;
  const length=own(value,'received_length');if(typeof length==='number'&&Number.isSafeInteger(length)&&length>=0&&length<=confirmationLineLimit)clean.received_length=length;
  if(own(value,'expected_length')===CONFIRMATION_KEYWORD.length)clean.expected_length=CONFIRMATION_KEYWORD.length;
  const elapsed=own(value,'elapsed_ms');if(typeof elapsed==='number'&&Number.isSafeInteger(elapsed)&&elapsed>=0&&elapsed<=confirmationElapsedLimit)clean.elapsed_ms=elapsed;
  for(const key of ['empty','control','non_ascii','outer_whitespace','exact_match','length_capped','scan_complete']){
    const flag=own(value,key);if(typeof flag==='boolean')clean[key]=flag;
  }
  return clean;
}
const confirmationElapsed=value=>typeof value==='number'&&Number.isFinite(value)?Math.floor(Math.max(0,Math.min(confirmationElapsedLimit,value))):undefined;
const whitespaceCode=code=>code>=9&&code<=13||code===32||code===160||code===5760||code>=8192&&code<=8202||[8232,8233,8239,8287,12288,65279].includes(code);
// Classify only primitive data; acceptance remains the helper's one comparison.
// No input fragment, hash, string conversion or property of nonstrings is used.
export function confirmationAnswerDiagnostic(answer,release,elapsedMs){
  if(!textMatches(SHA,release))return undefined;
  const value={stage:'answer-returned',input_type:answer===null?'null':typeof answer,expected_length:CONFIRMATION_KEYWORD.length,elapsed_ms:confirmationElapsed(elapsedMs)};
  if(typeof answer==='string'){
    const length=answer.length,scan=Math.min(length,confirmationLineLimit);let control=false,nonAscii=false;
    for(let index=0;index<scan;index++){const code=answer.charCodeAt(index);if(code<=31||code>=127&&code<=159)control=true;if(code>127)nonAscii=true;}
    value.received_length=scan;value.length_capped=length>confirmationLineLimit;value.scan_complete=length<=confirmationLineLimit;value.empty=length===0;
    value.outer_whitespace=length>0&&(whitespaceCode(answer.charCodeAt(0))||whitespaceCode(answer.charCodeAt(length-1)));
    if(value.scan_complete||control)value.control=control;if(value.scan_complete||nonAscii)value.non_ascii=nonAscii;
  }
  return safeConfirmationDiagnostic(value);
}

const outcomes=new WeakMap();
export const promotionResultFor=error=>error&&typeof error==='object'?outcomes.get(error):undefined;
function problem(code){const error=new Error(code);error.code=code;return error;}
function addCode(list,error,fallback='LOCAL_RECEIPT_IO_FAILED'){
  const code=receiptCodes.has(own(error,'code'))?own(error,'code'):fallback;
  if(!list.includes(code)&&list.length<RECEIPT_LIMITS.errorCodes)list.push(code);
}
function safeOutcome(value){
  const publicationStatus=own(value,'publication_status'),operatorState=own(value,'operator_state');
  const clean={schema:1,autoRetryAllowed:false,
    publication_status:['verified','failed','not-attempted','skipped','unknown'].includes(publicationStatus)?publicationStatus:'unknown',
    operator_state:operatorStates.has(operatorState)?operatorState:'not_reached'};
  if(own(value,'result'))clean.result=safePublishReport(own(value,'result'));
  if(own(value,'primary'))clean.primary=safeCause(own(value,'primary'));
  const release=own(value,'release');if(textMatches(SHA,release))clean.release=release;
  const confirmation=safeConfirmationDiagnostic(own(value,'confirmation_diagnostic'));if(confirmation)clean.confirmation_diagnostic=confirmation;
  clean.evidence_errors=safeEvidenceCodes(own(value,'evidence_errors'));
  return clean;
}
function safeEvidenceCodes(value){return [...new Set(ownItems(value,RECEIPT_LIMITS.errorCodes).filter(v=>typeof v==='string'&&receiptCodes.has(v)))];}
function safeRecord(value){
  const phase=own(value,'phase');
  if(!['initialized','verified-github-candidate','rollback-snapshot','activation-attempt','native-active','native-restored',
    'browser-diagnostic','primary-failure','operator','operator-diagnostic','failure','publication-outcome'].includes(phase))throw problem('LOCAL_RECEIPT_FORMAT_FAILED');
  const clean={phase};
  if(phase==='browser-diagnostic')clean.diagnostic=safeBrowserDiagnostic(own(value,'diagnostic'));
  else if(phase==='operator-diagnostic')clean.diagnostic=safeConfirmationDiagnostic(own(value,'diagnostic'))||{schema:1,stage:'unavailable'};
  else if(phase==='operator'){const state=own(value,'operator_state');clean.operator_state=operatorStates.has(state)?state:'not_reached';}
  else if(phase==='failure'){
    clean.cause=safeCause(own(value,'cause'));if(own(value,'report'))clean.report=safePublishReport(own(value,'report'));
  }else if(phase==='publication-outcome')clean.outcome=safeOutcome(own(value,'outcome'));
  else {
    clean.report=safePublishReport(own(value,'report')||value);
    const marker=own(value,'marker');
    if(typeof marker==='string'&&/^class-release:[a-f0-9]{40}:[a-f0-9-]{36}$/i.test(marker))clean.marker=marker;
    const provenance=own(value,'provenance');
    if(provenance){clean.provenance={};
      for(const k of ['preparation_run_id','preparation_run_attempt','artifact_id']){const id=primitiveId(own(provenance,k));if(id!==undefined)clean.provenance[k]=id;}
      const digest=own(provenance,'artifact_digest');if(textMatches(/^sha256:[a-f0-9]{64}$/,digest))clean.provenance.artifact_digest=digest;}
  }
  return clean;
}

// Only read the current token's SID and this path's DACL. No ACL modification,
// elevation, execution-policy override, shell interpolation or token environment.
const PINNED_WINDOWS_SYSTEM_DIRECTORY='C:\\Windows';
// The default is a reviewed host policy literal, never SystemRoot/PATH/CWD.
// The alternative directory/files arguments are explicit JS fixture seams only.
export function resolveWindowsAclHost({trustedSystemDirectory=PINNED_WINDOWS_SYSTEM_DIRECTORY,systemFiles={lstatSync,realpathSync}}={}){
  try{
    if(typeof trustedSystemDirectory!=='string'||! /^[a-z]:\\/i.test(trustedSystemDirectory)
      ||/[\x00-\x1f]/.test(trustedSystemDirectory)||win32.normalize(trustedSystemDirectory)!==trustedSystemDirectory
      ||trustedSystemDirectory===win32.parse(trustedSystemDirectory).root)throw problem('LOCAL_RECEIPT_ACL_UNVERIFIABLE');
    const executable=win32.join(trustedSystemDirectory,'System32','WindowsPowerShell','v1.0','powershell.exe');
    for(let at=executable;;at=win32.dirname(at)){
      const stat=systemFiles.lstatSync(at),canonical=systemFiles.realpathSync(at);
      if(stat.isSymbolicLink()||!(at===executable?stat.isFile():stat.isDirectory())
        ||typeof canonical!=='string'||canonical.toLowerCase()!==at.toLowerCase())throw problem('LOCAL_RECEIPT_ACL_UNVERIFIABLE');
      if(at===win32.parse(at).root)break;
    }
    return {executable,systemRoot:trustedSystemDirectory};
  }catch{throw problem('LOCAL_RECEIPT_ACL_UNVERIFIABLE');}
}
export function readWindowsAcl(path,{run=execFileSync,trustedSystemDirectory,systemFiles}={}){
  if(typeof path!=='string'||path.length===0||path.length>32767||/[\x00-\x1f]/.test(path))throw problem('LOCAL_RECEIPT_ACL_UNVERIFIABLE');
  const {executable,systemRoot}=resolveWindowsAclHost({trustedSystemDirectory,systemFiles});
  const script="$ErrorActionPreference='Stop';$p=([Console]::In.ReadToEnd()|ConvertFrom-Json).path;"+
    "$a=Get-Acl -LiteralPath $p;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;"+
    "$r=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|ForEach-Object {"+
    "@{sid=$_.IdentityReference.Value;allow=($_.AccessControlType -eq 'Allow');rights=[int]$_.FileSystemRights;"+
    "applies=(($_.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0)}});"+
    "@{sid=$sid;owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;access=$r}|ConvertTo-Json -Depth 4 -Compress";
  try{return JSON.parse(run(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
    input:JSON.stringify({path}),encoding:'utf8',timeout:3000,maxBuffer:16384,windowsHide:true,
    cwd:systemRoot,env:{SystemRoot:systemRoot,WINDIR:systemRoot},
    stdio:['pipe','pipe','ignore']}));}catch{throw problem('LOCAL_RECEIPT_ACL_UNVERIFIABLE');}
}
export function verifyWindowsAcl(document){
  const sid=own(document,'sid'),access=own(document,'access');
  if(!textMatches(/^S-1-5-21-(?:[0-9]+-){2}[0-9]+-[0-9]+$/,sid)||own(document,'owner')!==sid||!Array.isArray(access)||!access.length||access.length>256)
    throw problem('LOCAL_RECEIPT_ACL_UNVERIFIABLE');
  let rights=0;
  for(const rule of ownItems(access,256)){
    if(own(rule,'allow')!==true||![sid,'S-1-5-18','S-1-5-32-544'].includes(own(rule,'sid'))||!Number.isInteger(own(rule,'rights'))||typeof own(rule,'applies')!=='boolean')
      throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
    if(own(rule,'sid')===sid&&own(rule,'applies'))rights|=own(rule,'rights');
  }
  if((rights&0x1f01ff)!==0x1f01ff)throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
  return true;
}
async function rejectLinkedAncestry(path,io){
  let at=resolve(path);
  while(true){const stat=await io.lstat(at);if(stat.isSymbolicLink()||!stat.isDirectory())throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
    if(resolve(await io.realpath(at)).toLowerCase()!==at.toLowerCase())throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
    const parent=dirname(at);if(parent===at)break;at=parent;}
}
export async function verifyPrivateReceiptPath(path,{io=fs,platform=process.platform,acl=readWindowsAcl,file=false,uid=process.getuid?.()}={}){
  const stat=await io.lstat(path);
  if(stat.isSymbolicLink()||!(file?stat.isFile():stat.isDirectory())||resolve(await io.realpath(path)).toLowerCase()!==resolve(path).toLowerCase())throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
  if(platform==='win32')verifyWindowsAcl(await acl(path));
  else if(platform==='linux'||platform==='darwin'){
    if(!Number.isInteger(uid)||stat.uid!==uid||(stat.mode&0o777)!==(file?0o600:0o700))throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
  }else throw problem('LOCAL_RECEIPT_ACL_UNVERIFIABLE');
  return true;
}
function selectReceiptBase(env){
  const key='CLASS_RELEASE_RECEIPT_BASE';let present,descriptor;
  try{present=Reflect.has(env,key);descriptor=Object.getOwnPropertyDescriptor(env,key);}
  catch{throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');}
  // Preserve the original default only when the setting is genuinely absent.
  // An inherited/accessor/undefined/invalid explicit setting never falls back.
  if(!present)return resolve(env.LOCALAPPDATA||join(homedir(),'.local','share'));
  const value=descriptor&&'value'in descriptor?descriptor.value:undefined;
  if(typeof value!=='string'||!value.length||value.length>32767||/[\x00-\x1f\x7f]/.test(value))throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
  if(process.platform==='win32'&&(!/^[a-z]:[\\/]/i.test(value)||/[<>:"|?*]/.test(value.slice(2))||/[. ](?:[\\/]|$)/.test(value)))
    throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
  const supplied=process.platform==='win32'?value.replaceAll('/','\\'):value;
  if(!isAbsolute(supplied))throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
  const canonical=resolve(supplied);
  if(canonical!==supplied||canonical===parse(canonical).root)throw problem('LOCAL_RECEIPT_PATH_UNTRUSTED');
  return canonical;
}
export async function createLocalJournal({env=process.env,io=fs,platform=process.platform,acl=readWindowsAcl,uid=process.getuid?.()}={}){
  const base=selectReceiptBase(env);
  const options={io,platform,acl,uid};let directory=base,lock,handle,receipt,summary,lockPath;
  try{
    // Check existing ancestors before creating descendants: recursive mkdir can
    // otherwise traverse a pre-existing junction. Never repair ACLs implicitly.
    await rejectLinkedAncestry(base,io);await verifyPrivateReceiptPath(base,options);
    for(const name of ['ClassVision','release-control']){
      directory=join(directory,name);try{await io.mkdir(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
      await verifyPrivateReceiptPath(directory,options);
    }
    lockPath=join(directory,'frontend-promotion.lock');
    try{lock=await io.open(lockPath,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|(constants.O_NOFOLLOW||0),0o600);}
    catch(error){if(error.code==='EEXIST')throw problem('LOCAL_PROMOTION_LOCKED_INSPECT_BEFORE_REMOVING');throw error;}
    await verifyPrivateReceiptPath(lockPath,{...options,file:true});
    receipt=join(directory,'promotion-'+Date.now()+'-'+randomUUID()+'.jsonl');summary=receipt+'.result.json';
    handle=await io.open(receipt,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|(constants.O_NOFOLLOW||0),0o600);
    await verifyPrivateReceiptPath(receipt,{...options,file:true});
  }catch(error){
    try{await handle?.close();}catch{}
    if(lock){try{await lock.close();}catch{}try{await io.unlink(lockPath);}catch{}}
    if(receiptCodes.has(error.code)||error.code==='LOCAL_PROMOTION_LOCKED_INSPECT_BEFORE_REMOVING')throw error;
    throw problem('LOCAL_RECEIPT_INIT_FAILED');
  }
  let queue=Promise.resolve(),bytes=0,progress=0,activated=false,closed=false;
  const errors=[];
  async function writeAll(target,data){let offset=0;while(offset<data.length){const written=await target.write(data,offset,data.length-offset);
    if(!Number.isInteger(written?.bytesWritten)||written.bytesWritten<=0||written.bytesWritten>data.length-offset)throw problem('LOCAL_RECEIPT_IO_FAILED');offset+=written.bytesWritten;}await target.sync();}
  function enqueue(value,terminal=false){
    let buffer;
    try{buffer=Buffer.from(JSON.stringify(safeRecord(value))+'\n');
      if(closed||buffer.length>RECEIPT_LIMITS.recordBytes||bytes+buffer.length>RECEIPT_LIMITS.journalBytes-(terminal?0:RECEIPT_LIMITS.terminalReserve)
        ||!terminal&&progress>=RECEIPT_LIMITS.progressRecords)throw problem('LOCAL_RECEIPT_BUDGET_EXCEEDED');
    }catch(error){addCode(errors,error);return Promise.reject(error);}
    bytes+=buffer.length;if(!terminal)progress++;
    const pending=queue.then(()=>writeAll(handle,buffer));
    queue=pending.catch(error=>{addCode(errors,error);});return pending;
  }
  return {receipt,summary,
    async snapshot(value){
      if(!activated&&errors.length)throw problem(errors[0]);
      try{await enqueue(value,true);
        // An earlier queued observer may have failed while this write waited.
        // Drain first, then enforce the activation fence as well as at entry.
        if(!activated&&errors.length)throw problem(errors[0]);
        if(value.phase==='activation-attempt')activated=true;}
      catch(error){if(!activated)throw error;}
    },
    observe(value){try{void enqueue(value).catch(()=>{});}catch(error){addCode(errors,error);}},
    async finalize(value){
      const outcome=safeOutcome(value);for(const code of outcome.evidence_errors)addCode(errors,{code});
      try{await enqueue({phase:'publication-outcome',outcome},true);}catch(error){addCode(errors,error);}
      await queue;closed=true;
      try{await handle.close();}catch{addCode(errors,{},'LOCAL_RECEIPT_CLOSE_FAILED');}
      try{await lock.close();await io.unlink(lockPath);}catch{addCode(errors,{},'LOCAL_RECEIPT_CLOSE_FAILED');}
      let contract={...outcome,evidence_errors:[...errors],receipt_status:errors.length?'incomplete':'complete',
        outcome:outcome.publication_status==='verified'?(errors.length?'published-evidence-incomplete':'published-verified'):'publication-not-verified',summary_persisted:true};
      let pending;
      try{
        const data=Buffer.from(JSON.stringify(contract,null,2)+'\n');if(data.length>RECEIPT_LIMITS.summaryBytes)throw problem('LOCAL_RECEIPT_BUDGET_EXCEEDED');
        pending=await io.open(summary+'.pending',constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|(constants.O_NOFOLLOW||0),0o600);
        await verifyPrivateReceiptPath(summary+'.pending',{...options,file:true});
        await writeAll(pending,data);await pending.close();pending=null;await io.rename(summary+'.pending',summary);
      }catch(error){addCode(errors,error,'LOCAL_RECEIPT_SUMMARY_FAILED');contract={...contract,receipt_status:'incomplete',summary_persisted:false,
        outcome:outcome.publication_status==='verified'?'published-evidence-incomplete':'publication-not-verified',evidence_errors:[...errors]};
        try{await pending?.close();}catch{}}
      return {...contract,complete:contract.receipt_status==='complete',receipt,summary:contract.summary_persisted?summary:null};
    },
  };
}

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export function requireCleanRelease(sha,{git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']})}={}) {
  if(!textMatches(SHA,sha)) throw problem('LOCAL_RELEASE_SHA_REQUIRED');
  try {
    if(git('rev-parse','HEAD').trim()!==sha || git('status','--porcelain','--untracked-files=normal').trim()
      || !/^https:\/\/github\.com\/lizhengyi3003\/linlang-vision-frontend(?:\.git)?$/.test(git('remote','get-url','origin').trim()))
      throw new Error('LOCAL_CHECKOUT_NOT_EXACT_CLEAN_RELEASE');
  } catch {throw problem('LOCAL_CHECKOUT_NOT_EXACT_CLEAN_RELEASE');}
}
export async function confirmVisibleRelease({release,timeoutMs,input,output,terminalFactory=createInterface,observe=()=>{},onDiagnostic=()=>{}}){
  if(!textMatches(SHA,release))throw problem('LOCAL_RELEASE_SHA_REQUIRED');
  const signal=AbortSignal.timeout(timeoutMs),started=performance.now(),expected=CONFIRMATION_KEYWORD;let terminal,primary;
  const elapsed=()=>confirmationElapsed(performance.now()-started);
  const emit=value=>{
    const clean=safeConfirmationDiagnostic(value);if(!clean)return;
    try{
      const pending=onDiagnostic(clean);
      // Never read an arbitrary thenable's properties or assimilate it. Only
      // drain ordinary native promises from a trusted observation callback.
      if(utilTypes.isPromise(pending)&&Object.getPrototypeOf(pending)===Promise.prototype&&!Object.getOwnPropertyDescriptor(pending,'constructor'))
        intrinsicPromiseThen.call(pending,undefined,()=>{});
    }catch{}
  };
  observe('prompted');emit({stage:'interface-initializing',elapsed_ms:elapsed()});
  try{
    terminal=terminalFactory({input,output});
    const waiting=terminal.question('Confirm the visible site is correct, not a challenge/error page.\n'+
      'Target release SHA (display only):\n'+release+'\n'+
      'Human confirmation wait: '+(timeoutMs/60000)+' minutes for this one question.\n'+
      'At THIS prompt, type CONFIRM only and press Enter ONCE:\n'+expected+'\n'+
      'Do not append the SHA or spaces. PS> means the controller is already finished.\nConfirmation keyword: ',{signal});
    // This marks the synchronous question() call returning, not physical
    // rendering, a pending answer or proof that a person saw the prompt.
    emit({stage:'question-initialized',elapsed_ms:elapsed()});
    const answer=await waiting;
    const accepted=typeof answer==='string'&&answer===expected;
    let diagnostic;try{diagnostic=confirmationAnswerDiagnostic(answer,release,elapsed());}catch{}
    emit({...diagnostic,stage:'answer-returned',elapsed_ms:elapsed(),exact_match:accepted});
    observe(accepted?'confirmed':'rejected');return accepted;
  }catch(error){primary=error;emit({stage:signal.aborted?'input-timeout':'input-failed',elapsed_ms:elapsed()});observe(signal.aborted?'input_timeout':'input_failed');throw error;}
  finally{try{terminal?.close();}catch(error){if(!primary)throw error;}}
}

// Explicit JS dependency injection is for synthetic tests only. The CLI exposes
// none of these seams through a candidate, environment flag or command argument.
export async function promoteLocal({env=process.env,input=stdin,output=stdout,
  load=loadCandidateFromRun,checkCheckout=requireCleanRelease,loadChromium,
  journalFactory=createLocalJournal,publisher=publishFrontend,terminalFactory=createInterface}={}) {
  if(env.CI==='true'||env.GITHUB_ACTIONS==='true'||!input.isTTY||!output.isTTY)throw problem('LOCAL_INTERACTIVE_BROWSER_REQUIRED');
  const errors=[];let boundary=false,active=null,result,primary,hasPrimary=false,release,operatorState='not_reached',confirmationDiagnostic;
  const journal=await journalFactory({env});
  const observe=value=>{try{journal.observe(value);}catch(error){addCode(errors,error,'LOCAL_RECEIPT_OBSERVER_FAILED');}};
  const say=text=>{try{output.write(text);}catch(error){if(!boundary)throw problem('LOCAL_RECEIPT_OUTPUT_FAILED');
    addCode(errors,error,'LOCAL_RECEIPT_OUTPUT_FAILED');}};
  const record=async value=>{
    if(value.phase==='native-active')active=value;
    try{await journal.snapshot(value);}
    catch(error){if(!boundary)throw error;addCode(errors,error);}
    if(value.phase==='activation-attempt')boundary=true;
    if(value.phase==='native-active')say('Pending browser confirmation: deployment '+value.deployment_id+' version '+value.version_id+'\n');
  };
  try{
    // Failure recording exists before GitHub reads, checkout checks and module
    // loading. The imported function finalizes it too, not only its CLI catch.
    await record({phase:'initialized'});
    const selected=await load({runId:env.PREPARED_RUN_ID,token:env.GH_TOKEN});
    release=selected.candidate.release;checkCheckout(release);
    await record({phase:'verified-github-candidate',release,version_id:selected.candidate.version_id,provenance:selected.provenance});
    say('Prepared SHA: '+release+'\nNative version: '+selected.candidate.version_id+
      '\nPrepared artifact digest: '+selected.provenance.artifact_digest+'\nSource dist digest: '+selected.candidate.source_dist.artifact_digest+
      '\nPrevious deployment: '+selected.candidate.previous.deployment_id+'\n');
    const require=createRequire(import.meta.url);
    const chromium=loadChromium?await loadChromium():require(env.BROWSER_PLAYWRIGHT_MODULE||'@playwright/test').chromium;
    const releaseCheck=createBrowserReleaseVerifier({chromium,environment:env,getOperatorState:()=>operatorState,
      onDiagnostic:diagnostic=>observe({phase:'browser-diagnostic',diagnostic}),
      confirm:async({release:requested,timeoutMs})=>{
        if(!active||active.release!==requested||active.version_id!==selected.candidate.version_id)return false;
        say('Confirming native deployment '+active.deployment_id+'; prepared artifact '+selected.provenance.artifact_digest+'\n');
        try{
          return await confirmVisibleRelease({release:requested,timeoutMs,input,output,terminalFactory,
            observe:state=>{operatorState=state;observe({phase:'operator',operator_state:state});},
            onDiagnostic:value=>{const clean=safeConfirmationDiagnostic(value);if(!clean)return;
              confirmationDiagnostic=clean;observe({phase:'operator-diagnostic',diagnostic:clean});}});
        }finally{
          // Print only a fresh primitive projection after the original close attempt;
          // diagnostic output must not corrupt a pending prompt or the primary.
          const clean=safeConfirmationDiagnostic(confirmationDiagnostic);
          if(clean)try{say('Confirmation diagnostic: '+JSON.stringify(clean)+'\n');}catch(error){addCode(errors,error,'LOCAL_RECEIPT_OUTPUT_FAILED');}
        }
      }});
    // Always the real browser verifier in production; no HTTP fallback.
    result=await publisher({operation:'promote',candidate:selected.candidate,releaseCheck,
      env:{...env,GITHUB_REPOSITORY:REPOSITORY,RELEASE_SHA:release},onSnapshot:record,onDiagnostic:observe});
    if(result.status!=='verified')throw problem('LOCAL_PROMOTION_SKIPPED');
    if(result.diagnostic_delivery_failed||result.public_health?.diagnostic_delivery_failed)addCode(errors,{},'LOCAL_RECEIPT_OBSERVER_FAILED');
  }catch(error){
    primary=error;hasPrimary=true;
    // Only receipt I/O is contained here; publisher/domain errors have already
    // followed the original ownership/recovery path and remain the primary.
    try{await journal.snapshot({phase:'failure',cause:safeCause(error),report:own(error,'report')});}
    catch(receiptError){addCode(errors,receiptError);}
  }
  const outcome=safeOutcome({publication_status:result?.status==='verified'?'verified':boundary?'failed':result?.status==='skipped'?'skipped':'not-attempted',
    result:result||own(primary,'report'),primary:hasPrimary?safeCause(primary):undefined,release,operator_state:operatorState,evidence_errors:errors,confirmation_diagnostic:confirmationDiagnostic});
  let saved;
  try{saved=await journal.finalize(outcome);}
  catch(error){addCode(errors,error,'LOCAL_RECEIPT_SUMMARY_FAILED');saved={complete:false,receipt_status:'incomplete',summary_persisted:false};}
  const complete=saved.complete===true&&errors.length===0;
  const contract={...outcome,receipt_status:complete?'complete':'incomplete',summary_persisted:saved.summary_persisted===true,
    outcome:outcome.publication_status==='verified'?(complete?'published-verified':'published-evidence-incomplete'):'publication-not-verified',
    evidence_errors:[...new Set([...outcome.evidence_errors,...safeEvidenceCodes(own(saved,'evidence_errors')),...errors])].slice(0,RECEIPT_LIMITS.errorCodes)};
  if(hasPrimary){if(primary&&typeof primary==='object')outcomes.set(primary,contract);throw primary;}
  if(!complete){const error=problem('LOCAL_PUBLISHED_EVIDENCE_INCOMPLETE');error.report=contract;outcomes.set(error,contract);throw error;}
  return {result,receipt:journal.receipt,summary:saved.summary,contract};
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {const value=await promoteLocal();console.log(JSON.stringify(value.contract));}
  catch(error) {
    const contract=promotionResultFor(error);
    console.error(JSON.stringify(contract||{schema:1,outcome:'publication-not-verified',publication_status:'not-attempted',
      receipt_status:'incomplete',autoRetryAllowed:false,primary:safeCause(error)}));
    process.exitCode=1;
  }
}
