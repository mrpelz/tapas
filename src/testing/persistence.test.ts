import { mkdir, readdir, rm } from 'node:fs/promises';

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
    expect(s3.objects.size).toBe(0);
  });
});

describe.each(['filesystem', 's3'])('with %s', (type) => {
  const t = useApp(() => getEnvironment(type));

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
