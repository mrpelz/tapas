import { safeAsync } from '@mrpelz/misc-utils/async';
import { emptyBuffer } from '@mrpelz/misc-utils/data';
import { Timer } from '@mrpelz/observable/timer';
import validate from 'express-zod-safe';
import { isWebSocket, Router } from 'websocket-express';
import z from 'zod';

import {
  getConsumerTopic,
  streamConsumerPayloads,
} from '../../controllers/consumer/main.js';
import { GetPayloadType, TopicPath } from '../../controllers/topic/topic.js';
import { environment } from '../../environment.js';
import { makeLogger } from '../../logging.js';
import {
  awaitEnd,
  createReadableFromValue,
  piggybackReadable,
  websocketDataLength,
} from '../../utils.js';
import { NotFoundError } from '../error.js';
import { ParamsWildcard } from '../utils.js';
import { OPPORTUNISTIC } from './get.js';

const logger = makeLogger(import.meta.filename);

export enum WebSocketDirection {
  BOTH = 'both',
  EMIT = 'emit',
  INGEST = 'ingest',
}

export const ws = new Router({ mergeParams: true });

const Query = z.object({
  direction: z.enum(WebSocketDirection).default(WebSocketDirection.BOTH).meta({
    description:
      '`emit`: only receive payloads; `ingest`: only publish payloads; `both`: both',
  }),
  echo: z
    .stringbool()
    .default(false)
    .meta({ description: 'also receive what this connection has published' }),
  opportunistic: environment.ALLOW_OPPORTUNISTIC_CONNECTIONS
    ? z.stringbool().default(false).meta({ description: OPPORTUNISTIC })
    : z
        .never(
          String.raw`'ALLOW_OPPORTUNISTIC_CONNECTIONS' is false, cannot use opportunistic`,
        )
        .optional(),
  pingpong: environment.ALLOW_PING_PONG_CUSTOMIZATION
    ? z.coerce
        .number()
        .positive()
        .int()
        .min(1000)
        .default(environment.PING_PONG_INTERVAL)
        .meta({ description: 'ms between pings' })
    : z
        .never()
        .optional()
        .transform(() => environment.PING_PONG_INTERVAL),
  type: z
    .enum(GetPayloadType)
    .exclude(['PERSISTED'])
    .default(GetPayloadType.ALL)
    .meta({
      description:
        '`all`: current and all future payloads; `non-empty`: the same without empty ones; `future`: only future payloads; `future-non-empty`: the same without empty ones',
    }),
});

export const documentation = {
  group: 'payloads',
  id: 'streamPayloads',
  params: ParamsWildcard,
  query: Query,
  receives: {
    publish: {
      contentType: '*/*',
      description:
        'payload to be published, ignored if the path has wildcards or if there is no topic with this path',
    },
  },
  sends: {
    payload: {
      contentType: '*/*',
      description: 'payload of a topic which matches the path',
    },
  },
  summary: 'receive and publish payloads',
};

const validation = validate({
  params: documentation.params,
  query: documentation.query,
});

ws.use(validation, async (request, response, next) => {
  if (!isWebSocket(response)) {
    return next();
  }

  const { params, query } = request;

  logger.info({ params, query }, 'websocket');

  let isEmitting = false;

  const abort = new AbortController();
  request.addListener('aborted', () => abort.abort());

  const emitState =
    query.direction === WebSocketDirection.INGEST
      ? undefined
      : streamConsumerPayloads(
          params.path,
          query.opportunistic,
          query.type,
          abort,
        );

  const isIngesting = query.direction !== WebSocketDirection.EMIT;
  const initialTopic = isIngesting ? getConsumerTopic(params.path) : undefined;

  // other directions are refused by `streamConsumerPayloads` already
  if (
    query.direction === WebSocketDirection.INGEST &&
    !query.opportunistic &&
    !initialTopic &&
    TopicPath.safeParse(params.path).success
  ) {
    throw new NotFoundError(
      `topic with path '${params.path.join('.')}' does not exist`,
    );
  }

  const websocket = await response.accept();
  websocket.addListener('close', () => abort.abort());
  // without a listener, a malformed frame from a client ends the whole process;
  // 'ws' closes the connection by itself afterwards
  websocket.addListener('error', (error) =>
    logger.warn(error, 'websocket error'),
  );

  const pingSendInterval = setInterval(() => {
    logger.debug('sending ping');
    websocket.ping();
  }, query.pingpong);

  const pongReceiveTimer = new Timer(query.pingpong * 2);
  pongReceiveTimer.observe(() => websocket.close());
  pongReceiveTimer.start();

  websocket.addListener('pong', () => {
    logger.debug('received pong, restarting connection close timer');
    pongReceiveTimer.start();
  });

  const observer = emitState?.observe(async ([, { length, stream } = {}]) => {
    if (websocket.readyState !== websocket.OPEN) return;

    // do not re-emit messages sent by same connection
    if (!query.echo && isEmitting) return;
    if (length === 0) return;

    const tee = piggybackReadable(stream);

    if (tee) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const onData = (chunk: any) => websocket.send(chunk, { fin: false });
      tee.on('data', onData);
      tee.once('end', () => tee.off('data', onData));

      await awaitEnd(tee);
    }

    websocket.send(emptyBuffer, { fin: true });

    logger.info(
      {
        path: params.path,
      },
      `emitted message for websocket '${params.path.join('.')}'`,
    );
  });

  if (isIngesting) {
    logger.info({ topic: initialTopic });

    websocket.addListener('message', async (data) => {
      // opportunistic connections may be there before their topic
      const topic = query.opportunistic
        ? getConsumerTopic(params.path)
        : initialTopic;

      if (!topic) {
        logger.warn(
          { path: params.path },
          `ignoring message from websocket '${params.path.join('.')}', because the path has wildcards or no topic`,
        );

        return;
      }

      const length = websocketDataLength(data);
      const stream = createReadableFromValue(data);

      isEmitting = true;
      const write = length > 0 ? { length, stream } : undefined;

      const [error] = await safeAsync(topic.setPayload(write));
      if (error) logger.error(error);

      isEmitting = false;

      await write;

      logger.info(
        {
          path: params.path,
        },
        `ingested message for websocket '${params.path.join('.')}'`,
      );
    });
  }

  abort.signal.addEventListener('abort', () => {
    observer?.remove();
    clearInterval(pingSendInterval);
    pongReceiveTimer.disable();

    logger.info(
      {
        path: params.path,
      },
      `aborted websocket request '${params.path.join('.')}'`,
    );
  });

  return next();
});
