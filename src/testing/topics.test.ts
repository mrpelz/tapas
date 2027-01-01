import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, test } from '@jest/globals';

import { until, useApp } from './app.js';

const t = useApp();

describe('POST', () => {
  test('adds a topic with a payload', async () => {
    expect(await t.getStatus('POST', 'a/b', '1')).toBe(201);
    expect(await t.getStatus('GET', 'a/b')).toBe(200);
  });

  test('does not add a topic twice', async () => {
    await t.app.request('POST', 'a');

    expect(await t.getStatus('POST', 'a')).toBe(409);
    expect(await t.getStatus('POST', 'a/b')).toBe(201);
  });

  test('does not add wildcard paths', async () => {
    expect(await t.getStatus('POST', 'a/+')).toBe(400);
    expect(await t.getStatus('POST', 'a/*')).toBe(400);
  });

  test('does not add paths which start with `$`', async () => {
    expect(await t.getStatus('POST', '$')).toBe(400);
    expect(await t.getStatus('POST', '$/a')).toBe(400);
    expect(await t.getStatus('POST', '%24/a')).toBe(400);
    expect(await t.getStatus('POST', '$a')).toBe(201);
    expect(await t.getStatus('POST', 'a/$')).toBe(201);
  });

  test('does not add empty paths', async () => {
    await t.app.request('POST', 'a');

    for (const method of ['DELETE', 'GET', 'PATCH', 'POST', 'PUT']) {
      // eslint-disable-next-line no-await-in-loop
      expect(await t.getStatus(method, '')).toBe(400);
    }
    expect(await t.getStatus('GET', '$/')).toBe(400);
    await expect(t.app.openWebSocket('')).rejects.toThrow('4');
  });

  test('checks its parameters', async () => {
    expect(await t.getStatus('POST', 'a?contentType=text')).toBe(400);
    expect(await t.getStatus('POST', 'a?expire=0')).toBe(400);
    expect(await t.getStatus('POST', 'a?persist=maybe')).toBe(400);
    expect(await t.getStatus('GET', 'a')).toBe(404);
  });

  test('describes the topic in headers', async () => {
    const { headers } = await t.app.request(
      'POST',
      'a/b?contentType=text/plain&expire=60000&persist=true',
      '1',
    );

    expect(headers.get('content-type')).toContain('text/plain');
    expect(headers.get('x-tapas-settings')).toBe('persist=true, expire=60000');
    expect(headers.get('x-tapas-topic-id')).toMatch(/^[-\da-f]{36}$/);
    expect(headers.get('x-tapas-topic-path')).toBe('a.b');

    expect(headers.get('last-modified')).toMatch(
      /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} [\d:]{8} GMT$/,
    );

    const lastModified = new Date(headers.get('last-modified') ?? '');
    const expiresAt = new Date(headers.get('x-tapas-expires-at') ?? '');
    expect(expiresAt.getTime() - lastModified.getTime()).toBe(60_000);
  });
});

describe('ephemeral topics', () => {
  test('publish one payload and are gone', async () => {
    await t.app.request('POST', 'a/b');
    const { messages, webSocket } = await t.app.openWebSocket('a/+');

    const location = 'a/c?ephemeral=true&persist=true';
    expect(await t.getStatus('POST', location, '1')).toBe(201);
    expect(await t.getStatus('GET', 'a/c')).toBe(404);
    expect(await t.getStatus('POST', location, '2')).toBe(201);
    expect(await t.getStatus('GET', 'a/c')).toBe(404);

    await until(() => messages.length === 2);
    expect(messages).toEqual(['1', '2']);
    expect(await readdir(t.directory)).toEqual(['state.json']);

    webSocket.terminate();
  });

  test('are gone after an upload which is not completed', async () => {
    await t.app.sendRaw(
      [
        'POST /v1/a?ephemeral=true HTTP/1.1\r\nhost: a\r\ncontent-length: 9\r\n\r\n1',
      ],
      true,
    );

    expect(await t.getStatus('POST', 'a?ephemeral=true', '1')).toBe(201);
  });

  test('need a payload and do not replace others', async () => {
    expect(await t.getStatus('POST', 'a?ephemeral=true')).toBe(400);

    await t.app.request('POST', 'a?persist=true', '1');
    expect(await t.getStatus('POST', 'a?ephemeral=true', '2')).toBe(409);
    expect(await t.getBody('a')).toBe('1');
  });
});

describe('PATCH', () => {
  test('changes persistence and expiration', async () => {
    await t.app.request('POST', 'a?persist=true', '1');

    const { headers } = await t.app.request('PATCH', 'a?expire=60000');
    expect(headers.get('x-tapas-settings')).toBe('persist=true, expire=60000');

    expect(await t.getStatus('PATCH', 'a?persist=false')).toBe(201);
    expect(await t.getBody('a')).toBe('');

    await t.app.request('PATCH', 'a?persist=true', '2');
    expect(await t.getBody('a')).toBe('2');
  });

  test('needs an existing topic', async () => {
    expect(await t.getStatus('PATCH', 'a')).toBe(404);
  });
});

describe('DELETE', () => {
  test('removes a topic', async () => {
    await t.app.request('POST', 'a?persist=true', '1');

    expect(await t.getStatus('DELETE', 'a')).toBe(204);
    expect(await t.getStatus('GET', 'a')).toBe(404);
    expect(await t.getStatus('DELETE', 'a')).toBe(404);
  });

  test('forgets the payload', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    await t.app.request('DELETE', 'a');
    await t.app.request('POST', 'a?persist=true');

    expect(await t.getBody('a')).toBe('');
  });
});

describe('$', () => {
  test('describes a topic', async () => {
    await t.app.request('POST', 'a/b?contentType=text/plain');

    expect(JSON.parse(await t.getBody('$/a/b'))).toMatchObject({
      consumer: null,
      topic: { contentType: 'text/plain', isReadOnly: false, path: ['a', 'b'] },
    });
  });

  test('describes a waiting consumer', async () => {
    await t.app.request('POST', 'a/b');
    const { webSocket } = await t.app.openWebSocket('a/+');

    expect(JSON.parse(await t.getBody('$/a/+'))).toMatchObject({
      consumer: { path: ['a', '+'], topics: [{ path: ['a', 'b'] }] },
      topic: null,
    });

    webSocket.terminate();
  });
});

const MESSAGE = String.raw`topic with path 'a' does not exist`;

test('errors are described in JSON', async () => {
  const { body, headers, status } = await t.app.request('PUT', 'a', '1');

  expect(status).toBe(404);
  expect(headers.get('content-type')).toContain('application/json');
  expect(JSON.parse(body)).toEqual({
    code: 404,
    data: {},
    errorChain: [MESSAGE, 'failed to set topic payload'],
    head: 'Not Found',
    message: MESSAGE,
    name: 'NotFoundError',
  });
});

test('restores topics whose path starts with `$`', async () => {
  const id = '3b241101-e2bb-4255-8caf-4136c566a962';

  // they cannot be added anymore, but there may be old ones
  await t.app.stop();
  await writeFile(
    path.join(t.directory, 'state.json'),
    JSON.stringify({ [id]: [['$', 'a'], 'text/plain', true, 0] }),
  );
  await t.restart();

  expect(await t.getBody('$/$/a')).toContain(id);
  expect(await t.getStatus('DELETE', '$/a')).toBe(204);
  expect(await t.getBody('$/$/a')).toContain('"topic":null');
});
