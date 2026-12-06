import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
import {validateCandidate,sameBaseline,candidateFromZip,loadCandidateFromRun,REPOSITORY,REPOSITORY_ID} from './candidate.mjs';
const originalFetch=globalThis.fetch;
globalThis.fetch=()=>{throw new Error('REAL_NETWORK_FORBIDDEN');};
after(()=>{globalThis.fetch=originalFetch;});
const sha='a'.repeat(40),old='b'.repeat(40);
const uuid=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-4'+String(n).repeat(3)+'-8'+String(n).repeat(3)+'-'+String(n).repeat(12);
function candidate(){return {schema:1,status:'prepared-awaiting-browser',repository:REPOSITORY,repository_id:REPOSITORY_ID,
  worker:'class-vision-edge',release:sha,version_id:uuid(3),prepared_at:new Date().toISOString(),
  preparation:{run_id:'42',run_attempt:2,workflow_id:442817106,controller_sha:sha},source_ci:{run_id:'41',run_attempt:1,workflow_id:442817104},
  source_dist:{artifact_id:124,artifact_digest:'sha256:'+'e'.repeat(64),tree_sha256:'f'.repeat(64)},
  native_guard:{latest_version_id:uuid(3),inheritance_source_version_id:uuid(1),settings_sha256:'d'.repeat(64)},stats:{assets:3,static_bytes:1000},
  previous:{deployment_id:uuid(5),strategy:'percentage',versions:[{version_id:uuid(1),percentage:100}],
    releases:[{version_id:uuid(1),release:old}]}};}
