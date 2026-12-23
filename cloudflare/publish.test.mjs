import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {resolve, join} from 'node:path';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {publishFrontend,safeCause,safePublishReport} from './publish.mjs';
import {promoteLocal,promotionResultFor} from './promote.mjs';
import {distTreeHash} from './artifact-files.mjs';

const realFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('Real network disabled in publisher tests'); };
after(() => { globalThis.fetch = realFetch; });
const sha = 'a'.repeat(40), oldSha = 'b'.repeat(40), oldSha2 = 'c'.repeat(40);
const ids = {old:'11111111-1111-4111-8111-111111111111', old2:'22222222-2222-4222-8222-222222222222',
  next:'33333333-3333-4333-8333-333333333333', other:'44444444-4444-4444-8444-444444444444',
  before:'55555555-5555-4555-8555-555555555555', published:'66666666-6666-4666-8666-666666666666',
  restored:'77777777-7777-4777-8777-777777777777', intervening:'88888888-8888-4888-8888-888888888888'};
const secretNames = ['CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET','EXISTING_OTHER_SECRET'];
const bindings = release => [...secretNames.map(name => ({name,type:'secret_text'})), {type:'plain_text',name:'FRONTEND_RELEASE',text:release}];
const assetConfig = {not_found_handling:'none',html_handling:'auto-trailing-slash',run_worker_first:['/api','/api/*','/ws','/ws/*','/_service','/_service/*']};
const status = () => ({site:'online',home:'unreachable',api:'unavailable',models:{face:'unknown',object:'unknown'},camera:'offline',checked_at:1000,age_ms:0,stale:false});
const response = result => Response.json({success:true,result});
function fixture(options = {}) {
  const env = {CLOUDFLARE_API_TOKEN:'fake-cf-token',CLOUDFLARE_ACCOUNT_ID:'d'.repeat(32),CLOUDFLARE_WORKER_NAME:'class-vision-edge',
    GH_TOKEN:'fake-readonly-gh-token',GITHUB_REPOSITORY:'lizhengyi3003/linlang-vision-frontend',RELEASE_SHA:sha,
    CONTROLLER_SHA:sha,SOURCE_DIST_ARTIFACT_ID:'123',SOURCE_DIST_ARTIFACT_DIGEST:'sha256:'+'e'.repeat(64),
    GITHUB_RUN_ID:'42',GITHUB_RUN_ATTEMPT:'1',SOURCE_CI_RUN_ID:'41',SOURCE_CI_RUN_ATTEMPT:'1',
    PUBLIC_SITE_URL:'https://vision.feichuan.ltd',ASSETS_DIRECTORY:resolve('fixture-assets'),...options.env};
  const previousVersions = options.split ? [{version_id:ids.old,percentage:85},{version_id:ids.old2,percentage:15}] : [{version_id:ids.old,percentage:100}];
  const before = {id:ids.before,strategy:'percentage',versions:previousVersions,annotations:{}};
  const other = {id:ids.intervening,strategy:'percentage',versions:[{version_id:ids.other,percentage:100}],annotations:{'workers/message':'another publisher'}};
  const state = {active:structuredClone(before),events:[],snapshots:[],deploymentPosts:[],health:[],mainChecks:0,uploaded:false,assetUploads:0,cfCalls:0,latest:ids.old};
  const root = env.ASSETS_DIRECTORY;
  const files = new Map([[join(root,'index.html'),Buffer.from('<html>fixture</html>')],[join(root,'assets','fixture.js'),Buffer.from('fixture')]]);
  env.VERIFIED_DIST_TREE_SHA256 ||= distTreeHash([...files].map(([path,bytes])=>({path:path.slice(root.length+1).replaceAll('\\','/'),bytes})));
  const entry = (name,directory=false) => ({name,isDirectory:()=>directory,isSymbolicLink:()=>false});
  const io = {
    async readdir(directory) {
      if (directory === root) return [entry('index.html'),entry('assets',true),...(options.hidden ? [entry('.env')] : [])];
      if (directory === join(root,'assets')) return [entry('fixture.js')];
      throw new Error('Unexpected fixture directory');
    },
    async readFile(file) {
      if (files.has(file)) return files.get(file);
      if (file.endsWith('metadata.json')) return JSON.stringify({main_module:'worker.mjs',bindings:[{type:'plain_text',name:'PUBLIC_ORIGIN',text:env.PUBLIC_SITE_URL},...(options.metadataAssets||[])],assets:{config:structuredClone(assetConfig)}});
      if (file.endsWith('_headers')) return "/*\n  Content-Security-Policy: default-src 'self'\n";
      if (file.endsWith('worker.mjs')) return 'export default {fetch(){return new Response()}}';
      throw new Error('Unexpected fixture file');
    },
  };
  const publicCheck = async args => {
    assert.equal(args.origin, 'https://vision.feichuan.ltd');
    state.health.push(args.sha);
    if (args.sha === sha) {
      if(options.rotateDuringBrowser)state.latest=ids.other;
      if (options.interveneOnHealth) state.active = structuredClone(other);
      if (options.redeploySameVersionOnHealth) state.active = {...state.active,id:ids.intervening};
      if (options.failNewHealth || options.interveneOnHealth || options.redeploySameVersionOnHealth) throw new Error('Simulated public verification failure');
    } else {
      if (options.failOldHealth) throw new Error('Previous release is unhealthy');
      if (options.wrongOldHealthSha) return {verified:true,release:sha};
      if (options.interveneDuringRecovery) state.active = structuredClone(other);
    }
    return {verified:true,release:args.sha,home:'unreachable'};
  };
  const mainCheck = async args => {
    assert.equal(args.repository,env.GITHUB_REPOSITORY); assert.equal(args.token,env.GH_TOKEN); assert.equal(args.sha,sha);
    state.events.push('main-check'); state.mainChecks++;
    if (options.mainFailureAt === state.mainChecks) throw new Error('GitHub main ref unavailable');
    return options.mainAnswers?.[state.mainChecks-1] ?? true;
  };
  const fetchImpl = async (url, init) => {
    const target = new URL(url), method = init.method;
    if (target.hostname === 'api.github.com') {
      assert.equal(method,'GET'); assert.equal(new Headers(init.headers).get('authorization'),`Bearer ${env.GH_TOKEN}`);
      assert.equal(target.pathname,`/repos/${env.GITHUB_REPOSITORY}/git/ref/heads/main`); assert.equal(init.redirect,'manual');
      state.mainChecks++; state.events.push('main-check');
      return Response.json({ref:'refs/heads/main',object:{type:'commit',sha}});
    }
    if (target.origin === env.PUBLIC_SITE_URL) {
      assert.equal(method,'GET'); assert.equal(init.credentials,'omit');
      assert.equal(new Headers(init.headers).has('authorization'),false); assert.equal(new Headers(init.headers).has('cookie'),false);
      return target.pathname === '/_service/status' ? Response.json(status()) : new Response('<html>release</html>',{headers:{'Content-Type':'text/html','X-Class-Release':sha,'Content-Security-Policy':"default-src 'self'"}});
    }
    assert.equal(target.origin,'https://api.cloudflare.com'); assert.equal(init.redirect,'error'); assert.equal(init.credentials,'omit');
    const uploadBucket = target.pathname.endsWith('/workers/assets/upload');
    assert.equal(new Headers(init.headers).get('authorization'),`Bearer ${uploadBucket ? 'fake-asset-jwt' : env.CLOUDFLARE_API_TOKEN}`);
    assert.equal(new Headers(init.headers).get('authorization').includes(env.GH_TOKEN),false);
    state.cfCalls++;
    const prefix = `/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}`;
    assert.ok(target.pathname.startsWith(prefix));
    const p = target.pathname.slice(prefix.length), script = '/workers/scripts/class-vision-edge';
    state.events.push(`${method} ${p}`);
    if (p === script+'/deployments' && method === 'GET') {
      if(options.failFinalRestoreRead&&state.deploymentPosts.length>1&&state.health.includes(oldSha))throw new Error('synthetic-final-native-secret');
      if (options.interveneBeforePublish && state.uploaded && !state.deploymentPosts.length) state.active = structuredClone(other);
      if (options.stalePublishRead && state.deploymentPosts.length === 1 && !state.stalePublishObserved) {
        state.stalePublishObserved = true;
        return response({deployments:[before]});
      }
      if (options.staleRestoreRead && state.deploymentPosts.length > 1) return response({deployments:[before]});
      return response({deployments:[state.active]});
    }
    if (p === script+'/settings' && method === 'GET') return response({bindings:bindings(options.staleSettings || (options.settingsFollowActive?state.active.versions[0].version_id===ids.next:state.latest===ids.next) ? sha : oldSha),...(options.changedSettings?{compatibility_date:'changed'}:{})});
    if(p===script+'/versions' && method==='GET')return response({items:[{id:state.latest,number:state.latest===ids.old?1:state.latest===ids.next?2:3}]});
    if (p.startsWith(script+'/versions/') && method === 'GET') {
      const id = p.split('/').at(-1);
      const release = id === ids.next ? sha : id === ids.old2 ? oldSha2 : oldSha;
      let values = bindings(release);
      if(id===ids.next&&!options.lostAssets)values.push({type:'assets',name:'ASSETS'});
      if (options.lostSecret && id === ids.next) values = values.filter(b => b.name !== 'EXISTING_OTHER_SECRET');
      if (options.invalidBaseline && id === ids.old) values = values.filter(b => b.name !== 'FRONTEND_RELEASE');
      if (options.badRestoredBinding && id === ids.old && state.deploymentPosts.length > 1) values = bindings(sha);
      return response({id,number:id===ids.next?(options.ordinalRace?3:2):1,resources:{bindings:values}});
    }
    if (p === script+'/assets-upload-session' && method === 'POST') {
      if (options.failAssets) throw new Error('Transport error containing fake-cf-token');
      const body = JSON.parse(init.body); state.manifest = body.manifest;
      return response({jwt:'fake-asset-jwt',buckets:options.bucket ? [Object.values(body.manifest).map(v=>v.hash)] : []});
    }
    if (p === '/workers/assets/upload' && method === 'POST') {
      state.assetUploads++;
      assert.equal(target.search,'?base64=true'); assert.ok(init.body instanceof FormData);
      return response({jwt:'fake-completion-jwt'});
    }
    if (p === script+'/versions' && method === 'POST') {
      if (options.failVersionUpload) throw new Error('Upload failed');
      assert.ok(init.body instanceof FormData);
      state.metadata = JSON.parse(await init.body.get('metadata').text());
      assert.deepEqual(state.metadata.keep_bindings,['secret_text']);
      assert.deepEqual(state.metadata.assets.config.run_worker_first,assetConfig.run_worker_first);
      assert.equal(state.metadata.assets.config.not_found_handling,'none');
      assert.match(state.metadata.assets.config._headers,new RegExp('X-Class-Release: '+sha));
      assert.equal(state.metadata.bindings.filter(b=>b.name==='FRONTEND_RELEASE').length,1);
      assert.equal(state.metadata.bindings.some(b=>secretNames.includes(b.name)),false);
      state.uploaded = true;state.latest=ids.next;
      return response({id:ids.next,resources:{bindings:bindings(sha)}});
    }
    if (p === script+'/deployments' && method === 'POST') {
      const body = JSON.parse(init.body); state.deploymentPosts.push(body);
      if (state.deploymentPosts.length === 1) {
        if (options.rejectPublish) throw new Error('Publish failed before mutation');
        state.active = {id:ids.published,...body};
        if (options.losePublishAck) throw new Error('Response lost after mutation');
      } else {
        if (options.failRollbackEnvelope) return Response.json({success:false,errors:[{code:10000,message:'fake-cf-token fake-readonly-gh-token fake-asset-jwt'}]},{status:403});
        if (options.failRollback) throw new Error('Restore failed');
        state.active = {id:ids.restored,...body};
      }
      return response({id:state.active.id});
    }
    throw new Error(`Unexpected mock request ${method} ${p}`);
  };
  const run = (extra={}) => {if(extra.operation==='promote')state.latest=options.rotatedCandidate?ids.other:extra.candidate.version_id;return publishFrontend({env,io,fetchImpl,onSnapshot:async value=>state.snapshots.push(value),
    ...(options.realGuards ? {} : {mainCheck,releaseCheck:publicCheck}),...extra});};
  return {state,run,env,before};
}

