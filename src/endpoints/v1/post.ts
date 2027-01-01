/* eslint-disable @typescript-eslint/naming-convention, new-cap */
import { Router } from 'express';
import validate from 'express-zod-safe';
import z from 'zod';

import { addTopic } from '../../controllers/topic/main.js';
import {
  ContentType,
  environment,
  Expiration,
  PersistenceType,
} from '../../environment.js';
import { makeLogger } from '../../logging.js';
import { errorContent, payloadErrors, TopicHeaders } from '../docs.js';
import { BadRequestError, MethodNotAllowedError } from '../error.js';
import { getBodyReadable, makeHeaders, ParamsNewTopic } from '../utils.js';

const logger = makeLogger(import.meta.filename);

export const post = Router({ mergeParams: true });

const Query = z.object({
  contentType: ContentType.default(environment.FALLBACK_CONTENT_TYPE).meta({
    description: 'content type all payloads of the topic are delivered with',
  }),
  ephemeral: environment.ALLOW_EPHEMERAL_TOPICS
    ? z.stringbool().default(false).meta({
        description:
          'publish a single payload, which is required then, and delete the topic again',
      })
    : z
        .never(
          String.raw`'ephemeral' cannot be used if ALLOW_EPHEMERAL_TOPICS is false`,
        )
        .optional(),
  expire:
    /* eslint-disable prettier/prettier */
    environment.PERSISTENCE_TYPE === PersistenceType.NONE
      ? z.never(
          `'expire' cannot be used if PERSISTENCE_TYPE is '${PersistenceType.NONE}'`,
        ).optional()
      : (environment.FALLBACK_EXPIRATION === undefined
        ? Expiration
        : Expiration.default(environment.FALLBACK_EXPIRATION)
      ).meta({ description: 'ms after which a persisted payload is discarded' }),
    /* eslint-enable prettier/prettier */
  persist:
    environment.PERSISTENCE_TYPE === PersistenceType.NONE
      ? z
          .never(
            `'persist' cannot be used if PERSISTENCE_TYPE is '${PersistenceType.NONE}'`,
          )
          .optional()
      : z.stringbool().default(false).meta({
          description:
            'keep the payload so it is available to those who connect later',
        }),
});

export const documentation = {
  bodyContentType: '*/*',
  description: 'The body is the first payload, it can be left out.',
  group: 'topics',
  id: 'createTopic',
  params: ParamsNewTopic,
  query: Query,
  responses: {
    201: { description: 'topic was created', headers: TopicHeaders },
    400: errorContent('invalid path or query parameters'),
    409: errorContent('there is a topic with this path already'),
    ...payloadErrors,
  },
  summary: 'create a topic',
};

const validation = validate({
  params: documentation.params,
  query: documentation.query,
});

post.use(validation, async (request, response, next) => {
  const { params, query } = request;

  logger.info({ params, query });

  if (!environment.ALLOW_DYNAMIC_TOPICS) {
    throw new MethodNotAllowedError(
      String.raw`'ALLOW_DYNAMIC_TOPICS' is false, cannot post topic`,
    );
  }

  const bodyReadable = getBodyReadable(request);

  if (query.ephemeral && !bodyReadable) {
    throw new BadRequestError(
      String.raw`'ephemeral' topics need to supply payload body`,
    );
  }

  const topic = await addTopic(
    params.path,
    query.contentType,
    undefined,
    // ephemeral topics never persist their payload
    query.persist && !query.ephemeral,
    query.expire,
    query.ephemeral,
    bodyReadable,
  );

  logger.info({ topic });

  response.set(makeHeaders(topic));
  response.statusCode = 201;
  response.end();

  return next();
});
