import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {distTreeHash,distFromZip,verifiedDist,BUILD_STAMP,CI_WORKFLOW_ID} from './artifact-files.mjs';
import {stampBuild} from './stamp-build.mjs';
import {REPOSITORY,REPOSITORY_ID,boundedGet} from './candidate.mjs';
const originalFetch=globalThis.fetch;globalThis.fetch=()=>{throw new Error('REAL_NETWORK_FORBIDDEN');};
after(()=>{globalThis.fetch=originalFetch;});
const sha='a'.repeat(40);
function crc32(bytes){let n=0xffffffff;for(const byte of bytes){n^=byte;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}return(n^0xffffffff)>>>0;}
function zip(entries){
  const locals=[],centrals=[];let offset=0;
  for(const file of entries){
    const name=Buffer.from(file.path),bytes=Buffer.from(file.bytes),crc=crc32(bytes);
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt32LE(crc,14);
    local.writeUInt32LE(bytes.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(name.length,26);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(crc,16);
    central.writeUInt32LE(bytes.length,20);central.writeUInt32LE(bytes.length,24);central.writeUInt16LE(name.length,28);
    central.writeUInt32LE(offset,42);if(file.symlink)central.writeUInt32LE(0xa0000000,38);
    locals.push(local,name,bytes);centrals.push(central,name);offset+=local.length+name.length+bytes.length;
  }
  const directory=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,directory,end]);
}
function fixture(options={}){
  const files=[{path:'index.html',bytes:Buffer.from('<html>compiled</html>')},{path:'assets/app.js',bytes:Buffer.from('compiled')}];
  const stamp={schema:1,repository:REPOSITORY,repository_id:REPOSITORY_ID,workflow_id:CI_WORKFLOW_ID,
    release:sha,run_id:'41',run_attempt:options.oldStamp?1:2,tree_sha256:distTreeHash(files)};
  const archive=zip([...files,...(options.missingStamp?[]:[{path:BUILD_STAMP,bytes:JSON.stringify(stamp)}])]);
  const artifact={id:123,name:'frontend-dist',expired:false,digest:'sha256:'+createHash('sha256').update(archive).digest('hex'),
    workflow_run:{id:41,head_sha:sha}};
  if(options.badDigest)artifact.digest='sha256:'+'0'.repeat(64);
  const run={id:41,run_attempt:2,status:'completed',conclusion:'success',event:'push',head_sha:sha,head_branch:'main',
    workflow_id:CI_WORKFLOW_ID,path:'.github/workflows/ci.yml',repository:{id:REPOSITORY_ID,full_name:REPOSITORY},
    head_repository:{id:REPOSITORY_ID},...options.run};
  const fetchImpl=async(url,init)=>{
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer fake-gh');
    if(url.endsWith('/actions/runs/41'))return Response.json(run);
    if(url.includes('/actions/runs/41/artifacts'))return Response.json({total_count:1,artifacts:[artifact]});
    if(url.endsWith('/actions/artifacts/123/zip'))return new Response(archive);
    throw new Error('Unexpected mock URL');
  };
  return {files,archive,run:destination=>verifiedDist({runId:'41',attempt:2,sha,token:'fake-gh',destination,fetchImpl})};
}
test('strict source ZIP reader rejects traversal, symlinks, duplicates and corrupt bytes',()=>{
  const f=fixture();assert.equal(distFromZip(f.archive).length,3);
  for(const extra of [{path:'../escape',bytes:'x'},{path:'.env',bytes:'x'},{path:'api/me',bytes:'x'},
    {path:'index.html',bytes:'duplicate'},{path:'assets/link',bytes:'x',symlink:true}]){
    assert.throws(()=>distFromZip(zip([...f.files,extra])));
  }
  const corrupt=Buffer.from(f.archive);corrupt[42]^=1;assert.throws(()=>distFromZip(corrupt));
});
test('verified source artifacts retain exact run attempt and extract only a complete stamped tree',async t=>{
  const base=await mkdtemp(join(tmpdir(),'class-release-dist-'));t.after(()=>rm(base,{recursive:true,force:true}));
  const destination=join(base,'dist');const f=fixture();const result=await f.run(destination);
  assert.equal(result.tree_sha256,distTreeHash(f.files));assert.equal(result.artifact_id,123);
  assert.equal(await readFile(join(destination,'assets/app.js'),'utf8'),'compiled');
  await assert.rejects(access(join(destination,BUILD_STAMP)));
  await assert.rejects(f.run(destination)); // A mixed/reused directory is never accepted.
});
test('failed digest, old attempt stamp, old workflow and missing provenance never produce a dist',async t=>{
  const base=await mkdtemp(join(tmpdir(),'class-release-reject-'));t.after(()=>rm(base,{recursive:true,force:true}));
  for(const [index,options] of [{badDigest:true},{oldStamp:true},{missingStamp:true},{run:{workflow_id:7}},
    {run:{event:'pull_request'}},{run:{event:'workflow_dispatch'}},{run:{run_attempt:3}}].entries()){
    const target=join(base,'case-'+index);await assert.rejects(fixture(options).run(target));await assert.rejects(access(target));
  }
});
test('build stamping binds reproducible dist bytes to this exact GitHub CI attempt',async t=>{
  const base=await mkdtemp(join(tmpdir(),'class-release-stamp-'));t.after(()=>rm(base,{recursive:true,force:true}));
  await mkdir(join(base,'assets'));await writeFile(join(base,'index.html'),'html');await writeFile(join(base,'assets','app.js'),'js');
  const env={GITHUB_REPOSITORY:REPOSITORY,GITHUB_SHA:sha,GITHUB_RUN_ID:'41',GITHUB_RUN_ATTEMPT:'2'};
  const result=await stampBuild({directory:base,env});assert.equal(result.run_attempt,2);assert.equal(result.workflow_id,CI_WORKFLOW_ID);
  const saved=JSON.parse(await readFile(join(base,BUILD_STAMP),'utf8'));assert.equal(saved.tree_sha256,result.tree_sha256);
  await assert.rejects(stampBuild({directory:base,env})); // Existing stamps cannot be silently replaced.
});
test('GitHub artifact hard deadline covers ignored aborts and cancels a hung body',async()=>{
  const started=Date.now();let cancelled=false;
  await assert.rejects(boundedGet('https://api.github.com/fixed',{token:'fake',limit:1024,timeoutMs:20,
    fetchImpl:async()=>new Response(new ReadableStream({pull(){return new Promise(()=>{});},cancel(){cancelled=true;}}))}),
  /CANDIDATE_REQUEST_TIMEOUT/);
  assert.ok(Date.now()-started<500);assert.equal(cancelled,true);
  await assert.rejects(boundedGet('https://api.github.com/fixed',{token:'fake',limit:1024,timeoutMs:20,
    fetchImpl:async()=>new Promise(()=>{})}),/CANDIDATE_REQUEST_TIMEOUT/);
});
