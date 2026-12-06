// Isolated offline browser QA against a local artifact or QA_URL static site.
// QA_SCENARIO=login runs only the new fictional-login case; shell/all retain
// the existing first-visit checks. No package or shared project is modified.
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const {chromium} = require(process.env.QA_PLAYWRIGHT_MODULE || '@playwright/test');

const unavailable = () => ({site:'online',home:'unreachable',api:'unavailable',models:{face:'unknown',object:'unknown'},camera:'unknown',checked_at:Date.now()/1000,age_ms:0,stale:false});
const isBusiness = pathname => pathname === '/api' || pathname.startsWith('/api/');
const isWrite = method => !['GET','HEAD','OPTIONS'].includes(method);

async function main() {
  const scenario = process.env.QA_SCENARIO || 'all';
  assert.ok(['shell','login','all'].includes(scenario),'QA_SCENARIO must be shell, login or all');
  const target = process.env.QA_URL ? new URL(process.env.QA_URL) : null;
  if (target) assert.ok(['http:','https:'].includes(target.protocol) && !target.username && !target.password && target.pathname === '/' && !target.search && !target.hash,'QA_URL must be an HTTP(S) origin without credentials, path, query or hash');
  const dist = path.resolve(process.env.QA_DIST || 'dist');
  const output = path.resolve(process.env.QA_OUTPUT || '.qa');
  if (!target) await fs.access(path.join(dist,'index.html'));
  await fs.mkdir(output, {recursive:true});
  const profile = await fs.mkdtemp(path.join(output,'browser-profile-'));
  const counts={statusMocks:0,businessRequests:0,businessWrites:0,originBusinessRequests:0,websocketAttempts:0,cameraAttempts:0,blockedExternalRequests:0,blockedOtherWrites:0};
  let server, browser, page;
  try {
    if (!target) {
      server=http.createServer(async (request,response) => {
        try {
          const pathname=new URL(request.url,'http://localhost').pathname;
          // Fail closed if a browser route is ever missed; no business service
          // is mounted on this artifact-only fixture.
          if (pathname === '/_service/status' || isBusiness(pathname)) {
            if (isBusiness(pathname)) counts.originBusinessRequests++;
            response.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});
            response.end(JSON.stringify({code:'HOME_UNAVAILABLE',detail:'Artifact fixture has no backend'}));return;
          }
          const file=path.resolve(dist,`.${pathname === '/' ? '/index.html' : decodeURIComponent(pathname)}`);
          if (!file.startsWith(dist+path.sep)) {response.writeHead(404).end();return;}
          const bytes=await fs.readFile(file);
          const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml'};
          response.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});response.end(bytes);
        } catch {response.writeHead(404).end();}
      });
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
    }
    const base=target ? target.origin : `http://127.0.0.1:${server.address().port}`;
    const mode=target ? 'url' : 'local';
    browser=await chromium.launchPersistentContext(profile,{channel:'msedge',headless:true,viewport:{width:1365,height:900},serviceWorkers:'block'});
    // Install interception before creating/navigating the test page. This is
    // scoped to this new profile, never the user's live browser or HOME.
    await browser.route('**/*',async route=>{
      const request=route.request(), url=new URL(request.url());
      if (url.pathname === '/_service/status') {
        counts.statusMocks++;
        await route.fulfill({status:200,contentType:'application/json',headers:{'Cache-Control':'no-store'},body:JSON.stringify(unavailable())});return;
      }
      if (isBusiness(url.pathname)) {
        counts.businessRequests++;
        if (isWrite(request.method())) counts.businessWrites++;
        await route.fulfill({status:503,contentType:'application/json',headers:{'Cache-Control':'no-store'},body:JSON.stringify({code:'HOME_UNAVAILABLE',detail:'Simulated unavailable origin (isolated QA)'})});return;
      }
      if (url.pathname === '/ws' || url.pathname.startsWith('/ws/')) {
        counts.websocketAttempts++;await route.abort('blockedbyclient');return;
      }
      if (url.origin !== base) {counts.blockedExternalRequests++;await route.abort('blockedbyclient');return;}
      if (!['GET','HEAD'].includes(request.method())) {counts.blockedOtherWrites++;await route.abort('blockedbyclient');return;}
      await route.continue();
    });
    assert.equal(typeof browser.routeWebSocket,'function','This QA script requires Playwright WebSocket routing support');
    await browser.routeWebSocket(/.*/,async socket=>{
      counts.websocketAttempts++;
      // Do not call connectToServer: no real WS/ingest connection is made.
      await socket.close({code:1000,reason:'Disabled in isolated offline QA'});
    });
    await browser.exposeFunction('__classQaCameraAttempt',()=>{counts.cameraAttempts++});
    await browser.addInitScript(()=>{
      if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{
        await globalThis.__classQaCameraAttempt();
        throw new DOMException('Camera disabled in isolated offline QA','NotAllowedError');
      }});
    });
    page=browser.pages()[0] || await browser.newPage();
    const errors=[], screenshots=[];
    page.on('pageerror',error=>errors.push(error.message));
    const openOffline=async url=>{
      await page.goto(url,{waitUntil:'networkidle'});
      await page.getByText('HOME 服务暂不可达',{exact:false}).first().waitFor({timeout:15000});
      assert.match(await page.locator('body').innerText(),/临澜港/);
    };
    const screenshot=async filename=>{const file=path.join(output,filename);await page.screenshot({path:file,fullPage:true});screenshots.push(file)};
    if (scenario !== 'login') {
      await openOffline(base);
      await openOffline(`${base}/#records`);
      await screenshot(mode === 'local' ? 'offline-first-visit.png' : 'offline-first-visit-url.png');
    }
    let loginAlert=null;
    if (scenario !== 'shell') {
      if (scenario === 'login') await openOffline(`${base}/#records`);
      // Deliberately fictional values. API routes are intercepted even if a
      // regression causes a submit request, so no account is tested upstream.
      await page.getByLabel('用户名',{exact:true}).fill('qa_offline_fictional_account');
      await page.getByLabel('密码',{exact:true}).fill('QA-only-fictional-password-2026!');
      await page.getByRole('button',{name:'进入系统',exact:true}).click();
      const alert=page.getByRole('alert').filter({hasText:/不可达|暂不可用/}).first();
      await alert.waitFor({state:'visible',timeout:5000});
      loginAlert=await alert.innerText();
      assert.equal(await page.getByRole('heading',{name:'登录分析台',exact:true}).isVisible(),true,'Login shell must remain visible after an offline submit');
      assert.equal(await page.getByRole('button',{name:'进入系统',exact:true}).isVisible(),true,'Offline submit must settle back to an actionable form');
      await screenshot(`offline-login-${mode}.png`);
    }
    assert.ok(counts.statusMocks>0,'The independent status endpoint must be mocked in this browser context');
    assert.equal(counts.businessRequests,0,'Offline shell and fictional login must not initiate business requests');
    assert.equal(counts.businessWrites,0,'Offline login must not submit any business write');
    assert.equal(counts.originBusinessRequests,0,'No business request may reach the artifact fixture');
    assert.equal(counts.websocketAttempts,0,'Offline QA must not start real-time/ingest connections');
    assert.equal(counts.cameraAttempts,0,'Offline QA must not request a real camera');
    assert.deepEqual(errors,[],'The offline shell must not raise uncaught page errors');
    const report={mode,scenario,targetOrigin:base,freshProfile:true,baselineRechecked:scenario !== 'login',fictionalLoginChecked:scenario !== 'shell',loginAlert,...counts,uncaughtErrors:errors.length,screenshots,simulationOnly:true,realHomeShutdownTested:false};
    const reportFile=path.join(output,`offline-${mode}-${scenario}-report.json`);
    await fs.writeFile(reportFile,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({...report,reportFile}));
  } finally {
    if (browser) await browser.close();
    if (server) {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1});
