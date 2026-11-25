import { RoomStateSchema } from '../../../src/protocol/index.ts';
import type { RoomState } from '../../../src/protocol/index.ts';
export const BACKUP_VERSION=1;
export const MAX_IMAGE_BYTES=20*1024*1024;
export const MAX_TOTAL_IMAGE_BYTES=200*1024*1024;
export interface Backup { version:1; state:RoomState; images:Record<string,{mime:string;data:string}>; }
export function encodeBase64(bytes:Uint8Array):string { let s=''; for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000)); return btoa(s); }
export function decodeBase64(text:string):Uint8Array { if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) throw new Error('画像 base64 が不正です'); const s=atob(text); return Uint8Array.from(s,c=>c.charCodeAt(0)); }
export async function validateBackup(value:unknown):Promise<Backup> {
  if(!value||typeof value!=='object'||Array.isArray(value)||(value as {version?:unknown}).version!==BACKUP_VERSION)throw new Error('バックアップ version が不正です');
  const b=value as Partial<Backup>;const parsed=RoomStateSchema.safeParse(b.state);if(!parsed.success)throw new Error(`部屋データが不正です: ${parsed.error.message}`);
  if(!b.images||typeof b.images!=='object'||Array.isArray(b.images))throw new Error('画像データがありません');
  const required=new Set(parsed.data.images.map(i=>i.hash)); let total=0;
  for(const meta of parsed.data.images){const image=b.images[meta.hash];if(!image||typeof image.mime!=='string'||typeof image.data!=='string')throw new Error(`画像 ${meta.hash} の実体がありません`);if(image.mime!==meta.mime)throw new Error(`画像 ${meta.hash} の MIME が一致しません`);const bytes=decodeBase64(image.data);if(bytes.byteLength!==meta.size)throw new Error(`画像 ${meta.hash} のサイズが一致しません`);if(bytes.byteLength>MAX_IMAGE_BYTES)throw new Error(`画像 ${meta.hash} が上限を超えています`);total+=bytes.byteLength;const data=bytes.slice().buffer; const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('');if(digest!==meta.hash)throw new Error(`画像 ${meta.hash} のハッシュが一致しません`);}
  for(const hash of Object.keys(b.images)){if(!/^[0-9a-f]{64}$/.test(hash))throw new Error('画像ハッシュが不正です');if(!required.has(hash))throw new Error(`未参照画像 ${hash} が含まれています`);}
  if(total>MAX_TOTAL_IMAGE_BYTES)throw new Error('画像合計が上限を超えています');
  return {version:1,state:parsed.data,images:b.images as Backup['images']};
}
const DB='trpg-session-backups', STORE='rooms';
function openDb():Promise<any>{return new Promise((resolve,reject)=>{const r=(globalThis as any).indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE,{keyPath:'roomId'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error??new Error('IndexedDB を開けません'));r.onblocked=()=>reject(new Error('IndexedDB がブロックされています'));});}
export async function saveBackup(roomId:string,backup:Backup):Promise<void>{const db=await openDb();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put({roomId,backup,savedAt:Date.now()});tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error??new Error('IndexedDB 保存失敗'));tx.onabort=()=>reject(tx.error??new Error('IndexedDB 保存中断'));});}finally{db.close();}}
export async function loadBackup(roomId:string):Promise<Backup|undefined>{const db=await openDb();try{return await new Promise<Backup|undefined>((resolve,reject)=>{const r=db.transaction(STORE).objectStore(STORE).get(roomId);r.onsuccess=async()=>{try{resolve(r.result?await validateBackup(r.result.backup):undefined);}catch(e){reject(e);}};r.onerror=()=>reject(r.error??new Error('IndexedDB 読み込み失敗'));});}finally{db.close();}}
export async function listBackups():Promise<Array<{roomId:string;savedAt:number}>>{const db=await openDb();try{return await new Promise((resolve,reject)=>{const r=db.transaction(STORE).objectStore(STORE).getAll();r.onsuccess=()=>resolve((r.result as Array<{roomId:string;savedAt:number}>).map(({roomId,savedAt})=>({roomId,savedAt})).sort((a,b)=>b.savedAt-a.savedAt));r.onerror=()=>reject(r.error??new Error('IndexedDB 一覧失敗'));});}finally{db.close();}}
export async function collectBackup(state:RoomState,imageBytes:Map<string,{mime:string;bytes:Uint8Array}>):Promise<Backup>{const images:Backup['images']={};for(const meta of state.images){const item=imageBytes.get(meta.hash);if(!item)throw new Error(`画像 ${meta.hash} は未取得です`);images[meta.hash]={mime:item.mime,data:encodeBase64(item.bytes)};}return validateBackup({version:1,state,images});}
