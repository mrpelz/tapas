/* eslint-disable @typescript-eslint/explicit-module-boundary-types */

import z from 'zod';

import { Consumer } from '../../../controllers/consumer/consumer.js';
import { Topic } from '../../../controllers/topic/topic.js';
import { makeLogger } from '../../../logging.js';

const _logger = makeLogger(import.meta.filename);

export const SerializedTopic = z
  .object({
    contentType: z.string(),
    id: z.uuid(),
    isReadOnly: z
      .boolean()
      .meta({ description: 'static and ephemeral topics cannot be changed' }),
    path: z.array(z.string()),
  })
  .meta({ id: 'Topic' });

export const SerializedConsumer = z
  .object({
    path: z.array(z.string()),
    topics: z
      .array(SerializedTopic)
      .meta({ description: 'topics which match the path' }),
  })
  .meta({ id: 'Consumer' });

export const serializeTopic = (topic?: Topic) =>
  topic
    ? {
        contentType: topic.contentType,
        id: topic.id,
        isReadOnly: topic.isReadOnly,
        path: topic.path,
      }
    : null;

export const serializeConsumer = (consumer?: Consumer) =>
  consumer
    ? {
        path: consumer.path,
        topics: consumer.topics.value.map((topic) => serializeTopic(topic)),
      }
    : null;
