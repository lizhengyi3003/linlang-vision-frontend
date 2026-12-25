import {createHash, randomUUID} from 'node:crypto';
import {readFile, readdir, appendFile, writeFile} from 'node:fs/promises';
import {dirname, join, extname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isCurrentMain, verifyPublicRelease} from './release-safety.mjs';
import {validateCandidate, sameBaseline} from './candidate.mjs';
import {distTreeHash} from './artifact-files.mjs';
import {safeOriginalError,safeBrowserDiagnostic} from './browser-release.mjs';

// Native REST deployment: no CLI initialization, dependency changes, DNS writes,
// or runtime-origin credentials in GitHub. Existing secret_text bindings stay.
const here = dirname(fileURLToPath(import.meta.url));
const repository = 'lizhengyi3003/linlang-vision-frontend';
const publicSite = 'https://vision.feichuan.ltd';
const shaPattern = /^[a-f0-9]{40}$/;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
class PublishFailure extends Error {
  constructor(code, report) {
    super(`Frontend deployment failed: ${code}`);
    this.code = code;
    if (report) this.report = report;
  }
}
function failure(code, report) { return new PublishFailure(code, report); }
const publicCodes=new Set(('UNCLASSIFIED BASELINE_CHANGED_BEFORE_PUBLISH BASELINE_CHANGED_DURING_BROWSER_PREFLIGHT '+
  'ASSETS_BINDING_CONFLICT ASSETS_BINDING_NOT_PRESERVED RECOVERY_BASELINE_INVALID '+
  'BROWSER_PREFLIGHT_FAILED BROWSER_PROMOTION_REQUIRED CANDIDATE_NATIVE_CONFIGURATION_CHANGED CANDIDATE_OUTPUT_REQUIRED CLI_PREPARE_ONLY '+
  'CLOUDFLARE_API_FAILURE CLOUDFLARE_REDIRECT CLOUDFLARE_REQUEST_FAILED CONFIGURATION_CHANGED_DURING_CONFIRMATION '+
  'INHERITANCE_SOURCE_CHANGED INHERITANCE_SOURCE_RACED INVALID_ASSET_SESSION INVALID_BINDINGS_RESPONSE INVALID_DEPLOYMENT_ACK '+
  'INVALID_LATEST_VERSION_VIEW INVALID_NATIVE_DEPLOYMENT INVALID_NATIVE_PERCENTAGE INVALID_OPERATION INVALID_PREPARATION_NUMBERS '+
  'INVALID_RELEASE_BINDING INVALID_UPLOADED_VERSION MAIN_MOVED_DURING_CONFIRMATION MISSING_PREPARATION_PROVENANCE MISSING_VERIFIED_BUILD '+
  'PREPARATION_SUPERSEDED PREPARED_BASELINE_CHANGED PUBLIC_RELEASE_NOT_VERIFIED PUBLISH_NOT_ACTIVE PUBLISH_OR_VERIFICATION_FAILED '+
  'PUBLISH_SUPERSEDED RESTORE_NOT_ACTIVE RESTORE_SUPERSEDED RESTORED_HEALTH_FAILED RESTORED_RELEASE_MISMATCH SECRET_BINDING_NOT_PRESERVED '+
  'UPLOADED_RELEASE_MISMATCH VERIFIED_DIST_TREE_MISMATCH WRONG_VERSION_RESPONSE LOCAL_RECEIPT_INIT_FAILED LOCAL_RECEIPT_PATH_UNTRUSTED '+
  'LOCAL_RECEIPT_ACL_UNVERIFIABLE LOCAL_RECEIPT_IO_FAILED LOCAL_RECEIPT_BUDGET_EXCEEDED LOCAL_RECEIPT_FORMAT_FAILED '+
  'LOCAL_RECEIPT_CLOSE_FAILED LOCAL_RECEIPT_SUMMARY_FAILED LOCAL_PUBLISHED_EVIDENCE_INCOMPLETE LOCAL_INTERACTIVE_BROWSER_REQUIRED '+
  'LOCAL_RELEASE_SHA_REQUIRED LOCAL_CHECKOUT_NOT_EXACT_CLEAN_RELEASE LOCAL_PROMOTION_LOCKED_INSPECT_BEFORE_REMOVING LOCAL_PROMOTION_SKIPPED').split(' '));
const field=(value,key)=>{try{const d=Object.getOwnPropertyDescriptor(value||{},key);return d&&'value'in d?d.value:undefined;}catch{return undefined;}};
const safeCount=value=>Number.isSafeInteger(value)&&value>=0&&value<=3600000;
const textMatches=(pattern,value)=>typeof value==='string'&&pattern.test(value);
const ownItems=(value,limit)=>{const result=[],length=field(value,'length');
  if(Array.isArray(value)&&Number.isSafeInteger(length)&&length>=0)for(let index=0;index<Math.min(length,limit);index++)result.push(field(value,`${index}`));return result;};
