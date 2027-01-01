/* eslint-disable @typescript-eslint/naming-convention, new-cap */
import { Router } from 'express';
import validate from 'express-zod-safe';

import { removeTopic } from '../../controllers/topic/main.js';
import { makeLogger } from '../../logging.js';
import { errorContent, TopicHeaders } from '../docs.js';
import { makeHeaders, ParamsNonWildcard } from '../utils.js';

const logger = makeLogger(import.meta.filename);

export const delete_ = Router({ mergeParams: true });

export const documentation = {
  group: 'topics',
  id: 'deleteTopic',
  params: ParamsNonWildcard,
  responses: {
    204: { description: 'topic was deleted', headers: TopicHeaders },
    400: errorContent('invalid path, or a static topic'),
    404: errorContent('no topic with this path'),
  },
  summary: 'delete a topic',
};

const validation = validate(documentation);

delete_.use(validation, async ({ params }, response, next) => {
  logger.info({ params });

  const topic = await removeTopic(params.path);

  logger.info({ topic });

  response.set(makeHeaders(topic));
  response.statusCode = 204;
  response.end();

  return next();
});
