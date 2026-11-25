import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { collectBackup, decodeBase64, encodeBase64, validateBackup } from '../web/src/lib/backup.ts';
import { setup } from './helpers.ts';

const bytes = new TextEncoder().encode('restorable image bytes');
const hash = createHash('sha256').update(bytes).digest('hex');
function stateWithImage() { const state=setup().room.exportState(); state.images=[{hash,mime:'image/png',size:bytes.length}]; return state; }

test('backup JSON contains image bytes and validates a full round trip', async()=>{
  const state=stateWithImage(); const backup=await collectBackup(state,new Map([[hash,{mime:'image/png',bytes}]]));
  const parsed=await validateBackup(JSON.parse(JSON.stringify(backup)));
  assert.deepEqual(decodeBase64(parsed.images[hash]!.data),bytes); assert.deepEqual(parsed.state,state); assert.equal(encodeBase64(bytes),parsed.images[hash]!.data);
});
test('backup rejects malformed version, schema, missing image, size, MIME, hash and base64',async()=>{
  const state=stateWithImage(), backup=await collectBackup(state,new Map([[hash,{mime:'image/png',bytes}]]));
  await assert.rejects(validateBackup({...backup,version:2}),/version/);
  await assert.rejects(validateBackup({...backup,state:{...state,version:99}}),/部屋データ/);
  const { [hash]: _missing, ...none }=backup.images;
  await assert.rejects(validateBackup({...backup,images:none}),/実体/);
  await assert.rejects(validateBackup({...backup,images:{[hash]:{...backup.images[hash]!,data:encodeBase64(new Uint8Array([1]))}}}),/サイズ/);
  await assert.rejects(validateBackup({...backup,images:{[hash]:{...backup.images[hash]!,mime:'image/jpeg'}}}),/MIME/);
  await assert.rejects(validateBackup({...backup,images:{[hash]:{...backup.images[hash]!,data:encodeBase64(new TextEncoder().encode('tampered'))}}}),/サイズ|ハッシュ/);
  await assert.rejects(validateBackup({...backup,images:{[hash]:{...backup.images[hash]!,data:'%%%'}}}),/base64/);
});
test('backup collection fails visibly when image bytes are absent',async()=>{
  await assert.rejects(collectBackup(stateWithImage(),new Map()),/未取得/);
});
test('spectator is rejected by real room state replacement; GM restore is accepted',()=>{
  const {room,gm,sp}=setup(); const state=room.exportState();
  assert.equal(room.replaceState(sp.id,state).reply.ok,false);
  assert.equal(room.replaceState(gm.id,state).reply.ok,true);
});
