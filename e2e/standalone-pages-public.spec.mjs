import { test, expect } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';

const root = process.cwd();
test.beforeAll(() => {
 const build = spawnSync(process.execPath, ['scripts/build-pages.mjs'], { cwd: root, encoding: 'utf8', env: { ...process.env, PAGES_API_URL: '' } });
 if (build.status !== 0) throw new Error(`Pages build failed: ${build.stderr}`);
});
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
async function freePort() { const s=net.createServer(); await new Promise((r,j)=>s.listen(0,'127.0.0.1',r).once('error',j)); const p=s.address().port; await new Promise((r,j)=>s.close(e=>e?j(e):r())); return p; }
async function startApi() { const port=await freePort(); const child=spawn(process.execPath,[join(root,'node_modules/tsx/dist/cli.mjs'),'src/server/main.ts'],{cwd:root,env:{...process.env,SERVER_PROFILE:'public',HOST:'127.0.0.1',PORT:String(port),SERVE_CLIENT:'false'},stdio:'ignore'}); const url=`http://127.0.0.1:${port}`; for(let i=0;i<200;i++){if(child.exitCode!==null) throw new Error('public API exited before startup'); try { if((await fetch(url)).status<500) return {child,url}; } catch {} await new Promise(r=>setTimeout(r,100)); } child.kill(); throw new Error('API startup timeout'); }
async function startPages() { const port=await freePort(), dir=join(root,'dist/pages'); const server=http.createServer(async(req,res)=>{const file=join(dir,decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/^\/+/, '')||'index.html'); try { const body=await readFile(file); res.writeHead(200,{'content-type':extname(file)==='.html'?'text/html; charset=utf-8':'application/octet-stream'}); res.end(body); } catch { res.writeHead(404); res.end('not found'); }}); await new Promise((r,j)=>server.listen(port,'127.0.0.1',r).once('error',j)); return {server,url:`http://127.0.0.1:${port}`}; }

