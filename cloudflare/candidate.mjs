import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';

export const REPOSITORY = 'lizhengyi3003/linlang-vision-frontend';
export const REPOSITORY_ID = 1485550298;
const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const RUN = /^[1-9][0-9]{0,19}$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function requireThat(value, code) { if (!value) throw new Error(code); }

function baseline(value) {
  requireThat(record(value) && UUID.test(value.deployment_id || '')
    && value.strategy === 'percentage' && Array.isArray(value.versions)
    && value.versions.length > 0 && value.versions.length <= 2
    && Array.isArray(value.releases), 'INVALID_CANDIDATE_BASELINE');
  const versions = value.versions.map(item => {
    requireThat(UUID.test(item?.version_id || '') && Number.isFinite(item.percentage)
      && item.percentage >= 0.01 && item.percentage <= 100, 'INVALID_CANDIDATE_PERCENTAGE');
    return {version_id:item.version_id, percentage:item.percentage};
  }).sort((a,b) => a.version_id.localeCompare(b.version_id));
  requireThat(new Set(versions.map(v => v.version_id)).size === versions.length
    && Math.abs(versions.reduce((n,v) => n+v.percentage,0)-100) < 0.000001,
  'INVALID_CANDIDATE_PERCENTAGE');
  const releases = value.releases.map(item => {
    requireThat(UUID.test(item?.version_id || '') && SHA.test(item.release || ''), 'INVALID_CANDIDATE_RELEASE');
    return {version_id:item.version_id, release:item.release};
  }).sort((a,b) => a.version_id.localeCompare(b.version_id));
  requireThat(releases.length === versions.length
    && releases.every((item,index) => item.version_id === versions[index].version_id),
  'INVALID_CANDIDATE_RELEASE_SET');
  return {deployment_id:value.deployment_id, strategy:'percentage', versions, releases};
}
export function sameBaseline(a,b) { return JSON.stringify(baseline(a)) === JSON.stringify(baseline(b)); }

// Return only approved public metadata. No source-controlled or supplied extra
// property, bearer token, response body or binding value reaches a receipt.
export function validateCandidate(value, {now=Date.now()}={}) {
  requireThat(record(value) && value.schema === 1 && value.status === 'prepared-awaiting-browser'
    && value.repository === REPOSITORY && value.repository_id === REPOSITORY_ID
    && value.worker === 'class-vision-edge' && SHA.test(value.release || '')
    && UUID.test(value.version_id || ''), 'INVALID_CANDIDATE');
  const prepared = Date.parse(value.prepared_at);
  requireThat(Number.isFinite(prepared) && prepared <= now+300000 && now-prepared <= 86400000,
    'CANDIDATE_EXPIRED_OR_FUTURE');
  const provenance = item => {
    requireThat(record(item) && RUN.test(item.run_id || '')
      && Number.isSafeInteger(item.run_attempt) && item.run_attempt > 0, 'INVALID_CANDIDATE_PROVENANCE');
    return {run_id:item.run_id, run_attempt:item.run_attempt};
  };
  requireThat(record(value.stats) && Number.isSafeInteger(value.stats.assets) && value.stats.assets > 0
    && Number.isSafeInteger(value.stats.static_bytes) && value.stats.static_bytes > 0,
  'INVALID_CANDIDATE_STATS');
  requireThat(value.preparation.workflow_id===442817106 && value.source_ci.workflow_id===442817104
    && SHA.test(value.preparation.controller_sha||'') && value.preparation.controller_sha===value.release,
  'INVALID_CANDIDATE_WORKFLOW');
  requireThat(record(value.source_dist) && Number.isSafeInteger(value.source_dist.artifact_id) && value.source_dist.artifact_id>0
    && /^sha256:[a-f0-9]{64}$/.test(value.source_dist.artifact_digest||'')
    && /^[a-f0-9]{64}$/.test(value.source_dist.tree_sha256||''),'INVALID_CANDIDATE_DIST');
  requireThat(record(value.native_guard) && value.native_guard.latest_version_id===value.version_id
    && UUID.test(value.native_guard.inheritance_source_version_id||'')
    && /^[a-f0-9]{64}$/.test(value.native_guard.settings_sha256||''),'INVALID_CANDIDATE_NATIVE_GUARD');
  return {schema:1,status:value.status,repository:REPOSITORY,repository_id:REPOSITORY_ID,
    worker:'class-vision-edge',release:value.release,version_id:value.version_id,
    prepared_at:new Date(prepared).toISOString(),preparation:{...provenance(value.preparation),workflow_id:442817106,controller_sha:value.preparation.controller_sha},
    source_ci:{...provenance(value.source_ci),workflow_id:442817104},
    source_dist:{artifact_id:value.source_dist.artifact_id,artifact_digest:value.source_dist.artifact_digest,tree_sha256:value.source_dist.tree_sha256},
    native_guard:{latest_version_id:value.native_guard.latest_version_id,inheritance_source_version_id:value.native_guard.inheritance_source_version_id,settings_sha256:value.native_guard.settings_sha256},stats:{assets:value.stats.assets,static_bytes:value.stats.static_bytes},
    previous:baseline(value.previous)};
}

