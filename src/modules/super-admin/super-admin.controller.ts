import type { RequestHandler } from 'express';
import { prisma } from '../../config/database.js';
import { getValidated, validate } from '../../middleware/validate.js';
import { publishAccountChange } from '../chat/chat.socket.js';
import {
  createManagedUser,
  getUserOverview,
  listManagedUsers,
  resetManagedUserPassword,
  updateManagedUser,
} from './super-admin.service.js';
import {
  createUserRequest,
  listUsersRequest,
  resetPasswordRequest,
  updateUserRequest,
} from './super-admin.validation.js';

export const validateListUsers = validate(listUsersRequest);
export const validateCreateUser = validate(createUserRequest);
export const validateUpdateUser = validate(updateUserRequest);
export const validateResetPassword = validate(resetPasswordRequest);

export const overview: RequestHandler = async (_request, response) => {
  response.success({ overview: await getUserOverview(prisma) });
};

export const listUsers: RequestHandler = async (request, response) => {
  const { search } = getValidated<typeof listUsersRequest>(request).query;
  response.success({ users: await listManagedUsers(prisma, search) });
};

export const createUser: RequestHandler = async (request, response) => {
  const { body } = getValidated<typeof createUserRequest>(request);
  response.success({ user: await createManagedUser(prisma, body) }, 201);
};

export const updateUser: RequestHandler = async (request, response) => {
  const { params, body } = getValidated<typeof updateUserRequest>(request);
  const user = await updateManagedUser(prisma, params.userId, body);
  await publishAccountChange(params.userId);
  response.success({ user });
};

export const resetPassword: RequestHandler = async (request, response) => {
  const { params, body } = getValidated<typeof resetPasswordRequest>(request);
  await resetManagedUserPassword(prisma, params.userId, body.password);
  response.status(204).end();
};