const copyText=(target,key,source,pattern)=>{const value=field(source,key);if(textMatches(pattern,value))target[key]=value;};
function baselineObservation(value){
  const id=field(value,'deployment_id'),release=field(value,'expected_release'),status=field(value,'root_status'),code=field(value,'gateway_code');
  if(field(value,'kind')!=='origin-unavailable'||!textMatches(uuidPattern,id)||!textMatches(shaPattern,release)
    ||![502,503,504,530].includes(status)||!['HOME_UNAVAILABLE','GATEWAY_TIMEOUT'].includes(code)
    ||['status_json','no_challenge','no_page_error'].some(key=>field(value,key)!==true)||field(value,'release_header_verified')!==false)return null;
  return {kind:'origin-unavailable',deployment_id:id,expected_release:release,root_status:status,gateway_code:code,
    status_json:true,no_challenge:true,no_page_error:true,release_header_verified:false};
}
function degradedBaseline(value,release,deploymentId){
  const observation=baselineObservation(field(value,'baseline_observation'));
  return observation&&field(value,'verified')===false&&field(value,'operator_confirmed')===false
    &&field(value,'verification_method')==='visible-edge-browser'&&field(value,'review_checks')===undefined
    &&field(value,'release')===release&&field(value,'home')==='unreachable'&&field(value,'api')==='unavailable'
    &&observation.expected_release===release&&observation.deployment_id===deploymentId?observation:null;
}
const reportStages=new Set(['create-native','verify-create-ack','verify-active-native','verify-public-release','recheck-active-native',
  'ownership','restore-request','restore-ack-parse','restore-active-read','restore-active-match','verify-version-bindings',
  'verify-previous-public-release','recheck-native']);
export function safeCause(error) {
  const original=safeOriginalError(error),provided=field(error,'code');
  const cause = {code:publicCodes.has(provided)?provided:original.code,type:original.type};
  const stack=field(error,'stack');
  const frame = typeof stack==='string'?/publish\.mjs:(\d{1,6}):(\d{1,6})/.exec(stack.slice(0,8192)):null;
  if (frame) cause.publisher_line = Number(frame[1]);
  else {const line=field(error,'publisher_line');if(safeCount(line))cause.publisher_line=line;}
  const d = field(error,'apiDiagnostic')||field(error,'api');
  const path=field(d,'path'),method=field(d,'method');
  if (d && ['GET','POST'].includes(method) && typeof path==='string' && (path==='/workers/assets/upload'
    || /^\/workers\/scripts\/class-vision-edge\/(?:deployments|versions|settings|assets-upload-session)$/.test(path)
    || /^\/workers\/scripts\/class-vision-edge\/versions\/[a-f0-9-]{36}$/i.test(path))) {
    cause.api = {method,path,error_codes:[]};
    const status=field(d,'httpStatus')??field(d,'http_status');
    if(Number.isInteger(status)&&status>=100&&status<=599)cause.api.http_status=status;
    const codes=field(d,'errorCodes')??field(d,'error_codes');
    cause.api.error_codes=ownItems(codes,8).filter(Number.isSafeInteger);
  }
  const n = field(error,'nativeDiagnostic')||field(error,'native');
  if (n) {
    cause.native = {};
    for (const key of ['id_valid','strategy_percentage','versions_is_array','versions_match']) {
      const item=field(n,key);if(typeof item==='boolean')cause.native[key]=item;
    }
    for (const key of ['expected_deployment_id','observed_deployment_id']) {
      copyText(cause.native,key,n,uuidPattern);
    }
  }
  const browser=field(error,'browserDiagnostic')||field(error,'browser');
  if(browser)cause.browser=safeBrowserDiagnostic(browser);
  return cause;
}

