/* eslint-disable @typescript-eslint/naming-convention, new-cap */
import { Readable } from 'node:stream';

import { Router } from 'express';
import validate from 'express-zod-safe';
import z from 'zod';

import { getConsumerPayload } from '../../controllers/consumer/main.js';
import { GetPayloadType } from '../../controllers/topic/topic.js';
import { environment } from '../../environment.js';
import { makeLogger } from '../../logging.js';
import { awaitEnd, piggybackReadable } from '../../utils.js';
import { errorContent, TopicHeaders } from '../docs.js';
import { makeHeaders, ParamsWildcard } from '../utils.js';

const logger = makeLogger(import.meta.filename);

export const get = Router({ mergeParams: true });

export const OPPORTUNISTIC =
  'if nothing matches the path yet, wait for a topic which does instead of responding with 404';

const Query = z.object({
  opportunistic: environment.ALLOW_OPPORTUNISTIC_CONNECTIONS
    ? z.stringbool().default(false).meta({ description: OPPORTUNISTIC })
    : z
        .never(
          String.raw`'ALLOW_OPPORTUNISTIC_CONNECTIONS' is false, cannot use opportunistic`,
        )
        .optional(),
  type: environment.ALLOW_OPPORTUNISTIC_CONNECTIONS
    ? z.enum(GetPayloadType).default(GetPayloadType.ALL).meta({
        description:
          '`all`: current payload, empty if there is none; `non-empty`: waits for one if there is none; `future`: waits for the next one; `future-non-empty`: waits for the next one which is not empty; `persisted`: persisted payload, empty if there is none',
      })
    : z
        .literal(
          GetPayloadType.ALL,
          String.raw`'ALLOW_OPPORTUNISTIC_CONNECTIONS' is false, type must be 'all'`,
        )
        .default(GetPayloadType.ALL),
});

/** shared with HEAD, which only differs in leaving out the payload */
export const documentation = {
  group: 'payloads',
  id: 'getPayload',
  params: ParamsWildcard,
  query: Query,
  responses: {
    200: {
      contentType: '*/*',
      description:
        'payload with the content type of its topic, also if it is empty',
      headers: TopicHeaders,
    },
    400: errorContent('invalid path or query parameters'),
    404: errorContent('nothing matches the path'),
  },
  summary: 'get a payload',
};

const validation = validate(documentation);

get.use(validation, async (request, response, next) => {
  const { params, query } = request;

  logger.info({ params, query });

  const abort = new AbortController();
  request.addListener('aborted', () => abort.abort());

  const [topic, { length = undefined, stream = undefined } = {}] =
    await getConsumerPayload(
      params.path,
      query.opportunistic,
      query.type,
      abort,
    );

  const tee = piggybackReadable(stream);

  logger.info({ topic });

  response.set(makeHeaders(topic));
  response.setHeader('content-length', length ?? 0);

  if (tee instanceof Readable) {
    tee.pipe(response, { end: true });

    await awaitEnd(tee);
    response.end();
  } else {
    response.end();
  }

  return next();
});
