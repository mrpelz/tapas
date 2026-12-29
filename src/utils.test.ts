import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';

import { describe, expect, test } from '@jest/globals';

import {
  abortOnLengthExceeeded,
  awaitEnd,
  createReadableFromValue,
  piggybackReadable,
  websocketDataLength,
} from './utils.js';

describe('awaitEnd', () => {
  test('resolves at the end', async () => {
    const readable = Readable.from(['1']);
    const end = awaitEnd(readable);
    readable.resume();

    await expect(end).resolves.toBeUndefined();
  });

  test('rejects with the error of the stream', async () => {
    const readable = createReadableFromValue('1');
    const end = awaitEnd(readable);
    readable.destroy(new Error('test'));

    await expect(end).rejects.toThrow('test');
  });
});

describe('abortOnLengthExceeeded', () => {
  test('lets the announced length pass', async () => {
    const readable = createReadableFromValue(Buffer.from('12'));
    abortOnLengthExceeeded(readable, 2);

    expect(await text(readable)).toBe('12');
  });

  test('stops everything longer', async () => {
    const readable = createReadableFromValue(Buffer.from('123'));
    abortOnLengthExceeeded(readable, 2);

    await expect(text(readable)).rejects.toThrow('exceeded set length of 2');
  });
});

describe('piggybackReadable', () => {
  test('has the same data as the original', async () => {
    const readable = createReadableFromValue(Buffer.from('123'));
    const tees = [piggybackReadable(readable), piggybackReadable(readable)];

    expect(await Promise.all(tees.map((tee) => text(tee as Readable)))).toEqual(
      ['123', '123'],
    );
  });

  test('ends early if the original does', async () => {
    const readable = createReadableFromValue(Buffer.from('123'));
    const tee = piggybackReadable(readable) as Readable;
    readable.destroy();

    await expect(text(tee)).rejects.toThrow('Premature close');
  });

  test('is nothing without an original', () => {
    expect(piggybackReadable()).toBeUndefined();
  });
});

test('websocketDataLength is the length in bytes', () => {
  expect(websocketDataLength(Buffer.from('ä'))).toBe(2);
  expect(websocketDataLength(new ArrayBuffer(3))).toBe(3);
  expect(websocketDataLength([Buffer.from('1'), Buffer.from('23')])).toBe(3);
});