// A report is data, not an authority to log arbitrary error.report properties.
export function safePublishReport(value){
  const result={autoRetryAllowed:false};
  const baseline=baselineObservation(field(value,'baseline_observation'));if(baseline)result.baseline_observation=baseline;
  if(field(value,'worker')==='class-vision-edge')result.worker='class-vision-edge';
  copyText(result,'release',value,shaPattern);
  for(const key of ['version_id','deployment_id'])copyText(result,key,value,uuidPattern);
  for(const key of ['assets','static_bytes']){const item=field(value,key);if(Number.isSafeInteger(item)&&item>=0&&item<=1e9)result[key]=item;}
  const status=field(value,'status'),stage=field(value,'stage');
  if(['verified','failed','skipped','prepared-awaiting-browser','not-attempted','skipped-not-owner'].includes(status))result.status=status;
  if(reportStages.has(stage))result.stage=stage;
  if(field(value,'cause'))result.cause=safeCause(field(value,'cause'));
  const versions=items=>ownItems(items,20).flatMap(v=>{
    const id=field(v,'version_id'),percentage=field(v,'percentage');
    return textMatches(uuidPattern,id)&&typeof percentage==='number'&&Number.isFinite(percentage)&&percentage>0&&percentage<=100
      ?[{version_id:id,percentage}]:[];});
  const releases=items=>ownItems(items,20).flatMap(v=>{
    const id=field(v,'version_id'),release=field(v,'release');
    return textMatches(uuidPattern,id)&&textMatches(shaPattern,release)?[{version_id:id,release}]:[];});
  const previous=field(value,'previous');
  if(previous){result.previous={versions:versions(field(previous,'versions')),releases:releases(field(previous,'releases'))};
    copyText(result.previous,'deployment_id',previous,uuidPattern);
    if(field(previous,'strategy')==='percentage')result.previous.strategy='percentage';}
  const rollback=field(value,'rollback');
  if(rollback){
    result.rollback={};
    const rollbackStatus=field(rollback,'status'),rollbackStage=field(rollback,'stage'),nativeRestored=field(rollback,'native_restored');
    if(['verified','restored-degraded','failed','not-attempted','skipped-not-owner'].includes(rollbackStatus))result.rollback.status=rollbackStatus;
    if(reportStages.has(rollbackStage))result.rollback.stage=rollbackStage;
    for(const key of ['native_status','browser_status','native_recheck_status']){const item=field(rollback,key);
      if(['restored','verified','degraded','failed','unverified','not-attempted','skipped-not-owner'].includes(item))result.rollback[key]=item;}
    if(typeof nativeRestored==='boolean')result.rollback.native_restored=nativeRestored;
    for(const key of ['deployment_id','observed_deployment_id'])copyText(result.rollback,key,rollback,uuidPattern);
    if(field(rollback,'cause'))result.rollback.cause=safeCause(field(rollback,'cause'));
    result.rollback.versions=versions(field(rollback,'versions'));
    result.rollback.releases=releases(field(rollback,'releases'));
    const restored=field(rollback,'restored_native');
    if(restored){result.rollback.restored_native={versions:versions(field(restored,'versions'))};
      copyText(result.rollback.restored_native,'deployment_id',restored,uuidPattern);}
    const outcomes=field(rollback,'browser_results');
    if(Array.isArray(outcomes))result.rollback.browser_results=ownItems(outcomes,20).flatMap(v=>{
      const release=field(v,'release'),cause=field(v,'cause');
      return textMatches(shaPattern,release)?[{release,status:['verified','degraded'].includes(field(v,'status'))?field(v,'status'):'failed',
        ...(baselineObservation(field(v,'baseline_observation'))?{baseline_observation:baselineObservation(field(v,'baseline_observation'))}:{}),
        ...(cause?{cause:safeCause(cause)}:{})}]:[];});
  }
  const health=field(value,'public_health');
  if(health){
    result.public_health={};
    for(const key of ['verified','operator_confirmed','diagnostic_delivery_failed']){const item=field(health,key);if(typeof item==='boolean')result.public_health[key]=item;}
    copyText(result.public_health,'release',health,shaPattern);
    if(field(health,'verification_method')==='visible-edge-browser')result.public_health.verification_method='visible-edge-browser';
    for(const [key,allowed] of [['home',['reachable','unreachable','unknown']],['api',['ready','unavailable','unknown']],
      ['site_profile',['vue-fallback','server-rendered','vue']]]){const item=field(health,key);if(allowed.includes(item))result.public_health[key]=item;}
    if(typeof field(health,'backend_ready')==='boolean')result.public_health.backend_ready=field(health,'backend_ready');
    const shell=field(health,'shell_checks');if(shell){result.public_health.shell_checks={};
      for(const key of ['public_shell','navigation','login'])if(typeof field(shell,key)==='boolean')result.public_health.shell_checks[key]=field(shell,key);}
  }
  const diagnosticDelivery=field(value,'diagnostic_delivery_failed');if(typeof diagnosticDelivery==='boolean')result.diagnostic_delivery_failed=diagnosticDelivery;
  return result;
}
function nativeDeployment(value) {
  if (!textMatches(uuidPattern,value?.id) || value.strategy !== 'percentage'
    || !Array.isArray(value.versions) || !value.versions.length) {
    const problem = failure('INVALID_NATIVE_DEPLOYMENT');
    problem.nativeDiagnostic = {id_valid:textMatches(uuidPattern,value?.id),
      strategy_percentage:value?.strategy === 'percentage', versions_is_array:Array.isArray(value?.versions)};
    throw problem;
  }
  const versions = value.versions.map(item => {
    if (!textMatches(uuidPattern,item?.version_id) || !Number.isFinite(item.percentage)
      || item.percentage < 0.01 || item.percentage > 100) throw failure('INVALID_NATIVE_PERCENTAGE');
    return {version_id:item.version_id, percentage:item.percentage};
  });
  if (new Set(versions.map(v => v.version_id)).size !== versions.length
    || Math.abs(versions.reduce((n, v) => n + v.percentage, 0) - 100) > 0.000001) throw failure('INVALID_NATIVE_PERCENTAGE');
  return {id:value.id, strategy:'percentage', versions, annotations:value.annotations || {}};
}
function deploymentAcknowledgement(value) {
  // Create returns an acknowledgement, not the full GET deployment schema.
  // Strategy, versions and ownership must be verified from the separate GET.
  if (!textMatches(uuidPattern,value?.id)) throw failure('INVALID_DEPLOYMENT_ACK');
  return value.id;
}
function sameVersions(a, b) {
  const canonical = values => JSON.stringify([...values].sort((x, y) => x.version_id.localeCompare(y.version_id)));
  return canonical(a) === canonical(b);
}
function bindingsOf(value) {
  if (!Array.isArray(value)) throw failure('INVALID_BINDINGS_RESPONSE');
  return value;
}
function releaseOf(bindings) {
  const values = bindings.filter(b => b.name === 'FRONTEND_RELEASE' && b.type === 'plain_text');
  if (values.length !== 1 || !textMatches(shaPattern,values[0].text)) throw failure('INVALID_RELEASE_BINDING');
  return values[0].text;
}
function settingsFingerprint(settings,expectedRelease) {
  const ordered=value=>Array.isArray(value)?value.map(ordered):value && typeof value==='object'
    ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])):value;
  const clean={...settings,bindings:bindingsOf(settings.bindings).map(b=>b.type==='secret_text'?{name:b.name,type:b.type}:
    b.name==='FRONTEND_RELEASE' && b.type==='plain_text'?{...b,text:expectedRelease}:b)
    .sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)};
  return createHash('sha256').update(JSON.stringify(ordered(clean))).digest('hex');
}
function requireSecrets(bindings, names) {
  if (names.some(name => !bindings.some(b => b.name === name && b.type === 'secret_text'))) throw failure('SECRET_BINDING_NOT_PRESERVED');
}

