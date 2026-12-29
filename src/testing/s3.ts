import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { buffer } from 'node:stream/consumers';

export type S3 = {
  /** what tapas needs to use it */
  environment: Record<string, string>;
  objects: Map<string, { body: Buffer; lastModified: Date }>;
  /** answers every request with an error from now on */
  setBroken: (isBroken: boolean) => void;
  stop: () => void;
};

/** Just enough of S3 for tapas: single objects, signatures are not checked. */
export const startS3 = async (): Promise<S3> => {
  const objects: S3['objects'] = new Map();
  let isBroken = false;

  const server = createServer(async (request, response) => {
    const key = request.url?.split('?')[0]?.replace('/bucket/', '') ?? '';

    if (isBroken) {
      request.resume();
      response.writeHead(500).end();
      return;
    }

    if (request.method === 'PUT') {
      const body = await buffer(request);
      objects.set(key, { body, lastModified: new Date() });
      const etag = createHash('md5').update(body).digest('hex');
      response.writeHead(200, { etag: `"${etag}"` }).end();
      return;
    }

    if (request.method === 'DELETE') {
      objects.delete(key);
      response.writeHead(204).end();
      return;
    }

    const object = objects.get(key);
    if (!object) {
      response.writeHead(404).end();
      return;
    }

    /* eslint-disable @typescript-eslint/naming-convention */
    response.writeHead(200, {
      'content-length': object.body.length,
      etag: '"etag"',
      'last-modified': object.lastModified.toUTCString(),
    });
    /* eslint-enable @typescript-eslint/naming-convention */
    response.end(request.method === 'HEAD' ? undefined : object.body);
  }).listen(0);
  await once(server, 'listening');

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');

  return {
    environment: {
      /* eslint-disable @typescript-eslint/naming-convention */
      PERSISTENCE_TYPE: 's3',
      S3_ACCESS_KEY: 'access-key',
      S3_BUCKET: 'bucket',
      S3_ENDPOINT: `http://localhost:${address.port}`,
      S3_PATHSTYLE: 'true',
      S3_REGION: 'region',
      S3_SECRET_KEY: 'secret-key',
      /* eslint-enable @typescript-eslint/naming-convention */
    },
    objects,
    setBroken: (value) => {
      isBroken = value;
    },
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
};
