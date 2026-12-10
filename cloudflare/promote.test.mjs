import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,dirname,join,sep} from 'node:path';
import {constants} from 'node:fs';
import {PassThrough,Writable} from 'node:stream';
import * as cryptoAgent from 'node:crypto';
import * as promotion from './promote.mjs';
import {promoteLocal,promotionResultFor,createLocalJournal,verifyWindowsAcl,readWindowsAcl,
  verifyPrivateReceiptPath,confirmVisibleRelease,RECEIPT_LIMITS} from './promote.mjs';

const realFetch=globalThis.fetch;
globalThis.fetch=()=>{throw new Error('REAL_NETWORK_FORBIDDEN');};
after(()=>{globalThis.fetch=realFetch;});

test('imported promoteLocal durably finalizes a loader failure without losing the original error',async()=>{
  const events=[];
  const primary=new Error('synthetic-token-query-header-body-env-must-not-be-saved');
  const journal={
    receipt:'synthetic-private-journal',
    snapshot:async value=>events.push(value.phase),
    observe:()=>{},
    finalize:async value=>{events.push('finalize');assert.equal(JSON.stringify(value).includes(primary.message),false);
      return {complete:true,receipt:'synthetic-private-journal',summary:'synthetic-private-result'};},
  };
  await assert.rejects(promoteLocal({env:{},input:{isTTY:true},output:{isTTY:true,write:()=>{}},
    journalFactory:async()=>{events.push('factory');return journal;},
    load:async()=>{throw primary;}}),error=>error===primary);
  assert.deepEqual(events,['factory','initialized','failure','finalize']);
});

const sha='a'.repeat(40),version='33333333-3333-4333-8333-333333333333',deployment='66666666-6666-4666-8666-666666666666';
test('15-minute confirmation: safe diagnostics retain eleven-minute waits and cap at fifteen minutes',()=>{
  const answer=promotion.confirmationAnswerDiagnostic('CONFIRM',sha,11*60000);
  assert.equal(answer.elapsed_ms,11*60000);assert.equal(answer.input_type,'string');assert.equal(answer.received_length,7);
  assert.equal(promotion.safeConfirmationDiagnostic(answer).elapsed_ms,11*60000);
  assert.equal(promotion.confirmationAnswerDiagnostic('',sha,1e9).elapsed_ms,15*60000);
});
const sid='S-1-5-21-111-222-333-1001';
const goodAcl=()=>({sid,owner:sid,access:[{sid,allow:true,rights:0x1f01ff,applies:true},{sid:'S-1-5-18',allow:true,rights:0x1f01ff,applies:true}]});
function memoryFs({fault=()=>{},shortWrite=false}={}){
  const base=resolve('synthetic-private-root'),nodes=new Map();let p=base;
  while(true){nodes.set(p,{directory:true,mode:0o700,uid:123});const parent=dirname(p);if(parent===p)break;p=parent;}
  const get=path=>{const value=nodes.get(resolve(path));if(!value){const error=new Error('synthetic path');error.code='ENOENT';throw error;}return value;};
  const events=[];
  const io={
    async lstat(path){const n=get(path);return {...n,isSymbolicLink:()=>n.link===true,isDirectory:()=>n.directory===true,isFile:()=>n.directory===false};},
    async realpath(path){get(path);return resolve(path);},
    async mkdir(path){if(nodes.has(resolve(path))){const error=new Error('exists');error.code='EEXIST';throw error;}nodes.set(resolve(path),{directory:true,mode:0o700,uid:123});},
    async open(path,flags,mode){fault('open',path);assert.ok(flags&constants.O_EXCL);assert.equal(mode,0o600);
      if(nodes.has(resolve(path)))throw new Error('exclusive file exists');
      const node={directory:false,mode,uid:123,bytes:Buffer.alloc(0)};nodes.set(resolve(path),node);
      return {async write(data,offset,length){fault('write',path,data.subarray(offset,offset+length));
        const count=shortWrite?Math.min(7,length):length;node.bytes=Buffer.concat([node.bytes,data.subarray(offset,offset+count)]);
        events.push(['write',path,count]);return {bytesWritten:count};},
      async sync(){fault('sync',path);events.push(['sync',path]);},async close(){fault('close',path);events.push(['close',path]);}};
    },
    async unlink(path){fault('unlink',path);nodes.delete(resolve(path));},
    async rename(from,to){fault('rename',to);nodes.set(resolve(to),get(from));nodes.delete(resolve(from));},
  };
  return {base,nodes,events,io,options:{env:{LOCALAPPDATA:base},io,platform:'win32',acl:async()=>goodAcl()},
    text:path=>get(path).bytes.toString('utf8')};
}
function memoryJournal(overrides={}){
  const events=[];const journal={receipt:'synthetic-private-receipt',events,
    snapshot:async value=>events.push(value),observe:value=>events.push(value),
    finalize:async value=>{journal.final=value;return {complete:true,summary_persisted:true,evidence_errors:[],summary:'synthetic-private-summary'};},...overrides};
  return journal;
}
function localArgs(journal,extra={}){
  return {env:{},input:{isTTY:true},output:{isTTY:true,write:()=>{}},journalFactory:async()=>journal,
    load:async()=>({candidate:{release:sha,version_id:version,source_dist:{artifact_digest:'sha256:'+'b'.repeat(64)},previous:{deployment_id:deployment}},
      provenance:{artifact_digest:'sha256:'+'c'.repeat(64)}}),checkCheckout:()=>{},loadChromium:async()=>({launch(){throw new Error('browser-not-in-this-test');}}),
    publisher:async({onSnapshot})=>{await onSnapshot({phase:'activation-attempt',release:sha,version_id:version});
      await onSnapshot({phase:'native-active',release:sha,version_id:version,deployment_id:deployment});
      return {status:'verified',release:sha,version_id:version,deployment_id:deployment};},...extra};
}

test('real journal handles short writes and has an identical durable sidecar and returned outcome',async()=>{
  const f=memoryFs({shortWrite:true}),journal=await createLocalJournal(f.options);
  await journal.snapshot({phase:'verified-github-candidate',release:sha});
  const result=await journal.finalize({publication_status:'not-attempted',operator_state:'not_reached'});
  assert.equal(result.complete,true);assert.equal(result.summary_persisted,true);
  const disk=JSON.parse(f.text(result.summary));
  for(const key of ['publication_status','receipt_status','outcome','summary_persisted','autoRetryAllowed'])assert.equal(disk[key],result[key]);
  const records=f.text(journal.receipt).trim().split('\n').map(JSON.parse);assert.equal(records.length,2);
  assert.equal(f.nodes.has(join(f.base,'ClassVision','release-control','frontend-promotion.lock')),false);
});

test('journal and summary serialization drop secret-bearing arbitrary fields and invoke no getters',async()=>{
  const f=memoryFs(),journal=await createLocalJournal(f.options);
  const error=new Error('synthetic-secret-token query header body env input');error.code='synthetic-secret-code';
  error.report={body:'synthetic-secret-body'};
  await journal.snapshot({phase:'failure',cause:error,report:{release:sha,body:error.message,headers:error.message,
    cause:error,get native(){throw new Error('getter');}}});
  journal.observe({phase:'browser-diagnostic',diagnostic:{kind:'failure',stage:'navigation',original:error,input:error.message}});
  const result=await journal.finalize({publication_status:'failed',primary:error,body:error.message,env:error.message,
    result:{status:'failed',url:'https://synthetic-secret.invalid?query=bad',report:error.report}});
  assert.doesNotMatch(f.text(journal.receipt)+f.text(result.summary),/synthetic-secret|https:|query=|Bearer/);
  assert.equal(result.primary.code,'UNCLASSIFIED');assert.equal(result.autoRetryAllowed,false);
});

test('DACL documents require the actual current owner and exclude other readers, deny rules and weak rights',()=>{
  assert.equal(verifyWindowsAcl(goodAcl()),true);
  for(const change of [v=>v.owner='S-1-5-18',v=>v.access.push({sid:'S-1-1-0',allow:true,rights:1}),
    v=>v.access[0].allow=false,v=>v.access[0].rights=1,v=>v.access[0].applies=false,v=>v.sid='synthetic-secret']){
    const value=goodAcl();change(value);assert.throws(()=>verifyWindowsAcl(value),/LOCAL_RECEIPT_/);
  }
});

test('Windows probe uses stdin, fixed read-only command and minimal environment, never an ACL mutation',()=>{
  let called=false;const systemFiles=syntheticSystemFiles();
  assert.deepEqual(readWindowsAcl('synthetic-private-path',{trustedSystemDirectory:'C:\\Windows Root',systemFiles,environment:{SystemRoot:'C:/Windows',WINDIR:'C:/Windows',GH_TOKEN:'synthetic-secret'},
    run:(exe,args,options)=>{called=true;assert.equal(exe,systemFiles.executable);
      assert.ok(args.includes('-NonInteractive'));assert.doesNotMatch(args.join(' '),/Set-Acl|icacls|Bypass|synthetic-private-path/);
      assert.equal(JSON.parse(options.input).path,'synthetic-private-path');assert.equal(options.env.GH_TOKEN,undefined);
      assert.equal(options.timeout,3000);return JSON.stringify(goodAcl());}}),goodAcl());
  assert.equal(called,true);
  assert.throws(()=>readWindowsAcl('synthetic',{trustedSystemDirectory:'C:\\Windows Root',systemFiles,run:()=>{throw new Error('synthetic-secret');}}),/LOCAL_RECEIPT_ACL_UNVERIFIABLE/);
});

