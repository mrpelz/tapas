import { existsSync } from 'node:fs';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { safeAsync } from '@mrpelz/misc-utils/async';
import { arrayCompare } from '@mrpelz/misc-utils/data';
import z from 'zod';

import {
  ContentType,
  environment,
  Expiration,
  PersistenceType,
} from '../../environment.js';
import { makeLogger } from '../../logging.js';
import { directory } from '../persistence/filesystem.js';
import { s3client } from '../persistence/s3.js';
import { addTopic } from './main.js';
import {
  isReservedPath,
  RESERVED_LEVEL,
  type Topic,
  TopicId,
  TopicPath,
} from './topic.js';

const logger = makeLogger(import.meta.filename);

const STATE_FILE = 'state.json';

const SerializedStateElement = z.tuple([
  TopicPath,
  ContentType,
  z.boolean(),
  z.union([z.literal(0), Expiration]),
]);
const SerializedState = z.record(TopicId, SerializedStateElement);

const stateFilePath =
  environment.PERSISTENCE_TYPE === PersistenceType.FILESYSTEM && directory
    ? path.join(directory, STATE_FILE)
    : undefined;

if (stateFilePath) {
  logger.info(`using state file '${stateFilePath}'`);
}

const topicsFilePath = environment.TOPICS_FILE
  ? path.resolve(process.cwd(), environment.TOPICS_FILE)
  : undefined;

if (topicsFilePath) {
  logger.info(`using topics file '${topicsFilePath}'`);
}

export const topics = new Set<Topic>();

/** the stored state must not be overwritten before */
let isRestored = false;

export const findTopicByPath = (
  topicPath: z.infer<typeof TopicPath>,
): Topic | undefined => {
  for (const topic of topics) {
    if (arrayCompare(topic.path, topicPath)) return topic;
  }

  return undefined;
};

export const findTopicById = (
  topicId: z.infer<typeof TopicId>,
): Topic | undefined => {
  for (const topic of topics) {
    if (topic.id === topicId) return topic;
  }

  return undefined;
};

export const loadTopicsFile = async (): Promise<void> => {
  try {
    if (!topicsFilePath) return;
    if (!existsSync(topicsFilePath)) {
      throw new Error(`topics file '${topicsFilePath}' doesn’t exist`);
    }

    const [error, payload] = await safeAsync(readFile(topicsFilePath, 'utf8'));
    if (error) throw error;

    if (payload.trim().length === 0) return;

    const stored = SerializedState.parse(JSON.parse(payload));

    for (const [
      topicId,
      [topicPath, contentType, persist, expiration],
    ] of Object.entries(stored)) {
      if (isReservedPath(topicPath)) {
        logger.error(
          new Error(
            `topic '${topicId}' must not have a path starting with '${RESERVED_LEVEL}'`,
          ),
        );
        continue;
      }

      // eslint-disable-next-line no-await-in-loop
      const [error_] = await safeAsync(
        addTopic(
          topicPath,
          contentType,
          topicId,
          persist,
          expiration || undefined,
          true,
        ),
      );
      if (error_) logger.error(error_);
    }
  } catch (error) {
    logger.error(
      new Error(
        `failed to load topics file\n  ${error instanceof Error ? error.message : ''}`,
        { cause: error },
      ),
    );

    return;
  }

  logger.info('loaded topics file');
};

