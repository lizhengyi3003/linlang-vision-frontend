import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {boundedGet,REPOSITORY,REPOSITORY_ID} from './candidate.mjs';

export const BUILD_STAMP='_class-build.json';
export const CI_WORKFLOW_ID=442817104;
const MAX_BYTES=32*1024*1024,MAX_FILES=256;
const fail=code=>{throw new Error(code);};
export function distTreeHash(files) {
  const digest=createHash('sha256');
  for(const item of [...files].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)){
    digest.update(item.path+'\0'+item.bytes.length+'\0'+createHash('sha256').update(item.bytes).digest('hex')+'\n');
  }
  return digest.digest('hex');
}
function safeName(name) {
  return name && !/[\x00-\x1f\x7f\\:%?#]/.test(name) && !name.startsWith('/')
    && name.split('/').every(part=>part && !part.startsWith('.'))
    && !/^(api|ws|_service)(\/|$)/.test(name) && !['_headers','_redirects'].includes(name);
}
function crc32(bytes){let n=0xffffffff;for(const byte of bytes){n^=byte;for(let b=0;b<8;b++)n=(n>>>1)^((n&1)?0xedb88320:0);}return(n^0xffffffff)>>>0;}
export function distFromZip(input){
  const zip=Buffer.from(input);if(zip.length<22 || zip.length>MAX_BYTES+1048576)fail('DIST_ZIP_SIZE');
  let end=-1;
  for(let i=zip.length-22;i>=Math.max(0,zip.length-65557);i--){
    if(zip.readUInt32LE(i)===0x06054b50 && i+22+zip.readUInt16LE(i+20)===zip.length){end=i;break;}
  }
  if(end<0 || zip.readUInt16LE(end+4)!==0 || zip.readUInt16LE(end+6)!==0
    || zip.readUInt16LE(end+8)!==zip.readUInt16LE(end+10))fail('DIST_ZIP_DIRECTORY');
  const entries=zip.readUInt16LE(end+10),size=zip.readUInt32LE(end+12),start=zip.readUInt32LE(end+16);
  if(!entries || entries>MAX_FILES+32 || start+size!==end)fail('DIST_ZIP_DIRECTORY');
  let at=start,total=0;const files=[],seen=new Set();
  for(let i=0;i<entries;i++){
    if(at+46>end || zip.readUInt32LE(at)!==0x02014b50)fail('DIST_ZIP_ENTRY');
    const flags=zip.readUInt16LE(at+8),method=zip.readUInt16LE(at+10),crc=zip.readUInt32LE(at+16);
    const compressed=zip.readUInt32LE(at+20),decoded=zip.readUInt32LE(at+24);
    const nameLength=zip.readUInt16LE(at+28),extra=zip.readUInt16LE(at+30),comment=zip.readUInt16LE(at+32);
    const local=zip.readUInt32LE(at+42),mode=zip.readUInt32LE(at+38)>>>16;
    if(at+46+nameLength+extra+comment>end || flags&1 || ![0,8].includes(method)
      || decoded>25*1024*1024 || (mode&0xf000)===0xa000)fail('DIST_ZIP_ENTRY');
    const name=new TextDecoder('utf-8',{fatal:true}).decode(zip.subarray(at+46,at+46+nameLength));
    at+=46+nameLength+extra+comment;
    const directory=name.endsWith('/'),clean=directory?name.slice(0,-1):name;
    if(!safeName(clean) || seen.has(clean))fail('DIST_ZIP_PATH');seen.add(clean);
    if(directory){if(decoded!==0)fail('DIST_ZIP_DIRECTORY_DATA');continue;}
    if(local+30>start || zip.readUInt32LE(local)!==0x04034b50
      || zip.readUInt16LE(local+6)!==flags || zip.readUInt16LE(local+8)!==method)fail('DIST_ZIP_LOCAL');
    const localName=zip.readUInt16LE(local+26),localExtra=zip.readUInt16LE(local+28),dataAt=local+30+localName+localExtra;
    if(dataAt+compressed>start || zip.subarray(local+30,local+30+localName).toString('utf8')!==name)fail('DIST_ZIP_LOCAL');
    total+=decoded;if(total>MAX_BYTES || files.length>=MAX_FILES)fail('DIST_BYTE_BUDGET');
    let bytes;
    try{bytes=method===0?zip.subarray(dataAt,dataAt+compressed):
      inflateRawSync(zip.subarray(dataAt,dataAt+compressed),{maxOutputLength:Math.max(1,decoded)});}
    catch{fail('DIST_ZIP_DATA');}
    if(bytes.length!==decoded || crc32(bytes)!==crc)fail('DIST_ZIP_CHECKSUM');
    files.push({path:name,bytes});
  }
  if(at!==end || !files.some(file=>file.path==='index.html'))fail('DIST_MISSING_INDEX');
  return files;
}
export async function scanDist(directory){
  const files=[];let total=0;
  async function scan(folder,prefix=''){
    for(const item of await readdir(folder,{withFileTypes:true})){
      const path=prefix+item.name;
      if(!safeName(path) || item.isSymbolicLink())fail('DIST_UNSAFE_SOURCE');
      if(item.isDirectory()){await scan(join(folder,item.name),path+'/');continue;}
      if(path===BUILD_STAMP)continue;
      if(!item.isFile())fail('DIST_UNSAFE_SOURCE');
      const bytes=await readFile(join(folder,item.name));total+=bytes.length;
      if(bytes.length>25*1024*1024 || total>MAX_BYTES || files.length>=MAX_FILES)fail('DIST_BYTE_BUDGET');
      files.push({path,bytes});
    }
  }
  await scan(directory);if(!files.some(file=>file.path==='index.html'))fail('DIST_MISSING_INDEX');
  return files;
}
export async function downloadArtifactZip({artifact,token,fetchImpl=fetch,limit=MAX_BYTES+1048576}){
  if(!Number.isSafeInteger(artifact?.id) || artifact.id<=0 || !/^sha256:[a-f0-9]{64}$/.test(artifact.digest||''))fail('DIST_ARTIFACT_METADATA');
  const response=await boundedGet('https://api.github.com/repos/'+REPOSITORY+'/actions/artifacts/'+artifact.id+'/zip',
    {token,limit,fetchImpl});
  let bytes=response.bytes;
  if(response.status===302){
    let location;try{location=new URL(response.headers.get('location'));}catch{fail('DIST_DOWNLOAD_LOCATION');}
    if(location.protocol!=='https:' || location.username || location.password || location.hash
      || !/^productionresultssa[0-9]+\.blob\.core\.windows\.net$/.test(location.hostname))fail('DIST_DOWNLOAD_LOCATION');
    const raw=await boundedGet(location.href,{limit,fetchImpl});
    if(raw.status!==200)fail('DIST_DOWNLOAD_STATUS');bytes=raw.bytes;
  }else if(response.status!==200)fail('DIST_DOWNLOAD_STATUS');
  if('sha256:'+createHash('sha256').update(bytes).digest('hex')!==artifact.digest)fail('DIST_ARTIFACT_DIGEST');
  return bytes;
}
export async function verifiedDist({runId,attempt,sha,token,destination,fetchImpl=fetch}){
  if(!/^[1-9][0-9]{0,19}$/.test(runId||'') || !Number.isSafeInteger(attempt) || attempt<=0
    || !/^[a-f0-9]{40}$/.test(sha||'') || !token || /[\s\x00-\x1f\x7f]/.test(token))fail('DIST_CONFIGURATION');
  async function get(path){
    const response=await boundedGet('https://api.github.com/repos/'+REPOSITORY+path,{token,limit:262144,fetchImpl});
    if(response.status!==200 || !/^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(response.headers.get('content-type')||''))fail('DIST_GITHUB_RESPONSE');
    try{return JSON.parse(response.bytes.toString('utf8'));}catch{fail('DIST_GITHUB_JSON');}
  }
  const run=await get('/actions/runs/'+runId);
  if(String(run.id)!==runId || run.repository?.id!==REPOSITORY_ID || run.repository?.full_name!==REPOSITORY
    || run.head_repository?.id!==REPOSITORY_ID || run.head_branch!=='main' || run.head_sha!==sha
    || run.workflow_id!==CI_WORKFLOW_ID || run.path?.split('@')[0]!=='.github/workflows/ci.yml'
    || run.run_attempt!==attempt || run.status!=='completed' || run.conclusion!=='success'
    || !['push','workflow_dispatch'].includes(run.event))fail('DIST_UNTRUSTED_CI');
  const listing=await get('/actions/runs/'+runId+'/artifacts?per_page=100');
  if(!Array.isArray(listing.artifacts) || listing.total_count>100)fail('DIST_ARTIFACT_LIST');
  const choices=listing.artifacts.filter(a=>a.name==='frontend-dist' && a.expired===false);
  if(choices.length!==1)fail('DIST_ARTIFACT_NOT_UNIQUE');
  const artifact=choices[0];
  if(artifact.workflow_run?.id!==run.id || artifact.workflow_run?.head_sha!==sha)fail('DIST_ARTIFACT_SOURCE');
  const files=distFromZip(await downloadArtifactZip({artifact,token,fetchImpl}));
  const stampFile=files.find(file=>file.path===BUILD_STAMP);
  if(!stampFile || stampFile.bytes.length>4096)fail('DIST_BUILD_STAMP_REQUIRED');
  let stamp;try{stamp=JSON.parse(stampFile.bytes.toString('utf8'));}catch{fail('DIST_BUILD_STAMP_JSON');}
  const assets=files.filter(file=>file.path!==BUILD_STAMP),tree=distTreeHash(assets);
  if(stamp.schema!==1 || stamp.repository!==REPOSITORY || stamp.repository_id!==REPOSITORY_ID
    || stamp.release!==sha || stamp.workflow_id!==CI_WORKFLOW_ID || stamp.run_id!==runId
    || stamp.run_attempt!==attempt || stamp.tree_sha256!==tree)fail('DIST_BUILD_STAMP_MISMATCH');
  if(destination){
    const root=resolve(destination);
    // Fresh directory only: no write-through-symlink or mixed build fallback.
    await mkdir(root,{recursive:false,mode:0o700});
    for(const file of assets){
      const target=join(root,...file.path.split('/'));await mkdir(resolve(target,'..'),{recursive:true});
      await writeFile(target,file.bytes,{flag:'wx',mode:0o600});
    }
  }
  return {artifact_id:artifact.id,artifact_digest:artifact.digest,tree_sha256:tree};
}