test('untrusted existing ancestry and unverifiable permissions stop before any file or child is created',async()=>{
  for(const kind of ['link','acl','weak-posix']){
    const f=memoryFs();const before=f.nodes.size;
    if(kind==='link')f.nodes.get(f.base).link=true;
    if(kind==='acl')f.options.acl=async()=>{throw new Error('not-verifiable');};
    if(kind==='weak-posix'){f.options.platform='linux';f.options.uid=123;f.nodes.get(f.base).mode=0o755;}
    await assert.rejects(createLocalJournal(f.options));assert.equal(f.nodes.size,before);assert.equal(f.events.length,0);
  }
  const f=memoryFs();await assert.rejects(verifyPrivateReceiptPath(f.base,{...f.options,platform:'unsupported'}),/ACL_UNVERIFIABLE/);
});

test('progress queue and byte budgets are bounded, reject handlers are drained, terminal reserve remains usable',async()=>{
  const f=memoryFs(),journal=await createLocalJournal(f.options);
  for(let n=0;n<RECEIPT_LIMITS.progressRecords+500;n++)journal.observe({phase:'browser-diagnostic',diagnostic:{kind:'progress',stage:'navigation'}});
  const outcome=await journal.finalize({publication_status:'not-attempted'});
  assert.equal(outcome.complete,false);assert.ok(outcome.evidence_errors.includes('LOCAL_RECEIPT_BUDGET_EXCEEDED'));
  assert.ok(Buffer.byteLength(f.text(journal.receipt))<=RECEIPT_LIMITS.journalBytes);
  assert.equal(JSON.parse(f.text(journal.receipt).trim().split('\n').at(-1)).phase,'publication-outcome');
});

test('write and sync errors before activation are critical; after activation they only mark evidence incomplete',async()=>{
  for(const operation of ['write','sync']){
    let fail=false;const f=memoryFs({fault:(op,path)=>{if(fail&&op===operation&&path.endsWith('.jsonl'))throw new Error('synthetic-secret');}});
    const journal=await createLocalJournal(f.options);fail=true;
    await assert.rejects(journal.snapshot({phase:'activation-attempt',release:sha}));
    fail=false;const result=await journal.finalize({publication_status:'not-attempted'});assert.equal(result.complete,false);
    let after=false;const g=memoryFs({fault:(op,path)=>{if(after&&op===operation&&path.endsWith('.jsonl'))throw new Error('synthetic-secret');}});
    const live=await createLocalJournal(g.options);await live.snapshot({phase:'activation-attempt',release:sha});after=true;
    await live.snapshot({phase:'native-active',release:sha});after=false;
    const final=await live.finalize({publication_status:'verified',result:{status:'verified',release:sha,deployment_id:deployment}});
    assert.equal(final.outcome,'published-evidence-incomplete');assert.equal(final.publication_status,'verified');assert.equal(final.autoRetryAllowed,false);
  }
});

test('close, lock cleanup and summary failures cannot be reported as complete persisted evidence',async()=>{
  for(const operation of ['close','unlink','rename','summary-write','summary-close']){
    const f=memoryFs({fault:(op,path)=>{if(op===operation&&!(op==='close'&&path.endsWith('.pending'))
      ||operation==='summary-write'&&op==='write'&&path.endsWith('.pending')
      ||operation==='summary-close'&&op==='close'&&path.endsWith('.pending'))throw new Error('synthetic-secret');}});
    const journal=await createLocalJournal(f.options);const result=await journal.finalize({publication_status:'verified'});
    assert.equal(result.complete,false);assert.equal(result.outcome,'published-evidence-incomplete');assert.equal(result.autoRetryAllowed,false);
    if(operation==='rename'||operation==='summary-write'||operation==='summary-close')assert.equal(result.summary_persisted,false);
    else{assert.equal(JSON.parse(f.text(result.summary)).receipt_status,'incomplete');}
  }
});

test('frozen primary identity survives observer, failure record, finalizer and cleanup errors',async()=>{
  const primary=Object.freeze(new TypeError('synthetic-secret'));
  const journal=memoryJournal({snapshot:async value=>{if(value.phase==='failure')throw new Error('receipt-secret');},observe:()=>{throw new Error('observer-secret');},
    finalize:async()=>{throw new Error('summary-secret');}});
  await assert.rejects(promoteLocal(localArgs(journal,{load:async()=>{throw primary;}})),error=>error===primary);
  const result=promotionResultFor(primary);assert.equal(result.primary.type,'TypeError');assert.equal(result.receipt_status,'incomplete');
  assert.equal(result.publication_status,'not-attempted');assert.doesNotMatch(JSON.stringify(result),/synthetic-secret|receipt-secret|summary-secret/);
});

test('verified publication plus receipt failure is an explicit nonretryable error for imported callers',async()=>{
  const journal=memoryJournal({snapshot:async value=>{if(value.phase==='native-active')throw new Error('receipt-secret');}});
  await assert.rejects(promoteLocal(localArgs(journal)),error=>{
    assert.equal(error.code,'LOCAL_PUBLISHED_EVIDENCE_INCOMPLETE');assert.equal(error.report.outcome,'published-evidence-incomplete');
    assert.equal(error.report.publication_status,'verified');assert.equal(error.report.result.deployment_id,deployment);
    assert.equal(error.report.receipt_status,'incomplete');assert.equal(error.report.autoRetryAllowed,false);return true;
  });
});

test('post-activation progress output and diagnostic failures do not turn publication into recovery',async()=>{
  const journal=memoryJournal({observe:()=>{throw new Error('observer-secret');}});let completed=false;
  await assert.rejects(promoteLocal(localArgs(journal,{
    output:{isTTY:true,write:text=>{if(text.startsWith('Pending'))throw new Error('output-secret');}},
    publisher:async({onSnapshot,onDiagnostic})=>{await onSnapshot({phase:'activation-attempt',release:sha});
      await onSnapshot({phase:'native-active',release:sha,deployment_id:deployment,version_id:version});
      onDiagnostic({phase:'primary-failure'});completed=true;return {status:'verified',release:sha,deployment_id:deployment};},
  })),error=>error.report.publication_status==='verified');assert.equal(completed,true);
});

test('environment and candidate bypass-like flags never remove the real initial TTY refusal',async()=>{
  let initialized=false;
  await assert.rejects(promoteLocal({env:{SKIP_TTY:'true',ALLOW_TEST:'true'},input:{isTTY:false},output:{isTTY:true},
    journalFactory:async()=>{initialized=true;},load:async()=>({skip_confirm:true})}),/LOCAL_INTERACTIVE_BROWSER_REQUIRED/);
  assert.equal(initialized,false);
});

test('operator confirmation records actual rejection, observed abort and input error without saving input',async()=>{
  for(const answer of ['NO','CONFIRM']){
    const states=[];let closed=0;
    const result=await confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},observe:v=>states.push(v),
      terminalFactory:()=>({question:async()=>answer,close:()=>closed++})});
    assert.equal(result,answer==='CONFIRM');assert.deepEqual(states,['prompted',result?'confirmed':'rejected']);assert.equal(closed,1);
  }
  const states=[],primary=new Error('synthetic-input-secret');
  await assert.rejects(confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},observe:v=>states.push(v),
    terminalFactory:()=>({question:async()=>{throw primary;},close:()=>{throw new Error('cleanup-secret');}})}),error=>error===primary);
  assert.deepEqual(states,['prompted','input_failed']);
  const timed=[],keepAlive=setTimeout(()=>{},50);
  try{await assert.rejects(confirmVisibleRelease({release:sha,timeoutMs:2,input:{},output:{},observe:v=>timed.push(v),
    terminalFactory:()=>({question:async(_,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true})),close:()=>{}})}));
    assert.deepEqual(timed,['prompted','input_timeout']);}finally{clearTimeout(keepAlive);}
});

test('a queued diagnostic IO failure cannot race past the critical activation fence',async()=>{
  let fail=true;
  const f=memoryFs({fault:(op,path)=>{if(fail&&op==='sync'&&path.endsWith('.jsonl')){fail=false;throw new Error('synthetic-secret');}}});
  const journal=await createLocalJournal(f.options);
  journal.observe({phase:'browser-diagnostic',diagnostic:{kind:'progress',stage:'navigation'}});
  await assert.rejects(journal.snapshot({phase:'activation-attempt',release:sha}),/LOCAL_RECEIPT_IO_FAILED/);
  const result=await journal.finalize({publication_status:'not-attempted'});assert.equal(result.complete,false);
});

test('initial journal capability failure never loads a candidate or invokes publisher',async()=>{
  let touched=false;
  await assert.rejects(promoteLocal({env:{},input:{isTTY:true},output:{isTTY:true},
    journalFactory:async()=>{throw new Error('LOCAL_RECEIPT_ACL_UNVERIFIABLE');},
    load:async()=>{touched=true;},publisher:async()=>{touched=true;}}),/ACL_UNVERIFIABLE/);
  assert.equal(touched,false);
});

function syntheticSystemFiles(systemRoot='C:\\Windows Root',missing=false){
  const executable=systemRoot+'\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',seen=[];
  return {executable,seen,lstatSync:path=>{seen.push(path);if(missing)throw new Error('MISSING_SYSTEM_HOST');
    return {isSymbolicLink:()=>false,isFile:()=>path===executable,isDirectory:()=>path!==executable};},realpathSync:path=>path};
}

