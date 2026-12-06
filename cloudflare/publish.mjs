import {createHash, randomUUID} from 'node:crypto';
import {readFile, readdir, appendFile, writeFile} from 'node:fs/promises';
import {dirname, join, extname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isCurrentMain, verifyPublicRelease} from './release-safety.mjs';
import {validateCandidate, sameBaseline} from './candidate.mjs';
import {distTreeHash} from './artifact-files.mjs';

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
function safeCause(error) {
  const cause = {code:/^[A-Z0-9_]{1,80}$/.test(error?.code || '') ? error.code : 'UNCLASSIFIED',
    type:/^[A-Za-z]{1,32}$/.test(error?.name || '') ? error.name : 'Error'};
  const frame = /publish\.mjs:(\d+):(\d+)/.exec(error?.stack || '');
  if (frame) cause.publisher_line = Number(frame[1]);
  const d = error?.apiDiagnostic;
  if (d && ['GET','POST'].includes(d.method) && /^\/workers\/[A-Za-z0-9/_-]+$/.test(d.path || '')) {
    cause.api = {method:d.method, path:d.path, http_status:d.httpStatus,
      error_codes:(d.errorCodes || []).filter(Number.isSafeInteger)};
  }
  const n = error?.nativeDiagnostic;
  if (n) {
    cause.native = {};
    for (const key of ['id_valid','strategy_percentage','versions_is_array','versions_match']) {
      if (typeof n[key] === 'boolean') cause.native[key] = n[key];
    }
    for (const key of ['expected_deployment_id','observed_deployment_id']) {
      if (uuidPattern.test(n[key] || '')) cause.native[key] = n[key];
    }
  }
  return cause;
}
function nativeDeployment(value) {
  if (!uuidPattern.test(value?.id || '') || value.strategy !== 'percentage'
    || !Array.isArray(value.versions) || !value.versions.length) {
    const problem = failure('INVALID_NATIVE_DEPLOYMENT');
    problem.nativeDiagnostic = {id_valid:uuidPattern.test(value?.id || ''),
      strategy_percentage:value?.strategy === 'percentage', versions_is_array:Array.isArray(value?.versions)};
    throw problem;
  }
  const versions = value.versions.map(item => {
    if (!uuidPattern.test(item?.version_id || '') || !Number.isFinite(item.percentage)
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
  if (!uuidPattern.test(value?.id || '')) throw failure('INVALID_DEPLOYMENT_ACK');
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
  if (values.length !== 1 || !shaPattern.test(values[0].text || '')) throw failure('INVALID_RELEASE_BINDING');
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
  io = {readFile, readdir}, onSnapshot = async () => {}, operation = 'publish', candidate = null} = {}) {
  const token = env.CLOUDFLARE_API_TOKEN?.trim();
  const ghToken = env.GH_TOKEN?.trim();
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const worker = env.CLOUDFLARE_WORKER_NAME || 'class-vision-edge';
  const release = env.RELEASE_SHA || env.GITHUB_SHA;
  if (!token || !/^[a-f0-9]{32}$/.test(account || '') || worker !== 'class-vision-edge') throw new Error('Missing or invalid scoped deployment configuration');
  if (!shaPattern.test(release || '')) throw new Error('A full GitHub commit SHA is required');
  if (env.GITHUB_REPOSITORY !== repository) throw new Error('Wrong deployment repository');
  if (env.PUBLIC_SITE_URL !== publicSite) throw new Error('Wrong public site origin');
  if (!ghToken || /\s|[\x00-\x1f\x7f]/.test(ghToken)) throw new Error('A read-only GitHub token is required');

  if (!['prepare','promote','publish'].includes(operation)) throw failure('INVALID_OPERATION');
  if (operation === 'prepare') {
    if(!Number.isSafeInteger(Number(env.SOURCE_DIST_ARTIFACT_ID)) || !Number.isSafeInteger(Number(env.GITHUB_RUN_ATTEMPT)) || !Number.isSafeInteger(Number(env.SOURCE_CI_RUN_ATTEMPT))) throw failure('INVALID_PREPARATION_NUMBERS');
    if(env.CONTROLLER_SHA!==release || !/^[a-f0-9]{64}$/.test(env.VERIFIED_DIST_TREE_SHA256||'')
      || !/^[1-9][0-9]*$/.test(env.SOURCE_DIST_ARTIFACT_ID||'') || !/^sha256:[a-f0-9]{64}$/.test(env.SOURCE_DIST_ARTIFACT_DIGEST||'')) throw failure('MISSING_VERIFIED_BUILD');
    for (const name of ['GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT','SOURCE_CI_RUN_ID','SOURCE_CI_RUN_ATTEMPT']) {
      if (!/^[1-9][0-9]{0,19}$/.test(env[name] || '')) throw failure('MISSING_PREPARATION_PROVENANCE');
    }
  }
  if (operation === 'promote') {
    candidate = validateCandidate(candidate);
    if (candidate.release !== release || releaseCheck === verifyPublicRelease) throw failure('BROWSER_PROMOTION_REQUIRED');
  }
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
    if(!Array.isArray(list?.items) || !list.items.length || list.items.some(v=>!uuidPattern.test(v.id||'') || !Number.isSafeInteger(v.number) || v.number<=0)) throw failure('INVALID_LATEST_VERSION_VIEW');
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
  headersText = await io.readFile(join(here, '_headers'), 'utf8');
  source = await io.readFile(join(here, 'worker.mjs'), 'utf8');
  }
  if (!await currentMain()) return {status:'skipped', reason:'main-moved-before-upload', release};

  // Read the active native deployment, not the most recently uploaded version.
  // The latter may belong to an older CI which uploaded but never published.
  const previous = await currentDeployment();
  const settings = await api(`${scriptPath}/settings`);
  const settingsBindings = bindingsOf(settings?.bindings);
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
  if (!uuidPattern.test(uploaded?.id || '')) throw failure('INVALID_UPLOADED_VERSION');
  version = await versionInfo(uploaded.id);
  if(operation==='prepare' && version.number!==inheritanceSource.number+1) throw failure('INHERITANCE_SOURCE_RACED');
  } else {
    version = await versionInfo(candidate.version_id);
  }
  requireSecrets(version.bindings, secretNames);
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
  if(operation === 'promote') {
    const preflight=await releaseCheck({origin:publicSite,sha:priorVersions[0].release,purpose:'preflight'});
    if(preflight?.verified!==true || preflight.release!==priorVersions[0].release) throw failure('BROWSER_PREFLIGHT_FAILED');
    if(!await currentMain()) return {status:'skipped',reason:'main-moved-after-browser-preflight',release};
    if(await latestVersionId()!==candidate.version_id || settingsFingerprint(await api(`${scriptPath}/settings`),release)!==candidate.native_guard.settings_sha256) throw failure('CANDIDATE_NATIVE_CONFIGURATION_CHANGED');
    const fresh=await currentDeployment();
    if(fresh.id!==previous.id || !sameVersions(fresh.versions,previous.versions)) throw failure('BASELINE_CHANGED_DURING_BROWSER_PREFLIGHT');
  }
  const versions = [{version_id:version.version_id, percentage:100}];
  const marker = `class-release:${release}:${randomUUID()}`;
  const report = {worker, release, version_id:version.version_id,
    assets:stats.assets, static_bytes:stats.static_bytes, previous:snapshot};
  let ownDeploymentId = null;
  let publishAttempted = false;
  const owns = current => sameVersions(current.versions, versions)
    && current.annotations['workers/message'] === marker
    && (!ownDeploymentId || current.id === ownDeploymentId);

  async function recover() {
    if (!publishAttempted) return {status:'not-attempted'};
    let stage = 'ownership', restoredNative=null;
    try {
      const current = await currentDeployment();
      if (!owns(current)) return {status:'skipped-not-owner', observed_deployment_id:current.id};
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
      const health = await Promise.allSettled([...new Set(priorVersions.map(v => v.release))]
        .map(async sha => {
          const result = await releaseCheck({origin:publicSite, sha, fetchImpl, purpose:'rollback'});
          if (result?.verified !== true || result.release !== sha) throw failure('RESTORED_HEALTH_FAILED');
          return result;
        }));
      if (health.some(result => result.status !== 'fulfilled')) throw failure('RESTORED_HEALTH_FAILED');
      stage = 'recheck-native';
      active = await currentDeployment();
      if (active.id !== restoredId || !sameVersions(active.versions, previous.versions)) throw failure('RESTORE_SUPERSEDED');
      return {status:'verified', deployment_id:restoredId, versions:previous.versions, releases:priorVersions};
    } catch (error) {
      return {status:'failed', stage, cause:safeCause(error),native_restored:restoredNative!==null,restored_native:restoredNative};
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
    return {...report, status:'verified', deployment_id:ownDeploymentId, public_health:health};
  } catch (error) {
    const rollback = await recover();
    // Even a healthy successful rollback must leave this Actions run failed.
    throw failure('PUBLISH_OR_VERIFICATION_FAILED', {...report, status:'failed', stage:publishStage, cause:safeCause(error), deployment_id:ownDeploymentId, rollback});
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
