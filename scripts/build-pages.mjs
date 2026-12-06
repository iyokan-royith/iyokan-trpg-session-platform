import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const src=resolve(root,'clients/standalone/index.html');
const siteDir=resolve(root,'site');
const dist=resolve(root,'dist/pages');
const html=await readFile(src,'utf8');
// The public API URL comes from PAGES_API_URL (an https origin). Without it the
// copy points at a placeholder that never connects.
const placeholder='https://REPLACE-WITH-PUBLIC-API.example.invalid';
function apiOrigin(raw) {
  if (raw === undefined || raw === '') return placeholder;
  let url;
  try { url = new URL(raw); } catch { throw new Error(`PAGES_API_URL is not a URL: ${raw}`); }
  if (url.protocol !== 'https:') throw new Error('PAGES_API_URL must use https://');
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PAGES_API_URL must be an origin only, such as https://api.example.com');
  }
  return url.origin;
}
// The public URL of the Pages site (PAGES_URL, e.g. the base_url output of
// actions/configure-pages) makes the landing page's OGP URLs absolute. It is
// returned with a trailing slash, or null when unset.
function pagesBase(raw) {
  if (raw === undefined || raw === '') return null;
  let url;
  try { url = new URL(raw); } catch { throw new Error(`PAGES_URL is not a URL: ${raw}`); }
  if (url.protocol !== 'https:') throw new Error('PAGES_URL must use https://');
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('PAGES_URL must be an https URL without credentials, query or hash');
  }
  return url.origin + url.pathname.replace(/\/*$/, '/');
}
const endpoint=apiOrigin(process.env.PAGES_API_URL);
const base=pagesBase(process.env.PAGES_URL);
const defaultPattern = /^const DEFAULT_SERVER = [^\r\n]+;$/gm;
if ([...html.matchAll(defaultPattern)].length !== 1) {
  throw new Error('Expected exactly one DEFAULT_SERVER declaration; review Pages integration');
}
// Pages serves only the client: its origin is never the API default.
const bundled = html.replace(defaultPattern, () => `const DEFAULT_SERVER = ${JSON.stringify(endpoint)};`);
// The client lives in app/ and the documents beside the landing page, so the
// generated links reach them as ../. The source keeps repository URLs for HTTP and file:// use.
const docsPrefix='https://github.com/iyokan-royith/iyokan-trpg-session-platform/blob/main/docs/';
const pageLinks = bundled.replaceAll(docsPrefix, '../');
// 配信画面の見本も同じサイト（/examples/）にあるので、生成物では相対 URL にする。ソースは公開ページの絶対 URL のまま。
const overlayPattern = /^const OVERLAY_BASE = [^\r\n]+;$/gm;
if ([...pageLinks.matchAll(overlayPattern)].length !== 1) throw new Error('Expected exactly one OVERLAY_BASE declaration; review Pages integration');
const pageLinksWithOverlay = pageLinks.replace(overlayPattern, () => `const OVERLAY_BASE = '../examples/';`);
if (pageLinks.includes(docsPrefix)) throw new Error('Unreplaced documentation URL in the client copy');
// The client URL carries invitation tokens, so it gets a description but no
// social card, and is kept out of search indexes.
const appDescription='<meta name="description" content="TRPG セッション基盤の画面。部屋を作る、または招待リンクで入室します。">\n<meta name="robots" content="noindex">\n';
const appHtml = pageLinksWithOverlay.replace(/(<title>[^<]*<\/title>\r?\n)/, (m) => m + appDescription);
if (appHtml === pageLinksWithOverlay) throw new Error('Could not add the description to the client copy');
// Landing page: absolute OGP URLs when PAGES_URL is known. Without it og:url is
// dropped and the image URLs stay relative (social cards need absolute URLs).
let landing = await readFile(resolve(siteDir,'index.html'),'utf8');
if (base) {
  landing = landing.replaceAll('__PAGES_URL__', base);
} else {
  landing = landing.replace(/<meta property="og:url" content="__PAGES_URL__">\r?\n?/m, '').replaceAll('__PAGES_URL__', '');
}
if (landing.includes('__PAGES_URL__')) throw new Error('Unreplaced __PAGES_URL__ in the landing page');
await rm(dist,{recursive:true,force:true}); await mkdir(resolve(dist,'app'),{recursive:true});
await writeFile(resolve(dist,'index.html'),landing);
await writeFile(resolve(dist,'app/index.html'),appHtml);
await cp(resolve(siteDir,'assets'),resolve(dist,'assets'),{recursive:true});
// 見本画像は clients/examples/images を唯一の原本として Pages に含める。
await mkdir(resolve(dist,'assets'),{recursive:true});
for(const name of ['overlay-subtitle.jpg','overlay-status.jpg','overlay-novel.jpg']) {
  await cp(resolve(root,'clients/examples/images',name),resolve(dist,'assets',name));
}
// 配信オーバーレイの見本: 接続先は URL の query (server / room / token) で受け取る。
const examplesDir=resolve(root,'clients/examples');
const examples=(await readdir(examplesDir)).filter((f)=>/^overlay-[a-z]+\.html$/.test(f));
if (examples.length === 0) throw new Error('No overlay examples found in clients/examples');
await mkdir(resolve(dist,'examples'),{recursive:true});
for(const name of examples) await cp(resolve(examplesDir,name),resolve(dist,'examples',name));
for(const name of ['terms.html','privacy.html','contact.html']) await cp(resolve(root,'docs',name),resolve(dist,name));
if (endpoint === placeholder) console.warn('PAGES_API_URL is not set; the Pages copy uses a placeholder API URL.');
if (!base) console.warn('PAGES_URL is not set; the landing page has no og:url and its social card image URLs are relative.');
console.log(`Built ${dist} (API: ${endpoint}, site: ${base ?? 'unset'})`);