test('P2-1 Windows ACL host is a checked absolute system executable, independent of polluted PATH and CWD',()=>{
  const systemFiles=syntheticSystemFiles();let executed=0;
  assert.deepEqual(readWindowsAcl('synthetic-private-path',{trustedSystemDirectory:'C:\\Windows Root',systemFiles,
    environment:{PATH:'C:\\attacker',SystemRoot:'C:\\attacker',WINDIR:'C:\\attacker'},
    run:(exe,args,options)=>{executed++;assert.equal(exe,systemFiles.executable);assert.equal(options.cwd,'C:\\Windows Root');
      assert.equal(options.env.PATH,undefined);assert.equal(options.env.SystemRoot,'C:\\Windows Root');
      assert.ok(args.includes('-NoProfile'));return JSON.stringify(goodAcl());}}),goodAcl());
  assert.equal(executed,1);assert.ok(systemFiles.seen.includes(systemFiles.executable));
});

test('P2-1 missing trusted executable stops before process execution, candidate load or native publisher',async()=>{
  let executed=0,loaded=0,published=0;const f=memoryFs(),systemFiles=syntheticSystemFiles('C:\\Windows Root',true);
  await assert.rejects(promoteLocal({env:{},input:{isTTY:true},output:{isTTY:true},
    journalFactory:()=>createLocalJournal({...f.options,acl:path=>readWindowsAcl(path,{trustedSystemDirectory:'C:\\Windows Root',systemFiles,
      run:()=>{executed++;return JSON.stringify(goodAcl());}})}),
    load:async()=>{loaded++;throw new Error('UNEXPECTED_CANDIDATE_LOAD');},publisher:async()=>{published++;}}),/LOCAL_RECEIPT_ACL_UNVERIFIABLE/);
  assert.deepEqual([executed,loaded,published],[0,0,0]);assert.equal(f.events.length,0);
});

