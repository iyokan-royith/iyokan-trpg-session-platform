import { RoomStateSchema } from '../../../src/protocol/index.ts';
import type { RoomState } from '../../../src/protocol/index.ts';
export const BACKUP_VERSION=1;
export interface Backup { version:1; state:RoomState; images:Record<string,{mime:string;data:string}>; }
export function encodeBase64(bytes:Uint8Array):string { let s=''; for(const b of bytes)s+=String.fromCharCode(b); return btoa(s); }
export function decodeBase64(text:string):Uint8Array { const s=atob(text); return Uint8Array.from(s,c=>c.charCodeAt(0)); }
export function validateBackup(value:unknown):Backup {
  if(!value||typeof value!=='object'||(value as {version?:unknown}).version!==BACKUP_VERSION)throw new Error('バックアップ version が不正です');
  const b=value as Partial<Backup>;const parsed=RoomStateSchema.safeParse(b.state);if(!parsed.success)throw new Error(`部屋データが不正です: ${parsed.error.message}`);
  if(!b.images||typeof b.images!=='object'||Array.isArray(b.images))throw new Error('画像データがありません');
  for(const meta of parsed.data.images){const image=b.images[meta.hash];if(!image||typeof image.mime!=='string'||typeof image.data!=='string')throw new Error(`画像 ${meta.hash} の実体がありません`);const bytes=decodeBase64(image.data);if(bytes.byteLength!==meta.size)throw new Error(`画像 ${meta.hash} のサイズが一致しません`);}
  for(const hash of Object.keys(b.images))if(!/^[0-9a-f]{64}$/.test(hash))throw new Error('画像ハッシュが不正です');
  return {version:1,state:parsed.data,images:b.images as Backup['images']};
}
const DB='trpg-session-backups', STORE='rooms';
function openDb():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE,{keyPath:'roomId'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error??new Error('IndexedDB を開けません'));});}
export async function saveBackup(roomId:string,backup:Backup):Promise<void>{const db=await openDb();await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put({roomId,backup,savedAt:Date.now()});tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error??new Error('IndexedDB 保存失敗'));tx.onabort=()=>reject(tx.error??new Error('IndexedDB 保存中断'));});db.close();}
export async function loadBackup(roomId:string):Promise<Backup|undefined>{const db=await openDb();const row=await new Promise<{backup:unknown}|undefined>((resolve,reject)=>{const r=db.transaction(STORE).objectStore(STORE).get(roomId);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});db.close();return row?validateBackup(row.backup):undefined;}
export async function collectBackup(state:RoomState, imageBytes:Map<string,{mime:string;bytes:Uint8Array}>):Promise<Backup>{const images:Backup['images']={};for(const meta of state.images){const item=imageBytes.get(meta.hash);if(!item)throw new Error(`画像 ${meta.hash} は未取得です`);images[meta.hash]={mime:item.mime,data:encodeBase64(item.bytes)};}return {version:1,state,images};}
