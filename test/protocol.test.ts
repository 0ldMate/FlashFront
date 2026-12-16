import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  checkServerHeader, encodeUserToken, makeLocalTokenId, isAllowedCameraIp, makeApCredentials,
  parseAdvertisementHeader, parseWifiStatus, wifiProvisioningWrites, WifiMode, CHAR,
} from '../src/camera/protocol';
import { CameraHttp } from '../src/camera/http';

test('user token is a local id in 16 zero-filled bytes', () => {
  const id = makeLocalTokenId();
  assert.match(id, /^[0-9a-zA-Z]{16}$/);
  assert.notEqual(id, makeLocalTokenId());
  assert.equal(new TextDecoder().decode(encodeUserToken(id)), id);
  const t = encodeUserToken('abcdefghijklmnopqrstuvwxyz');
  assert.equal(t.length, 16);
  assert.equal(new TextDecoder().decode(t), 'abcdefghijklmnop');
  assert.deepEqual([...encodeUserToken(null)], new Array(16).fill(0));
  assert.deepEqual([...encodeUserToken('ab').subarray(2)], new Array(14).fill(0));
});

test('wifi status parsing', () => {
  assert.deepEqual(parseWifiStatus(Uint8Array.of(1, 192, 168, 4, 1)), { status: 'connected', ipAddress: '192.168.4.1' });
  assert.deepEqual(parseWifiStatus(Uint8Array.of(0, 15)), { status: 'disconnected', reason: 15 });
  assert.deepEqual(parseWifiStatus(Uint8Array.of(7)), { status: 'unknown' });
});

test('AP credentials look like the official app', () => {
  const { ssid, password } = makeApCredentials();
  assert.match(ssid, /^FB-[0-9a-zA-Z]{3}$/);
  assert.match(password, /^[0-9a-zA-Z]{8}$/);
});

test('camera IP allow-list', () => {
  for (const ip of ['192.168.4.1', '10.0.0.5', '172.20.1.1', '100.64.0.1']) assert.ok(isAllowedCameraIp(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '1.2.3']) assert.ok(!isAllowedCameraIp(ip), ip);
});

test('server header check', () => {
  assert.deepEqual(checkServerHeader('Flashback-ONE35V2/1.4.0', 310), { ok: true, version: '1.4.0' });
  assert.equal(checkServerHeader('Flashback-ONE75/1.0.0', 310).ok, false);
  assert.equal(checkServerHeader(null, 310).ok, false);
});

test('advertisement header', () => {
  assert.deepEqual(parseAdvertisementHeader(Uint8Array.of(0x16, 0x0c, 0x36, 0x01, 9, 9)), { model: 310 });
  assert.equal(parseAdvertisementHeader(Uint8Array.of(0x4c, 0x00, 0x36, 0x01)), null);
});

test('provisioning write order', () => {
  const w = wifiProvisioningWrites(WifiMode.AP, 'FB-abc', 'pass1234');
  assert.deepEqual(w.map(([c]) => c), [CHAR.WIFIMODE, CHAR.SSID, CHAR.PASSWORD, CHAR.CONNECT]);
  assert.deepEqual([...w[0][1]], [2]);
});

test('HTTP client against a fake camera', async () => {
  let params: unknown = null;
  const server = createServer((req, res) => {
    res.setHeader('Server', 'Flashback-ONE35V2/1.2.3');
    if (req.url === '/params' && req.method === 'PUT') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => { params = JSON.parse(body); res.end(); });
      return;
    }
    if (req.url === '/params' && params) return res.end(JSON.stringify(params));
    if (req.url === '/camera') return res.end(JSON.stringify({ modelId: 310, variantId: 1, serialNumber: 'X1', hardwareRevision: 2, firmwareVersion: '1.2.3' }));
    if (req.url === '/files/') return res.end(JSON.stringify({ c: { 'IMG_0001.DNG': { t: 'f' }, roll1: { t: 'd' } } }));
    if (req.url === '/files/IMG_0001.DNG') return res.end(Buffer.from([1, 2, 3]));
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const cam = new CameraHttp({ ip: `127.0.0.1:${port}`, model: 310, checkHeaders: true, retries: 0 });
    assert.equal((await cam.info()).serialNumber, 'X1');
    assert.deepEqual(await cam.listFiles(), [{ name: 'IMG_0001.DNG', type: 'file' }, { name: 'roll1', type: 'd' }]);
    assert.deepEqual([...(await cam.downloadFile('IMG_0001.DNG'))], [1, 2, 3]);
    assert.equal(await cam.getParams(), null, 'no roll loaded: 404 -> null');
    await cam.putParams({ film_type_id: 3, film_type_name: 'Color 400', length: 27 });
    assert.deepEqual(await cam.getParams(), { film_type_id: 3, film_type_name: 'Color 400', length: 27 });
  } finally {
    server.close();
  }
});

test('new roll reloads the current film type', async () => {
  const { parseShootingParams, newRollParams } = await import('../src/camera/protocol');
  const cur = parseShootingParams(new TextEncoder().encode('{"film_type_id":3,"film_type_name":"Color 400","length":27,"frame_odometer":812,"flash_odometer":40}\0'));
  assert.deepEqual(newRollParams(cur), { film_type_id: 3, film_type_name: 'Color 400', length: 27 });
  assert.deepEqual(newRollParams(cur, 36), { film_type_id: 3, film_type_name: 'Color 400', length: 36 });
  assert.deepEqual(newRollParams({ custom_film_type_id: 'abc', film_type_name: 'Mine', length: 24 }), { custom_film_type_id: 'abc', film_type_name: 'Mine', length: 24 });
  assert.throws(() => newRollParams({ film_type_name: 'x', length: 24 }));
});