test('P2-1 default system-root policy ignores ambient paths and rejects linked or changed executable identity',()=>{
  let hooks=0,executed=0;const environment={get SystemRoot(){hooks++;throw new Error('polluted-root');},
    get PATH(){hooks++;throw new Error('polluted-path');},PWD:'C:\\untrusted working directory'};
  const systemFiles=syntheticSystemFiles('C:\\Windows');
  readWindowsAcl('synthetic-private-path',{environment,systemFiles,run:(exe,_args,options)=>{
    executed++;assert.equal(exe,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.equal(options.cwd,'C:\\Windows');return JSON.stringify(goodAcl());}});
  assert.equal(hooks,0);assert.equal(executed,1);
  for(const kind of ['link','identity','not-file']){
    const bad=syntheticSystemFiles();
    if(kind==='link')bad.lstatSync=()=>({isSymbolicLink:()=>true});
    if(kind==='identity')bad.realpathSync=()=> 'C:\\untrusted\\powershell.exe';
    if(kind==='not-file')bad.lstatSync=()=>({isSymbolicLink:()=>false,isFile:()=>false,isDirectory:()=>true});
    assert.throws(()=>readWindowsAcl('synthetic',{trustedSystemDirectory:'C:\\Windows Root',systemFiles:bad,
      run:()=>{executed++;throw new Error('MUST_NOT_EXECUTE');}}),/ACL_UNVERIFIABLE/);
  }assert.equal(executed,1);
});

test('P2-2 private receipts reject boxed provenance and digest hooks without calling or serializing them',async()=>{
  let hooks=0;const boxed=value=>{const object=new String(value);object.toJSON=()=>{hooks++;return {token:'synthetic-private-secret'};};return object;};
  const f=memoryFs(),journal=await createLocalJournal(f.options);
  await journal.snapshot({phase:'verified-github-candidate',release:boxed(sha),provenance:{
    preparation_run_id:boxed('42'),artifact_id:boxed('43'),artifact_digest:boxed('sha256:'+'d'.repeat(64))}});
  const result=await journal.finalize({publication_status:'failed',release:boxed(sha),result:{release:boxed(sha)}});
  assert.equal(hooks,0);assert.doesNotMatch(f.text(journal.receipt)+f.text(result.summary),/synthetic-private-secret/);
});

test('P2-2 hostile conversion fields cannot replace the frozen original primary',async()=>{
  let hooks=0;const hostile={get [Symbol.toPrimitive](){hooks++;throw new Error('synthetic-conversion-secret');},
    toJSON(){hooks++;throw new Error('synthetic-json-secret');}};
  const primary=new Error('synthetic-original-secret');primary.report={release:hostile,version_id:hostile,
    rollback:{deployment_id:hostile},cause:{api:{method:'GET',path:hostile}}};Object.freeze(primary);
  await assert.rejects(promoteLocal(localArgs(memoryJournal(),{load:async()=>{throw primary;}})),error=>error===primary);
  assert.equal(hooks,0);assert.doesNotMatch(JSON.stringify(promotionResultFor(primary)),/synthetic-(?:conversion|json|original)-secret/);
});

test('P2-2 receipt arrays are copied by own data slots, never by input iterator or array overrides',async()=>{
  let hooks=0;const errors=['LOCAL_RECEIPT_IO_FAILED'];
  Object.defineProperty(errors,Symbol.iterator,{get(){hooks++;throw new Error('synthetic-iterator-secret');}});
  errors.filter=()=>{hooks++;throw new Error('synthetic-array-secret');};errors.toJSON=()=>{hooks++;return 'synthetic-json-secret';};
  const f=memoryFs(),journal=await createLocalJournal(f.options);
  const result=await journal.finalize({publication_status:'failed',evidence_errors:errors});
  assert.equal(hooks,0);assert.deepEqual(result.evidence_errors,['LOCAL_RECEIPT_IO_FAILED']);
  assert.doesNotMatch(f.text(journal.receipt)+f.text(result.summary),/synthetic-(?:iterator|array|json)-secret/);
});

function dedicatedMemoryFs(){
  const f=memoryFs({shortWrite:true}),dedicated=join(dirname(f.base),'synthetic dedicated receipt base');
  f.nodes.set(dedicated,{directory:true,mode:0o700,uid:123});
  const env={LOCALAPPDATA:f.base,CLASS_RELEASE_RECEIPT_BASE:dedicated};
  return {...f,dedicated,env,options:{...f.options,env}};
}

test('dedicated base: explicit private root is selected without changing the legacy root or environment',async()=>{
  const f=dedicatedMemoryFs();Object.freeze(f.env);
  const journal=await createLocalJournal(f.options);
  const expected=join(f.dedicated,'ClassVision','release-control');
  assert.ok(journal.receipt.startsWith(expected+sep));
  await journal.snapshot({phase:'initialized'});
  const final=await journal.finalize({publication_status:'not-attempted',operator_state:'not_reached'});
  assert.equal(final.complete,true);assert.equal(JSON.parse(f.text(final.summary)).summary_persisted,true);
  assert.equal(f.nodes.has(join(expected,'frontend-promotion.lock')),false);
  assert.equal(f.nodes.has(join(f.base,'ClassVision')),false);
  assert.equal(f.env.LOCALAPPDATA,f.base);assert.equal(f.env.CLASS_RELEASE_RECEIPT_BASE,f.dedicated);
  assert.ok(Buffer.byteLength(f.text(journal.receipt))<=RECEIPT_LIMITS.journalBytes);
  assert.ok(Buffer.byteLength(f.text(final.summary))<=RECEIPT_LIMITS.summaryBytes);
});

test('dedicated base: absence retains the original LOCALAPPDATA default',async()=>{
  const f=memoryFs(),journal=await createLocalJournal(f.options);
  assert.ok(journal.receipt.startsWith(join(f.base,'ClassVision','release-control')+sep));
  const final=await journal.finalize({publication_status:'not-attempted'});assert.equal(final.complete,true);
});

test('dedicated base: canonical alternate separator syntax does not read the unused legacy base',async()=>{
  const f=dedicatedMemoryFs();let legacyReads=0;
  const env={CLASS_RELEASE_RECEIPT_BASE:f.dedicated.replaceAll('\\','/'),get LOCALAPPDATA(){legacyReads++;throw Error('UNUSED_LEGACY_ROOT');}};
  const journal=await createLocalJournal({...f.options,env});
  assert.ok(journal.receipt.startsWith(join(f.dedicated,'ClassVision','release-control')+sep));
  assert.equal(legacyReads,0);const final=await journal.finalize({publication_status:'not-attempted'});assert.equal(final.complete,true);
});

test('dedicated base: invalid present values refuse before IO, load, browser or publisher without fallback',async()=>{
  let hooks=0;const f=dedicatedMemoryFs();
  const hostile={get [Symbol.toPrimitive](){hooks++;throw Error('synthetic-coercion-secret');},toJSON(){hooks++;throw Error('synthetic-json-secret');}};
  const invalid=[undefined,null,'',false,0,{},new String(f.dedicated),hostile,Symbol('bad'),
    'relative-root','.'+sep+'relative',f.dedicated+sep+'child'+sep+'..',f.dedicated+sep,
    f.dedicated+'\ncontrol',f.dedicated+'\x00bad',f.dedicated+'x'.repeat(32768),resolve(sep)];
  if(process.platform==='win32')invalid.push('C:relative','\\\\server\\share','\\rooted','C:\\private.','C:\\private ','C:\\private:stream','C:\\private*');
  for(const value of invalid){
    const counters={io:0,load:0,browser:0,publisher:0,legacy:0};
    const env={CLASS_RELEASE_RECEIPT_BASE:value,get LOCALAPPDATA(){counters.legacy++;throw Error('MUST_NOT_FALLBACK');}};
    const io={async lstat(){counters.io++;throw Error('MUST_NOT_TOUCH_IO');}};
    await assert.rejects(promoteLocal({env,input:{isTTY:true},output:{isTTY:true},
      journalFactory:()=>createLocalJournal({...f.options,env,io}),load:async()=>{counters.load++;},
      loadChromium:async()=>{counters.browser++;},publisher:async()=>{counters.publisher++;}}),
      error=>error.code==='LOCAL_RECEIPT_PATH_UNTRUSTED');
    assert.deepEqual(counters,{io:0,load:0,browser:0,publisher:0,legacy:0});
  }assert.equal(hooks,0);
});

test('dedicated base: own or inherited accessor options are rejected without invoking a getter',async()=>{
  let hooks=0;const f=dedicatedMemoryFs();
  const own={LOCALAPPDATA:f.base,get CLASS_RELEASE_RECEIPT_BASE(){hooks++;return f.dedicated;}};
  const inherited=Object.create({get CLASS_RELEASE_RECEIPT_BASE(){hooks++;return f.dedicated;}});inherited.LOCALAPPDATA=f.base;
  for(const env of [own,inherited])await assert.rejects(createLocalJournal({...f.options,env}),error=>error.code==='LOCAL_RECEIPT_PATH_UNTRUSTED');
  assert.equal(hooks,0);assert.equal(f.events.length,0);
});

test('dedicated base: linked or untrusted existing roots stop without creating a legacy fallback',async()=>{
  for(const kind of ['linked','untrusted','missing']){
    const f=dedicatedMemoryFs();
    if(kind==='linked')f.nodes.get(f.dedicated).link=true;
    if(kind==='missing')f.nodes.delete(f.dedicated);
    if(kind==='untrusted')f.options.acl=async()=>{const acl=goodAcl();acl.access.push({sid:'S-1-1-0',allow:true,rights:1,applies:true});return acl;};
    const calls={load:0,browser:0,publisher:0};
    await assert.rejects(promoteLocal({env:f.env,input:{isTTY:true},output:{isTTY:true},journalFactory:()=>createLocalJournal(f.options),
      load:async()=>{calls.load++;},loadChromium:async()=>{calls.browser++;},publisher:async()=>{calls.publisher++;}}));
    assert.deepEqual(calls,{load:0,browser:0,publisher:0});
    assert.equal(f.nodes.has(join(f.base,'ClassVision')),false);assert.equal(f.nodes.has(join(f.dedicated,'ClassVision')),false);
    assert.equal(f.events.length,0);
  }
});

test('dedicated base: selecting another root does not weaken exclusive lock or terminal budgets',async()=>{
  const f=dedicatedMemoryFs(),journal=await createLocalJournal(f.options);
  await assert.rejects(createLocalJournal(f.options));
  for(let n=0;n<RECEIPT_LIMITS.progressRecords+2;n++)journal.observe({phase:'browser-diagnostic',diagnostic:{kind:'progress',stage:'navigation'}});
  const final=await journal.finalize({publication_status:'not-attempted'});
  assert.equal(final.complete,false);assert.ok(final.evidence_errors.includes('LOCAL_RECEIPT_BUDGET_EXCEEDED'));
  assert.ok(Buffer.byteLength(f.text(journal.receipt))<=RECEIPT_LIMITS.journalBytes);
  assert.equal(f.nodes.has(join(f.dedicated,'ClassVision','release-control','frontend-promotion.lock')),false);
});

test('dedicated base: synthetic launch preserves real LOCALAPPDATA and filters the new option plus tokens',async()=>{
  const f=dedicatedMemoryFs(),env=Object.freeze({...f.env,GH_TOKEN:'synthetic-gh-token',CLOUDFLARE_API_TOKEN:'synthetic-cf-token'});
  let launched=0,loaded=0;const handlers={};
  const offline={site:'online',home:'unreachable',api:'unavailable',models:{face:'unknown',object:'unknown'},camera:'offline',checked_at:null,age_ms:null,stale:true};
  const page={on:(name,fn)=>{handlers[name]=fn;},async goto(url){
    for(const [kind,type] of [['script','application/javascript'],['stylesheet','text/css']])handlers.response({
      request:()=>({resourceType:()=>kind,redirectedFrom:()=>null}),url:()=> 'https://vision.feichuan.ltd/assets/'+kind,status:()=>200,
      headerValue:async key=>key==='content-type'?type:null});
    return {status:()=>200,url:()=>url,request:()=>({redirectedFrom:()=>null}),headerValue:async key=>({'content-type':'text/html','x-class-release':sha,'content-security-policy':"default-src 'self'"}[key]||null)};
  },waitForFunction:async()=>{},evaluate:async()=>({status:200,media:'application/json',data:offline})};
  const context={route:async()=>{},newPage:async()=>page,close:async()=>{}};
  const chromium={async launch(config){launched++;assert.equal(config.channel,'msedge');assert.equal(config.headless,false);
    assert.equal(config.env.LOCALAPPDATA,f.base);assert.equal(config.env.CLASS_RELEASE_RECEIPT_BASE,undefined);
    assert.equal(config.env.GH_TOKEN,undefined);assert.equal(config.env.CLOUDFLARE_API_TOKEN,undefined);
    return {newContext:async()=>context,close:async()=>{}};}};
  const outcome=await promoteLocal(localArgs(null,{env,
    journalFactory:({env:incoming})=>createLocalJournal({...f.options,env:incoming}),
    load:async({token})=>{loaded++;assert.equal(token,env.GH_TOKEN);return {candidate:{release:sha,version_id:version,source_dist:{artifact_digest:'sha256:'+'b'.repeat(64)},previous:{deployment_id:deployment}},provenance:{artifact_digest:'sha256:'+'c'.repeat(64)}};},
    loadChromium:async()=>chromium,publisher:async options=>{
      assert.equal(options.env.LOCALAPPDATA,f.base);assert.equal(options.env.GH_TOKEN,env.GH_TOKEN);
      const checked=await options.releaseCheck({origin:'https://vision.feichuan.ltd',sha,purpose:'preflight'});assert.equal(checked.verified,true);
      return {status:'verified',release:sha,deployment_id:deployment};}}));
  assert.equal(loaded,1);assert.equal(launched,1);assert.ok(outcome.receipt.startsWith(join(f.dedicated,'ClassVision','release-control')+sep));
  assert.equal(env.LOCALAPPDATA,f.base);assert.equal(env.CLASS_RELEASE_RECEIPT_BASE,f.dedicated);
});


// Synthetic confirmation tests only: no actual console, browser, network or user input.
function confirmationBrowserFixture(){
  const handlers={},health={site:'online',home:'unreachable',api:'unavailable',models:{face:'unknown',object:'unknown'},camera:'offline',checked_at:null,age_ms:null,stale:true};
  const page={on:(name,fn)=>{handlers[name]=fn;},async goto(url){
    for(const [kind,media] of [['script','application/javascript'],['stylesheet','text/css']])handlers.response({
      request:()=>({resourceType:()=>kind,redirectedFrom:()=>null}),url:()=> 'https://vision.feichuan.ltd/assets/'+kind,status:()=>200,
      headerValue:async key=>key==='content-type'?media:null});
    return {status:()=>200,url:()=>url,request:()=>({redirectedFrom:()=>null}),headerValue:async key=>({'content-type':'text/html','x-class-release':sha,'content-security-policy':"default-src 'self'"}[key]||null)};
  },waitForFunction:async()=>{},evaluate:async()=>({status:200,media:'application/json',data:health})};
  const context={route:async()=>{},newPage:async()=>page,close:async()=>{}};
  return {launch:async()=>({newContext:async()=>context,close:async()=>{}})};
}
async function confirmationStreams(value,{prebuffer=false,timeoutMs=200}={}){
  const input=new PassThrough(),chunks=[],diagnostics=[],states=[];
  const output=new Writable({write(chunk,encoding,callback){chunks.push(chunk.toString());callback();}});
  if(prebuffer)input.write(value);
  const waiting=confirmVisibleRelease({release:sha,timeoutMs,input,output,observe:state=>states.push(state),onDiagnostic:value=>diagnostics.push(value)});
  let scheduled;if(!prebuffer)scheduled=setImmediate(()=>input.write(value));
  try{return {accepted:await waiting,states,diagnostics,output:chunks.join('')};}
  finally{if(scheduled)clearImmediate(scheduled);input.destroy();output.destroy();}
}

test('confirmation clarity: keyword and display-only target each occupy their own line with one Enter and ended PS shell',async()=>{
  let prompt,questions=0,closed=0;const diagnostics=[];
  const accepted=await confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},onDiagnostic:d=>diagnostics.push(d),
    terminalFactory:()=>({question:async value=>{questions++;prompt=value;return 'CONFIRM';},close:()=>closed++})});
  assert.equal(accepted,true);assert.equal(questions,1);assert.equal(closed,1);
  assert.ok(prompt.split('\n').includes('CONFIRM'));assert.ok(prompt.split('\n').includes(sha));assert.match(prompt,/press Enter ONCE/i);assert.match(prompt,/PS>/);
  assert.deepEqual(diagnostics.map(d=>d.stage),['interface-initializing','question-initialized','answer-returned']);
  assert.equal(diagnostics.at(-1).exact_match,true);assert.equal(diagnostics.at(-1).received_length,7);
});

test('confirmation clarity: initialization and question return markers are distinct from physical display or human timing',async()=>{
  const events=[];let releaseAnswer;
  const pending=confirmVisibleRelease({release:sha,timeoutMs:200,input:{},output:{},observe:state=>events.push('state:'+state),
    onDiagnostic:d=>{events.push(d.stage);assert.ok(Number.isInteger(d.elapsed_ms)&&d.elapsed_ms>=0&&d.elapsed_ms<=15*60000);assert.equal(d.displayed,undefined);assert.equal(d.user_saw,undefined);},
    terminalFactory:()=>{events.push('factory');return {question:()=>{events.push('question-call');return new Promise(resolve=>{releaseAnswer=resolve;});},close:()=>events.push('close')};}});
  events.push('caller-return');releaseAnswer('NO');assert.equal(await pending,false);
  assert.deepEqual(events,['state:prompted','interface-initializing','factory','question-call','question-initialized','caller-return','answer-returned','state:rejected','close']);
});

