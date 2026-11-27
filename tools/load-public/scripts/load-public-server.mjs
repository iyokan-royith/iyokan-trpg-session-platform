import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BcdiceRoller } from '../src/server/bcdice.ts';
import { appOptionsFromConfig, resolveConfig } from '../src/server/config.ts';
import { createApp } from '../src/server/http.ts';

const out = resolve('measurements');
mkdirSync(out, { recursive: true });
const telemetry = resolve(out, 'server.jsonl');
const cgroup = (name) => {
  try { return Number(readFileSync(`/sys/fs/cgroup/${name}`, 'utf8').trim()); }
  catch { return null; }
};
let stage = 'startup';
let app;
let dice;
let sampleTimer;
function capture() {
  const m = process.memoryUsage();
  let clientMarker;
  try { clientMarker = JSON.parse(readFileSync(resolve(out, 'load-stage.json'), 'utf8')); } catch { clientMarker = null; }
  appendFileSync(telemetry, `${JSON.stringify({
    ts: new Date().toISOString(), stage, clientRound: clientMarker?.round ?? null, clientStage: clientMarker?.stage ?? null, pid: process.pid,
    rssBytes: m.rss, heapUsedBytes: m.heapUsed, heapTotalBytes: m.heapTotal,
    externalBytes: m.external, arrayBuffersBytes: m.arrayBuffers,
    rooms: app?.registry.size ?? 0, storedImageBytes: app?.registry.storedImageBytes ?? 0,
    bcdiceAvailable: dice?.listSystems().length ?? 0, bcdiceLoaded: dice?.loadedCount() ?? 0,
    cgroupCurrentBytes: cgroup('memory.current'), cgroupPeakBytes: cgroup('memory.peak'),
    cgroupEvents: (() => { try { return readFileSync('/sys/fs/cgroup/memory.events', 'utf8').trim(); } catch { return null; } })(),
  })}\n`);
}
try {
  const config = resolveConfig();
  if (config.profile !== 'public' || config.limits.maxRooms !== 20 || config.limits.maxImageBytes !== 10 * 1024 ** 2 || config.limits.maxRoomImageBytes !== 100 * 1024 ** 2 || config.limits.maxTotalImageBytes !== Number(process.env.LOAD_MAX_TOTAL_IMAGE_BYTES ?? 1024 ** 3) || config.verifyImageContent !== true || config.serveClient !== false) {
    throw new Error(`Unexpected public config: ${JSON.stringify({ profile: config.profile, limits: config.limits, verifyImageContent: config.verifyImageContent, serveClient: config.serveClient })}`);
  }
  dice = new BcdiceRoller();
  app = createApp({ ...appOptionsFromConfig(config), dice, pingIntervalMs: 0, log: (m, e) => appendFileSync(resolve(out, 'server-errors.log'), `${new Date().toISOString()} ${m}: ${String(e)}\n`) });
  appendFileSync(telemetry, `${JSON.stringify({ ts: new Date().toISOString(), stage: 'config', config: { profile: config.profile, port: config.port, host: config.host, rateLimits: config.rateLimits, limits: { ...config.limits, maxTotalImageBytes: config.limits.maxTotalImageBytes }, allowedImageTypes: config.allowedImageTypes, verifyImageContent: config.verifyImageContent, serveClient: config.serveClient }, bcdiceAvailable: dice.listSystems().length })}\n`);
  capture();
  sampleTimer = setInterval(capture, 500);
  const all = dice.listSystems();
  const requestedSystems = Number(process.env.LOAD_BCDICE_SYSTEMS ?? all.length);
  if (!Number.isInteger(requestedSystems) || requestedSystems < 1 || requestedSystems > all.length) throw new Error(`LOAD_BCDICE_SYSTEMS must be 1..${all.length}`);
  const systemsToUse = all.slice(0, requestedSystems);
  let used = 0;
  let evalCalls = 0;
  let matcherOnlyCalls = 0;
  let nonNullResults = 0;
  const useErrors = [];
  for (const system of systemsToUse) {
    await dice.preload(system.id);
    const loaded = dice.loaded.get(system.id);
    const originalEval = loaded.eval;
    let evalInvoked = false;
    loaded.eval = function (command) { evalInvoked = true; return originalEval.call(this, command); };
    try {
      const result = await dice.roll(system.id, '2D6>=7');
      if (result) nonNullResults++;
    } catch (error) {
      useErrors.push({ id: system.id, error: String(error) });
    } finally {
      loaded.eval = originalEval;
    }
    if (evalInvoked) evalCalls++;
    else matcherOnlyCalls++;
    used++;
    if (used % 50 === 0) { stage = 'bcdice-loading'; capture(); }
  }
  stage = 'all-bcdice-loaded-used';
  appendFileSync(telemetry, `${JSON.stringify({ ts: new Date().toISOString(), stage: 'bcdice-use-results', rollCalls: used, evalCalls, matcherOnlyCalls, nonNullResults, failedCalls: useErrors.length, sampleErrors: useErrors.slice(0, 20) })}\n`);
  capture();
  const port = await app.listen(config.port, config.host);
  appendFileSync(telemetry, `${JSON.stringify({ ts: new Date().toISOString(), stage: 'listening', port, bcdiceAvailable: all.length, bcdiceLoaded: dice.loadedCount(), bcdiceRollCalls: used, bcdiceEvalCalls: evalCalls, bcdiceMatcherOnlyCalls: matcherOnlyCalls, bcdiceNonNullResults: nonNullResults, bcdiceUseErrors: useErrors.length })}\n`);
  stage = 'ready';
  console.log(JSON.stringify({ ready: true, port, bcdiceAvailable: all.length, bcdiceLoaded: dice.loadedCount(), bcdiceRollCalls: used, bcdiceEvalCalls: evalCalls, bcdiceMatcherOnlyCalls: matcherOnlyCalls, bcdiceNonNullResults: nonNullResults }));
  const shutdown = async () => { clearInterval(sampleTimer); stage = 'shutdown'; capture(); await app.close(); process.exit(0); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
} catch (error) {
  appendFileSync(telemetry, `${JSON.stringify({ ts: new Date().toISOString(), stage: 'failed', error: String(error), stack: error?.stack })}\n`);
  console.error(error);
  process.exitCode = 1;
}
