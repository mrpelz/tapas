/* eslint-disable @typescript-eslint/naming-convention */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, test } from '@jest/globals';

import { startApp, useApp } from './app.js';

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

  test('has all topics with ALLOW_DYNAMIC_TOPICS=false', async () => {
    await setTopicsFile({ ALLOW_DYNAMIC_TOPICS: 'false' });

    expect(await t.getStatus('PUT', 'a/b', '1')).toBe(201);
    expect(await t.getStatus('POST', 'c')).toBe(405);
    expect(await t.getStatus('PATCH', 'a/b?expire=1000')).toBe(405);
    expect(await t.getStatus('DELETE', 'a/b')).toBe(405);
  });
});