test('Pages静的配布物から public APIへ接続し部屋・chat・WebP upload', async ({ browser }) => {
 const api=await startApi(), pages=await startPages(); const context=await browser.newContext(); let roomId;
 try {
  expect((await fetch(api.url)).status).toBe(404);
  const home=await context.newPage(); const diagnostics={console:[],pageerror:[],requests:[],responses:[],ws:[]};
  const cdp=await context.newCDPSession(home); await cdp.send('Network.enable');
  const wsUrls=new Map();
  cdp.on('Network.webSocketCreated',e=>wsUrls.set(e.requestId,e.url.replace(/([?&]token=)[^&]*/g,'$1[REDACTED]')));
  cdp.on('Network.webSocketHandshakeResponseReceived',e=>diagnostics.ws.push({handshakeStatus:e.response.status,url:wsUrls.get(e.requestId)}));
  cdp.on('Network.webSocketFrameReceived',e=>{if(e.response.opcode===8) diagnostics.ws.push({closeFrame:e.response.payloadData});});
  home.on('console',m=>diagnostics.console.push({type:m.type(),text:m.text()})); home.on('pageerror',e=>diagnostics.pageerror.push(String(e)));
  home.on('request',r=>{if(/api|ws/i.test(r.url())) diagnostics.requests.push({url:r.url().replace(/([?&]token=)[^&]*/g,'$1[REDACTED]'),method:r.method()});});
  home.on('response',r=>{if(/api|ws/i.test(r.url())) diagnostics.responses.push({url:r.url().replace(/([?&]token=)[^&]*/g,'$1[REDACTED]'),status:r.status()});});
  home.on('websocket',ws=>{const url=ws.url().replace(/([?&]token=)[^&]*/g,'$1[REDACTED]'); const item={url,closed:null}; diagnostics.ws.push(item); ws.on('close',e=>item.closed=e); ws.on('framereceived',()=>{});});
  await home.goto(pages.url);
  const legalLinks = home.getByRole('navigation', { name: 'サービス情報' }).getByRole('link');
  await expect(legalLinks).toHaveCount(3);
  for (const [index, file] of ['terms.html', 'privacy.html', 'contact.html'].entries()) {
    const link = legalLinks.nth(index);
    const href = await link.getAttribute('href');
    expect(href).toBe(file);
    const response = await home.request.get(new URL(href, pages.url).toString());
    expect(response.status()).toBe(200);
    const linkedDocument = await response.text();
    expect(linkedDocument).toContain(file === 'terms.html' ? '利用規約' : file === 'privacy.html' ? 'サーバに何が残るか' : '連絡先');
  }
  const pageServer=await home.locator('#server-input').inputValue().catch(()=>null);
  console.log(JSON.stringify({phase:'initial-page',location:home.url(),serverInput:pageServer,storedValue:await home.evaluate(()=>localStorage.getItem('standalone.server'))}));
  const html=await readFile(join(root,'dist/pages/index.html'),'utf8');
  expect(html).toContain('https://REPLACE-WITH-PUBLIC-API.example.invalid');
  expect(pageServer).not.toBe(pages.url);
  for(const f of ['terms.html','privacy.html','contact.html']) expect((await fetch(`${pages.url}/${f}`)).status).toBe(200);
  const contact=await (await fetch(`${pages.url}/contact.html`)).text(); expect(contact).toMatch(/id="contact-email"><a href="mailto:[^"@\s]+@[^"\s]+">[^<]+<\/a><\/span>/); expect(contact).toContain('CONTACT_EMAIL');
  await home.locator('#server-input').fill(api.url);
  await home.locator('#room-name').fill('Pages統合QA');
  await home.locator('#create-btn').click();
  await expect(home.locator('#result')).toBeVisible({timeout:15000});
  const gmInvite=home.locator('#invites a[data-open="gm"]');
  const gmUrl=await gmInvite.getAttribute('href');
  expect(new URL(gmUrl).searchParams.get('server')).toBe(api.url);
  await gmInvite.click();
  await expect(home.locator('#join')).toBeVisible({timeout:5000});
  await home.locator('#join-name').fill('Pages QA GM');
  await home.locator('#join-form button[type="submit"]').click();
  try { await expect(home.locator('#conn-status')).toHaveText('接続済み',{timeout:12000}); } catch (e) { console.log(JSON.stringify({phase:'connection-failed',location:home.url().replace(/([?&]token=)[^&]*/g,'$1[REDACTED]'),joinName:await home.locator('#join-name').inputValue().catch(()=>null),status:await home.locator('#conn-status').textContent().catch(()=>null),joinError:await home.locator('#join-error').textContent().catch(()=>null),diagnostics})); throw e; }
  roomId=new URL(home.url()).searchParams.get('room');
  console.log(JSON.stringify({phase:'connected',url:home.url().replace(/([?&]token=)[^&]*/g,'$1[REDACTED]'),serverInput:await home.locator('#server-input').inputValue().catch(()=>null),diagnostics}));
  const imgReq=home.waitForRequest(r=>r.url().includes('/images')&&r.method()==='POST');
  await home.locator('#chat-input').fill('Pagesからのチャット確認'); await home.locator('#chat-send').click();
  await expect(home.getByText('Pagesからのチャット確認')).toBeVisible({timeout:10000});
  await home.locator('#btn-char-add').click(); await home.locator('#char-name').fill('WebP検証');
  await home.locator('#char-image-file').setInputFiles({name:'tiny.png',mimeType:'image/png',buffer:png});
  const req=await imgReq; expect(req.headers()['content-type']).toContain('image/webp');
  const saved=await req.response(); expect(saved.ok()).toBeTruthy(); const result=await saved.json();
  expect(result.mimeType||result.mime||result.contentType).toBe('image/webp');
  expect(result.hash).toMatch(/^[a-f0-9]{64}$/i);
  await home.locator('#char-save').click(); await expect(home.locator('dialog[open]')).toBeHidden();
  await home.screenshot({path:join(root,'artifacts/pages-public-flow.png'),fullPage:false});
  await home.close();
  const query=await context.newPage(); await query.addInitScript(()=>localStorage.setItem('standalone.server','http://stored-value.invalid')); await query.goto(`${pages.url}/?server=${encodeURIComponent(api.url)}`); expect(await query.locator('#server-input').inputValue()).toBe(api.url);
  console.log(JSON.stringify({pages:pages.url,api:api.url,roomId,uploadMime:result.mimeType||result.mime||result.contentType,hash:result.hash,screenshot:'artifacts/pages-public-flow.png'}));
 } finally { await context.close(); pages.server.close(); if(api.child.exitCode===null) api.child.kill(); }
});
