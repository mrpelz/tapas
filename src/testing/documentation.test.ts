/* eslint-disable @typescript-eslint/naming-convention */
import { readFile } from 'node:fs/promises';

import { describe, expect, test } from '@jest/globals';
import z from 'zod';

import { useApp } from './app.js';

const PATH = '/v1/{path}';

const t = useApp();

type Schema = Parameters<typeof z.fromJSONSchema>[0];

type Parameter = {
  in: string;
  name: string;
  schema: { default?: unknown; enum?: string[] };
};

type Operation = {
  operationId: string;
  parameters: Parameter[];
  responses: Record<
    string,
    {
      content?: Record<string, { schema?: Schema }>;
      headers?: Record<string, { required?: boolean }>;
    }
  >;
  tags: string[];
};

type OpenApi = {
  components: { schemas: Record<string, Schema> };
  info: { version: string };
  paths: Record<string, Record<string, Operation>>;
};

const getDocument = async <T>(name: string): Promise<T> => {
  const response = await fetch(`http://${t.app.url}/${name}.json`);
  expect(response.status).toBe(200);

  return response.json() as Promise<T>;
};

const getOpenApi = () => getDocument<OpenApi>('openapi');

const getOperations = ({ paths }: OpenApi) =>
  Object.entries(paths)
    .flatMap(([path_, operations]) =>
      Object.entries(operations).map(
        ([method, { operationId, tags }]) =>
          `${tags} ${operationId}: ${method} ${path_}`,
      ),
    )
    .toSorted();

const getQuery = (operation?: Operation) =>
  Object.fromEntries(
    operation?.parameters
      .filter((parameter) => parameter.in === 'query')
      .map(({ name, schema }) => [name, schema]) ?? [],
  );

/** the schema as zod, which knows references to `$defs` only */
const toZod = ({ components: { schemas } }: OpenApi, schema: Schema) =>
  z.fromJSONSchema(
    JSON.parse(
      JSON.stringify({ ...(schema as object), $defs: schemas }).replaceAll(
        '#/components/schemas/',
        '#/$defs/',
      ),
    ),
  );

