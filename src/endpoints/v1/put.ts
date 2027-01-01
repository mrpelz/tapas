/* eslint-disable @typescript-eslint/naming-convention, new-cap */
import { Router } from 'express';
import validate from 'express-zod-safe';
import z from 'zod';

import { setTopicPayload } from '../../controllers/topic/main.js';
import { makeLogger } from '../../logging.js';
import { errorContent, payloadErrors, TopicHeaders } from '../docs.js';
import { getBodyReadable, makeHeaders, ParamsNonWildcard } from '../utils.js';

const logger = makeLogger(import.meta.filename);

export const put = Router({ mergeParams: true });

const Query = z.object({
  wait: z.stringbool().default(false).meta({
    description:
      'if another payload is being uploaded, wait for it instead of responding with 503',
  }),
});

export const documentation = {
  bodyContentType: '*/*',
  group: 'payloads',
  id: 'publishPayload',
  params: ParamsNonWildcard,
  query: Query,
  responses: {
    201: { description: 'payload was published', headers: TopicHeaders },
    400: errorContent('invalid path or query parameters'),
    404: errorContent('no topic with this path'),
    ...payloadErrors,
  },
  summary: 'publish a payload',
};

const validation = validate({
  params: documentation.params,
  query: documentation.query,
});

put.use(validation, async (request, response, next) => {
  const { params, query } = request;

  logger.info({ params, query });

  const topic = await setTopicPayload(
    params.path,
    getBodyReadable(request),
    query.wait,
  );

  logger.info({ topic });

  response.set(makeHeaders(topic));
  response.statusCode = 201;
  response.end();

  return next();
});
