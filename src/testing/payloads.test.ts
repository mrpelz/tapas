import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, test } from '@jest/globals';

import { until, useApp } from './app.js';

describe.each(['tee', 'store-and-forward'])('with %s', (strategy) => {
  // eslint-disable-next-line @typescript-eslint/naming-convention
  const t = useApp(() => ({ FORWARD_STRATEGY: strategy }));

  /** until the application knows that somebody is waiting */
  const waitForRequests = async (amount: number) =>
    until(() => t.app.getOutput().split('"type":"future').length - 1 >= amount);

  test('payloads can be read after they were set', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    expect(await t.getBody('a')).toBe('1');

    await t.app.request('PUT', 'a', '2');
    expect(await t.getBody('a')).toBe('2');
    expect(await t.getBody('a')).toBe('2');
  });

  test('payloads can be big', async () => {
    const payload = 'tapas'.repeat(1_000_000);

    await t.app.request('POST', 'a?persist=true', payload);
    expect((await t.getBody('a')) === payload).toBe(true);
  });

  test('slow clients get everything', async () => {
    const length = 30_000_000;
    await t.app.request('POST', 'a?persist=true', '.'.repeat(length));

    const { body } = await fetch(`http://${t.app.url}/v1/a`);

    let received = 0;
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    for await (const chunk of body!) {
      // the application is done with reading the file long before
      if (received === 0) await sleep(500);
      received += chunk.length;
    }

    expect(received).toBe(length);
  });

  test('payloads can arrive later than the headers', async () => {
    await t.app.request('POST', 'a?persist=true', '1');

    const response = await t.app.sendRaw([
      'PUT /v1/a HTTP/1.1\r\nhost: a\r\ncontent-length: 4\r\n\r\n',
      '23',
      '45',
    ]);
    expect(response).toContain('201');
    expect(await t.getBody('a')).toBe('2345');
  });

  test('payloads need a length', async () => {
    await t.app.request('POST', 'a?persist=true', '1');

    const response = await t.app.sendRaw([
      'PUT /v1/a HTTP/1.1\r\nhost: a\r\ntransfer-encoding: chunked\r\n\r\n',
      '1\r\n2\r\n0\r\n\r\n',
    ]);
    expect(response).toContain('411');
    expect(await t.getBody('a')).toBe('1');
  });

  test('payloads are gone without persistence', async () => {
    await t.app.request('POST', 'a', '1');

    expect(await t.getBody('a')).toBe('');
  });

  test('payloads can be removed', async () => {
    await t.app.request('POST', 'a?persist=true', '1');
    await t.app.request('PUT', 'a');

    expect(await t.getBody('a')).toBe('');
  });

  test('HEAD only has the headers', async () => {
    await t.app.request('POST', 'a?persist=true&contentType=text/plain', '1');

    const { body, headers, status } = await t.app.request('HEAD', 'a');
    expect(status).toBe(200);
    expect(headers.get('content-length')).toBe('1');
    expect(headers.get('content-type')).toContain('text/plain');
    expect(body).toBe('');

    // the request was handled twice, which failed the second time
    expect(t.app.getErrors()).toBe('');
  });

  test('future waits for the next payload, for everybody', async () => {
    await t.app.request('POST', 'a?persist=true', '1');

    const futures = [
      t.getBody('a?type=future'),
      t.getBody('a?type=future'),
      t.getBody('+?type=future'),
    ];
    await waitForRequests(3);
    await t.app.request('PUT', 'a', '2');

    expect(await Promise.all(futures)).toEqual(['2', '2', '2']);
  });

  test('future also gets the removal of a payload, future-non-empty does not', async () => {
    await t.app.request('POST', 'a?persist=true', '1');

    const future = t.getBody('a?type=future');
    const futureNonEmpty = t.getBody('a?type=future-non-empty');
    await waitForRequests(2);

    await t.app.request('PUT', 'a');
    expect(await future).toBe('');

    await t.app.request('PUT', 'a', '2');
    expect(await futureNonEmpty).toBe('2');
  });

  test('non-empty does not wait if there is a payload', async () => {
    await t.app.request('POST', 'a?persist=true', '1');

    expect(await t.getBody('a?type=non-empty')).toBe('1');
    expect(await t.getBody('a?type=persisted')).toBe('1');
  });

  test('opportunistic waits for the topic', async () => {
    const future = t.getBody('a/b?opportunistic=true&type=future-non-empty');
    await waitForRequests(1);

    await t.app.request('POST', 'a/c', '1');
    await t.app.request('POST', 'a/b', '2');

    expect(await future).toBe('2');
  });
});
