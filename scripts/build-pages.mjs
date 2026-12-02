import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const src=resolve(root,'clients/standalone/index.html');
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
const endpoint=apiOrigin(process.env.PAGES_API_URL);
const defaultPattern = /^const DEFAULT_SERVER = [^\r\n]+;$/gm;
if ([...html.matchAll(defaultPattern)].length !== 1) {
  throw new Error('Expected exactly one DEFAULT_SERVER declaration; review Pages integration');
}
// Pages serves only the client: its origin is never the API default.
const bundled = html.replace(defaultPattern, () => `const DEFAULT_SERVER = ${JSON.stringify(endpoint)};`);
// Pages includes these documents beside index.html, so generated links can be
// relative there. The source keeps repository URLs for HTTP and file:// use.
const pageLinks = bundled.replaceAll('https://github.com/iyokan-royith/iyokan-trpg-session-platform/blob/main/docs/', '');
await rm(dist,{recursive:true,force:true}); await mkdir(dist,{recursive:true});
await writeFile(resolve(dist,'index.html'),pageLinks);
for(const name of ['terms.html','privacy.html','contact.html']) await cp(resolve(root,'docs',name),resolve(dist,name));
if (endpoint === placeholder) console.warn('PAGES_API_URL is not set; the Pages copy uses a placeholder API URL.');
console.log(`Built ${dist} (API: ${endpoint})`);
