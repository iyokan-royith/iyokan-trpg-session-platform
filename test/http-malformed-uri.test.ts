import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { createApp } from '../src/server/http.ts';

async function rawGet(port: number, path: string, upgrade = false): Promise<string> {
  return await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const crlf = String.fromCharCode(13, 10);
      const headers = upgrade ? ['Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13'] : ['Connection: close'];
      socket.write(['GET ' + path + ' HTTP/1.1', 'Host: localhost', ...headers, '', ''].join(crlf));
    });
    let response = '';
    socket.setTimeout(2000, () => socket.destroy(new Error('socket timeout')));
    socket.on('data', (chunk) => { response += chunk.toString('utf8'); });
    socket.on('end', () => resolve(response));
    socket.on('error', reject);
  });
}

test('malformed encoded room IDs return 400 for REST and WebSocket before upgrade; server stays alive', async () => {
  const app = createApp({ pingIntervalMs: 0 });
  const port = await app.listen(0, '127.0.0.1');
  try {
    const rest = await rawGet(port, '/api/rooms/%E0%A4%A/state');
    assert.match(rest, /^HTTP\/1\.1 400 /);
    assert.match(rest, /"code":"BAD_REQUEST"/);

    const ws = await rawGet(port, '/api/rooms/%E0%A4%A/ws', true);
    assert.match(ws, /^HTTP\/1\.1 400 /);
    assert.match(ws, /BAD_REQUEST/);

    const health = await fetch(`http://127.0.0.1:${port}/api/systems`);
    assert.equal(health.status, 200);
  } finally {
    await app.close();
  }
});
