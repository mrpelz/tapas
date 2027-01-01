/* eslint-disable @typescript-eslint/naming-convention */
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, test } from '@jest/globals';

import { startApp, until, useApp } from './app.js';

const ID = '3b241101-e2bb-4255-8caf-4136c566a962';

const t = useApp();

test('UPLOAD_SIZE_LIMIT', async () => {
  await t.restart({ UPLOAD_SIZE_LIMIT: '10' });
  await t.app.request('POST', 'a?persist=true', '1234567890');

  expect(await t.getStatus('PUT', 'a', '12345678901')).toBe(413);
  expect(await t.getBody('a')).toBe('1234567890');
});

test('FALLBACK_CONTENT_TYPE and FALLBACK_EXPIRATION', async () => {
  await t.restart({
    FALLBACK_CONTENT_TYPE: 'text/plain',
    FALLBACK_EXPIRATION: '1000',
  });

  const { headers } = await t.app.request('POST', 'a?persist=true');
  expect(headers.get('content-type')).toContain('text/plain');
  expect(headers.get('x-tapas-settings')).toContain('expire=1000');
});

test('STDOUT_PRETTIFY', async () => {
  expect(t.app.getOutput()).toMatch(/^\{"level"/);

  await t.restart({ STDOUT_PRETTIFY: 'true' });
  expect(t.app.getOutput()).not.toContain('{"level"');
});

describe('options which are turned off are only refused if they are used', () => {
  test('PERSISTENCE_TYPE=none', async () => {
    await t.restart({ PERSISTENCE_TYPE: 'none' });

    expect(await t.getStatus('POST', 'a', '1')).toBe(201);
    expect(await t.getStatus('PATCH', 'a', '1')).toBe(201);
    expect(await t.getStatus('GET', 'a')).toBe(200);
    expect(await t.getStatus('POST', 'b?persist=true')).toBe(400);
    expect(await t.getStatus('POST', 'b?expire=1000')).toBe(400);
    expect(await t.getStatus('PATCH', 'a?persist=true')).toBe(400);
  });

  test('ALLOW_EPHEMERAL_TOPICS=false', async () => {
    await t.restart({ ALLOW_EPHEMERAL_TOPICS: 'false' });

    expect(await t.getStatus('POST', 'a')).toBe(201);
    expect(await t.getStatus('POST', 'b?ephemeral=true', '1')).toBe(400);
  });

  test('ALLOW_OPPORTUNISTIC_CONNECTIONS=false', async () => {
    await t.restart({ ALLOW_OPPORTUNISTIC_CONNECTIONS: 'false' });
    await t.app.request('POST', 'a?persist=true', '1');

    expect(await t.getStatus('GET', 'a')).toBe(200);
    expect(await t.getStatus('HEAD', 'a')).toBe(200);
    expect(await t.getStatus('GET', 'a?opportunistic=true')).toBe(400);
    expect(await t.getStatus('GET', 'a?type=future')).toBe(400);

    const { messages, webSocket } = await t.app.openWebSocket('a');
    await until(() => messages.length === 1);
    webSocket.terminate();
  });

  test('ALLOW_PING_PONG_CUSTOMIZATION=false', async () => {
    await t.restart({
      ALLOW_PING_PONG_CUSTOMIZATION: 'false',
      PING_PONG_INTERVAL: '100',
    });
    await t.app.request('POST', 'a');

    const { webSocket } = await t.app.openWebSocket('a');
    await once(webSocket, 'ping');
    webSocket.terminate();

    await expect(t.app.openWebSocket('a?pingpong=1000')).rejects.toThrow('4');
  });
});

test('LOG_LEVEL', async () => {
  const getPings = async () => {
    await t.app.request('POST', 'a');
    const { webSocket } = await t.app.openWebSocket('a?pingpong=1000');
    await once(webSocket, 'ping');
    webSocket.terminate();

    return t.app.getOutput().includes('sending ping');
  };

  expect(await getPings()).toBe(false);
  await t.restart({ LOG_LEVEL: 'debug' });
  expect(await getPings()).toBe(true);
});

test('exits with 0 after a stop and with 1 after a crash', async () => {
  const port = new URL(`http://${t.app.url}`).port;

  await expect(startApp(t.directory, { PORT: port })).rejects.toThrow(
    /EADDRINUSE.+code '1'/s,
  );
  expect(await t.app.stop()).toBe(0);
}, 15_000);

test('invalid values end the application', async () => {
  await expect(
    startApp(t.directory, { PERSISTENCE_TYPE: 'a' }),
  ).rejects.toThrow('did not start up');
});

/** restarts with a file which has the topic `a/b` */
const setTopicsFile = async (environment: Record<string, string> = {}) => {
  const file = path.join(t.directory, 'topics.json');
  await writeFile(
    file,
    JSON.stringify({ [ID]: [['a', 'b'], 'text/plain', true, 0] }),
  );
  await t.restart({ TOPICS_FILE: file, ...environment });
};

describe('TOPICS_FILE', () => {
  test('has topics which can be used, but not changed', async () => {
    await setTopicsFile();

    expect(await t.getStatus('PUT', 'a/b', '1')).toBe(201);
    expect(await t.getBody('a/b')).toBe('1');

    expect(await t.getStatus('PATCH', 'a/b?expire=1000')).toBe(400);
    expect(await t.getStatus('DELETE', 'a/b')).toBe(400);
    expect(await t.getStatus('POST', 'a/b')).toBe(409);
  });

  test('wins against restored topics with the same path', async () => {
    await t.app.request('POST', 'a/b?persist=true', '1');
    await t.app.request('POST', 'c?persist=true', '2');
    await setTopicsFile();

    expect(await t.getBody('a/b')).toBe('');
    expect(await t.getStatus('DELETE', 'a/b')).toBe(400);
    expect(await t.getBody('c')).toBe('2');
    expect(t.app.getOutput()).toContain('already exists');
    expect(t.app.getOutput()).not.toContain('"level":60');
  });

  test('skips paths which start with `$`', async () => {
    const file = path.join(t.directory, 'topics.json');
    await writeFile(
      file,
      JSON.stringify({
        [ID]: [['$', 'a'], 'text/plain', false, 0],
        'd9428888-122b-4b1e-8c55-0c5b6a5a8f5e': [['b'], 'text/plain', false, 0],
      }),
    );
    await t.restart({ TOPICS_FILE: file });

    expect(await t.getStatus('GET', 'b')).toBe(200);
    expect(await t.getBody('$/$/a')).toContain('"topic":null');
    expect(t.app.getOutput()).toContain(`topic '${ID}' must not`);
  });

  test('has all topics with ALLOW_DYNAMIC_TOPICS=false', async () => {
    await setTopicsFile({ ALLOW_DYNAMIC_TOPICS: 'false' });

    expect(await t.getStatus('PUT', 'a/b', '1')).toBe(201);
    expect(await t.getStatus('POST', 'c')).toBe(405);
    expect(await t.getStatus('PATCH', 'a/b?expire=1000')).toBe(405);
    expect(await t.getStatus('DELETE', 'a/b')).toBe(405);
  });
});
