/* eslint-disable @typescript-eslint/naming-convention */
import {
  Content,
  describeRoute,
  findProblems,
  makeAsyncApi,
  makeOpenApi,
} from '@mrpelz/api-docs';
import { Router } from 'websocket-express';
import z from 'zod';

import { version } from '../environment.js';
import { makeLogger } from '../logging.js';

const logger = makeLogger(import.meta.filename);

const PATH_ASYNCAPI = '/asyncapi.json';
const PATH_OPENAPI = '/openapi.json';

const info = {
  description:
    'Publish and consume topics. Payloads are opaque, they are delivered with the content type of their topic.',
  title: 'tapas',
  version,
};

const ErrorBody = z
  .object({
    code: z.int().meta({ description: 'same as the status' }),
    data: z.unknown().meta({ description: 'data from error object' }),
    errorChain: z
      .array(z.string())
      .meta({ description: 'error messages from throw chain' }),
    head: z.string().meta({ description: 'friendly error type name' }),
    message: z.string().meta({ description: 'error message' }),
    name: z.string().meta({ description: 'error type name' }),
  })
  .meta({ id: 'Error' });

/** description of an error, for `responses` */
export const errorContent = (description: string): Content => ({
  description,
  schema: ErrorBody,
});

/** what `makeHeaders` adds to a response */
export const TopicHeaders = z.object({
  'last-modified': z
    .string()
    .optional()
    .meta({ description: 'when the persisted payload was written' }),
  'x-tapas-expires-at': z
    .string()
    .optional()
    .meta({ description: 'when the persisted payload expires' }),
  'x-tapas-settings': z
    .string()
    .meta({ description: 'e.g. `persist=true, expire=60000`' }),
  'x-tapas-topic-id': z.uuid(),
  'x-tapas-topic-path': z
    .string()
    .meta({ description: 'levels are separated by `.`' }),
});

/** errors of all endpoints which accept a payload */
export const payloadErrors = {
  411: errorContent('payload without `content-length`'),
  413: errorContent('payload is larger than `UPLOAD_SIZE_LIMIT`'),
  503: errorContent('another payload is being uploaded'),
};

/**
 * Describes the API as it is configured, with everything which is registered
 * when a document is requested for the first time.
 */
export const router = new Router();

let asyncApi: ReturnType<typeof makeAsyncApi> | undefined;
let openApi: ReturnType<typeof makeOpenApi> | undefined;

router.get(PATH_ASYNCAPI, ({ app }, response) => {
  asyncApi ??= makeAsyncApi(app.router, info);
  response.json(asyncApi);
});
describeRoute(router, 'get', PATH_ASYNCAPI, {
  group: 'documentation',
  id: 'getAsyncApi',
  responses: {
    200: {
      description: 'AsyncAPI document',
      schema: z.looseObject({ asyncapi: z.string() }),
    },
  },
  summary: 'description of the WebSocket',
});

router.get(PATH_OPENAPI, ({ app }, response) => {
  if (!openApi) {
    for (const problem of findProblems(app.router)) logger.warn(problem);

    openApi = makeOpenApi(app.router, info);
  }

  response.json(openApi);
});
describeRoute(router, 'get', PATH_OPENAPI, {
  group: 'documentation',
  id: 'getOpenApi',
  responses: {
    200: {
      description: 'this document',
      schema: z.looseObject({ openapi: z.string() }),
    },
  },
  summary: 'description of everything but the WebSocket',
});
