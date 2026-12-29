import { expect, test } from '@jest/globals';

import { useApp } from './app.js';

const t = useApp();

const TOPICS = [
  'this/is/a/test',
  'this/is/a/test/1',
  'this/is/a/test/2',
  'this/isnt/a/test',
  'this/foo',
  'bar',
];

/** the paths of the topics which a consumer of this path gets */
const getMatches = async (path: string) => {
  const { webSocket } = await t.app.openWebSocket(`${path}?opportunistic=true`);
  const { consumer } = JSON.parse(await t.getBody(`$/${path}`));
  webSocket.terminate();

  return consumer.topics.map(({ path: path_ }: { path: string[] }) =>
    path_.join('/'),
  );
};

test('wildcard paths match as described in the README', async () => {
  for (const topic of TOPICS) {
    // eslint-disable-next-line no-await-in-loop
    await t.app.request('POST', topic);
  }

  expect(await getMatches('this/is/a/test')).toEqual(['this/is/a/test']);
  expect(await getMatches('this/is/a/test/2')).toEqual(['this/is/a/test/2']);
  expect(await getMatches('this/+/a/test')).toEqual([
    'this/is/a/test',
    'this/isnt/a/test',
  ]);
  expect(await getMatches('this/is/a/test/*')).toEqual([
    'this/is/a/test/1',
    'this/is/a/test/2',
  ]);
  expect(await getMatches('this/+/a/test/*')).toEqual([
    'this/is/a/test/1',
    'this/is/a/test/2',
  ]);
  expect(await getMatches('this/+/a/test*')).toEqual([
    'this/is/a/test',
    'this/is/a/test/1',
    'this/is/a/test/2',
    'this/isnt/a/test',
  ]);
  expect(await getMatches('this/+')).toEqual(['this/foo']);
  expect(await getMatches('*')).toEqual(TOPICS);

  // not in the README, but follows from it
  expect(await getMatches('this/fo*')).toEqual([]);
  expect(await getMatches('bar/+*')).toEqual([]);
  expect(await getMatches('this/+*')).toEqual(TOPICS.slice(0, 5));
});

test('consumers without a match are not found', async () => {
  expect(await t.getStatus('GET', 'a/+')).toBe(404);
  expect(await t.getStatus('GET', '*')).toBe(404);
});
