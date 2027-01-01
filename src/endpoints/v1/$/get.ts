/* eslint-disable @typescript-eslint/naming-convention, new-cap */
import { Router } from 'express';
import validate from 'express-zod-safe';
import z from 'zod';

import { getConsumerTopic } from '../../../controllers/consumer/main.js';
import { findConsumerByPath } from '../../../controllers/consumer/state.js';
import { makeLogger } from '../../../logging.js';
import { errorContent } from '../../docs.js';
import { ParamsWildcard } from '../../utils.js';
import {
  serializeConsumer,
  SerializedConsumer,
  SerializedTopic,
  serializeTopic,
} from './utils.js';

const logger = makeLogger(import.meta.filename);

export const get = Router({ mergeParams: true });

export const documentation = {
  group: 'topics',
  id: 'getInformation',
  params: ParamsWildcard,
  responses: {
    200: {
      description: 'information, `null` if there is none',
      schema: z.object({
        consumer: SerializedConsumer.nullable(),
        topic: SerializedTopic.nullable(),
      }),
    },
    400: errorContent('invalid path'),
  },
  summary: 'get information about a topic or consumer',
};

const validation = validate(documentation);

get.use(validation, async (request, response) => {
  const { params } = request;

  logger.info({ params });

  const consumer = findConsumerByPath(params.path);
  const topic = getConsumerTopic(params.path);

  logger.info({ consumer });
  logger.info({ topic });

  response.json({
    consumer: serializeConsumer(consumer),
    topic: serializeTopic(topic),
  });
  response.end();
});
