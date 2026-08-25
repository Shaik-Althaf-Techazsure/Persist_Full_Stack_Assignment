import { Router } from 'express';
import { validate } from '../../lib/validate.js';
import { authenticate } from '../../middleware/authenticate.js';
import { downloadRateLimit, uploadRateLimit } from '../../middleware/rateLimit.js';
import * as controller from './files.controller.js';
import {
  fileIdParamSchema,
  listFilesQuerySchema,
  slugParamSchema,
  updateFileSchema,
} from './files.schemas.js';

/** Owner-scoped routes. Every handler below requires a valid session. */
export const filesRouter: Router = Router();

filesRouter.use(authenticate);

filesRouter.post('/', uploadRateLimit, controller.upload);
filesRouter.get('/', validate({ query: listFilesQuerySchema }), controller.list);
filesRouter.get('/:id', validate({ params: fileIdParamSchema }), controller.getOne);
filesRouter.patch(
  '/:id',
  validate({ params: fileIdParamSchema, body: updateFileSchema }),
  controller.update,
);
filesRouter.post(
  '/:id/share/rotate',
  validate({ params: fileIdParamSchema }),
  controller.rotateShare,
);
filesRouter.delete('/:id', validate({ params: fileIdParamSchema }), controller.remove);

// GET and HEAD share a handler so a client can probe size/type before fetching.
filesRouter.get(
  '/:id/download',
  downloadRateLimit,
  validate({ params: fileIdParamSchema }),
  controller.download,
);
filesRouter.head(
  '/:id/download',
  downloadRateLimit,
  validate({ params: fileIdParamSchema }),
  controller.download,
);

/**
 * Unauthenticated share routes.
 *
 * Access is granted solely by possession of an unguessable slug, and the
 * repository query itself enforces `visibility = 'public'` and the expiry
 * window — so a file flipped back to private is unreachable here immediately.
 */
export const publicFilesRouter: Router = Router();

publicFilesRouter.get(
  '/files/:slug',
  validate({ params: slugParamSchema }),
  controller.publicMetadata,
);
publicFilesRouter.get(
  '/files/:slug/download',
  downloadRateLimit,
  validate({ params: slugParamSchema }),
  controller.publicDownload,
);
publicFilesRouter.head(
  '/files/:slug/download',
  downloadRateLimit,
  validate({ params: slugParamSchema }),
  controller.publicDownload,
);
