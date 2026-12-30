import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loginAccountLimiter, loginAddressLimiter, refreshLimiter } from '../../middleware/rate-limit.js';
import * as controller from './auth.controller.js';

export const authRouter = Router();

authRouter.post('/login', loginAddressLimiter, loginAccountLimiter, controller.validateLogin, controller.login);
authRouter.post('/refresh', refreshLimiter, controller.refresh);
authRouter.post('/logout', controller.logout);
authRouter.get('/me', authenticate, controller.me);