test('independent shell publisher binds same-release native Assets and preserves config and secrets', async () => {
  for(const metadataAssets of [[],[{type:'assets',name:'ASSETS'}]]){
    const f=fixture({metadataAssets});await f.run({operation:'prepare'});
    assert.deepEqual(f.state.metadata.bindings.filter(v=>v.name==='ASSETS'),[{type:'assets',name:'ASSETS'}]);
    assert.equal(f.state.deploymentPosts.length,0);assert.deepEqual(f.state.metadata.assets.config.run_worker_first,assetConfig.run_worker_first);
    assert.deepEqual(f.state.metadata.keep_bindings,['secret_text']);
  }
});

test('independent shell publisher refuses conflicting Assets names before upload and absent native binding before activation', async () => {
  for(const metadataAssets of [[{type:'plain_text',name:'ASSETS',text:'wrong'}],[{type:'assets',name:'ASSETS'},{type:'assets',name:'ASSETS'}]]){
    const f=fixture({metadataAssets});await assert.rejects(f.run({operation:'prepare'}),error=>error.code==='ASSETS_BINDING_CONFLICT');
    assert.equal(f.state.uploaded,false);assert.equal(f.state.events.some(v=>v.includes('assets-upload-session')),false);
    assert.equal(f.state.deploymentPosts.length,0);
  }
  const f=fixture({lostAssets:true});await assert.rejects(f.run(),error=>error.code==='ASSETS_BINDING_NOT_PRESERVED');
  assert.equal(f.state.uploaded,true);assert.equal(f.state.deploymentPosts.length,0);
});

