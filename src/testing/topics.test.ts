import { describe, expect, test } from '@jest/globals';

import { useApp } from './app.js';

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

    const lastModified = new Date(headers.get('last-modified') ?? '');
    const expiresAt = new Date(headers.get('x-tapas-expires-at') ?? '');
    expect(expiresAt.getTime() - lastModified.getTime()).toBe(60_000);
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
