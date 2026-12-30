import cors from 'cors';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { errorHandler } from './middleware/error-handler.js';
import { responseFormatter } from './middleware/response.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { chatRouter } from './modules/chat/chat.routes.js';
import { filesRouter } from './modules/files/files.routes.js';
import { healthRouter } from './modules/health/health.routes.js';
import { superAdminRouter } from './modules/super-admin/super-admin.routes.js';
import { HttpError } from './utils/http-error.js';

export const app = express();

app.disable('x-powered-by');
app.use(responseFormatter);
app.use(helmet());
app.use(cors({ origin: env.FRONTEND_URL, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: '1mb' }));
app.use('/api/health', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/super-admin', superAdminRouter);
app.use('/api/chat', chatRouter);
app.use('/api/files', filesRouter);
app.use(() => { throw new HttpError(404, 'NOT_FOUND', 'Endpoint was not found.'); });
app.use(errorHandler);