const degraded=(release=oldSha,changes={})=>({verified:false,release,home:'unreachable',api:'unavailable',operator_confirmed:false,
  verification_method:'visible-edge-browser',baseline_observation:{kind:'origin-unavailable',deployment_id:ids.before,expected_release:release,
    root_status:503,gateway_code:'HOME_UNAVAILABLE',status_json:true,no_challenge:true,no_page_error:true,release_header_verified:false,...changes}});
const recoveryEnv={CLASS_RELEASE_RECOVERY_BASELINE:ids.before,CLASS_RELEASE_BROWSER_PROFILE:'server-rendered-shell'};

test('degraded baseline requires explicit exact native snapshot and records unavailable old page separately from new verification', async () => {
  const prepared=await fixture().run({operation:'prepare'}),f=fixture({env:recoveryEnv});
  const report=await f.run({operation:'promote',candidate:prepared,releaseCheck:async args=>{
    if(args.purpose==='preflight'){assert.equal(args.previousDeploymentId,ids.before);return degraded();}
    return {verified:true,release:args.sha};
  }});
  assert.equal(report.status,'verified');assert.equal(report.baseline_observation.release_header_verified,false);
  assert.equal(safePublishReport(report).baseline_observation.kind,'origin-unavailable');
  assert.equal(f.state.deploymentPosts.length,1);
});

test('degraded baseline never opens generic bypass or tolerates false evidence, drift or wrong identity', async () => {
  const prepared=await fixture().run({operation:'prepare'});
  for(const [env,observation] of [[{},degraded()],[{...recoveryEnv,CLASS_RELEASE_RECOVERY_BASELINE:ids.other},degraded()],
    [recoveryEnv,degraded(oldSha,{no_challenge:false})],[recoveryEnv,degraded(oldSha,{no_page_error:false})],
    [recoveryEnv,degraded(oldSha,{gateway_code:'ORIGIN_AUTH_ERROR'})],[recoveryEnv,degraded(sha)],
    [recoveryEnv,{...degraded(),home:'reachable'}]]){
    const f=fixture({env});await assert.rejects(f.run({operation:'promote',candidate:prepared,releaseCheck:async()=>observation}));
    assert.equal(f.state.deploymentPosts.length,0);
  }
  const f=fixture({env:recoveryEnv});
  await assert.rejects(f.run({operation:'promote',candidate:prepared,releaseCheck:async()=>{
    f.state.active={...f.state.active,id:ids.intervening};return degraded();}}),error=>error.code==='BASELINE_CHANGED_DURING_BROWSER_PREFLIGHT');
  assert.equal(f.state.deploymentPosts.length,0);
});

test('degraded baseline owned rollback restores native state but never reports unavailable browser as verified', async () => {
  const prepared=await fixture().run({operation:'prepare'}),f=fixture({env:recoveryEnv});
  await assert.rejects(f.run({operation:'promote',candidate:prepared,releaseCheck:async args=>{
    if(args.purpose==='promotion')throw Object.assign(new Error('synthetic'),{code:'BROWSER_PAGE_SCRIPT_ERROR'});
    return degraded(args.sha);
  }}),error=>{
    const report=safePublishReport(error.report);
    assert.equal(report.cause.code,'BROWSER_PAGE_SCRIPT_ERROR');assert.equal(report.rollback.status,'restored-degraded');
    assert.equal(report.rollback.native_status,'restored');assert.equal(report.rollback.native_recheck_status,'verified');
    assert.equal(report.rollback.browser_status,'degraded');assert.equal(report.rollback.browser_results[0].status,'degraded');return true;
  });
  assert.deepEqual(f.state.deploymentPosts.map(v=>v.versions),[[{version_id:ids.next,percentage:100}],f.before.versions]);
});

