import type { RequestHandler } from 'express';
import { getHealth } from './health.service.js';

export const show: RequestHandler = async (_request, response) => {
  response.success(await getHealth());
};
