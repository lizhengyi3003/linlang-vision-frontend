import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,dirname,join} from 'node:path';
import {constants} from 'node:fs';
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
  for(const answer of ['NO','CONFIRM '+sha]){
    const states=[];let closed=0;
    const result=await confirmVisibleRelease({release:sha,timeoutMs:100,input:{},output:{},observe:v=>states.push(v),
      terminalFactory:()=>({question:async()=>answer,close:()=>closed++})});
    assert.equal(result,answer.startsWith('CONFIRM'));assert.deepEqual(states,['prompted',result?'confirmed':'rejected']);assert.equal(closed,1);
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
