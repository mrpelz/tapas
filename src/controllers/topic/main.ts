import { randomUUID } from 'node:crypto';

import { safeAsync } from '@mrpelz/misc-utils/async';
import { ReadOnlyNullState } from '@mrpelz/observable/state';
import z from 'zod';

import {
  BadRequestError,
  ConflictError,
  InternalServerError,
  MethodNotAllowedError,
  NotFoundError,
} from '../../endpoints/error.js';
import {
  ContentType,
  environment,
  Expiration,
  PersistenceType,
} from '../../environment.js';
import { makeLogger } from '../../logging.js';
import { matchConsumerToTopic } from '../consumer/state.js';
import { PersistenceFilesystem } from '../persistence/filesystem.js';
import { PersistenceMemory } from '../persistence/main.js';
import { PersistenceS3 } from '../persistence/s3.js';
import { findTopicById, findTopicByPath, saveSate, topics } from './state.js';
import {
  GetPayloadType,
  GetPayloadTypeStreamable,
  ReadableStreamWithLength,
  Topic,
  TopicId,
  TopicPath,
} from './topic.js';

const _logger = makeLogger(import.meta.filename);

export const getTopic = (topicPath: z.infer<typeof TopicPath>): Topic => {
  try {
    const topic = findTopicByPath(topicPath);
    if (!topic) {
      throw new NotFoundError(
        `topic with path '${topicPath.join('.')}' does not exist`,
      );
    }

    return topic;
  } catch (error) {
    throw new InternalServerError(
      `failed to get topic\n  ${error instanceof Error ? error.message : ''}`,
      { cause: error },
    );
  }
};

export const addTopic = async (
  topicPath: z.infer<typeof TopicPath>,
  contentType: z.infer<typeof ContentType>,
  topicId: z.infer<typeof TopicId> = randomUUID(),
  persistence?: boolean,
  expiration?: z.infer<typeof Expiration>,
  isReadOnly?: boolean,
  body?: ReadableStreamWithLength,
): Promise<Topic> => {
  try {
    if (findTopicById(topicId)) {
      throw new ConflictError(`topic with ID '${topicId}' already exists`);
    }

    if (findTopicByPath(topicPath)) {
      throw new ConflictError(
        `topic with path '${topicPath.join('.')}' already exists`,
      );
    }

    const persistenceInstance = (() => {
      if (!persistence) return undefined;

      switch (environment.PERSISTENCE_TYPE) {
        case PersistenceType.MEMORY: {
          return new PersistenceMemory(expiration);
        }
        case PersistenceType.FILESYSTEM: {
          return new PersistenceFilesystem(topicId, expiration);
        }
        case PersistenceType.S3: {
          return new PersistenceS3(topicId, expiration);
        }
        default: {
          return undefined;
        }
      }
    })();

    const topic = new Topic(
      topicId,
      topicPath,
      contentType,
      persistenceInstance,
      isReadOnly,
    );

    topics.add(topic);
    matchConsumerToTopic.trigger();

    // not awaited here, the body must be read without a delay
    const saved = isReadOnly ? undefined : saveSate();

    if (body) {
      const [error] = await safeAsync(topic.setPayload(body));

      // only ephemeral topics are read-only and have a payload from the start,
      // which is published now
      if (isReadOnly) {
        topics.delete(topic);
        matchConsumerToTopic.trigger();
      }

      if (error) throw error;
    }

    await saved;

    return topic;
  } catch (error) {
    throw new InternalServerError(
      `failed to add topic\n  ${error instanceof Error ? error.message : ''}`,
      { cause: error },
    );
  }
};

