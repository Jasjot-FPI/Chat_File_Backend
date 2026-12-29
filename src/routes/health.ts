import { Router } from 'express';
import { prisma } from '../config/database.js';

export const healthRouter = Router();

healthRouter.get('/', async (_request, response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    response.json({ status: 'ok', server: 'running', database: 'connected' });
  } catch {
    response.status(503).json({ status: 'error', server: 'running', database: 'disconnected' });
  }
});
