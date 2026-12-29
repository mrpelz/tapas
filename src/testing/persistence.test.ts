import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import { until, useApp } from './app.js';
import { S3, startS3 } from './s3.js';

let s3: S3;
beforeEach(async () => {
  s3 = await startS3();
});
afterEach(() => s3.stop());

const getEnvironment = (type: string): Record<string, string> =>
  // eslint-disable-next-line @typescript-eslint/naming-convention
  type === 's3' ? s3.environment : { PERSISTENCE_TYPE: type };

const getExpiresAt = (headers: Headers) =>
  new Date(headers.get('x-tapas-expires-at') ?? '').getTime();

describe.each(['filesystem', 'memory', 's3'])('with %s', (type) => {
  const t = useApp(() => getEnvironment(type));

  test('payloads can be set, read and removed', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    expect(await t.getBody('a')).toBe('1');

    await t.app.request('PUT', 'a', '2');
    expect(await t.getBody('a')).toBe('2');

    await t.app.request('PUT', 'a');
    expect(await t.getBody('a')).toBe('');
  });

  test('payloads expire', async () => {
    await t.app.request('POST', 'a?persist=true&expire=2000', '1');
    expect(await t.getBody('a')).toBe('1');

    await until(async () => (await t.getBody('a')) === '', 4000);
    const { headers } = await t.app.request('GET', 'a');
    expect(headers.has('x-tapas-expires-at')).toBe(false);
    expect([...s3.objects.keys(), ...(await readdir(t.directory))]).toEqual(
      type === 'memory' ? [] : ['state.json'],
    );

    await t.app.request('PUT', 'a', '2');
    expect(await t.getBody('a')).toBe('2');
  });

  test('payloads expire later if they are set again', async () => {
    const { headers: before } = await t.app.request(
      'POST',
      'a?persist=true&expire=60000',
      '1',
    );
    // the dates of S3 are in seconds
    await sleep(1100);
    const { headers } = await t.app.request('PUT', 'a', '1');

    expect(getExpiresAt(headers)).toBeGreaterThan(getExpiresAt(before));
  });

  test('expired payloads are not sent to WebSockets', async () => {
    await t.app.request('POST', 'a?persist=true&expire=1', '1');
    await sleep(1100);

    const { messages, webSocket } =
      await t.app.openWebSocket('a?type=non-empty');
    await t.app.request('PUT', 'a', '2');
    await until(() => messages.length > 0);
    expect(messages).toEqual(['2']);

    webSocket.terminate();
  });

  test('payloads can be binary and big', async () => {
    const payload = 'ä\0'.repeat(500_000);

    await t.app.request('POST', 'a?persist=true', payload);
    expect((await t.getBody('a')) === payload).toBe(true);
  });

  test('payloads and credentials are not logged', async () => {
    await t.app.request('POST', 'a?persist=true', 'payload');
    await t.app.request('GET', '$/a');
    const { webSocket } = await t.app.openWebSocket('+');
    await t.app.request('DELETE', 'a');
    webSocket.terminate();

    const output = t.app.getOutput();
    expect(output).toContain('"topic":{"id":');
    expect(output).not.toContain('payload"');
    expect(output).not.toContain(JSON.stringify([...Buffer.from('payload')]));
    expect(output).not.toContain(s3.environment.S3_ACCESS_KEY);
    expect(output).not.toContain(s3.environment.S3_SECRET_KEY);
  });

  test('payloads can be removed if there is none', async () => {
    await t.app.request('POST', 'a?persist=true');

    expect(await t.getStatus('PUT', 'a')).toBe(201);
    expect(await t.getStatus('PATCH', 'a?persist=false')).toBe(201);
    expect(await t.getStatus('PATCH', 'a?persist=true')).toBe(201);
    expect(await t.getStatus('DELETE', 'a')).toBe(204);
  });

  test('there is no date without a payload', async () => {
    await t.app.request('POST', 'a?persist=true&expire=60000', '1');

    const { headers } = await t.app.request('PUT', 'a');
    expect(headers.has('last-modified')).toBe(false);
    expect(headers.has('x-tapas-expires-at')).toBe(false);
  });

  test('payloads are not persisted if not asked for', async () => {
    await t.app.request('POST', 'a', '1');

    expect(await t.getBody('a')).toBe('');
    expect(s3.objects.keys().toArray()).toEqual(
      type === 's3' ? ['state.json'] : [],
    );
  });
});

