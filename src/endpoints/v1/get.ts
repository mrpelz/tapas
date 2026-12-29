/* eslint-disable new-cap */
import { Readable } from 'node:stream';

import { Router } from 'express';
import validate from 'express-zod-safe';
import z from 'zod';

import { getConsumerPayload } from '../../controllers/consumer/main.js';
import { GetPayloadType } from '../../controllers/topic/topic.js';
import { environment } from '../../environment.js';
import { makeLogger } from '../../logging.js';
import { awaitEnd, piggybackReadable } from '../../utils.js';
import { makeHeaders, ParamsWildcard } from '../utils.js';

const logger = makeLogger(import.meta.filename);

export const get = Router({ mergeParams: true });

export const Query = z.object({
  opportunistic: environment.ALLOW_OPPORTUNISTIC_CONNECTIONS
    ? z.stringbool().default(false)
    : z
        .never(
          String.raw`'ALLOW_OPPORTUNISTIC_CONNECTIONS' is false, cannot use opportunistic`,
        )
        .optional(),
  type: environment.ALLOW_OPPORTUNISTIC_CONNECTIONS
    ? z.enum(GetPayloadType).default(GetPayloadType.ALL)
    : z
        .literal(
          GetPayloadType.ALL,
          String.raw`'ALLOW_OPPORTUNISTIC_CONNECTIONS' is false, type must be 'all'`,
        )
        .default(GetPayloadType.ALL),
});

const validation = validate({
  params: ParamsWildcard,
  query: Query,
});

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
