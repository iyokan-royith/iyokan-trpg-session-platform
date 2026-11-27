import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { resolve } from 'node:path';
import WebSocket from 'ws';
import sharp from 'sharp';

const baseUrl = process.argv[2];
if (!baseUrl) throw new Error('usage: node scripts/load-public-two-round.mjs http://127.0.0.1:PORT');
const adminKey = process.env.ADMIN_KEY;
if (!adminKey || adminKey.length < 32) throw new Error('ADMIN_KEY is required from the dedicated launcher');
const out = resolve(process.env.LOAD_MEASURE_DIR ?? 'measurements');
mkdirSync(out, { recursive: true });
const logFile = resolve(out, 'client.jsonl');
const stageFile = resolve(out, 'load-stage.json');
const MiB = 1024 * 1024;
const roomsPerRound = Number(process.env.LOAD_ROOMS ?? 20);
const imageBytesOverride = process.env.LOAD_IMAGE_BYTES ? Number(process.env.LOAD_IMAGE_BYTES) : null;
const imagesPerRoomOverride = process.env.LOAD_IMAGES_PER_ROOM ? Number(process.env.LOAD_IMAGES_PER_ROOM) : null;
const maxTotalImageBytes = Number(process.env.LOAD_MAX_TOTAL_IMAGE_BYTES ?? 1024 ** 3);
if (!Number.isInteger(roomsPerRound) || roomsPerRound < 1 || roomsPerRound > 20) throw new Error('LOAD_ROOMS must be 1..20');
if (!Number.isSafeInteger(maxTotalImageBytes) || maxTotalImageBytes < 1) throw new Error('LOAD_MAX_TOTAL_IMAGE_BYTES must be a positive safe integer');
let sizes;
if (imageBytesOverride !== null || imagesPerRoomOverride !== null) {
  if (!Number.isInteger(imageBytesOverride) || imageBytesOverride < 1 || imageBytesOverride > 10 * MiB || !Number.isInteger(imagesPerRoomOverride) || imagesPerRoomOverride < 1) throw new Error('set valid LOAD_IMAGE_BYTES (1..10MiB) and LOAD_IMAGES_PER_ROOM');
  sizes = Array(roomsPerRound).fill(imageBytesOverride * imagesPerRoomOverride);
} else {
  if (roomsPerRound !== 20) throw new Error('LOAD_ROOMS override requires LOAD_IMAGE_BYTES and LOAD_IMAGES_PER_ROOM');
  const q = Math.floor(maxTotalImageBytes / roomsPerRound);
  const r = maxTotalImageBytes % roomsPerRound;
  sizes = Array.from({ length: roomsPerRound }, (_, i) => q + (i < r ? 1 : 0));
}
const totalBytesPerRound = sizes.reduce((a, b) => a + b, 0);
const expectedImagesPerRound = sizes.reduce((n, bytes) => n + Math.ceil(bytes / (imageBytesOverride ?? 10 * MiB)), 0);
if (sizes.length !== roomsPerRound || totalBytesPerRound > maxTotalImageBytes || sizes.some((n) => n <= 0 || n > 100 * MiB) || expectedImagesPerRound < 1 || sizes.some((n) => Math.ceil(n / (imageBytesOverride ?? 10 * MiB)) < 1)) throw new Error(`invalid per-room budget: planned=${totalBytesPerRound} cap=${maxTotalImageBytes}`);
const roundsToRun = Number(process.env.LOAD_ROUNDS ?? 2);
const postDestroyWaitMs = Number(process.env.LOAD_POST_DESTROY_WAIT_MS ?? 30000);
if (!Number.isInteger(roundsToRun) || roundsToRun < 1 || roundsToRun > 2 || !Number.isInteger(postDestroyWaitMs) || postDestroyWaitMs < 0) throw new Error('invalid LOAD_ROUNDS or LOAD_POST_DESTROY_WAIT_MS');
if (sizes.some((n) => n > 100 * MiB)) throw new Error('room allocation exceeds public per-room limit');
let maxRss = 0;
let currentRound = 0;
let stage = 'startup';
let uploadedBytes = 0;
let uploadedImages = 0;
let roundUploadedBytes = 0;
let roundUploadedImages = 0;
let wsErrors = 0;
const allHashes = new Set();
const activeSockets = new Set();
function setStage(round, next) {
  currentRound = round;
  stage = next;
  writeFileSync(stageFile, JSON.stringify({ ts: new Date().toISOString(), round, stage }));
  sample();
}
const sample = () => {
  const mem = process.memoryUsage();
  maxRss = Math.max(maxRss, mem.rss);
  appendFileSync(logFile, `${JSON.stringify({ ts: new Date().toISOString(), stage, round: currentRound, rssBytes: mem.rss, heapUsedBytes: mem.heapUsed, externalBytes: mem.external, arrayBuffersBytes: mem.arrayBuffers, uploadedBytes, uploadedImages, roundUploadedBytes, roundUploadedImages, maxRssBytes: maxRss, wsErrors })}\n`);
};
const timer = setInterval(sample, 500);
function idPayload(round, index) { return Buffer.from(`trpg-load-public-81d274e-r${round}-${index.toString().padStart(6, '0')}`); }
async function* jpegBody(size, round, index, base) {
  if (base.length < 4 || base[0] !== 0xff || base[1] !== 0xd8 || base.at(-2) !== 0xff || base.at(-1) !== 0xd9) throw new Error('base asset is not a JPEG');
  const prefix = base.subarray(0, base.length - 2);
  const remainTotal = size - prefix.length - 2;
  if (remainTotal < 4) throw new Error(`body too short for padded JPEG: ${size}`);
  yield prefix;
  let remaining = remainTotal;
  let segmentNo = 0;
  const id = idPayload(round, index);
  while (remaining > 0) {
    if (remaining < 4) throw new Error(`unrepresentable JPEG trailer size: ${remaining}`);
    let segmentBytes = Math.min(65537, remaining);
    if (remaining > 65537 && remaining - 65537 < 4) segmentBytes -= 4 - (remaining - 65537);
    const payloadBytes = segmentBytes - 4;
    const payload = Buffer.alloc(payloadBytes, (round * 37 + index + segmentNo * 17) % 251 + 1);
    id.copy(payload, 0, 0, Math.min(id.length, payload.length));
    const header = Buffer.from([0xff, 0xfe, ((payloadBytes + 2) >>> 8) & 0xff, (payloadBytes + 2) & 0xff]);
    yield header;
    yield payload;
    remaining -= segmentBytes;
    segmentNo++;
  }
  yield Buffer.from([0xff, 0xd9]);
}
function jpegStream(size, round, index, base) { return Readable.from(jpegBody(size, round, index, base)); }
async function createBase() {
  const base = await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 28, g: 122, b: 201 } } }).jpeg({ quality: 85 }).toBuffer();
  const metadata = await sharp(base, { failOn: 'error' }).metadata();
  if (metadata.format !== 'jpeg' || metadata.width !== 256 || metadata.height !== 256) throw new Error('generated base JPEG failed decode validation');
  return base;
}
async function decodeLargestPaddedJpeg(base) {
  const wanted = 10 * MiB;
  const parts = [];
  let sum = 0;
  for await (const chunk of Readable.from(jpegBody(wanted, 1, 0, base))) { parts.push(chunk); sum += chunk.length; }
  const sampleBytes = Buffer.concat(parts, sum);
  const sha256 = createHash('sha256').update(sampleBytes).digest('hex');
  const metadata = await sharp(sampleBytes, { failOn: 'error' }).metadata();
  const decoded = await sharp(sampleBytes, { failOn: 'error' }).raw().toBuffer({ resolveWithObject: true });
  const valid = sum === wanted && metadata.format === 'jpeg' && metadata.width === 256 && metadata.height === 256 && decoded.info.width === 256 && decoded.info.height === 256 && decoded.data.length === 256 * 256 * 3;
  sampleBytes.fill(0);
  if (!valid) throw new Error('10MiB padded JPEG full pixel decode validation failed');
  return { bytes: sum, format: metadata.format, width: metadata.width, height: metadata.height, fullPixelDecode: true, decodedPixelBytes: decoded.data.length, sha256 };
}
async function postJson(path, body) {
  const res = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${path} => ${res.status}: ${text}`);
  return JSON.parse(text);
}
async function runRound(round, base, validation) {
  const rooms = [];
  const sockets = [];
  const roundHashStart = allHashes.size;
  roundUploadedBytes = 0;
  roundUploadedImages = 0;
  setStage(round, 'creating-rooms');
  for (let i = 0; i < roomsPerRound; i++) {
    const room = await postJson('/api/rooms', { name: `load-r${round}-${String(i + 1).padStart(2, '0')}` });
    rooms.push(room);
    const ws = new WebSocket(`${baseUrl.replace(/^http/, 'ws')}/api/rooms/${encodeURIComponent(room.roomId)}/ws?token=${encodeURIComponent(room.tokens.gm)}&name=loadtest`);
    ws.on('error', () => { wsErrors++; });
    activeSockets.add(ws);
    const snapshot = new Promise((resolveSnapshot, reject) => {
      const timeout = setTimeout(() => reject(new Error(`snapshot timeout round=${round} room=${i + 1}`)), 10000);
      ws.once('message', (msg) => { clearTimeout(timeout); try { const parsed = JSON.parse(msg.toString()); if (parsed.type !== 'snapshot') throw new Error(`unexpected WS first message: ${parsed.type}`); resolveSnapshot(); } catch (e) { reject(e); } });
    });
    await new Promise((resolveOpen, reject) => { ws.once('open', resolveOpen); ws.once('error', reject); });
    sockets.push(ws);
    await snapshot;
  }
  setStage(round, 'uploading-images');
  let imageNo = 0;
  for (let roomIndex = 0; roomIndex < roomsPerRound; roomIndex++) {
    let remaining = sizes[roomIndex];
    while (remaining > 0) {
      const size = Math.min(imageBytesOverride ?? 10 * MiB, remaining);
      const index = imageNo++;
      const res = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(rooms[roomIndex].roomId)}/images`, {
        method: 'POST',
        headers: { authorization: `Bearer ${rooms[roomIndex].tokens.gm}`, 'content-type': 'image/jpeg', 'content-length': String(size) },
        body: jpegStream(size, round, index, base),
        duplex: 'half',
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`upload round=${round} room=${roomIndex + 1} image=${index} bytes=${size} => ${res.status}: ${text}`);
      const meta = JSON.parse(text);
      if (meta.size !== size || !/^[0-9a-f]{64}$/.test(meta.hash)) throw new Error(`invalid upload metadata round=${round}: ${text}`);
      if (allHashes.has(meta.hash)) throw new Error(`duplicate SHA-256 across rounds for round=${round} image=${index}: ${meta.hash}`);
      allHashes.add(meta.hash);
      if (round === 1 && index === 0 && size === 10 * MiB && meta.hash !== validation.sha256) throw new Error('uploaded first image differs from the exact sharp-decoded validation JPEG');
      uploadedBytes += size;
      uploadedImages++;
      roundUploadedBytes += size;
      roundUploadedImages++;
      remaining -= size;
      if (roundUploadedImages % 10 === 0) sample();
    }
  }
  if (roundUploadedBytes !== totalBytesPerRound || roundUploadedImages !== expectedImagesPerRound || allHashes.size - roundHashStart !== expectedImagesPerRound) throw new Error(`round ${round} totals mismatch: bytes=${roundUploadedBytes} images=${roundUploadedImages} unique=${allHashes.size - roundHashStart}`);
  setStage(round, 'uploaded');
  appendFileSync(logFile, `${JSON.stringify({ ts: new Date().toISOString(), stage: 'round-upload-complete', round, uploadedBytes: roundUploadedBytes, uploadedImages: roundUploadedImages, uniqueHashCount: allHashes.size - roundHashStart, cumulativeBytes: uploadedBytes, cumulativeImages: uploadedImages, perRoomBytes: sizes, imageDecoderValidation: validation })}\n`);
  await new Promise((resolveWait) => setTimeout(resolveWait, 3000));
  setStage(round, 'destroying-rooms');
  for (const ws of sockets) ws.close();
  await Promise.all(sockets.map((ws) => new Promise((resolveClose) => { if (ws.readyState === WebSocket.CLOSED) return resolveClose(); ws.once('close', resolveClose); setTimeout(resolveClose, 2000); })));
  for (const room of rooms) {
    const res = await fetch(`${baseUrl}/api/admin/rooms/${encodeURIComponent(room.roomId)}`, { method: 'DELETE', headers: { authorization: `Bearer ${adminKey}` } });
    const text = await res.text();
    if (!res.ok) throw new Error(`DELETE round=${round} room => ${res.status}: ${text}`);
  }
  await new Promise((resolveWait) => setTimeout(resolveWait, 1500));
  const health = await fetch(`${baseUrl}/api/systems`);
  if (!health.ok) throw new Error(`health check after round ${round} destruction failed: ${health.status}`);
  const systems = await health.json();
  setStage(round, 'destroyed-healthy');
  appendFileSync(logFile, `${JSON.stringify({ ts: new Date().toISOString(), stage: 'round-destroyed', round, status: health.status, listedSystems: systems.systems?.length, roomsDestroyed: rooms.length, storedImageBytesExpected: 0, cumulativeBytes: uploadedBytes, cumulativeImages: uploadedImages })}\n`);
  return { round, uploadedBytes: roundUploadedBytes, uploadedImages: roundUploadedImages, uniqueHashes: allHashes.size - roundHashStart, destroyHealthStatus: health.status };
}
async function run() {
  const base = await createBase();
  const validation = await decodeLargestPaddedJpeg(base);
  setStage(0, 'image-validation');
  appendFileSync(logFile, `${JSON.stringify({ ts: new Date().toISOString(), stage: 'image-validation', validation, roomCountPerRound: roomsPerRound, plannedTotalBytesPerRound: totalBytesPerRound, plannedImagesPerRound: expectedImagesPerRound, imageBytesOverride, rounds: roundsToRun, roomImageBytes: sizes, note: 'JPEG COM padding segments; full 10MiB representative pixel decode via sharp; first 10MiB upload hash is checked when present.' })}\n`);
  const results = [];
  for (let round = 1; round <= roundsToRun; round++) {
    results.push(await runRound(round, base, validation));
    if (round < roundsToRun) {
      setStage(round, 'between-rounds-after-destroy');
      await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
    }
  }
  setStage(roundsToRun, 'post-destroy-30s');
  await new Promise((resolveWait) => setTimeout(resolveWait, postDestroyWaitMs));
  const delayedHealth = await fetch(`${baseUrl}/api/systems`);
  if (!delayedHealth.ok) throw new Error(`health check after final round destruction failed: ${delayedHealth.status}`);
  const delayedSystems = await delayedHealth.json();
  sample();
  appendFileSync(logFile, `${JSON.stringify({ ts: new Date().toISOString(), stage: postDestroyWaitMs >= 30000 ? 'post-destroy-30s-health' : 'post-destroy-health', round: roundsToRun, status: delayedHealth.status, listedSystems: delayedSystems.systems?.length, totalUploadedBytes: uploadedBytes, totalUploadedImages: uploadedImages, uniqueHashCount: allHashes.size, maxRssBytes: maxRss })}\n`);
  return { rounds: results, totalUploadedBytes: uploadedBytes, totalUploadedImages: uploadedImages, uniqueHashCount: allHashes.size };
}
try {
  const result = await run();
  console.log(JSON.stringify({ ok: true, ...result, maxLoadGeneratorRssBytes: maxRss, wsErrors }));
} catch (error) {
  appendFileSync(logFile, `${JSON.stringify({ ts: new Date().toISOString(), stage: 'failed', round: currentRound, phase: stage, error: String(error), stack: error?.stack, uploadedBytes, uploadedImages, roundUploadedBytes, roundUploadedImages, maxLoadGeneratorRssBytes: maxRss, wsErrors })}\n`);
  console.error(error);
  process.exitCode = 1;
} finally {
  clearInterval(timer);
  const sockets = [...activeSockets];
  for (const ws of sockets) { try { ws.terminate(); } catch {} }
  await Promise.all(sockets.map((ws) => new Promise((resolveClose) => { if (ws.readyState === WebSocket.CLOSED) return resolveClose(); ws.once('close', resolveClose); setTimeout(resolveClose, 2000); })));
}
