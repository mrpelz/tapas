/* eslint-disable new-cap */
import { Router } from 'express';
import validate from 'express-zod-safe';

import { getConsumerPayload } from '../../controllers/consumer/main.js';
import { makeLogger } from '../../logging.js';
import { makeHeaders } from '../utils.js';
import { documentation } from './get.js';

const logger = makeLogger(import.meta.filename);

export const head = Router({ mergeParams: true });

const validation = validate(documentation);

head.use(validation, async (request, response) => {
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

  // nobody else reads it to the end, which closes the file
  stream?.once('error', (error) => logger.warn(error));
  stream?.resume();

  logger.info({ topic });

  response.set(makeHeaders(topic));
  response.setHeader('content-length', length ?? 0);
  // not followed by 'next', which would go on with 'get'
  response.end();
});