test('confirmation clarity: default readline applies exact keyword empty legacy-full-line whitespace and once-only semantics',async()=>{
  const cases=[['CONFIRM '+sha+'\r\n',false,48],['\r\n',false,0],['CONFIRM\r\n',true,7],
    [' CONFIRM '+sha+' \r\n',false,50],['CONFIRM '+'b'.repeat(40)+'\r\n',false,48],['CONFIRM\r\nCONFIRM '+sha+'\r\n',true,7]];
  for(const [line,accepted,length] of cases){const result=await confirmationStreams(line);
    assert.equal(result.accepted,accepted);assert.deepEqual(result.states,['prompted',accepted?'confirmed':'rejected']);
    const returned=result.diagnostics.filter(d=>d.stage==='answer-returned');assert.equal(returned.length,1);
    assert.equal(returned[0].received_length,length);assert.equal(returned[0].input_type,'string');assert.equal(returned[0].exact_match,accepted);
    assert.equal(result.diagnostics.filter(d=>d.stage==='question-initialized').length,1);
    assert.equal(result.output.split('Confirmation keyword: ').length-1,1);
  }
});

test('confirmation clarity: a prebuffered CRLF rejects once with empty metadata and no invented next answer',async()=>{
  const result=await confirmationStreams('\r\nCONFIRM '+sha+'\r\n',{prebuffer:true});
  assert.equal(result.accepted,false);assert.deepEqual(result.states,['prompted','rejected']);
  const returned=result.diagnostics.filter(d=>d.stage==='answer-returned');assert.equal(returned.length,1);
  assert.equal(returned[0].empty,true);assert.equal(returned[0].received_length,0);assert.equal(returned[0].exact_match,false);
});

test('confirmation clarity: answer classification checks primitive types before touching coercion getters or Proxy slots',()=>{
  let hooks=0;const hostile={get length(){hooks++;throw Error('synthetic-confirmation-secret');},get [Symbol.toPrimitive](){hooks++;throw Error('synthetic-confirmation-secret');},toJSON(){hooks++;return 'synthetic-confirmation-secret';}};
  const boxed=new String('CONFIRM '+sha);boxed.toJSON=()=>{hooks++;return 'synthetic-confirmation-secret';};
  const proxy=new Proxy(hostile,{get(){hooks++;throw Error('synthetic-confirmation-secret');},getOwnPropertyDescriptor(){hooks++;throw Error('synthetic-confirmation-secret');}});
  for(const answer of [undefined,null,false,42,42n,Symbol('synthetic-confirmation-secret'),()=>{},hostile,boxed,proxy]){
    const d=promotion.confirmationAnswerDiagnostic(answer,sha,3);assert.equal(d.exact_match,undefined);assert.equal(d.received_length,undefined);
    assert.doesNotMatch(JSON.stringify(d),/synthetic-confirmation-secret/);
  }assert.equal(hooks,0);
});

test('confirmation clarity: string scan and lengths are bounded and unscanned false flags are not invented',()=>{
  const d=promotion.confirmationAnswerDiagnostic('x'.repeat(5000)+'\u03a9 ',sha,1e9);
  assert.equal(d.received_length,4096);assert.equal(d.length_capped,true);assert.equal(d.scan_complete,false);
  assert.equal(d.non_ascii,undefined);assert.equal(d.control,undefined);assert.equal(d.outer_whitespace,true);assert.equal(d.elapsed_ms,15*60000);
  const observed=promotion.confirmationAnswerDiagnostic('\t\u03a9'+ 'x'.repeat(5000),sha,2);
  assert.equal(observed.control,true);assert.equal(observed.non_ascii,true);assert.equal(observed.scan_complete,false);
  assert.ok(Buffer.byteLength(JSON.stringify(d))<512);
});

test('confirmation clarity: diagnostic projection copies only bounded own primitive slots without arbitrary keys or hooks',()=>{
  let hooks=0;const poison={get [Symbol.toPrimitive](){hooks++;throw Error('synthetic-confirmation-secret');},toJSON(){hooks++;return 'synthetic-confirmation-secret';}};
  const source={stage:'answer-returned',input_type:'string',received_length:48,expected_length:7,elapsed_ms:2,exact_match:true,
    body:'synthetic-confirmation-secret',input:'synthetic-confirmation-secret',hash:'synthetic-confirmation-secret',stack:'synthetic-confirmation-secret',
    toJSON(){hooks++;return 'synthetic-confirmation-secret';},get empty(){hooks++;return true;},control:poison};
  assert.deepEqual(promotion.safeConfirmationDiagnostic(source),{schema:1,stage:'answer-returned',input_type:'string',received_length:48,expected_length:7,elapsed_ms:2,exact_match:true});
  assert.equal(promotion.safeConfirmationDiagnostic({stage:poison}),undefined);
  assert.equal(promotion.safeConfirmationDiagnostic(Object.create({stage:'answer-returned'})),undefined);
  const proxy=new Proxy(source,{getOwnPropertyDescriptor(){hooks++;throw Error('synthetic-confirmation-secret');}});
  assert.equal(promotion.safeConfirmationDiagnostic(proxy),undefined);assert.equal(hooks,0);
});

test('confirmation clarity: invalid boxed or coercible releases refuse before constructing a question',async()=>{
  let hooks=0,questions=0;const boxed=new String(sha);boxed[Symbol.toPrimitive]=()=>{hooks++;return sha;};
  for(const release of [boxed,{},Symbol('synthetic-confirmation-secret')])await assert.rejects(confirmVisibleRelease({release,timeoutMs:100,input:{},output:{},
    terminalFactory:()=>{questions++;return {question:async()=>'',close:()=>{}};}}),/LOCAL_RELEASE_SHA_REQUIRED/);
  assert.equal(hooks,0);assert.equal(questions,0);
});

test('confirmation clarity: boxed returned answers remain rejected without input getter or toJSON execution',async()=>{
  let hooks=0;const answer={get length(){hooks++;return 48;},toJSON(){hooks++;return 'synthetic-confirmation-secret';},get [Symbol.toPrimitive](){hooks++;throw Error('synthetic-confirmation-secret');}};
  const diagnostics=[];let questions=0,closed=0;
  assert.equal(await confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},onDiagnostic:d=>diagnostics.push(d),
    terminalFactory:()=>({question:async()=>{questions++;return answer;},close:()=>closed++})}),false);
  assert.equal(hooks,0);assert.equal(questions,1);assert.equal(closed,1);assert.equal(diagnostics.at(-1).input_type,'object');
  assert.doesNotMatch(JSON.stringify(diagnostics),/synthetic-confirmation-secret/);
});

test('confirmation clarity: diagnostics observer errors never replace acceptance or the original input and cleanup error identity',async()=>{
  for(const answer of ['NO','CONFIRM']){let calls=0;
    assert.equal(await confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},onDiagnostic:()=>{calls++;throw Error('synthetic-diagnostic-secret');},
      terminalFactory:()=>({question:async()=>answer,close:()=>{}})}),answer==='CONFIRM');assert.ok(calls>=3);}
  const primary=Object.freeze(new Error('synthetic-input-secret'));const states=[];let closed=0;
  await assert.rejects(confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},observe:s=>states.push(s),onDiagnostic:()=>{throw Error('synthetic-diagnostic-secret');},
    terminalFactory:()=>({question:async()=>{throw primary;},close:()=>{closed++;throw Error('synthetic-cleanup-secret');}})}),error=>error===primary);
  assert.deepEqual(states,['prompted','input_failed']);assert.equal(closed,1);
});

test('confirmation clarity: abort remains input_timeout with one question and one close',async()=>{
  const states=[],diagnostics=[];let questions=0,closed=0;const keepAlive=setTimeout(()=>{},100);
  try{await assert.rejects(confirmVisibleRelease({release:sha,timeoutMs:3,input:{},output:{},observe:s=>states.push(s),onDiagnostic:d=>diagnostics.push(d),
    terminalFactory:()=>({question:async(_,{signal})=>{questions++;return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('synthetic-abort-secret')),{once:true}));},close:()=>closed++})}));
    assert.deepEqual(states,['prompted','input_timeout']);assert.equal(questions,1);assert.equal(closed,1);
    assert.equal(diagnostics.at(-1).stage,'input-timeout');assert.equal(diagnostics.at(-1).received_length,undefined);
  }finally{clearTimeout(keepAlive);}
});

test('confirmation clarity: rejected async observer work is drained without changing the primary input failure',async()=>{
  const primary=new Error('synthetic-original-secret');let calls=0;
  await assert.rejects(confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},onDiagnostic:()=>{calls++;return Promise.reject(new Error('synthetic-observer-secret'));},
    terminalFactory:()=>({question:async()=>{throw primary;},close:()=>{}})}),error=>error===primary);
  await new Promise(r=>setImmediate(r));assert.ok(calls>=2);
});

