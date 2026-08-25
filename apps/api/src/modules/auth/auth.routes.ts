import { Router } from 'express';
import { validate } from '../../lib/validate.js';
import { authenticate } from '../../middleware/authenticate.js';
import { authRateLimit } from '../../middleware/rateLimit.js';
import * as controller from './auth.controller.js';
import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  updateProfileSchema,
} from './auth.schemas.js';

/**
 * Auth routes.
 *
 * Express 5 forwards rejected promises from handlers to the error middleware,
 * so async controllers need no wrapper.
 */
export const authRouter: Router = Router();

authRouter.post('/register', authRateLimit, validate({ body: registerSchema }), controller.register);
authRouter.post('/login', authRateLimit, validate({ body: loginSchema }), controller.login);
authRouter.post('/refresh', authRateLimit, controller.refresh);
authRouter.post('/logout', controller.logout);

authRouter.post('/logout-all', authenticate, controller.logoutAll);
authRouter.get('/me', authenticate, controller.me);
authRouter.patch('/me', authenticate, validate({ body: updateProfileSchema }), controller.updateProfile);
authRouter.post(
  '/change-password',
  authenticate,
  authRateLimit,
  validate({ body: changePasswordSchema }),
  controller.changePassword,
);