function crc32(bytes) {
  let crc=0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit=0;bit<8;bit++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}
// Never extract arbitrary ZIP entries to disk. GitHub's exact artifact digest
// is checked first; the single bounded JSON entry is then decoded in memory.
export function candidateFromZip(input) {
  const zip=Buffer.from(input);
  requireThat(zip.length >= 22 && zip.length <= 131072,'INVALID_CANDIDATE_ZIP');
  let end=-1;
  for(let i=zip.length-22;i>=Math.max(0,zip.length-65557);i--) {
    if(zip.readUInt32LE(i)===0x06054b50 && i+22+zip.readUInt16LE(i+20)===zip.length) {end=i;break;}
  }
  requireThat(end>=0 && zip.readUInt16LE(end+4)===0 && zip.readUInt16LE(end+6)===0
    && zip.readUInt16LE(end+8)===1 && zip.readUInt16LE(end+10)===1,'INVALID_CANDIDATE_ZIP_DIRECTORY');
  const offset=zip.readUInt32LE(end+16), size=zip.readUInt32LE(end+12);
  requireThat(offset+size===end && size>=46 && offset+46<=end
    && zip.readUInt32LE(offset)===0x02014b50,'INVALID_CANDIDATE_ZIP_DIRECTORY');
  const flags=zip.readUInt16LE(offset+8), method=zip.readUInt16LE(offset+10);
  const crc=zip.readUInt32LE(offset+16), compressed=zip.readUInt32LE(offset+20), length=zip.readUInt32LE(offset+24);
  const nameLength=zip.readUInt16LE(offset+28), extra=zip.readUInt16LE(offset+30), comment=zip.readUInt16LE(offset+32);
  const local=zip.readUInt32LE(offset+42), mode=zip.readUInt32LE(offset+38)>>>16;
  requireThat(!(flags&1) && [0,8].includes(method) && length<=32768 && compressed<=65536
    && 46+nameLength+extra+comment===size && (mode&0xf000)!==0xa000
    && zip.subarray(offset+46,offset+46+nameLength).toString('utf8')==='candidate.json',
  'INVALID_CANDIDATE_ZIP_ENTRY');
  requireThat(local+30<=offset && zip.readUInt32LE(local)===0x04034b50
    && zip.readUInt16LE(local+8)===method && zip.readUInt16LE(local+6)===flags,
  'INVALID_CANDIDATE_ZIP_LOCAL');
  const localName=zip.readUInt16LE(local+26), localExtra=zip.readUInt16LE(local+28);
  const start=local+30+localName+localExtra;
  requireThat(zip.subarray(local+30,local+30+localName).toString('utf8')==='candidate.json'
    && start+compressed<=offset,'INVALID_CANDIDATE_ZIP_LOCAL');
  let decoded;
  try { decoded=method===0?zip.subarray(start,start+compressed):
    inflateRawSync(zip.subarray(start,start+compressed),{maxOutputLength:32768}); }
  catch { throw new Error('INVALID_CANDIDATE_ZIP_DATA'); }
  requireThat(decoded.length===length && crc32(decoded)===crc,'INVALID_CANDIDATE_ZIP_CHECKSUM');
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decoded)); }
  catch { throw new Error('INVALID_CANDIDATE_JSON'); }
}