test('degraded baseline does not relax foreign ownership or failed final restore-native checks',async()=>{
  const prepared=await fixture().run({operation:'prepare'});
  for(const takeover of ['before-restore','after-browser']){
    const f=fixture({env:recoveryEnv});
    await assert.rejects(f.run({operation:'promote',candidate:prepared,releaseCheck:async args=>{
      if(args.purpose==='promotion'){
        if(takeover==='before-restore')f.state.active={...f.state.active,id:ids.intervening};
        throw Object.assign(new Error('synthetic'),{code:'BROWSER_CHALLENGE_REJECTED'});
      }
      if(args.purpose==='rollback')f.state.active={...f.state.active,id:ids.intervening};
      return degraded(args.sha);
    }}),error=>{
      assert.equal(error.report.cause.code,'BROWSER_CHALLENGE_REJECTED');
      assert.equal(error.report.rollback.status,takeover==='before-restore'?'skipped-not-owner':'failed');
      if(takeover==='after-browser'){
        assert.equal(error.report.rollback.browser_status,'degraded');
        assert.equal(error.report.rollback.native_recheck_status,'failed');
        assert.equal(error.report.rollback.cause.code,'RESTORE_SUPERSEDED');
      }return true;
    });
    assert.equal(f.state.deploymentPosts.length,takeover==='before-restore'?1:2);
  }
});

test('degraded baseline reports only primitive allowlisted fields and invalid config performs no native operation',async()=>{
  let hooks=0;const boxed=new String(ids.before);boxed.toJSON=()=>{hooks++;return 'synthetic-private';};
  const prepared=await fixture().run({operation:'prepare'}),f=fixture({env:{...recoveryEnv,CLASS_RELEASE_RECOVERY_BASELINE:boxed}});
  await assert.rejects(f.run({operation:'promote',candidate:prepared}),error=>error.code==='RECOVERY_BASELINE_INVALID');
  assert.equal(f.state.cfCalls,0);assert.equal(f.state.deploymentPosts.length,0);
  const observation={...degraded().baseline_observation};
  Object.defineProperty(observation,'gateway_code',{get(){hooks++;throw new Error('synthetic-private');}});
  const safe=safePublishReport({baseline_observation:observation,
    public_health:{verified:true,site_profile:'vue-fallback',backend_ready:false,home:'unreachable',api:'unavailable',
      shell_checks:{public_shell:true,navigation:true,login:true,toJSON(){hooks++;return 'synthetic-private';}}}});
  assert.equal(safe.baseline_observation,undefined);assert.equal(safe.public_health.backend_ready,false);
  assert.doesNotMatch(JSON.stringify(safe),/synthetic-private/);assert.equal(hooks,0);
});

test('post-publish native view mismatch records the actual safe failure code and preserves fail-closed recovery', async () => {
  const f = fixture({stalePublishRead:true});
  await assert.rejects(f.run(), error => {
    assert.equal(error.report.stage,'verify-active-native');
    assert.equal(error.report.cause.code,'PUBLISH_NOT_ACTIVE');
    assert.equal(error.report.rollback.status,'verified');
    return true;
  });
});

test('post-restore native view mismatch records expected and observed IDs without claiming success', async () => {
  const f = fixture({failNewHealth:true,staleRestoreRead:true});
  await assert.rejects(f.run(), error => {
    const rollback=error.report.rollback;
    assert.equal(rollback.status,'failed');assert.equal(rollback.stage,'restore-active-match');
    assert.equal(rollback.cause.code,'RESTORE_NOT_ACTIVE');
    assert.equal(rollback.cause.native.expected_deployment_id,ids.restored);
    assert.equal(rollback.cause.native.observed_deployment_id,ids.before);
    assert.equal(rollback.cause.native.versions_match,true);
    return true;
  });
});

test('diagnostics retain only API method path HTTP status and numeric codes, never raw error text or credentials', async () => {
  const f = fixture({failNewHealth:true,failRollbackEnvelope:true});
  await assert.rejects(f.run(), error => {
    const rollback=error.report.rollback;
    assert.equal(rollback.stage,'restore-request');
    assert.deepEqual(rollback.cause.api,{method:'POST',path:'/workers/scripts/class-vision-edge/deployments',http_status:403,error_codes:[10000]});
    const logged=JSON.stringify(error.report);
    for(const value of ['fake-cf-token','fake-readonly-gh-token','fake-asset-jwt','Simulated public verification failure']) assert.equal(logged.includes(value),false);
    return true;
  });
});

test('ID-only create acknowledgements are verified through full native GETs with two main checks and inactive version upload', async () => {
  const f = fixture({bucket:true}); const report = await f.run();
  assert.equal(report.status,'verified'); assert.equal(report.public_health.home,'unreachable');
  assert.equal(f.state.mainChecks,2); assert.equal(f.state.deploymentPosts.length,1); assert.equal(f.state.assetUploads,1);
  const events=f.state.events, first=events.indexOf('main-check'), second=events.lastIndexOf('main-check');
  assert.ok(first < events.indexOf('POST /workers/scripts/class-vision-edge/assets-upload-session'));
  assert.ok(events.indexOf('POST /workers/scripts/class-vision-edge/versions') < second);
  assert.ok(second < events.indexOf('POST /workers/scripts/class-vision-edge/deployments'));
  assert.deepEqual(f.state.deploymentPosts[0].versions,[{version_id:ids.next,percentage:100}]);
  assert.equal(f.state.snapshots[0].previous.releases[0].release,oldSha);
  assert.deepEqual(f.state.health,[sha]);
});

test('real safety helper integration keeps GitHub/Cloudflare/public credentials separated using only mocks', async () => {
  const f=fixture({realGuards:true}); const report=await f.run();
  assert.equal(report.status,'verified'); assert.equal(f.state.mainChecks,2); assert.equal(report.public_health.home,'unreachable');
});

test('old main before upload skips without Cloudflare requests or rollback', async () => {
  const f=fixture({mainAnswers:[false]}); const report=await f.run();
  assert.equal(report.reason,'main-moved-before-upload'); assert.equal(f.state.cfCalls,0); assert.equal(f.state.deploymentPosts.length,0);
});