test('confirmation clarity: private journal and terminal outcome whitelist the same metadata after question closure',async()=>{
  const f=memoryFs(),stdout=[];let open=false,questions=0,published=0;
  const result=await promoteLocal(localArgs(null,{journalFactory:()=>createLocalJournal(f.options),loadChromium:async()=>confirmationBrowserFixture(),
    output:{isTTY:true,write:text=>{if(text.startsWith('Confirmation diagnostic: '))assert.equal(open,false);stdout.push(text);}},
    terminalFactory:()=>({question:async()=>{open=true;questions++;return 'CONFIRM';},close:()=>{open=false;}}),
    publisher:async options=>{published++;await options.onSnapshot({phase:'activation-attempt',release:sha,version_id:version});
      await options.onSnapshot({phase:'native-active',release:sha,version_id:version,deployment_id:deployment});
      await options.releaseCheck({origin:'https://vision.feichuan.ltd',sha,purpose:'promotion'});return {status:'verified',release:sha,version_id:version,deployment_id:deployment};}}));
  const disk=JSON.parse(f.text(result.summary));assert.equal(disk.confirmation_diagnostic.stage,'answer-returned');assert.equal(disk.confirmation_diagnostic.exact_match,true);
  assert.deepEqual(disk.confirmation_diagnostic,result.contract.confirmation_diagnostic);assert.equal(questions,1);assert.equal(published,1);
  const records=f.text(result.receipt).trim().split('\n').map(JSON.parse);assert.equal(records.filter(r=>r.phase==='operator-diagnostic').length,3);
  const line=stdout.find(text=>text.startsWith('Confirmation diagnostic: '));assert.ok(line);assert.deepEqual(JSON.parse(line.slice('Confirmation diagnostic: '.length)),disk.confirmation_diagnostic);
  assert.ok(Buffer.byteLength(f.text(result.receipt))<=RECEIPT_LIMITS.journalBytes);assert.ok(Buffer.byteLength(f.text(result.summary))<=RECEIPT_LIMITS.summaryBytes);
});

test('confirmation clarity: journal projection and summary never serialize hostile diagnostic objects or input content',async()=>{
  let hooks=0;const poison={get [Symbol.toPrimitive](){hooks++;throw Error('synthetic-diagnostic-secret');},toJSON(){hooks++;return 'synthetic-diagnostic-secret';}};
  const f=memoryFs(),journal=await createLocalJournal(f.options);const diagnostic={stage:'answer-returned',input_type:'string',received_length:7,expected_length:7,elapsed_ms:3,exact_match:false,
    raw:'synthetic-diagnostic-secret',answer:poison,body:poison,hash:poison,toJSON(){hooks++;return 'synthetic-diagnostic-secret';},get empty(){hooks++;return true;}};
  journal.observe({phase:'operator-diagnostic',diagnostic});
  const result=await journal.finalize({publication_status:'failed',confirmation_diagnostic:diagnostic});
  assert.equal(result.confirmation_diagnostic.received_length,7);assert.equal(hooks,0);
  assert.doesNotMatch(f.text(journal.receipt)+f.text(result.summary),/synthetic-diagnostic-secret|"raw"|"answer"|"hash"|"body"/);
});

test('confirmation clarity: diagnostic journal failures preserve publication facts and never call the publisher twice',async()=>{
  for(const failDomain of [false,true]){const primary=Object.freeze(new Error('synthetic-domain-secret'));const journal=memoryJournal({observe:value=>{if(value.phase==='operator-diagnostic')throw Error('synthetic-observer-secret');}});let published=0;
    const operation=promoteLocal(localArgs(journal,{loadChromium:async()=>confirmationBrowserFixture(),terminalFactory:()=>({question:async()=> 'CONFIRM',close:()=>{}}),
      publisher:async options=>{published++;await options.onSnapshot({phase:'activation-attempt',release:sha,version_id:version});
        await options.onSnapshot({phase:'native-active',release:sha,version_id:version,deployment_id:deployment});
        await options.releaseCheck({origin:'https://vision.feichuan.ltd',sha,purpose:'promotion'});if(failDomain)throw primary;
        return {status:'verified',release:sha,version_id:version,deployment_id:deployment};}}));
    await assert.rejects(operation,error=>failDomain?error===primary:error.code==='LOCAL_PUBLISHED_EVIDENCE_INCOMPLETE');
    const report=failDomain?promotionResultFor(primary):journal.final;assert.equal(report.publication_status,failDomain?'failed':'verified');assert.equal(published,1);
  }
});


test('confirmation clarity: projection refuses accessors boxed scalars and out-of-range slots without diagnostic hooks',()=>{
  let hooks=0;const getter={get stage(){hooks++;return 'answer-returned';}};
  assert.equal(promotion.safeConfirmationDiagnostic(getter),undefined);
  const boxed=new Number(48);boxed[Symbol.toPrimitive]=()=>{hooks++;return 48;};boxed.toJSON=()=>{hooks++;return 'synthetic-diagnostic-secret';};
  for(const value of [boxed,NaN,Infinity,-1,4097,Symbol('synthetic-diagnostic-secret'),{},()=>{}]){
    const d=promotion.safeConfirmationDiagnostic({stage:'answer-returned',received_length:value,elapsed_ms:value,expected_length:value,exact_match:boxed});
    assert.equal(d.received_length,undefined);assert.equal(d.exact_match,undefined);
    assert.doesNotMatch(JSON.stringify(d),/synthetic-diagnostic-secret/);
  }
  assert.equal(hooks,0);
});

test('confirmation clarity: arbitrary diagnostic thenables are not read coerced or awaited',async()=>{
  let hooks=0;const thenable={get then(){hooks++;throw Error('synthetic-thenable-secret');},get constructor(){hooks++;throw Error('synthetic-thenable-secret');},toJSON(){hooks++;return 'synthetic-thenable-secret';}};
  const accepted=await confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},onDiagnostic:()=>thenable,
    terminalFactory:()=>({question:async()=> 'CONFIRM',close:()=>{}})});
  assert.equal(accepted,true);assert.equal(hooks,0);
});

test('keyword confirmation: one primitive CONFIRM accepts while the full immutable SHA is display-only',async()=>{
  let questions=0,closed=0,prompt;const diagnostics=[];
  const result=await confirmVisibleRelease({release:sha,timeoutMs:900000,input:{},output:{},onDiagnostic:d=>diagnostics.push(d),
    terminalFactory:()=>({question:async value=>{questions++;prompt=value;return 'CONFIRM';},close:()=>closed++})});
  assert.equal(result,true);assert.equal(questions,1);assert.equal(closed,1);
  assert.ok(prompt.split('\n').includes(sha));assert.match(prompt,/type CONFIRM only/i);assert.match(prompt,/15 minutes/);
  assert.equal(diagnostics.at(-1).expected_length,7);assert.equal(diagnostics.at(-1).received_length,7);assert.equal(diagnostics.at(-1).exact_match,true);
});

test('keyword confirmation: default readline accepts only the exact keyword and consumes just one line',async()=>{
  const cases=[['CONFIRM\r\n',true],['\r\n',false],['confirm\r\n',false],['NO\r\n',false],
    [' CONFIRM\r\n',false],['CONFIRM \r\n',false],['CONFIRM '+sha+'\r\n',false],
    ['NO\r\nCONFIRM\r\n',false],['CONFIRM\r\nNO\r\n',true]];
  for(const [line,accepted]of cases){const r=await confirmationStreams(line);
    assert.equal(r.accepted,accepted);assert.deepEqual(r.states,['prompted',accepted?'confirmed':'rejected']);
    assert.equal(r.diagnostics.filter(d=>d.stage==='answer-returned').length,1);
    assert.equal(r.diagnostics.filter(d=>d.stage==='question-initialized').length,1);
    assert.equal(r.output.split('Confirmation keyword: ').length-1,1);
  }
});

test('keyword confirmation: boxed keywords never execute hooks or become accepted',async()=>{
  let hooks=0;const answer=new String('CONFIRM');answer.toJSON=()=>{hooks++;return 'synthetic-secret';};
  answer[Symbol.toPrimitive]=()=>{hooks++;return 'CONFIRM';};
  assert.equal(await confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},
    terminalFactory:()=>({question:async()=>answer,close:()=>{}})}),false);
  assert.equal(hooks,0);
});

test('keyword confirmation: a different active source or native version cannot reach the keyword question',async()=>{
  for(const mismatch of [{release:'b'.repeat(40)},{version_id:'44444444-4444-4444-8444-444444444444'}]){
    const journal=memoryJournal();let questions=0,published=0;
    await assert.rejects(promoteLocal(localArgs(journal,{loadChromium:async()=>confirmationBrowserFixture(),
      terminalFactory:()=>({question:async()=>{questions++;return 'CONFIRM';},close:()=>{}}),
      publisher:async options=>{published++;await options.onSnapshot({phase:'activation-attempt',release:sha,version_id:version});
        await options.onSnapshot({phase:'native-active',release:sha,version_id:version,deployment_id:deployment,...mismatch});
        await options.releaseCheck({origin:'https://vision.feichuan.ltd',sha,purpose:'promotion'});return {status:'verified'};}
    })),/BROWSER_OPERATOR_REJECTED/);
    assert.equal(questions,0);assert.equal(published,1);assert.equal(journal.final.publication_status,'failed');
  }
});

test('keyword confirmation: an interrupted question is never confirmation or an invented timer timeout',async()=>{
  const states=[],diagnostics=[],primary=new Error('synthetic-interruption-secret');primary.name='AbortError';let questions=0,closed=0;
  await assert.rejects(confirmVisibleRelease({release:sha,timeoutMs:900000,input:{},output:{},observe:s=>states.push(s),onDiagnostic:d=>diagnostics.push(d),
    terminalFactory:()=>({question:async(_,{signal})=>{questions++;assert.equal(signal.aborted,false);throw primary;},close:()=>closed++})}),e=>e===primary);
  assert.deepEqual(states,['prompted','input_failed']);assert.equal(questions,1);assert.equal(closed,1);
  assert.equal(diagnostics.at(-1).stage,'input-failed');assert.equal(diagnostics.some(d=>d.stage==='answer-returned'),false);
  assert.doesNotMatch(JSON.stringify(diagnostics),/synthetic-interruption-secret/);
});

