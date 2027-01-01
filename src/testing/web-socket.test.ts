import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import { expect, test } from '@jest/globals';
import { WebSocket } from 'ws';

import { until, useApp } from './app.js';

const t = useApp();

test('gets the current and all future payloads', async () => {
  await t.app.request('POST', 'a?persist=true', '1');
  const { messages, webSocket } = await t.app.openWebSocket('a');

  await until(() => messages.length === 1);
  await t.app.request('PUT', 'a', '2');
  await t.app.request('PUT', 'a', '3');
  await until(() => messages.length === 3);

  expect(messages).toEqual(['1', '2', '3']);

  webSocket.terminate();
});

test('gets payloads of all matching topics, also of new ones', async () => {
  await t.app.request('POST', 'a/1');
  const { messages, webSocket } = await t.app.openWebSocket(
    'a/+?type=future-non-empty',
  );

  await t.app.request('PUT', 'a/1', '1');
  await t.app.request('POST', 'a/2', '2');
  await t.app.request('POST', 'b/3', '3');
  await t.app.request('PUT', 'a/1', '4');
  await until(() => messages.length === 3);

  expect(messages).toEqual(['1', '2', '4']);

  webSocket.terminate();
});

test('sets payloads', async () => {
  await t.app.request('POST', 'a?persist=true');
  const { messages, webSocket } = await t.app.openWebSocket(
    'a?type=future-non-empty',
  );

  webSocket.send('1');
  await until(async () => (await t.getBody('a')) === '1');

  // not sent back to where it came from
  expect(messages).toEqual([]);

  webSocket.terminate();
});

test('can echo, only read and only write', async () => {
  await t.app.request('POST', 'a?persist=true');
  const type = 'type=future-non-empty';
  const echo = await t.app.openWebSocket(`a?${type}&echo=true`);
  const emit = await t.app.openWebSocket(`a?${type}&direction=emit`);
  const ingest = await t.app.openWebSocket('a?direction=ingest');

  echo.webSocket.send('1');
  await until(() => echo.messages.length === 1 && emit.messages.length === 1);

  emit.webSocket.send('2');
  await sleep(100);
  expect(await t.getBody('a')).toBe('1');

  ingest.webSocket.send('3');
  await until(() => echo.messages.length === 2 && emit.messages.length === 2);

  expect(echo.messages).toEqual(['1', '3']);
  expect(emit.messages).toEqual(['1', '3']);
  expect(ingest.messages).toEqual([]);

  for (const { webSocket } of [echo, emit, ingest]) webSocket.terminate();
});

test('sets payloads of a topic which is added after connecting', async () => {
  const { messages, webSocket } = await t.app.openWebSocket(
    'a?opportunistic=true&type=future-non-empty',
  );
  const other = await t.app.openWebSocket(
    'a?opportunistic=true&type=future-non-empty',
  );

  webSocket.send('1');
  await until(() => t.app.getOutput().includes('ignoring message from'));

  for (const payload of ['2', '3']) {
    // a topic which is deleted and added again is a new one
    // eslint-disable-next-line no-await-in-loop
    await t.app.request('POST', 'a?persist=true');
    webSocket.send(payload);
    // eslint-disable-next-line no-await-in-loop
    await until(async () => (await t.getBody('a')) === payload);
    // eslint-disable-next-line no-await-in-loop
    await t.app.request('DELETE', 'a');
  }

  expect(other.messages).toEqual(['2', '3']);
  expect(messages).toEqual([]);

  webSocket.terminate();
  other.webSocket.terminate();
});

test('warns about messages to paths with wildcards', async () => {
  await t.app.request('POST', 'a/1?persist=true', '1');
  const { webSocket } = await t.app.openWebSocket('a/+');
  expect(t.app.getOutput()).not.toContain('ignoring message from');

  webSocket.send('2');
  await until(() => t.app.getOutput().includes('ignoring message from'));
  expect(await t.getBody('a/1')).toBe('1');

  webSocket.terminate();
});

test.each(['both', 'emit', 'ingest'])(
  'is refused if there is no such topic (direction=%s)',
  async (direction) => {
    const location = `a?direction=${direction}`;
    await expect(t.app.openWebSocket(location)).rejects.toThrow('404');

    const { webSocket } = await t.app.openWebSocket(
      `${location}&opportunistic=true`,
    );
    webSocket.terminate();
  },
);

test('is closed if a client does not answer to pings', async () => {
  await t.app.request('POST', 'a');

  const webSocket = new WebSocket(
    `ws://${t.app.url}/v1/a?pingpong=1000`,
    // it answers by itself otherwise
    { autoPong: false },
  );
  await once(webSocket, 'ping');

  const opened = Date.now();
  await once(webSocket, 'close');
  expect(Date.now() - opened).toBeLessThan(2500);
});

test('a malformed frame only closes its own connection', async () => {
  await t.app.request('POST', 'a');
  const { webSocket } = await t.app.openWebSocket('a');

  // reserved bits are not allowed
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (webSocket as any)._socket.write(Buffer.from([0xf1, 0x80, 0, 0, 0, 0]));
  const [code] = await once(webSocket, 'close');

  expect(code).toBe(1002);
  expect(await t.getStatus('GET', 'a')).toBe(200);
});