function crc32(bytes){let n=0xffffffff;for(const byte of bytes){n^=byte;for(let b=0;b<8;b++)n=(n>>>1)^((n&1)?0xedb88320:0);}return(n^0xffffffff)>>>0;}
function zipFor(value,{name='candidate.json',method=0,encrypted=false}={}){
  const body=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value)),nameBytes=Buffer.from(name);
  const data=method===8?deflateRawSync(body):body,crc=crc32(body);
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(encrypted?1:0,6);
  local.writeUInt16LE(method,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);
  local.writeUInt32LE(body.length,22);local.writeUInt16LE(nameBytes.length,26);
  const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(encrypted?1:0,8);
  central.writeUInt16LE(method,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(data.length,20);
  central.writeUInt32LE(body.length,24);central.writeUInt16LE(nameBytes.length,28);
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
  end.writeUInt32LE(central.length+nameBytes.length,12);end.writeUInt32LE(local.length+nameBytes.length+data.length,16);
  return Buffer.concat([local,nameBytes,data,central,nameBytes,end]);
}
function fixture(options={}){
  const value=candidate();if(options.mutate)options.mutate(value);
  const bytes=zipFor(value,options.zip),digest='sha256:'+createHash('sha256').update(bytes).digest('hex');
  const run={id:42,run_attempt:options.attempt||2,head_sha:sha,head_branch:'main',status:'completed',conclusion:'success',
    workflow_id:442817106,event:'workflow_run',path:'.github/workflows/deploy.yml',repository:{id:REPOSITORY_ID,full_name:REPOSITORY},head_repository:{id:REPOSITORY_ID}};
  const source={...run,id:41,workflow_id:442817104,run_attempt:1,event:'push',path:'.github/workflows/ci.yml'};
  if(options.run)Object.assign(run,options.run);if(options.source)Object.assign(source,options.source);
  const artifact={id:123,name:'frontend-candidate-'+sha+'-42-'+run.run_attempt,expired:false,
    digest:options.badDigest?'sha256:'+'0'.repeat(64):digest,workflow_run:{id:42,head_sha:sha}};
  if(options.artifact)Object.assign(artifact,options.artifact);
  const calls=[];
  const fetchImpl=async(url,init)=>{
    calls.push({url,init});const parsed=new URL(url);
    if(parsed.hostname==='productionresultssa1.blob.core.windows.net'){
      assert.equal(new Headers(init.headers).has('authorization'),false);
      assert.equal(new Headers(init.headers).has('cookie'),false);return new Response(bytes);
    }
    assert.equal(parsed.origin,'https://api.github.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer fake-gh-token');
    assert.equal(init.redirect,'manual');
    const path=parsed.pathname.split('/repos/'+REPOSITORY)[1];
    if(path==='/actions/runs/42')return Response.json(run);
    if(path==='/actions/runs/41')return Response.json(source);
    if(path==='/actions/runs/41/artifacts')return Response.json({total_count:1,artifacts:[{id:124,name:'frontend-dist',expired:false,digest:'sha256:'+'e'.repeat(64),workflow_run:{id:41,head_sha:sha}}]});
    if(path==='/actions/runs/42/artifacts')return Response.json({total_count:options.duplicate?2:1,artifacts:options.duplicate?[artifact,artifact]:[artifact]});
    if(path==='/actions/artifacts/123/zip'){
      if(options.redirect)return new Response(null,{status:302,headers:{location:options.redirect}});
      return new Response(bytes);
    }
    throw new Error('Unexpected fixture URL');
  };
  return {value,bytes,calls,run:()=>loadCandidateFromRun({runId:'42',token:'fake-gh-token',fetchImpl})};
}
test('candidate permits only complete bounded public metadata and current source identity',()=>{
  const value=candidate();value.token='must-not-copy';
  assert.equal(validateCandidate(value).token,undefined);
  for(const mutation of [v=>v.status='verified',v=>v.repository='other/repo',v=>v.preparation.run_attempt=0,
    v=>v.prepared_at='2000-01-01',v=>v.previous.versions[0].percentage=50,
    v=>v.previous.releases[0].version_id=uuid(2),v=>v.release='main']){
    const bad=candidate();mutation(bad);assert.throws(()=>validateCandidate(bad));
  }
  assert.equal(sameBaseline(value.previous,structuredClone(value.previous)),true);
});
test('bounded stored and deflated JSON ZIPs decode without filesystem extraction',()=>{
  for(const method of [0,8])assert.deepEqual(candidateFromZip(zipFor(candidate(),{method})).release,sha);
  for(const options of [{name:'../candidate.json'},{name:'extra.json'},{encrypted:true},{method:12}]){
    assert.throws(()=>candidateFromZip(zipFor(candidate(),options)));
  }
  const damaged=zipFor(candidate());damaged[45]^=1;assert.throws(()=>candidateFromZip(damaged));
  assert.throws(()=>candidateFromZip(zipFor(Buffer.alloc(32769,65),{method:8})));
  assert.throws(()=>candidateFromZip(zipFor(Buffer.from('not-json'))));
});
test('exact successful prepare attempt and successful main CI are required',async()=>{
  const f=fixture();const result=await f.run();assert.equal(result.candidate.release,sha);
  assert.equal(result.provenance.artifact_id,123);assert.equal(result.provenance.preparation_run_attempt,2);
  for(const options of [{run:{event:'pull_request'}},{run:{head_repository:{id:7}}},{run:{conclusion:'failure'}},
    {run:{head_branch:'feature'}},{source:{run_attempt:2}},{source:{conclusion:'failure'}},
    {artifact:{expired:true}},{duplicate:true},{attempt:3},{badDigest:true},
    {mutate:v=>v.preparation.run_id='43'},{mutate:v=>v.source_ci.run_attempt=2}]){
    await assert.rejects(fixture(options).run());
  }
});
test('artifact redirect drops Authorization and rejects arbitrary download hosts',async()=>{
  const f=fixture({redirect:'https://productionresultssa1.blob.core.windows.net/actions-results/file.zip?signed=fake'});
  await f.run();assert.equal(f.calls.filter(c=>!c.url.startsWith('https://api.github.com')).length,1);
  for(const redirect of ['https://evil.invalid/file.zip','http://productionresultssa1.blob.core.windows.net/x',
    'https://user:pass@productionresultssa1.blob.core.windows.net/x']){
    const denied=fixture({redirect});await assert.rejects(denied.run(),/CANDIDATE_DOWNLOAD_LOCATION/);
    assert.equal(denied.calls.some(c=>!c.url.startsWith('https://api.github.com')),false);
  }
});
test('digest mismatch rejects bytes before parsing and cannot leak transport secrets',async()=>{
  await assert.rejects(fixture({badDigest:true}).run(),/CANDIDATE_ARTIFACT_DIGEST/);
  await assert.rejects(loadCandidateFromRun({runId:'42',token:'fake-secret',fetchImpl:async()=>{
    throw new Error('fake-secret signed-query-secret');}}),error=>!error.message.includes('fake-secret')&&!error.message.includes('signed-query'));
});
