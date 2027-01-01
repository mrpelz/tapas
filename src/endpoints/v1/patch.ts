/* eslint-disable @typescript-eslint/naming-convention, new-cap */
import { Router } from 'express';
import validate from 'express-zod-safe';
import z from 'zod';

import { modifyTopic } from '../../controllers/topic/main.js';
import { environment, Expiration, PersistenceType } from '../../environment.js';
import { makeLogger } from '../../logging.js';
import { errorContent, payloadErrors, TopicHeaders } from '../docs.js';
import { getBodyReadable, makeHeaders, ParamsNonWildcard } from '../utils.js';

const logger = makeLogger(import.meta.filename);

export const patch = Router({ mergeParams: true });

const Query = z.object({
  expire:
    environment.PERSISTENCE_TYPE === PersistenceType.NONE
      ? z
          .never(
            `'expire' cannot be used if PERSISTENCE_TYPE is '${PersistenceType.NONE}'`,
          )
          .optional()
      : Expiration.optional().meta({
          description: 'ms after which a persisted payload is discarded',
        }),

  persist:
    environment.PERSISTENCE_TYPE === PersistenceType.NONE
      ? z
          .never(
            `'persist' cannot be used if PERSISTENCE_TYPE is '${PersistenceType.NONE}'`,
          )
          .optional()
      : z.stringbool().optional().meta({
          description:
            'keep the payload so it is available to those who connect later',
        }),
});

export const documentation = {
  bodyContentType: '*/*',
  description:
    'Only changes what is given. The body is a new payload, it can be left out.',
  group: 'topics',
  id: 'changeTopic',
  params: ParamsNonWildcard,
  query: Query,
  responses: {
    201: { description: 'topic was changed', headers: TopicHeaders },
    400: errorContent('invalid path or query parameters, or a static topic'),
    404: errorContent('no topic with this path'),
    ...payloadErrors,
  },
  summary: 'change a topic',
};

const validation = validate({
  params: documentation.params,
  query: documentation.query,
});

patch.use(validation, async (request, response, next) => {
  const { params, query } = request;

  logger.info({ params, query });

  const topic = await modifyTopic(
    params.path,
    query.persist,
    query.expire,
    getBodyReadable(request),
  );

  logger.info({ topic });

  response.set(makeHeaders(topic));
  response.statusCode = 201;
  response.end();

  return next();
});
