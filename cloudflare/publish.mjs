import {createHash} from 'node:crypto';
import {readFile, readdir, appendFile} from 'node:fs/promises';
import {dirname, join, extname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Native REST deployment: no CLI initialization, dependency changes, DNS writes,
// or runtime-origin credentials in GitHub. Existing secret_text bindings stay.
const here = dirname(fileURLToPath(import.meta.url));
const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const worker = process.env.CLOUDFLARE_WORKER_NAME || 'class-vision-edge';
const release = process.env.RELEASE_SHA || process.env.GITHUB_SHA;
if (!token || !/^[a-f0-9]{32}$/.test(account || '') || worker !== 'class-vision-edge') throw new Error('Missing or invalid scoped deployment configuration');
if (!/^[a-f0-9]{40}$/.test(release || '')) throw new Error('A full GitHub commit SHA is required');
if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_REPOSITORY !== 'lizhengyi3003/linlang-vision-frontend') throw new Error('Wrong deployment repository');

const apiRoot = `https://api.cloudflare.com/client/v4/accounts/${account}`;
async function api(path, {method = 'GET', body, uploadToken} = {}) {
  const headers = {Authorization: `Bearer ${uploadToken || token}`};
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'; body = JSON.stringify(body);
  }
  const response = await fetch(`${apiRoot}${path}`, {method, body, headers, redirect: 'error', signal: AbortSignal.timeout(120000)});
  const result = await response.json();
  if (!response.ok || result.success === false) throw new Error(`Cloudflare ${method} failed: HTTP ${response.status}; codes=${result.errors?.map(x => x.code).join(',') || 'unknown'}`);
  return result.result;
}

const assets = new Map(), manifest = {};
const dist = resolve(process.env.ASSETS_DIRECTORY || join(here, '..', 'dist'));
const mimeTypes = {'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg',
  '.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2',
  '.json':'application/json','.txt':'text/plain; charset=utf-8'};
async function scan(directory, prefix = '') {
  for (const entry of await readdir(directory, {withFileTypes:true})) {
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) throw new Error('Hidden files and symlinks must not enter static assets');
    if (['_headers','_redirects'].includes(entry.name)) continue;
    const relative = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {await scan(join(directory, entry.name), relative); continue;}
    const bytes = await readFile(join(directory, entry.name));
    if (bytes.length > 25 * 1024 * 1024) throw new Error('Asset exceeds the platform file budget');
    const extension = extname(entry.name);
    // Official Static Assets direct-upload hash, not the Vite filename hash.
    const base64 = bytes.toString('base64');
    const hash = createHash('sha256').update(base64 + extension.slice(1)).digest('hex').slice(0,32);
    manifest[relative] = {hash, size:bytes.length};
    assets.set(hash, {base64, mime:mimeTypes[extension] || 'application/octet-stream'});
  }
}
await scan(dist);
if (!manifest['/index.html'] || Object.keys(manifest).some(path => /^\/(api|ws|_service)(\/|$)/.test(path))) throw new Error('Invalid static namespace layout');
const session = await api(`/workers/scripts/${worker}/assets-upload-session`, {method:'POST',body:{manifest}});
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
const metadata = JSON.parse(await readFile(join(here, 'metadata.json'), 'utf8'));
metadata.keep_bindings = ['secret_text'];
metadata.assets.jwt = completion;
metadata.assets.config._headers = (await readFile(join(here, '_headers'),'utf8')) + `\n/*\n  X-Class-Release: ${release}\n`;
metadata.bindings.push({type:'plain_text',name:'FRONTEND_RELEASE',text:release});
const source = await readFile(join(here,'worker.mjs'),'utf8');
const form = new FormData();
form.append('metadata',new Blob([JSON.stringify(metadata)],{type:'application/json'}));
form.append('worker.mjs',new Blob([source],{type:'application/javascript+module'}),'worker.mjs');
const deployed = await api(`/workers/scripts/${worker}`,{method:'PUT',body:form});
const settings = await api(`/workers/scripts/${worker}/settings`);
for (const name of ['CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET']) {
  if (!settings.bindings.some(binding=>binding.name===name && binding.type==='secret_text')) throw new Error('Private origin credential binding was not preserved');
}
const report = {worker,release,assets:Object.keys(manifest).length,
  static_bytes:Object.values(manifest).reduce((sum,value)=>sum+value.size,0),deployment_id:deployed.deployment_id};
console.log(JSON.stringify(report));
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
  `Deployed **${worker}** from commit \`${release}\`.\n\nAssets: ${report.assets}; bytes: ${report.static_bytes}.\n`);
