import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { passwordChangeLimiter } from '../../middleware/rate-limit.js';
import * as controller from './super-admin.controller.js';

export const superAdminRouter = Router();
superAdminRouter.use(authenticate, authorize(Role.SUPER_ADMIN));

superAdminRouter.get('/overview', controller.overview);
superAdminRouter.get('/users', controller.validateListUsers, controller.listUsers);
superAdminRouter.post('/users', passwordChangeLimiter, controller.validateCreateUser, controller.createUser);
superAdminRouter.patch('/users/:userId', controller.validateUpdateUser, controller.updateUser);
superAdminRouter.post('/users/:userId/reset-password', passwordChangeLimiter, controller.validateResetPassword, controller.resetPassword);
