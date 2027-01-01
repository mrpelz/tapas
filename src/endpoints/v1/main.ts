import { describeRoute } from '@mrpelz/api-docs';
import { Router } from 'websocket-express';

import { environment } from '../../environment.js';
import { makeLogger } from '../../logging.js';
import { PATH } from '../utils.js';
import { router as $router } from './$/main.js';
import { delete_, documentation as deleteDocumentation } from './delete.js';
import { documentation as getDocumentation, get } from './get.js';
import { head } from './head.js';
import { documentation as patchDocumentation, patch } from './patch.js';
import { documentation as postDocumentation, post } from './post.js';
import { documentation as putDocumentation, put } from './put.js';
import { documentation as wsDocumentation, ws } from './ws.js';

const _logger = makeLogger(import.meta.filename);

export const router = new Router({ mergeParams: true });

router.use('/$', $router);

router.delete(PATH, delete_);
// Express answers HEAD with 'get', too, whatever comes first
router.head(PATH, head);
router.get(PATH, get);
router.patch(PATH, patch);
router.post(PATH, post);
router.put(PATH, put);
router.ws(PATH, ws);

describeRoute(router, 'get', PATH, getDocumentation);
describeRoute(router, 'head', PATH, {
  ...getDocumentation,
  id: 'getPayloadHeaders',
  summary: 'get the headers of a payload',
});
describeRoute(router, 'put', PATH, putDocumentation);
describeRoute(router, 'ws', PATH, wsDocumentation);

// without dynamic topics, these always respond with 405
const { ALLOW_DYNAMIC_TOPICS: isDynamic } = environment;
describeRoute(router, 'delete', PATH, isDynamic ? deleteDocumentation : null);
describeRoute(router, 'patch', PATH, isDynamic ? patchDocumentation : null);
describeRoute(router, 'post', PATH, isDynamic ? postDocumentation : null);
