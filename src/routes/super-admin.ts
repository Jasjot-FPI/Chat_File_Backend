import { Router } from 'express';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { passwordChangeLimiter } from '../middleware/rate-limit.js';
import {
  createManagedUser,
  getUserOverview,
  listManagedUsers,
  resetManagedUserPassword,
  updateManagedUser,
} from '../services/super-admin-users.service.js';
import { publishAccountChange } from '../sockets/realtime.js';
import { emailSchema } from '../validators/email.js';

const searchSchema = z.object({ search: z.string().trim().max(100).optional() }).strict();

const createUserSchema = z.object({
  displayName: z.string().trim().min(2).max(100),
  email: emailSchema,
  password: z.string().min(12).max(200),
  chatEnabled: z.boolean().optional().default(false),
  fileManagerEnabled: z.boolean().optional().default(false),
}).strict();

const updateUserSchema = z.object({
  displayName: z.string().trim().min(2).max(100).optional(),
  email: emailSchema.optional(),
  chatEnabled: z.boolean().optional(),
  fileManagerEnabled: z.boolean().optional(),
  isActive: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'At least one user field must be supplied.',
});

const passwordSchema = z.object({ password: z.string().min(12).max(200) }).strict();
const userIdSchema = z.uuid();

export const superAdminRouter = Router();
superAdminRouter.use(authenticate, authorize(Role.SUPER_ADMIN));

superAdminRouter.get('/overview', async (_request, response) => {
  response.json({ overview: await getUserOverview(prisma) });
});

superAdminRouter.get('/users', async (request, response) => {
  const { search } = searchSchema.parse(request.query);
  const users = await listManagedUsers(prisma, search);
  response.json({ users });
});

superAdminRouter.post('/users', passwordChangeLimiter, async (request, response) => {
  const input = createUserSchema.parse(request.body);
  const user = await createManagedUser(prisma, input);
  response.status(201).json({ user });
});

superAdminRouter.patch('/users/:userId', async (request, response) => {
  const userId = userIdSchema.parse(request.params.userId);
  const input = updateUserSchema.parse(request.body);
  const user = await updateManagedUser(prisma, userId, input);
  await publishAccountChange(userId);
  response.json({ user });
});

superAdminRouter.post('/users/:userId/reset-password', passwordChangeLimiter, async (request, response) => {
  const userId = userIdSchema.parse(request.params.userId);
  const { password } = passwordSchema.parse(request.body);
  await resetManagedUserPassword(prisma, userId, password);
  response.status(204).end();
});
