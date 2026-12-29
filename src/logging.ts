import path from 'node:path';

import pino, { type Logger } from 'pino';

import { type Consumer } from './controllers/consumer/consumer.js';
import { type Topic } from './controllers/topic/topic.js';
import { environment } from './environment.js';

const cwd = process.cwd();

const root = pino({
  level: environment.LOG_LEVEL,
  // these have everything around them, including payloads and S3 credentials
  serializers: {
    consumer: (consumer?: Consumer) => consumer && { path: consumer.path },
    topic: (topic?: Topic) => topic && { id: topic.id, path: topic.path },
  },
  transport:
    (environment.STDOUT_PRETTIFY ?? process.stdout.isTTY) ||
    environment.STDOUT_PRETTIFY
      ? { target: 'pino-pretty' }
      : undefined,
});

export const makeLogger = (modulePath: string): Logger => {
  const module = path.relative(cwd, modulePath);

  return root.child({ module });
};