test('main advancing after upload leaves an inactive version, never publishes or rolls back', async () => {
  const f=fixture({mainAnswers:[true,false]}); const report=await f.run();
  assert.equal(report.reason,'main-moved-before-deploy'); assert.equal(f.state.uploaded,true); assert.equal(f.state.deploymentPosts.length,0); assert.equal(f.state.active.id,ids.before);
});

test('trusted workflow rejects a stale run before checking out an old publisher', () => {
  const yaml=readFileSync(new URL('../.github/workflows/deploy.yml',import.meta.url),'utf8');
  const block=yaml.match(/node <<'NODE'\r?\n([\s\S]*?)\r?\n\s*NODE/)[1];
  const run={id:42,workflow_id:442817104,status:'completed',conclusion:'success',head_branch:'main',event:'push',head_repository:{id:7},
    repository:{full_name:'lizhengyi3003/linlang-vision-frontend'},path:'.github/workflows/ci.yml',head_sha:sha,run_attempt:1};
  let output='';
  const env={RUNNER_TEMP:'fixture',GITHUB_OUTPUT:'output',EXPECTED_REPOSITORY:run.repository.full_name,
    CURRENT_REPOSITORY:run.repository.full_name,EXPECTED_REPOSITORY_ID:'7',CONTROLLER_SHA:sha};
  const execute=tip=>runInNewContext(block,{process:{env},require:name=>{
    assert.equal(name,'node:fs'); return {
      readFileSync:file=>JSON.stringify(file.endsWith('frontend-source-run.json')?run:{ref:'refs/heads/main',object:{sha:tip}}),
      appendFileSync:(_file,text)=>{output+=text;},
    };
  }});
  assert.throws(()=>execute(oldSha),/no longer current main/); assert.equal(output,'');
  execute(sha); assert.equal(output,`sha=${sha}\nrun_id=42\nrun_attempt=1\n`);
  output=''; run.event='pull_request'; assert.throws(()=>execute(sha),/Untrusted/); assert.equal(output,'');
});

test('GitHub check failure after upload does not publish or restore anyone', async () => {
  const f=fixture({mainFailureAt:2}); await assert.rejects(f.run(),/main ref unavailable/);
  assert.equal(f.state.uploaded,true); assert.equal(f.state.deploymentPosts.length,0); assert.equal(f.state.active.id,ids.before);
});

test('configuration and static artifact guards fail before any write', async t => {
  for (const env of [{PUBLIC_SITE_URL:'https://unapproved.invalid'},{GH_TOKEN:''},{GITHUB_REPOSITORY:'other/repo'},{RELEASE_SHA:'bad'}]) await t.test(JSON.stringify(Object.keys(env)),async()=>{
    const f=fixture({env}); await assert.rejects(f.run()); assert.equal(f.state.cfCalls,0);
  });
  const f=fixture({hidden:true}); await assert.rejects(f.run(),/Hidden files/); assert.equal(f.state.cfCalls,0);
});

test('missing previous release prevents an unrecoverable publish', async () => {
  const f=fixture({invalidBaseline:true}); await assert.rejects(f.run(),/INVALID_RELEASE_BINDING/); assert.equal(f.state.uploaded,false); assert.equal(f.state.deploymentPosts.length,0);
});

test('assets/upload failures do not roll back a version that was never published', async t => {
  for (const options of [{failAssets:true},{failVersionUpload:true},{lostSecret:true}]) await t.test(JSON.stringify(options),async()=>{
    const f=fixture(options); await assert.rejects(f.run(),e=>!e.message.includes(f.env.CLOUDFLARE_API_TOKEN));
    assert.equal(f.state.deploymentPosts.length,0); assert.equal(f.state.active.id,ids.before);
  });
});

test('another native deployment appearing before publish is not overwritten or rolled back', async () => {
  const f=fixture({interveneBeforePublish:true}); await assert.rejects(f.run(),/BASELINE_CHANGED_BEFORE_PUBLISH/);
  assert.equal(f.state.deploymentPosts.length,0); assert.equal(f.state.active.id,ids.intervening);
});

test('verification failure restores the exact previous percentage split and checks every prior SHA, but still fails Actions', async () => {
  const f=fixture({split:true,staleSettings:true,failNewHealth:true});
  await assert.rejects(f.run(),error=>{
    assert.equal(error.code,'PUBLISH_OR_VERIFICATION_FAILED'); assert.equal(error.report.rollback.status,'verified');
    assert.deepEqual(error.report.rollback.versions,f.before.versions); return true;
  });
  assert.deepEqual(f.state.deploymentPosts[1].versions,f.before.versions);
  assert.deepEqual(new Set(f.state.health),new Set([sha,oldSha,oldSha2]));
  assert.equal(f.state.active.id,ids.restored);
});

test('a rejected publication with no mutation never issues a rollback write', async () => {
  const f=fixture({rejectPublish:true});
  await assert.rejects(f.run(),e=>e.report.rollback.status==='skipped-not-owner');
  assert.equal(f.state.deploymentPosts.length,1); assert.equal(f.state.active.id,ids.before);
});

test('lost publish acknowledgement reconciles only its own unique version and marker before recovery', async () => {
  const f=fixture({losePublishAck:true});
  await assert.rejects(f.run(),e=>e.report.rollback.status==='verified');
  assert.equal(f.state.deploymentPosts.length,2); assert.equal(f.state.active.id,ids.restored);
});

test('a newer deployment taking over during failed verification is never rolled back', async () => {
  const f=fixture({interveneOnHealth:true});
  await assert.rejects(f.run(),e=>e.report.rollback.status==='skipped-not-owner');
  assert.equal(f.state.deploymentPosts.length,1); assert.equal(f.state.active.id,ids.intervening);
});

test('even a different deployment reusing our version/marker is not owned once its deployment ID changes', async () => {
  const f=fixture({redeploySameVersionOnHealth:true});
  await assert.rejects(f.run(),e=>e.report.rollback.status==='skipped-not-owner');
  assert.equal(f.state.deploymentPosts.length,1); assert.equal(f.state.active.id,ids.intervening);
});