test('summary incident: both ACL verification and first-write failure can leave an empty pending file',async()=>{
  for(const domain of ['acl','write']){
    const code=domain==='acl'?'LOCAL_RECEIPT_ACL_UNVERIFIABLE':'LOCAL_RECEIPT_IO_FAILED';
    const failure=()=>{const e=new Error('synthetic-summary-secret');e.code=code;return e;};
    const f=memoryFs({fault:(op,file)=>{if(domain==='write'&&op==='write'&&file.endsWith('.pending'))throw failure();}});
    if(domain==='acl')f.options.acl=async file=>{if(file.endsWith('.pending'))throw failure();return goodAcl();};
    const journal=await createLocalJournal(f.options),result=await journal.finalize({publication_status:'verified'});
    assert.equal(result.publication_status,'verified');assert.equal(result.outcome,'published-evidence-incomplete');
    assert.equal(result.summary_persisted,false);assert.equal(result.complete,false);assert.equal(result.autoRetryAllowed,false);
    assert.ok(result.evidence_errors.includes(code));assert.equal(f.text(journal.summary+'.pending'),'');
    assert.equal(f.nodes.has(resolve(journal.summary)),false);assert.doesNotMatch(JSON.stringify(result),/synthetic-summary-secret/);
  }
});

test('keyword confirmation: only primitive expected length seven survives diagnostic projection',()=>{
  assert.equal(promotion.safeConfirmationDiagnostic({stage:'answer-returned',expected_length:7}).expected_length,7);
  for(const expected_length of [48,new Number(7),'7',{},undefined])assert.equal(promotion.safeConfirmationDiagnostic({stage:'answer-returned',expected_length}).expected_length,undefined);
});


// Independent operator protocol tests use only generated dummy keys, in-memory
// files and synthetic browser/native responses. No real chat/browser/network.
const publisherId='11111111-1111-4111-8111-111111111111',reviewerId='22222222-2222-4222-8222-222222222222';
const sessionId='44444444-4444-4444-8444-444444444444',previousId='55555555-5555-4555-8555-555555555555';
const artifactDigest='sha256:'+'c'.repeat(64),settingsDigest='d'.repeat(64);
function selectedAgent(){
  return {candidate:{release:sha,version_id:version,previous:{deployment_id:previousId},
    native_guard:{settings_sha256:settingsDigest},source_dist:{artifact_digest:'sha256:'+'b'.repeat(64)}},
  provenance:{artifact_digest:artifactDigest}};
}
function agentEnvironment(role='publisher'){
  return {CLASS_RELEASE_APPROVAL_MODE:'independent-agent',CODEX_THREAD_ID:role==='publisher'?publisherId:reviewerId,
    CLASS_RELEASE_PUBLISHER_ID:publisherId,CLASS_RELEASE_REVIEWER_ID:reviewerId,CLASS_RELEASE_REVIEW_SESSION:sessionId};
}
function protocolFixture(){
  const {generateKeyPairSync,sign,createHash}=cryptoAgent;
  const keys=generateKeyPairSync('ed25519'),clock=1700000000000;
  const target=promotion.agentTarget(selectedAgent()),ready={schema:1,session_id:sessionId,publisher_id:publisherId,reviewer_id:reviewerId,
    reviewer_pid:2002,target,created_at:clock,expires_at:clock+900000,public_key:keys.publicKey.export({type:'spki',format:'der'}).toString('base64')};
  const request={schema:1,session_id:sessionId,nonce:'77777777-7777-4777-8777-777777777777',publisher_id:publisherId,
    reviewer_id:reviewerId,publisher_pid:1001,target,deployment_id:deployment,marker:'class-release:'+sha+':88888888-8888-4888-8888-888888888888',
    created_at:clock+10,expires_at:clock+900000};
  const signed=(q=request,change={})=>{
    const d={schema:1,session_id:sessionId,request_sha256:createHash('sha256').update(JSON.stringify(q)).digest('hex'),
      reviewer_id:reviewerId,decision:'approved',target:q.target,deployment_id:q.deployment_id,
      checks:{root_200:true,release_header:true,status_json:true,assets:true,no_challenge:true,no_page_error:true},
      observed_at:clock+20,expires_at:Math.min(q.expires_at,clock+100000),...change};
    return {decision:d,signature:sign(null,Buffer.from(JSON.stringify(d)),keys.privateKey).toString('base64')};
  };
  const nodes=new Map([['ready.json',ready]]),writes=[];
  const files={async read(name){return nodes.get(name)||null;},async write(name,value){
    if(nodes.has(name)){const e=Error('EXISTS');e.code='EEXIST';throw e;}nodes.set(name,value);writes.push(name);
  }};
  const env={...agentEnvironment(),CLASS_RELEASE_REVIEW_PUBLIC_KEY:ready.public_key};
  return {clock,ready,request,signed,keys,env,files,nodes,writes};
}
test('agent approval: a real Ed25519 signature binds every immutable target and exactly one request',()=>{
  const f=protocolFixture(),envelope=f.signed();
  const result=promotion.verifyAgentDecision({envelope,ready:f.ready,request:f.request,now:f.clock+30});
  assert.equal(result.signature_verified,true);assert.equal(result.independent_browser_verified,true);
  assert.equal(result.source_sha,sha);assert.equal(result.artifact_digest,artifactDigest);
  for(const field of ['source_sha','artifact_digest','version_id','previous_deployment_id','settings_sha256']){
    const request=structuredClone(f.request);
    request.target[field]=field==='source_sha'?'b'.repeat(40):field==='artifact_digest'?'sha256:'+'e'.repeat(64):
      field==='settings_sha256'?'f'.repeat(64):'99999999-9999-4999-8999-999999999999';
    assert.throws(()=>promotion.verifyAgentDecision({envelope,ready:f.ready,request,now:f.clock+30}));
  }
  for(const field of ['nonce','deployment_id','reviewer_id','session_id','publisher_id']){
    const request={...f.request,[field]:'99999999-9999-4999-8999-999999999999'};
    assert.throws(()=>promotion.verifyAgentDecision({envelope,ready:f.ready,request,now:f.clock+30}));
  }
});
test('agent approval: expired, future, rejected, missing checks and foreign signatures fail closed',()=>{
  const f=protocolFixture();
  assert.throws(()=>promotion.verifyAgentDecision({envelope:f.signed(),ready:f.ready,request:f.request,now:f.clock+100001}));
  assert.throws(()=>promotion.verifyAgentDecision({envelope:f.signed(),ready:f.ready,request:f.request,now:f.clock+19}));
  for(const change of [{decision:'rejected'},{checks:{root_200:true,release_header:true,status_json:true,assets:true,no_challenge:false,no_page_error:true}},
    {deployment_id:previousId},{reviewer_id:publisherId}]){
    assert.throws(()=>promotion.verifyAgentDecision({envelope:f.signed(f.request,change),ready:f.ready,request:f.request,now:f.clock+30}));
  }
  const bad=f.signed();bad.signature=Buffer.alloc(64).toString('base64');
  assert.throws(()=>promotion.verifyAgentDecision({envelope:bad,ready:f.ready,request:f.request,now:f.clock+30}),/BAD_SIGNATURE/);
});
test('agent approval: primitive projection rejects getters, Proxy, boxed strings and conversion hooks without execution',()=>{
  const f=protocolFixture();let calls=0;
  const hostile=new String(sha);hostile.toJSON=()=>{calls++;return 'synthetic-secret';};
  hostile[Symbol.toPrimitive]=()=>{calls++;throw Error('synthetic-secret');};
  for(const target of [{...f.request.target,source_sha:hostile},
    Object.defineProperty({...f.request.target},'source_sha',{get(){calls++;throw Error('synthetic-secret');}}),
    new Proxy(f.request.target,{getOwnPropertyDescriptor(){calls++;throw Error('synthetic-secret');}})]){
    assert.throws(()=>promotion.verifyAgentDecision({envelope:f.signed(),ready:f.ready,request:{...f.request,target},now:f.clock+30}));
  }
  assert.equal(calls,0);
  const evidence=promotion.safeAgentEvidence({source_sha:hostile,token:'synthetic-secret',signature_verified:true});
  assert.doesNotMatch(JSON.stringify(evidence),/synthetic-secret/);
});
test('agent approval: channel readiness requires a separately pinned reviewer key and no existing request or consumed event',async()=>{
  for(const kind of ['missing','wrong-key','same-actor','same-process','consumed','request']){
    const f=protocolFixture();
    if(kind==='missing')f.nodes.delete('ready.json');
    if(kind==='wrong-key')f.env.CLASS_RELEASE_REVIEW_PUBLIC_KEY=Buffer.alloc(44).toString('base64');
    if(kind==='same-actor')f.env.CLASS_RELEASE_REVIEWER_ID=publisherId;
    if(kind==='same-process')f.ready.reviewer_pid=1001;
    if(kind==='consumed')f.nodes.set('consumed.json',{schema:1});
    if(kind==='request')f.nodes.set('request.json',f.request);
    await assert.rejects(promotion.createAgentApprovalChannel({env:f.env,selected:selectedAgent(),files:f.files,now:()=>f.clock+30,pid:1001}));
    assert.equal(f.writes.length,0);
  }
});
test('agent approval: one signed decision is consumed once; late cancellation and missing decisions reject',async()=>{
  for(const kind of ['success','cancel','missing','foreign']){
    const f=protocolFixture();let clock=f.clock+10;const original=f.files.read;
    f.files.read=async name=>{
      if(name==='decision.json'&&f.nodes.has('request.json')&&kind!=='missing'){
        const q=f.nodes.get('request.json');f.nodes.set(name,f.signed(q,kind==='foreign'?{deployment_id:previousId}:{}));
        if(kind==='cancel')f.nodes.set('cancel.json',{cancelled:true});
      }return original(name);
    };
    const channel=await promotion.createAgentApprovalChannel({env:f.env,selected:selectedAgent(),files:f.files,now:()=>clock,pid:1001,
      sleep:async ms=>{clock+=ms;}});
    const task=channel.approve({active:{release:sha,version_id:version,deployment_id:deployment,marker:f.request.marker},timeoutMs:1000});
    if(kind==='success'){
      // Decision time must be genuinely at/after the returned request.
      clock=f.clock+30;const result=await task;assert.equal(result.consumed,true);assert.equal(f.nodes.has('consumed.json'),true);
    }else await assert.rejects(task);
    await assert.rejects(channel.approve({active:{},timeoutMs:1000}),/ALREADY_USED/);
    assert.equal(f.writes.filter(x=>x==='request.json').length,1);
    if(kind!=='success')assert.equal(f.nodes.has('cancel.json'),true);
  }
});
test('agent approval: abandoning a publisher before promotion cancels readiness and cannot be reused',async()=>{
  const f=protocolFixture(),channel=await promotion.createAgentApprovalChannel({env:f.env,selected:selectedAgent(),files:f.files,now:()=>f.clock+30,pid:1001});
  await channel.close();assert.equal(f.nodes.has('cancel.json'),true);
  await assert.rejects(promotion.createAgentApprovalChannel({env:f.env,selected:selectedAgent(),files:f.files,now:()=>f.clock+30,pid:1001}));
});