// Dependency seams are for mock-only orchestration tests; importing this module
// never reads credentials or performs a deployment.
export async function publishFrontend({env = process.env, fetchImpl = fetch,
  mainCheck = isCurrentMain, releaseCheck = verifyPublicRelease,
  io = {readFile, readdir}, onSnapshot = async () => {}, onDiagnostic = () => {}, operation = 'publish', candidate = null} = {}) {
  let diagnosticDeliveryFailed=false;
  const diagnostic=value=>{
    try {const pending=onDiagnostic(value);if(pending&&typeof pending.then==='function'){
      diagnosticDeliveryFailed=true;Promise.resolve(pending).catch(()=>{});}}
    catch{diagnosticDeliveryFailed=true;}
  };
  const configuredToken=field(env,'CLOUDFLARE_API_TOKEN'),configuredGhToken=field(env,'GH_TOKEN');
  const token=typeof configuredToken==='string'?configuredToken.trim():undefined;
  const ghToken=typeof configuredGhToken==='string'?configuredGhToken.trim():undefined;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const worker = env.CLOUDFLARE_WORKER_NAME || 'class-vision-edge';
  const release = env.RELEASE_SHA || env.GITHUB_SHA;
  if (!token || !textMatches(/^[a-f0-9]{32}$/,account) || worker !== 'class-vision-edge') throw new Error('Missing or invalid scoped deployment configuration');
  if (!textMatches(shaPattern,release)) throw new Error('A full GitHub commit SHA is required');
  if (env.GITHUB_REPOSITORY !== repository) throw new Error('Wrong deployment repository');
  if (env.PUBLIC_SITE_URL !== publicSite) throw new Error('Wrong public site origin');
  if (!ghToken || /\s|[\x00-\x1f\x7f]/.test(ghToken)) throw new Error('A read-only GitHub token is required');

  if (!['prepare','promote','publish'].includes(operation)) throw failure('INVALID_OPERATION');
  if (operation === 'prepare') {
    const numbers=['SOURCE_DIST_ARTIFACT_ID','GITHUB_RUN_ATTEMPT','SOURCE_CI_RUN_ATTEMPT'].map(name=>field(env,name));
    if(numbers.some(value=>typeof value!=='string')||numbers.some(value=>!Number.isSafeInteger(Number(value)))) throw failure('INVALID_PREPARATION_NUMBERS');
    if(env.CONTROLLER_SHA!==release || !textMatches(/^[a-f0-9]{64}$/,env.VERIFIED_DIST_TREE_SHA256)
      || !textMatches(/^[1-9][0-9]*$/,env.SOURCE_DIST_ARTIFACT_ID) || !textMatches(/^sha256:[a-f0-9]{64}$/,env.SOURCE_DIST_ARTIFACT_DIGEST)) throw failure('MISSING_VERIFIED_BUILD');
    for (const name of ['GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT','SOURCE_CI_RUN_ID','SOURCE_CI_RUN_ATTEMPT']) {
      if (!textMatches(/^[1-9][0-9]{0,19}$/,env[name])) throw failure('MISSING_PREPARATION_PROVENANCE');
    }
  }
  if (operation === 'promote') {
    candidate = validateCandidate(candidate);
    if (candidate.release !== release || releaseCheck === verifyPublicRelease) throw failure('BROWSER_PROMOTION_REQUIRED');
  }
  let recoveryDescriptor;try{recoveryDescriptor=Object.getOwnPropertyDescriptor(env,'CLASS_RELEASE_RECOVERY_BASELINE');}
  catch{throw failure('RECOVERY_BASELINE_INVALID');}
  const recoveryBaseline=recoveryDescriptor?.value;
  // Recovery is pinned to one exact 100% previous deployment, never a global
  // preflight skip. The candidate/native/settings checks below still apply.
  if(recoveryDescriptor&&(!('value'in recoveryDescriptor)||!textMatches(uuidPattern,recoveryBaseline)||operation!=='promote'
    ||field(env,'CLASS_RELEASE_BROWSER_PROFILE')!=='server-rendered-shell'||candidate.previous.deployment_id!==recoveryBaseline
    ||candidate.previous.versions.length!==1||candidate.previous.versions[0].percentage!==100))throw failure('RECOVERY_BASELINE_INVALID');
  const apiRoot = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  async function api(path, {method = 'GET', body, uploadToken} = {}) {
    const headers = {Authorization: `Bearer ${uploadToken || token}`};
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'; body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetchImpl(`${apiRoot}${path}`, {method, body, headers, credentials:'omit', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(120000)});
      if (response.redirected || response.status >= 300 && response.status < 400) throw failure('CLOUDFLARE_REDIRECT');
      const result = await response.json();
      if (!response.ok || result.success !== true || result.result === undefined) {
        const problem = failure('CLOUDFLARE_API_FAILURE');
        problem.apiDiagnostic = {method, path:path.split('?')[0], httpStatus:response.status,
          errorCodes:Array.isArray(result.errors) ? result.errors.map(item => item.code) : []};
        throw problem;
      }
      return result.result;
    } catch (error) {
      if (error instanceof PublishFailure) throw error;
      // Do not echo transport errors, API bodies, or either bearer credential.
      throw failure('CLOUDFLARE_REQUEST_FAILED');
    } finally {
      try { Promise.resolve(response?.body?.cancel()).catch(() => {}); } catch { /* stream already consumed */ }
    }
  }
  const scriptPath = `/workers/scripts/${worker}`;
  const currentDeployment = async () => {
    const result = await api(`${scriptPath}/deployments`);
    return nativeDeployment(result?.deployments?.[0]);
  };
  const latestVersion = async () => {
    const list=await api(`${scriptPath}/versions`);
    if(!Array.isArray(list?.items) || !list.items.length || list.items.some(v=>!textMatches(uuidPattern,v.id) || !Number.isSafeInteger(v.number) || v.number<=0)) throw failure('INVALID_LATEST_VERSION_VIEW');
    return list.items.reduce((a,b)=>a.number>b.number?a:b);
  };
  const latestVersionId=async()=> (await latestVersion()).id;
  const versionInfo = async id => {
    const result = await api(`${scriptPath}/versions/${id}`);
    if (result?.id !== id) throw failure('WRONG_VERSION_RESPONSE');
    const bindings = bindingsOf(result.resources?.bindings);
    return {version_id:id, release:releaseOf(bindings), bindings, number:result.number};
  };
  const currentMain = () => mainCheck({repository, sha:release, token:ghToken, fetchImpl});

  const assets = new Map(), manifest = {}, sourceFiles=[];
  const dist = resolve(env.ASSETS_DIRECTORY || join(here, '..', 'dist'));
  const mimeTypes = {'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8',
    '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg',
    '.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2',
    '.json':'application/json','.txt':'text/plain; charset=utf-8'};
  async function scan(directory, prefix = '') {
    for (const entry of await io.readdir(directory, {withFileTypes:true})) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) throw new Error('Hidden files and symlinks must not enter static assets');
      if (['_headers','_redirects'].includes(entry.name)) continue;
      const relative = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {await scan(join(directory, entry.name), relative); continue;}
      const bytes = await io.readFile(join(directory, entry.name));
      sourceFiles.push({path:relative.slice(1),bytes});
      if (bytes.length > 25 * 1024 * 1024) throw new Error('Asset exceeds the platform file budget');
      const extension = extname(entry.name);
      // Official Static Assets direct-upload hash, not the Vite filename hash.
      const base64 = bytes.toString('base64');
      const hash = createHash('sha256').update(base64 + extension.slice(1)).digest('hex').slice(0,32);
      manifest[relative] = {hash, size:bytes.length};
      assets.set(hash, {base64, mime:mimeTypes[extension] || 'application/octet-stream'});
    }
  }
  let metadata, headersText, source;
  if (operation !== 'promote') {
  await scan(dist);
  if (!manifest['/index.html'] || Object.keys(manifest).some(path => /^\/(api|ws|_service)(\/|$)/.test(path))) throw new Error('Invalid static namespace layout');
  if(operation==='prepare' && distTreeHash(sourceFiles)!==env.VERIFIED_DIST_TREE_SHA256) throw failure('VERIFIED_DIST_TREE_MISMATCH');
  metadata = JSON.parse(await io.readFile(join(here, 'metadata.json'), 'utf8'));
  const localAssets=bindingsOf(metadata.bindings).filter(binding=>binding.name==='ASSETS');
  if(localAssets.length>1||localAssets.some(binding=>binding.type!=='assets'))throw failure('ASSETS_BINDING_CONFLICT');
  if(!localAssets.length)metadata.bindings.push({type:'assets',name:'ASSETS'});
  headersText = await io.readFile(join(here, '_headers'), 'utf8');
  source = await io.readFile(join(here, 'worker.mjs'), 'utf8');
  }
  if (!await currentMain()) return {status:'skipped', reason:'main-moved-before-upload', release};

  // Read the active native deployment, not the most recently uploaded version.
  // The latter may belong to an older CI which uploaded but never published.
  const previous = await currentDeployment();
  const settings = await api(`${scriptPath}/settings`);
  const settingsBindings = bindingsOf(settings?.bindings);
  if(settingsBindings.some(binding=>binding.name==='ASSETS'&&binding.type!=='assets'))throw failure('ASSETS_BINDING_CONFLICT');
  const inheritanceSource = operation==='prepare'?await latestVersion():null;
  if(operation==='promote' && (await latestVersionId()!==candidate.native_guard.latest_version_id
    || settingsFingerprint(settings,release)!==candidate.native_guard.settings_sha256)) throw failure('CANDIDATE_NATIVE_CONFIGURATION_CHANGED');
  const secretNames = [...new Set(['CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET',
    ...settingsBindings.filter(b => b.type === 'secret_text').map(b => b.name)])];
  requireSecrets(settingsBindings, secretNames);
  const priorVersions = [];
  for (const item of previous.versions) {
    const info = await versionInfo(item.version_id);
    requireSecrets(info.bindings, ['CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET']);
    priorVersions.push({version_id:info.version_id, release:info.release});
  }
  const snapshot = {deployment_id:previous.id, strategy:previous.strategy,
    versions:previous.versions, releases:priorVersions};
  // Only native IDs, percentages and validated commit SHAs leave the function.
  await onSnapshot({phase:'rollback-snapshot', worker, release, previous:snapshot});

  if (operation === 'promote' && !sameBaseline(candidate.previous, snapshot)) throw failure('PREPARED_BASELINE_CHANGED');
  let version;
  if (operation !== 'promote') {
  const session = await api(`${scriptPath}/assets-upload-session`, {method:'POST',body:{manifest}});
  if (!Array.isArray(session?.buckets) || !session.jwt) throw failure('INVALID_ASSET_SESSION');
  let completion = session.buckets.length ? null : session.jwt;
  for (const bucket of session.buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const asset = assets.get(hash);
      if (!asset) throw new Error('Unexpected requested asset hash');
      form.append(hash, new Blob([asset.base64], {type:asset.mime}), hash);
    }
    const result = await api('/workers/assets/upload?base64=true', {method:'POST',body:form,uploadToken:session.jwt});
    if (result.jwt) completion = result.jwt;
  }
  if (!completion) throw new Error('Assets did not return a completion token');
  metadata.keep_bindings = ['secret_text'];
  metadata.assets.jwt = completion;
  metadata.assets.config._headers = headersText + `\n/*\n  X-Class-Release: ${release}\n`;
  metadata.bindings = metadata.bindings.filter(binding => binding.name !== 'FRONTEND_RELEASE');
  metadata.bindings.push({type:'plain_text',name:'FRONTEND_RELEASE',text:release});
  const form = new FormData();
  form.append('metadata',new Blob([JSON.stringify(metadata)],{type:'application/json'}));
  form.append('worker.mjs',new Blob([source],{type:'application/javascript+module'}),'worker.mjs');
  // Uploading a version does not change traffic. Never use PUT script here.
  if(operation==='prepare' && await latestVersionId()!==inheritanceSource.id) throw failure('INHERITANCE_SOURCE_CHANGED');
  const uploaded = await api(`${scriptPath}/versions`, {method:'POST', body:form});
  if (!textMatches(uuidPattern,uploaded?.id)) throw failure('INVALID_UPLOADED_VERSION');
  version = await versionInfo(uploaded.id);
  if(operation==='prepare' && version.number!==inheritanceSource.number+1) throw failure('INHERITANCE_SOURCE_RACED');
  } else {
    version = await versionInfo(candidate.version_id);
  }
  requireSecrets(version.bindings, secretNames);
  const assetsBindings=version.bindings.filter(binding=>binding.name==='ASSETS');
  if(assetsBindings.length!==1||assetsBindings[0].type!=='assets')throw failure('ASSETS_BINDING_NOT_PRESERVED');
  if (version.release !== release) throw failure('UPLOADED_RELEASE_MISMATCH');
  if (!await currentMain()) return {status:'skipped', reason:'main-moved-before-deploy', release, version_id:version.version_id};
  const latestBeforePublish = await currentDeployment();
  if (latestBeforePublish.id !== previous.id || !sameVersions(latestBeforePublish.versions, previous.versions)) throw failure('BASELINE_CHANGED_BEFORE_PUBLISH');

  const stats = operation === 'promote' ? candidate.stats : {
    assets:Object.keys(manifest).length,
    static_bytes:Object.values(manifest).reduce((sum,value)=>sum+value.size,0),
  };
  if(operation==='prepare' && await latestVersionId()!==version.version_id) throw failure('PREPARATION_SUPERSEDED');
  const nativeGuard = operation==='prepare'?{latest_version_id:version.version_id,inheritance_source_version_id:inheritanceSource.id,
    settings_sha256:settingsFingerprint(await api(`${scriptPath}/settings`),release)}:null;
  if (operation === 'prepare') return validateCandidate({
    schema:1, status:'prepared-awaiting-browser', repository, repository_id:1485550298,
    worker, release, version_id:version.version_id, prepared_at:new Date().toISOString(),
    preparation:{run_id:env.GITHUB_RUN_ID,run_attempt:Number(env.GITHUB_RUN_ATTEMPT),workflow_id:442817106,controller_sha:env.CONTROLLER_SHA},
    source_ci:{run_id:env.SOURCE_CI_RUN_ID,run_attempt:Number(env.SOURCE_CI_RUN_ATTEMPT),workflow_id:442817104},
    source_dist:{artifact_id:Number(env.SOURCE_DIST_ARTIFACT_ID),artifact_digest:env.SOURCE_DIST_ARTIFACT_DIGEST,tree_sha256:env.VERIFIED_DIST_TREE_SHA256},
    native_guard:nativeGuard,
    stats, previous:snapshot,
  });
  let degradedPrevious=null;
  if(operation === 'promote') {
    const preflight=await releaseCheck({origin:publicSite,sha:priorVersions[0].release,purpose:'preflight',
      ...(recoveryBaseline?{previousDeploymentId:previous.id}:{})});
    degradedPrevious=recoveryBaseline?degradedBaseline(preflight,priorVersions[0].release,previous.id):null;
    if((preflight?.verified!==true || preflight.release!==priorVersions[0].release)&&!degradedPrevious) throw failure('BROWSER_PREFLIGHT_FAILED');
    if(!await currentMain()) return {status:'skipped',reason:'main-moved-after-browser-preflight',release};
    if(await latestVersionId()!==candidate.version_id || settingsFingerprint(await api(`${scriptPath}/settings`),release)!==candidate.native_guard.settings_sha256) throw failure('CANDIDATE_NATIVE_CONFIGURATION_CHANGED');
    const fresh=await currentDeployment();
    if(fresh.id!==previous.id || !sameVersions(fresh.versions,previous.versions)) throw failure('BASELINE_CHANGED_DURING_BROWSER_PREFLIGHT');
  }
  const versions = [{version_id:version.version_id, percentage:100}];
  const marker = `class-release:${release}:${randomUUID()}`;
  const report = {worker, release, version_id:version.version_id,
    assets:stats.assets, static_bytes:stats.static_bytes, previous:snapshot,autoRetryAllowed:false,
    ...(degradedPrevious?{baseline_observation:degradedPrevious}:{})};
  let ownDeploymentId = null;
  let publishAttempted = false;
  const owns = current => sameVersions(current.versions, versions)
    && current.annotations['workers/message'] === marker
    && (!ownDeploymentId || current.id === ownDeploymentId);

  async function recover() {
    if (!publishAttempted) return {status:'not-attempted',native_status:'not-attempted',browser_status:'not-attempted'};
    let stage = 'ownership', restoredNative=null,browserResults=[],browserStatus='not-attempted',nativeRecheckStatus='not-attempted';
    try {
      const current = await currentDeployment();
      if (!owns(current)) return {status:'skipped-not-owner',observed_deployment_id:current.id,native_status:'skipped-not-owner',browser_status:'not-attempted'};
      // A timed-out publish acknowledgement may still have changed traffic.
      // Reconciliation requires our unique uploaded version AND marker.
      ownDeploymentId ??= current.id;
      stage = 'restore-request';
      const restoredResponse = await api(`${scriptPath}/deployments`, {method:'POST',body:{
        strategy:'percentage', versions:previous.versions,
        annotations:{'workers/message':`restore-before:${marker}`},
      }});
      stage = 'restore-ack-parse';
      const restoredId = deploymentAcknowledgement(restoredResponse);
      stage = 'restore-active-read';
      let active = await currentDeployment();
      stage = 'restore-active-match';
      if (active.id !== restoredId || !sameVersions(active.versions, previous.versions)) {
        const problem = failure('RESTORE_NOT_ACTIVE');
        problem.nativeDiagnostic = {expected_deployment_id:restoredId, observed_deployment_id:active.id,
          versions_match:sameVersions(active.versions, previous.versions)};
        throw problem;
      }
      restoredNative={deployment_id:restoredId,versions:previous.versions};
      stage = 'verify-version-bindings';
      for (const old of priorVersions) {
        const restoredVersion = await versionInfo(old.version_id);
        if (restoredVersion.release !== old.release) throw failure('RESTORED_RELEASE_MISMATCH');
        requireSecrets(restoredVersion.bindings, ['CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET']);
      }
      await onSnapshot({phase:'native-restored', release, deployment_id:restoredId, previous:snapshot});
      stage = 'verify-previous-public-release';
      const previousReleases=[...new Set(priorVersions.map(v => v.release))];
      const health = await Promise.allSettled(previousReleases
        .map(async sha => {
          const result = await releaseCheck({origin:publicSite, sha, fetchImpl, purpose:'rollback',
            ...(degradedPrevious?{previousDeploymentId:previous.id}:{})});
          if ((result?.verified !== true || result.release !== sha)&&!(degradedPrevious&&degradedBaseline(result,sha,previous.id))) throw failure('RESTORED_HEALTH_FAILED');
          return result;
        }));
      browserResults=health.map((result,index)=>({release:previousReleases[index],
        status:result.status==='fulfilled'?(result.value.verified===true?'verified':'degraded'):'failed',
        ...(result.status==='fulfilled'&&result.value.verified===false?{baseline_observation:degradedBaseline(result.value,previousReleases[index],previous.id)}:{}),
        ...(result.status==='rejected'?{cause:safeCause(result.reason)}:{})}));
      browserStatus=health.every(result=>result.status==='fulfilled')?(health.every(result=>result.value.verified===true)?'verified':'degraded'):'failed';
      if (health.some(result => result.status !== 'fulfilled')) throw failure('RESTORED_HEALTH_FAILED');
      stage = 'recheck-native';
      nativeRecheckStatus='failed';
      active = await currentDeployment();
      if (active.id !== restoredId || !sameVersions(active.versions, previous.versions)) throw failure('RESTORE_SUPERSEDED');
      nativeRecheckStatus='verified';
      return {status:browserStatus==='degraded'?'restored-degraded':'verified', deployment_id:restoredId, versions:previous.versions, releases:priorVersions,
        native_status:'restored',browser_status:browserStatus,native_recheck_status:nativeRecheckStatus,browser_results:browserResults};
    } catch (error) {
      return {status:'failed', stage, cause:safeCause(error),native_restored:restoredNative!==null,restored_native:restoredNative,
        native_status:restoredNative?'restored':'unverified',browser_status:browserStatus,native_recheck_status:nativeRecheckStatus,browser_results:browserResults};
    }
  }
  let publishStage = 'create-native';
  try {
    await onSnapshot({phase:'activation-attempt', ...report, marker});
    publishAttempted = true;
    const acknowledgement = await api(`${scriptPath}/deployments`, {method:'POST',body:{
      strategy:'percentage', versions, annotations:{'workers/message':marker},
    }});
    publishStage = 'verify-create-ack';
    ownDeploymentId = deploymentAcknowledgement(acknowledgement);
    publishStage = 'verify-active-native';
    let active = await currentDeployment();
    if (!owns(active)) throw failure('PUBLISH_NOT_ACTIVE');
    await onSnapshot({phase:'native-active', ...report, deployment_id:ownDeploymentId, marker});
    publishStage = 'verify-public-release';
    const health = await releaseCheck({origin:publicSite, sha:release, fetchImpl, purpose:'promotion'});
    if (health?.verified !== true || health.release !== release) throw failure('PUBLIC_RELEASE_NOT_VERIFIED');
    if (operation === 'promote' && !await currentMain()) throw failure('MAIN_MOVED_DURING_CONFIRMATION');
    if(operation==='promote' && (await latestVersionId()!==candidate.version_id || settingsFingerprint(await api(`${scriptPath}/settings`),release)!==candidate.native_guard.settings_sha256)) throw failure('CONFIGURATION_CHANGED_DURING_CONFIRMATION');
    publishStage = 'recheck-active-native';
    active = await currentDeployment();
    if (!owns(active)) throw failure('PUBLISH_SUPERSEDED');
    return {...report, status:'verified', deployment_id:ownDeploymentId, public_health:health,diagnostic_delivery_failed:diagnosticDeliveryFailed};
  } catch (error) {
    // Capture the original publication cause before recovery/cleanup can run.
    const primaryCause=safeCause(error);
    diagnostic({phase:'primary-failure',report:{...report,status:'failed',stage:publishStage,cause:primaryCause,deployment_id:ownDeploymentId}});
    const rollback = await recover();
    // Even a healthy successful rollback must leave this Actions run failed.
    throw failure('PUBLISH_OR_VERIFICATION_FAILED', {...report, status:'failed', stage:publishStage,cause:primaryCause,
      deployment_id:ownDeploymentId,rollback,diagnostic_delivery_failed:diagnosticDeliveryFailed});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const record = async value => {
    console.log(JSON.stringify(value));
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
      `\n\`\`\`json\n${JSON.stringify(value,null,2)}\n\`\`\`\n`);
  };
  try {
    // CI may upload candidates only. Native traffic activation belongs to the
    // explicit local browser controller, never an implicit HTTP fallback.
    if (process.env.RELEASE_OPERATION !== 'prepare') throw failure('CLI_PREPARE_ONLY');
    if (!process.env.CANDIDATE_OUTPUT) throw failure('CANDIDATE_OUTPUT_REQUIRED');
    const result = await publishFrontend({operation:'prepare',onSnapshot:record});
    if (result.status === 'prepared-awaiting-browser') {
      await writeFile(process.env.CANDIDATE_OUTPUT,JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});
    }
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,`status=${result.status}\n`);
    await record(result);
  }
  catch (error) {
    console.error(error.message);
    if (error.report) await record(error.report).catch(() => {});
    process.exitCode = 1;
  }
}