export const restoreState = async (): Promise<void> => {
  try {
    if (!environment.ALLOW_DYNAMIC_TOPICS) {
      // no need to restore state if dynamic topics are not allowed
      logger.info('dynamic topics are not allowed, not restoring state');

      return;
    }

    const [error, stored] = await safeAsync(
      (async () => {
        if (environment.PERSISTENCE_TYPE === PersistenceType.FILESYSTEM) {
          if (!stateFilePath) return undefined;
          if (!existsSync(stateFilePath)) return undefined;

          const payload = await readFile(stateFilePath, 'utf8');
          if (payload.trim().length === 0) return undefined;

          return JSON.parse(payload);
        }

        if (environment.PERSISTENCE_TYPE === PersistenceType.S3) {
          const exists = await s3client?.exists(STATE_FILE);
          if (!exists) return undefined;

          const response = await s3client?.getObject(STATE_FILE);
          if (!response) return undefined;

          return response.json();
        }

        return undefined;
      })(),
    );
    if (error) throw error;

    if (!stored) {
      isRestored = true;
      logger.info('restored state is empty');

      return;
    }

    for (const [
      topicId,
      [topicPath, contentType, persist, expiration],
    ] of Object.entries(SerializedState.parse(stored))) {
      if (topicPath.length === 0) {
        // earlier versions added them, but could not use or delete them
        logger.warn(`not restoring topic '${topicId}' with an empty path`);
        continue;
      }

      // e.g. if the topics file has one with the same path by now
      // eslint-disable-next-line no-await-in-loop
      const [error_] = await safeAsync(
        addTopic(
          topicPath,
          contentType,
          topicId,
          persist,
          expiration || undefined,
        ),
      );
      if (error_) logger.error(error_);
    }
  } catch (error) {
    logger.error(
      new Error(
        `failed to restore state, it is not saved until the next start\n  ${error instanceof Error ? error.message : ''}`,
        { cause: error },
      ),
    );

    return;
  }

  isRestored = true;
  logger.info('restored state');
};

const writeState = async (): Promise<void> => {
  try {
    if (!environment.ALLOW_DYNAMIC_TOPICS) {
      // no need to save state file if dynamic topics are not allowed
      logger.info('dynamic topics are not allowed, not saving state file');

      return;
    }

    const storable = topics
      .values()
      .filter((topic) => !topic.isReadOnly)
      .map(
        (topic) =>
          [
            topic.id,
            [
              topic.path,
              topic.contentType,
              Boolean(topic.persistence.value),
              topic.persistence.value?.expiration.value ?? 0,
            ],
          ] as const,
      )
      .toArray();

    const payload =
      storable.length > 0
        ? JSON.stringify(Object.fromEntries(storable), undefined, 2)
        : undefined;

    if (environment.PERSISTENCE_TYPE === PersistenceType.FILESYSTEM) {
      if (!stateFilePath) return;
      if (!payload && !existsSync(stateFilePath)) return;

      const [error] = await safeAsync(
        payload
          ? // there is always a complete file, even if the power fails
            writeFile(`${stateFilePath}.tmp`, `${payload}\n`, {
              encoding: 'utf8',
              flush: true,
            }).then(() => rename(`${stateFilePath}.tmp`, stateFilePath))
          : unlink(stateFilePath),
      );
      if (error) throw error;
    }

    if (environment.PERSISTENCE_TYPE === PersistenceType.S3) {
      if (payload) {
        const [error] = await safeAsync(
          s3client?.putObject(STATE_FILE, payload),
        );
        if (error) throw error;
      } else {
        const [error0, exists] = await safeAsync(s3client?.exists(STATE_FILE));
        if (error0) throw error0;
        if (!exists) return;

        const [error1] = await safeAsync(s3client?.deleteObject(STATE_FILE));
        if (error1) throw error1;
      }
    }
  } catch (error) {
    logger.error(
      new Error(
        `failed to save state\n  ${error instanceof Error ? error.message : ''}`,
        { cause: error },
      ),
    );

    return;
  }

  logger.info('saved state');
};

let lastSave: Promise<void> = Promise.resolve();
let nextSave: Promise<void> | undefined;

/** one save after the other, resolves when everything until now is saved */
export const saveSate = async (): Promise<void> => {
  if (!isRestored) {
    logger.info('state was not restored, not saving it');

    return;
  }

  // one that has not begun yet will include the latest changes
  nextSave ??= lastSave.then(() => {
    nextSave = undefined;

    return writeState();
  });
  lastSave = nextSave;

  await nextSave;
};
