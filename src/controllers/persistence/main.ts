import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';

import {
  Observable,
  ProxyObservable,
  ReadOnlyObservable,
} from '@mrpelz/observable';
import z from 'zod';

import { environment, Expiration, PersistenceType } from '../../environment.js';
import { makeLogger } from '../../logging.js';
import { createReadableFromValue } from '../../utils.js';
import { ReadableStreamWithLength } from '../topic/topic.js';
import { type PersistenceFilesystem } from './filesystem.js';
import { PersistenceS3 } from './s3.js';

const logger = makeLogger(import.meta.filename);

export class Persistence {
  protected readonly _expiresAt = new Observable<Date | undefined>(undefined);
  protected readonly _lastModified = new Observable<Date | undefined>(
    undefined,
  );

  readonly expiration = new Observable<z.infer<typeof Expiration>>(undefined);
  readonly expiresAt = new ReadOnlyObservable(this._expiresAt);
  readonly lastModified = new ReadOnlyObservable(this._lastModified);

  /** `lastModified` of a payload from before the start is known */
  loaded: Promise<void> = Promise.resolve();

  constructor(expiration: z.infer<typeof Expiration>) {
    try {
      if (environment.PERSISTENCE_TYPE === PersistenceType.NONE) {
        throw new Error(
          `Persistence cannot be used if PERSISTENCE_TYPE is '${PersistenceType.NONE}'`,
        );
      }
    } catch (error) {
      throw new Error(
        `failed to construct Persistence\n  ${error instanceof Error ? error.message : ''}`,
        { cause: error },
      );
    }

    this.expiration.set(expiration);

    this._expiresAt.set(this._getExpiration());
    this.expiration.observe(() => this._expiresAt.set(this._getExpiration()));
    this._lastModified.observe(() =>
      this._expiresAt.set(this._getExpiration()),
    );

    logger.info('constructed Persistence');
  }

  /** the payload is not to be used anymore and can be removed */
  get isExpired(): boolean {
    const { value: expiresAt } = this._expiresAt;

    return expiresAt !== undefined && expiresAt.getTime() <= Date.now();
  }

  private _getExpiration() {
    if (!this.expiration.value) return undefined;
    if (!this._lastModified.value) return undefined;

    const result = new Date();
    result.setTime(this._lastModified.value.getTime() + this.expiration.value);

    return result;
  }
}

/** `setTimeout` cannot wait longer, about 25 days */
const MAX_TIMEOUT = 2 ** 31 - 1;

export class PersistenceMemory extends Persistence {
  private static _proxyGet(input: Buffer | undefined) {
    return input;
  }

  private _expirationTimeout?: NodeJS.Timeout;
  private readonly _payload = new Observable<Buffer | undefined>(undefined);

  private _deduplicatedPayload = new ProxyObservable(
    this._payload,
    PersistenceMemory._proxyGet,
    (input) => {
      if (input === this._payload.value) return ProxyObservable.doNotSet;
      if (
        this._payload.value &&
        input &&
        input.compare(this._payload.value) === 0
      ) {
        return ProxyObservable.doNotSet;
      }

      return input;
    },
  );

  constructor(expiration: z.infer<typeof Expiration>) {
    super(expiration);
    this._expiresAt.observe(() => this._startExpiration());

    logger.info('constructed PersistenceMemory');
  }

  get stream(): Promise<ReadableStreamWithLength | undefined> {
    return (async () => {
      if (!this._deduplicatedPayload.value) return undefined;

      const stream = createReadableFromValue(this._deduplicatedPayload.value);

      return {
        length: this._deduplicatedPayload.value.length,
        stream,
      };
    })();
  }

  /** removes the payload in time, to free the memory */
  private _startExpiration() {
    clearTimeout(this._expirationTimeout);

    const { value: expiresAt } = this._expiresAt;
    if (!expiresAt) return;

    this._expirationTimeout = setTimeout(
      () => {
        if (this.isExpired) {
          this.set(undefined);
          return;
        }

        this._startExpiration();
      },
      Math.min(Math.max(expiresAt.getTime() - Date.now(), 0), MAX_TIMEOUT),
    );
  }

  async set(value: Readable | undefined): Promise<void> {
    const payload = value ? await buffer(value) : undefined;

    this._deduplicatedPayload.set(payload);
    // also if the payload is the same as before, it is valid for longer now
    this._lastModified.set(payload ? new Date() : undefined);
  }
}

export type TPersistence =
  PersistenceMemory | PersistenceFilesystem | PersistenceS3;