test('rollback write, restored binding, old health or post-health ownership failures remain explicit failures', async t => {
  for (const options of [{failRollback:true},{badRestoredBinding:true},{failOldHealth:true},{wrongOldHealthSha:true},{interveneDuringRecovery:true}]) await t.test(JSON.stringify(options),async()=>{
    const f=fixture({failNewHealth:true,...options}); await assert.rejects(f.run(),e=>e.report.rollback.status==='failed');
    assert.equal(f.state.deploymentPosts.length,2);
  });
});


test('prepare-only produces an inactive version with provenance and never invokes HTTP or browser health', async () => {
  const f=fixture();const report=await f.run({operation:'prepare'});
  assert.equal(report.status,'prepared-awaiting-browser');assert.equal(report.preparation.run_id,'42');
  assert.equal(report.source_ci.run_id,'41');assert.equal(f.state.uploaded,true);
  assert.equal(f.state.deploymentPosts.length,0);assert.equal(f.state.health.length,0);assert.equal(f.state.active.id,ids.before);
});

test('promotion reuses verified native candidate and never scans or uploads assets again', async () => {
  const prepared=await fixture().run({operation:'prepare'});
  const f=fixture();const report=await f.run({operation:'promote',candidate:prepared,
    io:{readFile(){throw Error('PROMOTION_MUST_NOT_READ_MIXED_DIST');},readdir(){throw Error('PROMOTION_MUST_NOT_SCAN_ASSETS');}}});
  assert.equal(report.status,'verified');assert.equal(f.state.uploaded,false);
  assert.equal(f.state.assetUploads,0);assert.equal(f.state.deploymentPosts.length,1);assert.equal(f.state.mainChecks,4);
});

test('stale prepared baseline and implicit HTTP promotion cannot activate a candidate', async () => {
  const prepared=await fixture().run({operation:'prepare'});
  const other=structuredClone(prepared);other.previous.deployment_id=ids.intervening;
  const f=fixture();await assert.rejects(f.run({operation:'promote',candidate:other}),/PREPARED_BASELINE_CHANGED/);
  assert.equal(f.state.deploymentPosts.length,0);
  const real=fixture({realGuards:true});await assert.rejects(real.run({operation:'promote',candidate:prepared}),/BROWSER_PROMOTION_REQUIRED/);
  assert.equal(real.state.cfCalls,0);
});

test('main moving during local browser confirmation recovers only its own activation', async () => {
  const prepared=await fixture().run({operation:'prepare'});
  const f=fixture({mainAnswers:[true,true,true,false]});
  await assert.rejects(f.run({operation:'promote',candidate:prepared}),error=>{
    assert.equal(error.report.cause.code,'MAIN_MOVED_DURING_CONFIRMATION');
    assert.equal(error.report.rollback.status,'verified');return true;
  });
  assert.equal(f.state.active.id,ids.restored);
});

test('workflow publishes only an inactive candidate artifact and keeps no hosted browser fallback', () => {
  const yaml=readFileSync(new URL('../.github/workflows/deploy.yml',import.meta.url),'utf8');
  assert.match(yaml,/RELEASE_OPERATION: prepare/);assert.match(yaml,/frontend-candidate-/);
  assert.match(yaml,/run_attempt/);assert.doesNotMatch(yaml,/promote\.mjs|cf_clearance|headless|ignoreHTTPSErrors/);
});


test('a changed native version or settings invalidates staged promotion without activation', async()=>{
  const prepared=await fixture().run({operation:'prepare'});
  for(const options of [{rotatedCandidate:true},{changedSettings:true}]){
    const f=fixture(options);await assert.rejects(f.run({operation:'promote',candidate:prepared}),/CANDIDATE_NATIVE_CONFIGURATION_CHANGED/);
    assert.equal(f.state.deploymentPosts.length,0);
  }
});
test('rotation during browser review and version-inheritance races never become healthy releases', async()=>{
  const prepared=await fixture().run({operation:'prepare'});
  const active=fixture({rotateDuringBrowser:true});
  await assert.rejects(active.run({operation:'promote',candidate:prepared}),e=>{
    assert.equal(e.report.cause.code,'CONFIGURATION_CHANGED_DURING_CONFIRMATION');assert.equal(e.report.rollback.status,'verified');return true;});
  const raced=fixture({ordinalRace:true});await assert.rejects(raced.run({operation:'prepare'}),/INHERITANCE_SOURCE_RACED/);
  assert.equal(raced.state.deploymentPosts.length,0);
});
test('a downloaded tree mismatch fails before any Cloudflare read or write', async()=>{
  const f=fixture({env:{VERIFIED_DIST_TREE_SHA256:'0'.repeat(64)}});
  await assert.rejects(f.run({operation:'prepare'}),/VERIFIED_DIST_TREE_MISMATCH/);assert.equal(f.state.cfCalls,0);
});


test('a browser challenge before activation leaves the verified production deployment untouched', async()=>{
  const prepared=await fixture().run({operation:'prepare'});const f=fixture();
  await assert.rejects(f.run({operation:'promote',candidate:prepared,releaseCheck:async()=>{
    const error=new Error('BROWSER_CHALLENGE_REJECTED');error.code=error.message;throw error;
  }}),/BROWSER_CHALLENGE_REJECTED/);
  assert.equal(f.state.deploymentPosts.length,0);assert.equal(f.state.active.id,ids.before);
});
test('native restoration and failed browser recheck are reported separately', async()=>{
  const f=fixture({failNewHealth:true,failOldHealth:true});
  await assert.rejects(f.run(),error=>{
    assert.equal(error.report.rollback.status,'failed');assert.equal(error.report.rollback.native_restored,true);
    assert.equal(error.report.rollback.restored_native.deployment_id,ids.restored);return true;
  });
});


test('expected release marker activation is not mistaken for unrelated settings drift', async()=>{
  const prepared=await fixture({settingsFollowActive:true}).run({operation:'prepare'});
  const f=fixture({settingsFollowActive:true});const report=await f.run({operation:'promote',candidate:prepared});
  assert.equal(report.status,'verified');assert.equal(f.state.active.id,ids.published);
});