export const modifyTopic = async (
  topicPath: z.infer<typeof TopicPath>,
  persistence?: boolean,
  expiration?: z.infer<typeof Expiration>,
  body?: ReadableStreamWithLength,
): Promise<Topic> => {
  try {
    if (!environment.ALLOW_DYNAMIC_TOPICS) {
      throw new MethodNotAllowedError(
        String.raw`'ALLOW_DYNAMIC_TOPICS' is false`,
      );
    }

    const topic = findTopicByPath(topicPath);
    if (!topic) {
      throw new NotFoundError(
        `topic with path '${topicPath.join('.')}' does not exist`,
      );
    }

    if (topic.isReadOnly) {
      throw new BadRequestError(
        `topic with ID '${topic.id}' is static, cannot be altered`,
      );
    }

    if (persistence === true && !topic.persistence.value) {
      topic.persistence.set(
        (() => {
          switch (environment.PERSISTENCE_TYPE) {
            case PersistenceType.MEMORY: {
              return new PersistenceMemory(expiration);
            }
            case PersistenceType.FILESYSTEM: {
              return new PersistenceFilesystem(topic.id, expiration);
            }
            case PersistenceType.S3: {
              return new PersistenceS3(topic.id, expiration);
            }
            default: {
              return undefined;
            }
          }
        })(),
      );
    } else if (persistence === false) {
      const [error] = await safeAsync(topic.persistence.value?.set(undefined));
      if (error) throw error;

      topic.persistence.set(undefined);
    }

    if (topic.persistence.value && expiration !== undefined) {
      topic.persistence.value.expiration.set(
        expiration === 0 ? undefined : expiration,
      );
    }

    const saved = saveSate();

    if (body) {
      const [error] = await safeAsync(topic.setPayload(body));
      if (error) throw error;
    }

    await saved;

    return topic;
  } catch (error) {
    throw new InternalServerError(
      `failed to modify topic\n  ${error instanceof Error ? error.message : ''}`,
      { cause: error },
    );
  }
};

export const getTopicPayload = async (
  topicPath: z.infer<typeof TopicPath>,
  type: GetPayloadType,
  abort?: AbortController,
): Promise<[Topic, ReadableStreamWithLength | undefined]> => {
  try {
    const topic = findTopicByPath(topicPath);
    if (!topic) {
      throw new NotFoundError(
        `topic with path '${topicPath.join('.')}' does not exist`,
      );
    }

    const [error, payload] = await safeAsync(topic.getPayload(type, abort));
    if (error) throw error;

    return [topic, payload];
  } catch (error) {
    abort?.abort();

    throw new InternalServerError(
      `failed to get topic payload\n  ${error instanceof Error ? error.message : ''}`,
      { cause: error },
    );
  }
};

export const streamTopicPayloads = (
  topicPath: z.infer<typeof TopicPath>,
  type: GetPayloadTypeStreamable,
  abort?: AbortController,
): [Topic, ReadOnlyNullState<ReadableStreamWithLength | undefined>] => {
  try {
    const topic = findTopicByPath(topicPath);
    if (!topic) {
      throw new NotFoundError(
        `topic with path '${topicPath.join('.')}' does not exist`,
      );
    }

    return [topic, topic.streamPayloads(type, abort)];
  } catch (error) {
    abort?.abort();

    throw new InternalServerError(
      `failed to stream topic payloads\n  ${error instanceof Error ? error.message : ''}`,
      { cause: error },
    );
  }
};

export const setTopicPayload = async (
  topicPath: z.infer<typeof TopicPath>,
  body?: ReadableStreamWithLength,
  wait?: boolean,
): Promise<Topic> => {
  try {
    const topic = findTopicByPath(topicPath);
    if (!topic) {
      throw new NotFoundError(
        `topic with path '${topicPath.join('.')}' does not exist`,
      );
    }

    const [error] = await safeAsync(topic.setPayload(body, wait));
    if (error) throw error;

    return topic;
  } catch (error) {
    throw new InternalServerError(
      `failed to set topic payload\n  ${error instanceof Error ? error.message : ''}`,
      { cause: error },
    );
  }
};

export const removeTopic = async (
  topicPath: z.infer<typeof TopicPath>,
): Promise<Topic> => {
  try {
    if (!environment.ALLOW_DYNAMIC_TOPICS) {
      throw new MethodNotAllowedError(
        String.raw`'ALLOW_DYNAMIC_TOPICS' is false`,
      );
    }

    const topic = findTopicByPath(topicPath);
    if (!topic) {
      throw new NotFoundError(
        `topic with path '${topicPath.join('.')}' does not exist`,
      );
    }

    if (topic.isReadOnly) {
      throw new BadRequestError(
        `topic with ID '${topic.id}' is static, cannot be removed`,
      );
    }

    const [error] = await safeAsync(topic.setPayload(undefined));
    if (error) throw error;

    topics.delete(topic);
    matchConsumerToTopic.trigger();

    await saveSate();

    return topic;
  } catch (error) {
    throw new InternalServerError(
      `failed to remove topic\n  ${error instanceof Error ? error.message : ''}`,
      { cause: error },
    );
  }
};
