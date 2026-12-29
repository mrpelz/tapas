/* eslint-disable @typescript-eslint/naming-convention */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach } from '@jest/globals';
import { RawData, WebSocket } from 'ws';

const MAIN = fileURLToPath(new URL('../../dist/main.js', import.meta.url));

const getFreePort = async () => {
  const server = createServer().listen(0);
  await once(server, 'listening');

  const address = server.address();
  server.close();

  if (!address || typeof address === 'string') throw new Error('no free port');

  return address.port;
};

export type App = {
  /** resolves with the exit code as soon as the process has ended */
  exit: Promise<number | null>;
  /** everything written to stderr so far */
  getErrors: () => string;
  /** everything written to stdout so far */
  getOutput: () => string;
  /** a WebSocket to `/v1/<location>` with everything it received so far */
  openWebSocket: (
    location: string,
  ) => Promise<{ messages: string[]; webSocket: WebSocket }>;
  /** a request to `/v1/<location>` */
  request: (
    method: string,
    location: string,
    body?: string,
  ) => Promise<{ body: string; headers: Headers; status: number }>;
  /**
   * Writes to a connection of its own, one part after the other, so that they
   * arrive separately. Resolves with the first line of the response, or
   * closes the connection without waiting for one.
   */
  sendRaw: (parts: string[], isAborted?: boolean) => Promise<string>;
  /** resolves with the exit code */
  stop: (signal?: NodeJS.Signals) => Promise<number | null>;
  /** e.g. `localhost:12345` */
  url: string;
};

/**
 * Starts the built application (`dist`) as a process of its own. Nothing is
 * inherited from the environment.
 */
export const startApp = async (
  directory: string,
  environment: Record<string, string> = {},
): Promise<App> => {
  const port = Number(environment.PORT ?? (await getFreePort()));
  const url = `localhost:${port}`;

  const app = spawn(process.execPath, ['--use_strict', MAIN], {
    env: { FILESYSTEM_PATH: directory, ...environment, PORT: String(port) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  // unlike `exit`, `close` waits for everything written
  const exit = once(app, 'close').then(([code]) => code as number | null);

  let output = '';
  let errors = '';
  app.stderr.on('data', (data) => {
    errors += data;
  });

  await new Promise<void>((resolve, reject) => {
    app.stdout.on('data', (data) => {
      output += data;
      if (output.includes('server running')) resolve();
    });

    exit.then(() => reject(new Error(`did not start up:\n${output}${errors}`)));
  });

  return {
    exit,
    getErrors: () => errors,
    getOutput: () => output,
    openWebSocket: async (location) => {
      const webSocket = new WebSocket(`ws://${url}/v1/${location}`);

      const messages: string[] = [];
      webSocket.on('message', (data: RawData) => messages.push(String(data)));

      await once(webSocket, 'open');

      return { messages, webSocket };
    },
    request: async (method, location, body) => {
      const response = await fetch(`http://${url}/v1/${location}`, {
        body,
        method,
        signal: AbortSignal.timeout(2000),
      });

      return {
        body: await response.text(),
        headers: response.headers,
        status: response.status,
      };
    },
    sendRaw: async (parts, isAborted = false) => {
      const socket = connect(port, 'localhost');
      await once(socket, 'connect');

      const response = isAborted ? undefined : once(socket, 'data');

      for (const part of parts) {
        socket.write(part);
        // eslint-disable-next-line no-await-in-loop
        await sleep(100);
      }

      const [data = ''] = (await response) ?? [];
      socket.destroy();

      return String(data).split('\r\n')[0] ?? '';
    },
    stop: (signal = 'SIGTERM') => {
      app.kill(signal);

      return exit;
    },
    url,
  };
};

type AppContext = {
  readonly app: App;
  readonly directory: string;
  getBody: (location: string) => Promise<string>;
  getStatus: (
    method: string,
    location: string,
    body?: string,
  ) => Promise<number>;
  /** with everything that was persisted */
  restart: (
    environment?: Record<string, string>,
    signal?: NodeJS.Signals,
  ) => Promise<void>;
};

/**
 * A new application with an empty directory for each test of a file or
 * `describe` block.
 */
export const useApp = (
  getEnvironment: () => Record<string, string> = () => ({}),
): AppContext => {
  let app: App;
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'tapas-'));
    app = await startApp(directory, getEnvironment());
  });

  afterEach(async () => {
    await app.stop();
    await rm(directory, { force: true, recursive: true });
  });

  return {
    get app() {
      return app;
    },
    get directory() {
      return directory;
    },
    getBody: async (location) => {
      const { body } = await app.request('GET', location);

      return body;
    },
    getStatus: async (method, location, body) => {
      const { status } = await app.request(method, location, body);

      return status;
    },
    restart: async (environment = {}, signal = undefined) => {
      await app.stop(signal);
      // eslint-disable-next-line require-atomic-updates
      app = await startApp(directory, { ...getEnvironment(), ...environment });
    },
  };
};

/** waits until `condition` returns something truthy */
export const until = async (
  condition: () => boolean | Promise<boolean>,
  timeout = 2000,
): Promise<void> => {
  for (let time = 0; time < timeout; time += 20) {
    // eslint-disable-next-line no-await-in-loop
    if (await condition()) return;

    // eslint-disable-next-line no-await-in-loop
    await sleep(20);
  }

  throw new Error('did not happen in time');
};