describe('openapi.json', () => {
  test('has everything which is registered', async () => {
    const document = await getOpenApi();

    expect(getOperations(document)).toEqual([
      'documentation getAsyncApi: get /asyncapi.json',
      'documentation getOpenApi: get /openapi.json',
      'payloads getPayload: get /v1/{path}',
      'payloads getPayloadHeaders: head /v1/{path}',
      'payloads publishPayload: put /v1/{path}',
      'topics changeTopic: patch /v1/{path}',
      'topics createTopic: post /v1/{path}',
      'topics deleteTopic: delete /v1/{path}',
      'topics getInformation: get /v1/$/{path}',
    ]);
    // nothing is missing, superfluous or ambiguous
    expect(t.app.getOutput()).not.toMatch(/registered|described|used as ID/);

    const { version } = JSON.parse(
      await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    );
    expect(document.info.version).toBe(version);
  });

  test('has what the application really responds with', async () => {
    await t.restart({ UPLOAD_SIZE_LIMIT: '10' });
    const document = await getOpenApi();

    const check = async (
      status: number,
      method: string,
      location: string,
      body?: string,
    ) => {
      const response = await t.app.request(method, location, body);
      expect(response.status).toBe(status);

      const path_ = location.startsWith('$/') ? '/v1/$/{path}' : PATH;
      const { content, headers = {} } =
        document.paths[path_]?.[method.toLowerCase()]?.responses[status] ?? {};

      for (const [name, { required }] of Object.entries(headers)) {
        if (required) expect(response.headers.has(name)).toBe(true);
      }

      // everything of our own is described
      for (const name of response.headers.keys()) {
        if (status < 400 && name.startsWith('x-tapas-')) {
          expect(Object.keys(headers)).toContain(name);
        }
      }

      const schema = content?.['application/json']?.schema;
      if (method === 'HEAD') return;

      if (schema) {
        toZod(document, schema).parse(JSON.parse(response.body));
      } else {
        expect(status).toBeLessThan(400);
      }
    };

    await check(201, 'POST', 'a?persist=true&expire=60000', '1');
    await check(400, 'POST', 'b?persist=maybe');
    await check(409, 'POST', 'a');
    await check(413, 'POST', 'b', '12345678901');
    await check(200, 'GET', 'a');
    await check(200, 'HEAD', 'a');
    await check(400, 'GET', 'a?type=never');
    await check(404, 'GET', 'b');
    await check(201, 'PUT', 'a', '2');
    await check(404, 'PUT', 'b', '2');
    await check(413, 'PUT', 'a', '12345678901');
    await check(201, 'PATCH', 'a?persist=false');
    await check(404, 'PATCH', 'b');
    await check(200, 'GET', '$/a');
    await check(200, 'GET', '$/b');
    await check(200, 'GET', '$/+');
    await check(204, 'DELETE', 'a');
    await check(404, 'DELETE', 'a');
  });

  test('has the defaults', async () => {
    const { paths } = await getOpenApi();

    expect(getQuery(paths[PATH]?.get)).toMatchObject({
      opportunistic: { default: false, type: 'boolean' },
      type: {
        default: 'all',
        enum: ['all', 'future', 'future-non-empty', 'non-empty', 'persisted'],
      },
    });
    expect(getQuery(paths[PATH]?.post)).toMatchObject({
      contentType: { default: 'application/octet-stream' },
      ephemeral: { default: false },
      expire: { minimum: 1, type: 'integer' },
      persist: { default: false },
    });
  });

  test('follows the configuration', async () => {
    await t.restart({
      ALLOW_DYNAMIC_TOPICS: 'false',
      ALLOW_OPPORTUNISTIC_CONNECTIONS: 'false',
    });
    const document = await getOpenApi();

    expect(getOperations(document)).toEqual([
      'documentation getAsyncApi: get /asyncapi.json',
      'documentation getOpenApi: get /openapi.json',
      'payloads getPayload: get /v1/{path}',
      'payloads getPayloadHeaders: head /v1/{path}',
      'payloads publishPayload: put /v1/{path}',
      'topics getInformation: get /v1/$/{path}',
    ]);
    expect(getQuery(document.paths[PATH]?.get)).toEqual({
      type: { const: 'all', default: 'all', type: 'string' },
    });
    expect(t.app.getOutput()).not.toContain('registered');

    await t.restart({
      ALLOW_EPHEMERAL_TOPICS: 'false',
      FALLBACK_CONTENT_TYPE: 'text/plain',
      PERSISTENCE_TYPE: 'none',
    });
    const { paths } = await getOpenApi();

    expect(getQuery(paths[PATH]?.post)).toMatchObject({
      contentType: { default: 'text/plain' },
    });
    expect(Object.keys(getQuery(paths[PATH]?.post))).toEqual(['contentType']);
    expect(getQuery(paths[PATH]?.patch)).toEqual({});
  });
});

describe('asyncapi.json', () => {
  type AsyncApi = {
    channels: Record<
      string,
      {
        address: string;
        bindings: {
          ws: { query: { properties: Record<string, { default?: unknown }> } };
        };
        messages: Record<string, unknown>;
      }
    >;
  };

  const getQueryProperties = async () => {
    const { channels } = await getDocument<AsyncApi>('asyncapi');
    expect(Object.keys(channels)).toEqual(['streamPayloads']);

    const [channel] = Object.values(channels);

    expect(channel?.address).toBe(PATH);
    expect(Object.keys(channel?.messages ?? {}).toSorted()).toEqual([
      'payload',
      'publish',
    ]);

    return channel?.bindings.ws.query.properties;
  };

  test('has the WebSocket', async () => {
    const properties = await getQueryProperties();

    expect(properties).toMatchObject({
      direction: { default: 'both', enum: ['both', 'emit', 'ingest'] },
      echo: { default: false },
      opportunistic: { default: false },
      pingpong: { default: 5000, minimum: 1000 },
      type: { default: 'all' },
    });
    expect(properties?.type).toMatchObject({
      enum: ['all', 'future', 'future-non-empty', 'non-empty'],
    });
  });

  test('follows the configuration', async () => {
    await t.restart({
      ALLOW_OPPORTUNISTIC_CONNECTIONS: 'false',
      ALLOW_PING_PONG_CUSTOMIZATION: 'false',
    });

    const properties = await getQueryProperties();

    expect(Object.keys(properties ?? {}).toSorted()).toEqual([
      'direction',
      'echo',
      'type',
    ]);
  });
});

test('ALLOW_API_DOCS=false', async () => {
  await t.restart({ ALLOW_API_DOCS: 'false' });

  for (const name of ['asyncapi', 'openapi']) {
    // eslint-disable-next-line no-await-in-loop
    const { status } = await fetch(`http://${t.app.url}/${name}.json`);
    expect(status).toBe(404);
  }
  expect(await t.getStatus('POST', 'a')).toBe(201);
});