async function controllerRun(f,{failAt,failHealth=false,failObserver=false,failFinalize=false}={}){
  const prepared=await fixture().run({operation:'prepare'}),records=[];
  const journal={receipt:'synthetic-private-receipt',snapshot:async value=>{
    if(value.phase===failAt)throw new Error('synthetic-secret-receipt');records.push(value);},
    observe:value=>{if(failObserver)throw new Error('synthetic-secret-observer');records.push(value);},
    finalize:async value=>{if(failFinalize)throw new Error('synthetic-secret-finalizer');return {complete:true,summary_persisted:true};}};
  const result=promoteLocal({env:{},input:{isTTY:true},output:{isTTY:true,write:()=>{}},
    journalFactory:async()=>journal,load:async()=>({candidate:prepared,provenance:{artifact_digest:'sha256:'+'0'.repeat(64)}}),
    checkCheckout:()=>{},loadChromium:async()=>({launch(){throw new Error('REAL_BROWSER_FORBIDDEN');}}),
    publisher:options=>f.run({...options,env:f.env,releaseCheck:async({sha:requested,purpose})=>{
      if(purpose==='promotion'&&failHealth){const error=new Error('synthetic-secret-browser');error.code='BROWSER_PAGE_SCRIPT_ERROR';
        error.browserDiagnostic={kind:'failure',stage:'dom-ready',code:error.code,operator_state:'not_reached',deadline_exhausted:false};throw error;}
      return {verified:true,release:requested,verification_method:'visible-edge-browser',operator_confirmed:purpose==='promotion'};}})});
  return {result:await result,records};
}

test('critical activation receipt failure has zero native deployment POSTs',async()=>{
  const f=fixture();await assert.rejects(controllerRun(f,{failAt:'activation-attempt'}),error=>{
    const report=promotionResultFor(error);assert.equal(report.publication_status,'not-attempted');
    assert.equal(report.result.rollback.status,'not-attempted');assert.equal(report.autoRetryAllowed,false);return true;});
  assert.deepEqual(f.state.deploymentPosts,[]);assert.equal(f.state.active.id,ids.before);
});

test('post-activation receipt failure plus verified publication never appends a rollback POST',async()=>{
  for(const options of [{failAt:'native-active'},{failFinalize:true}]){
    const f=fixture();await assert.rejects(controllerRun(f,options),error=>{
      assert.equal(error.code,'LOCAL_PUBLISHED_EVIDENCE_INCOMPLETE');assert.equal(error.report.outcome,'published-evidence-incomplete');
      assert.equal(error.report.result.deployment_id,ids.published);assert.equal(error.report.publication_status,'verified');
      assert.equal(error.report.autoRetryAllowed,false);return true;});
    assert.equal(f.state.deploymentPosts.length,1);assert.deepEqual(f.state.deploymentPosts.map(v=>v.versions),[[{version_id:ids.next,percentage:100}]]);
    assert.equal(f.state.active.id,ids.published);
  }
});

test('the same receipt failure with genuine browser failure preserves exactly activation then owned restore',async()=>{
  const f=fixture();await assert.rejects(controllerRun(f,{failAt:'native-active',failHealth:true,failObserver:true}),error=>{
    const value=promotionResultFor(error);assert.equal(value.primary.code,'PUBLISH_OR_VERIFICATION_FAILED');
    assert.equal(value.result.cause.code,'BROWSER_PAGE_SCRIPT_ERROR');assert.equal(value.result.cause.browser.stage,'dom-ready');
    assert.equal(value.result.rollback.status,'verified');assert.equal(value.result.rollback.native_status,'restored');
    assert.equal(value.result.rollback.browser_status,'verified');assert.equal(value.autoRetryAllowed,false);
    assert.doesNotMatch(JSON.stringify(value),/synthetic-secret/);return true;
  });
  assert.deepEqual(f.state.deploymentPosts.map(v=>v.versions),[[{version_id:ids.next,percentage:100}],f.before.versions]);
  assert.equal(f.state.active.id,ids.restored);
});

test('receipt failure cannot relax native ownership when another deployment has taken over',async()=>{
  const f=fixture({redeploySameVersionOnHealth:true});
  const prepared=await fixture().run({operation:'prepare'});
  await assert.rejects(f.run({operation:'promote',candidate:prepared,onSnapshot:async()=>{},
    onDiagnostic:()=>{throw new Error('synthetic-secret');},releaseCheck:async({sha:requested,purpose})=>{
      if(purpose==='promotion'){f.state.active={...f.state.active,id:ids.intervening};throw new Error('synthetic-secret');}
      return {verified:true,release:requested};}}),error=>{
    assert.equal(error.report.rollback.status,'skipped-not-owner');assert.equal(error.report.diagnostic_delivery_failed,true);return true;});
  assert.equal(f.state.deploymentPosts.length,1);assert.equal(f.state.active.id,ids.intervening);
});

test('multi-release recovery preserves each safe browser result separately from native restoration',async()=>{
  const f=fixture({split:true});const primary=new TypeError('primary-secret');primary.code='BROWSER_PAGE_SCRIPT_ERROR';
  await assert.rejects(f.run({releaseCheck:async({sha:requested})=>{
    if(requested===sha)throw primary;
    if(requested===oldSha2){const error=new Error('rollback-secret');error.code='BROWSER_CHALLENGE_REJECTED';throw error;}
    return {verified:true,release:requested};}}),error=>{
    const safe=safePublishReport(error.report);assert.equal(safe.cause.code,'BROWSER_PAGE_SCRIPT_ERROR');assert.equal(safe.cause.type,'TypeError');
    assert.equal(safe.rollback.native_status,'restored');assert.equal(safe.rollback.browser_status,'failed');
    assert.deepEqual(safe.rollback.browser_results,[{release:oldSha,status:'verified'},
      {release:oldSha2,status:'failed',cause:{code:'BROWSER_CHALLENGE_REJECTED',type:'Error'}}]);
    assert.doesNotMatch(JSON.stringify(safe),/primary-secret|rollback-secret/);return true;});
  assert.equal(f.state.deploymentPosts.length,2);
});