export async function boundedGet(url,{token,limit,fetchImpl,timeoutMs=15000}) {
  const controller=new AbortController();
  let timer,response,reader;
  const operation=Promise.resolve().then(()=>fetchImpl(url,{method:'GET',redirect:'manual',
    credentials:'omit',cache:'no-store',signal:controller.signal,
    headers:token?{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',
      'User-Agent':'class-candidate-verifier'}:{}})).then(async value=>{
    response=value;
    if(controller.signal.aborted) {
      try { Promise.resolve(response.body?.cancel()).catch(()=>{}); } catch {}
      throw new Error('CANDIDATE_REQUEST_TIMEOUT');
    }
    requireThat(!response.redirected && (!response.url || response.url===url),'CANDIDATE_UNEXPECTED_URL');
    reader=response.body?.getReader();
    if(!reader) return {status:response.status,headers:response.headers,bytes:Buffer.alloc(0)};
    const chunks=[];let bytes=0;
    while(true) {
      const part=await reader.read();
      requireThat(!controller.signal.aborted,'CANDIDATE_REQUEST_TIMEOUT');
      if(part.done) break;
      bytes+=part.value.byteLength;requireThat(bytes<=limit,'CANDIDATE_RESPONSE_TOO_LARGE');
      chunks.push(Buffer.from(part.value));
    }
    return {status:response.status,headers:response.headers,bytes:Buffer.concat(chunks,bytes)};
  });
  try {
    return await Promise.race([operation,new Promise((_,reject)=>{
      timer=setTimeout(()=>{controller.abort();reject(new Error('CANDIDATE_REQUEST_TIMEOUT'));},timeoutMs);
    })]);
  } catch(error) {
    // Neither signed download URLs, bodies, transport messages nor tokens leave.
    throw new Error(/^CANDIDATE_[A-Z_]+$/.test(error?.message||'')?error.message:'CANDIDATE_REQUEST_FAILED');
  } finally {
    clearTimeout(timer);
    try { Promise.resolve(reader?reader.cancel():response?.body?.cancel()).catch(()=>{}); } catch {}
  }
}
export async function loadCandidateFromRun({runId,token,fetchImpl=fetch,now=Date.now(),timeoutMs=15000}) {
  requireThat(RUN.test(runId||'') && typeof token==='string' && token.length>0
    && !/[\s\x00-\x1f\x7f]/.test(token),'INVALID_CANDIDATE_CONFIGURATION');
  requireThat(Number.isFinite(timeoutMs) && timeoutMs>0 && timeoutMs<=15000,'INVALID_CANDIDATE_TIMEOUT');
  const api='https://api.github.com/repos/'+REPOSITORY;
  async function get(path) {
    const r=await boundedGet(api+path,{token,limit:262144,fetchImpl,timeoutMs});
    requireThat(r.status===200 && /^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(r.headers.get('content-type')||''),
      'CANDIDATE_GITHUB_RESPONSE');
    try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(r.bytes)); }
    catch { throw new Error('CANDIDATE_GITHUB_JSON'); }
  }
  function trusted(run,path,events) {
    requireThat(run?.repository?.id===REPOSITORY_ID && run.repository.full_name===REPOSITORY
      && run.head_repository?.id===REPOSITORY_ID && run.status==='completed' && run.conclusion==='success'
      && run.head_branch==='main' && SHA.test(run.head_sha||'') && events.includes(run.event)
      && run.path?.split('@')[0]===path && run.workflow_id===(path.endsWith('/deploy.yml')?442817106:442817104) && Number.isSafeInteger(run.run_attempt) && run.run_attempt>0,
    'CANDIDATE_UNTRUSTED_RUN');
  }
  const run=await get('/actions/runs/'+runId);
  trusted(run,'.github/workflows/deploy.yml',['workflow_run','workflow_dispatch']);
  requireThat(String(run.id)===runId,'CANDIDATE_WRONG_RUN');
  const list=await get('/actions/runs/'+runId+'/artifacts?per_page=100');
  requireThat(Array.isArray(list.artifacts) && list.total_count<=100,'CANDIDATE_ARTIFACT_LIST');
  const name='frontend-candidate-'+run.head_sha+'-'+runId+'-'+run.run_attempt;
  const matches=list.artifacts.filter(item=>item.name===name && item.expired===false);
  requireThat(matches.length===1,'CANDIDATE_ARTIFACT_NOT_UNIQUE');
  const artifact=matches[0];
  requireThat(Number.isSafeInteger(artifact.id) && artifact.id>0
    && /^sha256:[a-f0-9]{64}$/.test(artifact.digest||'')
    && artifact.workflow_run?.id===run.id && artifact.workflow_run?.head_sha===run.head_sha,
  'CANDIDATE_ARTIFACT_PROVENANCE');
  const download=await boundedGet(api+'/actions/artifacts/'+artifact.id+'/zip',
    {token,limit:131072,fetchImpl,timeoutMs});
  let zip=download.bytes;
  if(download.status===302) {
    let target;
    try { target=new URL(download.headers.get('location')); } catch { throw new Error('CANDIDATE_DOWNLOAD_LOCATION'); }
    requireThat(target.protocol==='https:' && !target.username && !target.password && !target.hash
      && /^productionresultssa[0-9]+\.blob\.core\.windows\.net$/.test(target.hostname),
    'CANDIDATE_DOWNLOAD_LOCATION');
    const raw=await boundedGet(target.href,{limit:131072,fetchImpl,timeoutMs});
    requireThat(raw.status===200,'CANDIDATE_DOWNLOAD_STATUS');zip=raw.bytes;
  } else requireThat(download.status===200,'CANDIDATE_DOWNLOAD_STATUS');
  requireThat('sha256:'+createHash('sha256').update(zip).digest('hex')===artifact.digest,'CANDIDATE_ARTIFACT_DIGEST');
  const candidate=validateCandidate(candidateFromZip(zip),{now});
  requireThat(candidate.release===run.head_sha && candidate.preparation.run_id===runId
    && candidate.preparation.run_attempt===run.run_attempt,'CANDIDATE_RUN_MISMATCH');
  const source=await get('/actions/runs/'+candidate.source_ci.run_id);
  trusted(source,'.github/workflows/ci.yml',['push','workflow_dispatch']);
  requireThat(String(source.id)===candidate.source_ci.run_id && source.head_sha===candidate.release
    && source.run_attempt===candidate.source_ci.run_attempt,'CANDIDATE_SOURCE_MISMATCH');
  const distList=await get('/actions/runs/'+candidate.source_ci.run_id+'/artifacts?per_page=100');
  requireThat(Array.isArray(distList.artifacts) && distList.total_count<=100,'CANDIDATE_DIST_ARTIFACT_LIST');
  const matchingDist=distList.artifacts.filter(a=>a.id===candidate.source_dist.artifact_id);
  requireThat(matchingDist.length===1 && matchingDist[0].name==='frontend-dist' && matchingDist[0].expired===false
    && matchingDist[0].digest===candidate.source_dist.artifact_digest
    && matchingDist[0].workflow_run?.id===source.id && matchingDist[0].workflow_run?.head_sha===candidate.release,
  'CANDIDATE_DIST_ARTIFACT_CHANGED');
  return {candidate,provenance:{preparation_run_id:runId,preparation_run_attempt:run.run_attempt,
    artifact_id:artifact.id,artifact_digest:artifact.digest}};
}