describe.each(['filesystem', 's3'])('with %s', (type) => {
  const t = useApp(() => getEnvironment(type));

  const getState = async () =>
    type === 's3'
      ? String(s3.objects.get('state.json')?.body)
      : readFile(path.join(t.directory, 'state.json'), 'utf8');

  const setState = async (state: string) => {
    if (type === 's3') {
      s3.objects.set('state.json', {
        body: Buffer.from(state),
        lastModified: new Date(),
      });
      return;
    }

    await writeFile(path.join(t.directory, 'state.json'), state);
  };

  test('topics and payloads are still there after a restart', async () => {
    await t.app.request(
      'POST',
      'a/b?persist=true&contentType=text/plain&expire=60000',
      '1',
    );
    await t.app.request('POST', 'c?persist=true');
    await t.restart();

    const { body, headers } = await t.app.request('GET', 'a/b');
    expect(body).toBe('1');
    expect(headers.get('content-type')).toContain('text/plain');
    expect(headers.get('x-tapas-settings')).toContain('expire=60000');
    expect(await t.getStatus('GET', 'c')).toBe(200);
  });

  test('payloads also expire while the application is stopped', async () => {
    await t.app.request('POST', 'a?persist=true&expire=1500', '1');
    await t.app.stop();
    await sleep(1500);
    await t.restart();

    expect(await t.getBody('a')).toBe('');
  });

  test('topics without persistence stay like this after a restart', async () => {
    const { headers } = await t.app.request('POST', 'a');
    expect(headers.get('x-tapas-settings')).toBe('persist=false');
    await t.restart();

    await t.app.request('PUT', 'a', '1');
    expect(await t.getBody('a')).toBe('');
  });

  test('the state is kept if it cannot be restored', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    await t.app.stop();
    const state = await getState();

    await setState(`${state}}`);
    await t.restart();
    expect(await t.getStatus('GET', 'a')).toBe(404);
    await t.app.request('POST', 'b?persist=true', '2');
    await t.app.stop();
    expect(await getState()).toBe(`${state}}`);

    await setState(state);
    await t.restart();
    expect(await t.getBody('a')).toBe('1');
  });

  test('nothing is lost if the application is killed', async () => {
    const paths = Array.from({ length: 20 }, (_, index) => `a/${index}`);
    await Promise.all(
      paths.map((topic) => t.app.request('POST', `${topic}?persist=true`, '1')),
    );
    await t.app.request('PATCH', 'a/1?expire=60000');
    await t.app.request('DELETE', 'a/2');
    await t.restart({}, 'SIGKILL');

    const statuses = await Promise.all(
      paths.map((topic) => t.getStatus('GET', topic)),
    );
    expect(statuses.filter((status) => status === 200)).toHaveLength(19);
    expect(statuses[2]).toBe(404);

    const { headers } = await t.app.request('GET', 'a/1');
    expect(headers.get('x-tapas-settings')).toContain('expire=60000');
  });

  test('topics with an empty path are not restored', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    await t.app.stop();
    const state = JSON.parse(await getState());
    await setState(
      JSON.stringify({ [randomUUID()]: [[], 'text/plain', true, 0], ...state }),
    );
    await t.restart();

    expect(await t.getBody('*')).toBe('1');
    await t.app.stop();
    expect(JSON.parse(await getState())).toEqual(state);
  });

  test('deleted topics are gone after a restart', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    await t.restart();
    await t.app.request('DELETE', 'a');
    await t.restart();

    expect(await t.getStatus('GET', 'a')).toBe(404);
  });
});

describe('files', () => {
  const t = useApp();

  /** without the state */
  const getAmount = async () => {
    const files = await readdir(t.directory);

    return files.filter((file) => file !== 'state.json').length;
  };

  test('are not changed by an upload which is not completed', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    await t.app.sendRaw(
      ['PUT /v1/a HTTP/1.1\r\nhost: a\r\ncontent-length: 9\r\n\r\n234'],
      true,
    );

    await until(async () => (await getAmount()) === 1);
    expect(await t.getBody('a')).toBe('1');
    expect(await t.getStatus('PUT', 'a', '2')).toBe(201);
    expect(await t.getBody('a')).toBe('2');
  });

  test('which cannot be written are an error of the request only', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    await rm(t.directory, { recursive: true });

    expect(await t.getStatus('PUT', 'a', '2')).toBe(500);

    await mkdir(t.directory);
    expect(await t.getStatus('PUT', 'a', '3')).toBe(201);
    expect(await t.getBody('a')).toBe('3');
    expect(t.app.getOutput()).not.toContain('"level":60');
  });
});

describe('S3', () => {
  const t = useApp(() => s3.environment);

  test('errors are errors of the request only', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    s3.setBroken(true);

    expect(await t.getStatus('GET', 'a')).toBe(500);
    expect(await t.getStatus('PUT', 'a', '2')).toBe(500);
    const { webSocket } = await t.app.openWebSocket('a');

    s3.setBroken(false);
    expect(await t.getBody('a')).toBe('1');
    expect(t.app.getOutput()).not.toContain('"level":60');

    webSocket.terminate();
  });
});