test('safe report and original cause formatters cannot serialize arbitrary error reports or fake codes',()=>{
  const error=new TypeError('query header body env synthetic-secret');error.code='synthetic-secret';
  error.apiDiagnostic={method:'GET',path:'/workers/scripts/class-vision-edge/settings?token=synthetic-secret',httpStatus:403};
  error.report={headers:'synthetic-secret'};
  const safe=safePublishReport({status:'failed',release:sha,cause:error,headers:'synthetic-secret',body:'synthetic-secret',
    rollback:{status:'failed',cause:error,report:error.report},get public_health(){throw new Error('getter');}});
  assert.equal(safeCause(error).code,'UNCLASSIFIED');assert.equal(safe.cause.type,'TypeError');
  assert.doesNotMatch(JSON.stringify(safe),/synthetic-secret|\?token|headers|body|env/);
});

test('P2-2 allowed-looking report fields cannot retain boxed values or invoke conversion/serialization hooks',()=>{
  let hooks=0;const boxed=value=>{const object=new String(value);object.toJSON=()=>{hooks++;return {token:'synthetic-report-secret'};};return object;};
  const hostile={get [Symbol.toPrimitive](){hooks++;throw new Error('synthetic-coercion-secret');}};
  for(const make of [boxed,()=>hostile,()=>Symbol('synthetic-symbol-secret')]){
    assert.doesNotThrow(()=>{
      const value=safePublishReport({release:make(sha),version_id:make(ids.next),deployment_id:make(ids.published),
        previous:{deployment_id:make(ids.before),versions:[{version_id:make(ids.old),percentage:100}],releases:[{version_id:make(ids.old),release:make(oldSha)}]},
        cause:{native:{expected_deployment_id:make(ids.before)},api:{method:'GET',path:make('/workers/scripts/class-vision-edge/settings')}},
        rollback:{deployment_id:make(ids.restored),browser_results:[{release:make(oldSha),status:'verified'}]},public_health:{release:make(sha)}});
      assert.equal(value.release,undefined);assert.equal(value.version_id,undefined);assert.doesNotMatch(JSON.stringify(value),/synthetic-/);
    });
  }assert.equal(hooks,0);
});

test('P2-3 all restored browsers remain verified when the final native ownership check detects takeover',async()=>{
  const f=fixture({split:true,failNewHealth:true,interveneDuringRecovery:true});
  await assert.rejects(f.run(),error=>{
    assert.equal(error.report.rollback.status,'failed');assert.equal(error.report.rollback.stage,'recheck-native');
    assert.equal(error.report.rollback.cause.code,'RESTORE_SUPERSEDED');assert.equal(error.report.rollback.browser_status,'verified');
    assert.equal(error.report.rollback.native_recheck_status,'failed');assert.equal(error.report.rollback.native_status,'restored');
    assert.ok(error.report.rollback.browser_results.every(v=>v.status==='verified'));return true;});
  assert.equal(f.state.deploymentPosts.length,2);assert.equal(f.state.active.id,ids.intervening);
  assert.deepEqual(f.state.deploymentPosts.map(v=>v.versions),[[{version_id:ids.next,percentage:100}],f.before.versions]);
});

test('P2-3 all restored browsers remain verified when the last native GET fails',async()=>{
  const f=fixture({split:true,failNewHealth:true,failFinalRestoreRead:true});
  await assert.rejects(f.run(),error=>{
    assert.equal(error.report.rollback.status,'failed');assert.equal(error.report.rollback.stage,'recheck-native');
    assert.equal(error.report.rollback.cause.code,'CLOUDFLARE_REQUEST_FAILED');assert.equal(error.report.rollback.browser_status,'verified');
    assert.equal(error.report.rollback.native_recheck_status,'failed');assert.equal(error.report.rollback.native_status,'restored');
    assert.ok(error.report.rollback.browser_results.every(v=>v.status==='verified'));return true;});
  assert.equal(f.state.deploymentPosts.length,2);
  assert.deepEqual(f.state.deploymentPosts.map(v=>v.versions),[[{version_id:ids.next,percentage:100}],f.before.versions]);
});

test('P2-2 report array overrides, accessors and nested toJSON hooks remain unused',()=>{
  let hooks=0;const versions=[{version_id:ids.old,percentage:100}],codes=[10000];
  for(const input of [versions,codes]){
    Object.defineProperty(input,Symbol.iterator,{get(){hooks++;throw new Error('synthetic-iterator-secret');}});
    input.slice=()=>{hooks++;throw new Error('synthetic-slice-secret');};input.toJSON=()=>{hooks++;return 'synthetic-json-secret';};
  }
  const safe=safePublishReport({previous:{versions},cause:{api:{method:'GET',path:'/workers/scripts/class-vision-edge/settings',error_codes:codes}}});
  assert.equal(hooks,0);assert.deepEqual(safe.previous.versions,[{version_id:ids.old,percentage:100}]);
  assert.deepEqual(safe.cause.api.error_codes,[10000]);assert.doesNotMatch(JSON.stringify(safe),/synthetic-/);
});

test('P2-2 malformed configuration primitives are rejected before conversion hooks or native reads',async()=>{
  let hooks=0;const hostile={get [Symbol.toPrimitive](){hooks++;throw new Error('synthetic-configuration-secret');},
    get trim(){hooks++;throw new Error('synthetic-trim-secret');}};
  for(const key of ['CLOUDFLARE_API_TOKEN','GH_TOKEN','CLOUDFLARE_ACCOUNT_ID','RELEASE_SHA',
    'SOURCE_DIST_ARTIFACT_ID','GITHUB_RUN_ATTEMPT','SOURCE_DIST_ARTIFACT_DIGEST']){
    const f=fixture({env:{[key]:hostile}});await assert.rejects(f.run({operation:'prepare'}));
    assert.equal(f.state.cfCalls,0);assert.equal(f.state.mainChecks,0);
  }assert.equal(hooks,0);
});