function agentBrowser(options={}){
  const status={site:'online',home:'unreachable',api:'unavailable',models:{face:'unknown',object:'unknown'},
    camera:'offline',checked_at:null,age_ms:null,stale:true};
  const handlers={},state={launches:0,navigations:0,pageErrorPhases:[]};
  const latePageError=phase=>{state.pageErrorPhases.push(phase);handlers.pageerror?.(new Error('synthetic-late-page-error'));};
  const responseWithLatePageError=phase=>handlers.response?.({
    request:()=>({resourceType:()=> 'fetch',redirectedFrom:()=>null}),
    url:()=> 'https://vision.feichuan.ltd/_service/status',
    async headerValue(key){if(key==='cf-mitigated'){await new Promise(resolve=>setImmediate(resolve));latePageError(phase);}return null;},
  });
  const page={
    on:(name,handler)=>{handlers[name]=handler;},
    async goto(url){state.navigations++;
      if(options.challenge)handlers.response?.({request:()=>({resourceType:()=> 'image',redirectedFrom:()=>null}),
        url:()=> 'https://vision.feichuan.ltd/favicon.ico',headerValue:async key=>key==='cf-mitigated'?'challenge':null});
      for(const [kind,media]of [['script','application/javascript'],['stylesheet','text/css']])
        handlers.response?.({request:()=>({resourceType:()=>kind,redirectedFrom:()=>null}),
          url:()=> 'https://vision.feichuan.ltd/assets/'+kind,status:()=>200,headerValue:async k=>k==='content-type'?media:null});
      return {status:()=>200,url:()=>url,request:()=>({redirectedFrom:()=>null}),headerValue:async k=>
        ({'content-type':'text/html','content-security-policy':"default-src 'self'",'x-class-release':sha}[k]||null)};
    },
    async waitForFunction(){},
    async evaluate(){
      if(options.latePageError==='status-probe')latePageError('status-probe');
      if(options.latePageError==='status-response-drain')responseWithLatePageError('status-response-drain');
      return {status:200,media:'application/json',data:status};
    },
  };
  const chromium={async launch(config){state.launches++;assert.equal(config.channel,'msedge');assert.equal(config.headless,false);
    assert.equal(config.env.GH_TOKEN,undefined);assert.equal(config.env.CLOUDFLARE_API_TOKEN,undefined);
    assert.equal(config.env.CLASS_RELEASE_REVIEW_PUBLIC_KEY,undefined);
    return {async newContext(){return {async route(){},async newPage(){return page;},async close(){
      if(options.latePageError==='final-response-drain')responseWithLatePageError('final-response-drain');
    }};},async close(){}};}};
  return {chromium,state};
}
test('agent reviewer: distinct native chat, real verifier path and two native checks produce one signed decision',async()=>{
  const f=protocolFixture();f.nodes.clear();const browser=agentBrowser();let native=0,clock=f.clock+10;
  const result=await promotion.reviewIndependentRelease({env:agentEnvironment('reviewer'),pid:2002,
    files:f.files,now:()=>clock,load:async()=>selectedAgent(),checkCheckout:()=>{},loadChromium:async()=>browser.chromium,
    nativeCheck:async()=>{native++;},sleep:async()=>{
      const ready=f.nodes.get('ready.json');if(!f.nodes.has('request.json'))f.nodes.set('request.json',{...f.request,
        target:ready.target,created_at:clock,expires_at:ready.expires_at});clock++;
    }});
  assert.equal(result.status,'independent-review-approved');assert.equal(native,2);assert.equal(browser.state.launches,1);
  const ready=f.nodes.get('ready.json'),request=f.nodes.get('request.json'),envelope=f.nodes.get('decision.json');
  assert.equal(promotion.verifyAgentDecision({envelope,ready,request,now:clock}).signature_verified,true);
  assert.equal(f.writes.filter(x=>x==='decision.json').length,1);assert.equal(result.deployment_posts,0);
});
test('agent reviewer: challenge or native takeover never signs approved, no human question is used',async()=>{
  for(const kind of ['challenge','takeover','cancel']){
    const f=protocolFixture();f.nodes.clear();const browser=agentBrowser({challenge:kind==='challenge'});let native=0,clock=f.clock+10;
    const task=promotion.reviewIndependentRelease({env:agentEnvironment('reviewer'),pid:2002,
      files:f.files,now:()=>clock,load:async()=>selectedAgent(),checkCheckout:()=>{},loadChromium:async()=>browser.chromium,
      nativeCheck:async()=>{native++;if(kind==='takeover'&&native===2)throw Error('foreign');if(kind==='cancel')f.nodes.set('cancel.json',{cancelled:true});},
      sleep:async()=>{const ready=f.nodes.get('ready.json');f.nodes.set('request.json',{...f.request,created_at:clock,expires_at:ready.expires_at});clock++;}});
    await assert.rejects(task);assert.equal(f.nodes.get('decision.json').decision.decision,'rejected');
    assert.equal(f.writes.filter(x=>x==='decision.json').length,1);
  }
});
test('agent reviewer: late status and final response-drain pageerrors never produce an approved decision',async t=>{
  for(const phase of ['status-probe','status-response-drain','final-response-drain'])await t.test(phase,async()=>{
    const f=protocolFixture();f.nodes.clear();const browser=agentBrowser({latePageError:phase});let native=0,clock=f.clock+10;
    const task=promotion.reviewIndependentRelease({env:agentEnvironment('reviewer'),pid:2002,
      files:f.files,now:()=>clock,load:async()=>selectedAgent(),checkCheckout:()=>{},loadChromium:async()=>browser.chromium,
      nativeCheck:async()=>{native++;},sleep:async()=>{
        const ready=f.nodes.get('ready.json');f.nodes.set('request.json',{...f.request,created_at:clock,expires_at:ready.expires_at});clock++;
      }});
    await assert.rejects(task,error=>error.code==='BROWSER_PAGE_SCRIPT_ERROR');
    assert.deepEqual(browser.state.pageErrorPhases,[phase]);assert.equal(browser.state.launches,1);
    assert.equal(browser.state.navigations,1);assert.equal(native,1);
    const envelope=f.nodes.get('decision.json');
    assert.equal(envelope.decision.decision,'rejected');assert.equal(envelope.decision.checks.no_page_error,false);
    assert.equal(f.writes.filter(name=>name==='decision.json').length,1);
    assert.equal([...f.nodes.values()].some(value=>value?.decision?.decision==='approved'),false);
    const ready=f.nodes.get('ready.json'),request=f.nodes.get('request.json');
    assert.throws(()=>promotion.verifyAgentDecision({envelope,ready,request,now:clock}));
  });
});
test('agent mode: missing capability refuses before publisher, while human TTY and unrecognized mode stay fail-closed',async()=>{
  let published=0,loaded=0;const env=agentEnvironment(),journal=memoryJournal();
  await assert.rejects(promoteLocal(localArgs(journal,{env,input:{isTTY:false},output:{isTTY:false,write(){}},
    load:async()=>{loaded++;return selectedAgent();},agentChannelFactory:async()=>{throw Error('missing-capability');},
    publisher:async()=>{published++;}})),/missing-capability/);
  assert.deepEqual([loaded,published],[1,0]);
  for(const value of ['auto','true',new String('independent-agent')]){
    await assert.rejects(promoteLocal(localArgs(memoryJournal(),{env:{CLASS_RELEASE_APPROVAL_MODE:value}})),/MODE_INVALID/);
  }
  const f=protocolFixture();
  await assert.rejects(promotion.reviewIndependentRelease({env:f.env,load:async()=>{loaded++;}}),/ACTOR_MISMATCH/);
});
