import { createServer } from 'node:http';
import { app } from './app.js';
import { env } from './config/env.js';
import { prisma } from './config/database.js';
import { ensurePrivateStorage } from './config/storage.js';
import { startRealtime } from './modules/chat/chat.socket.js';

async function start(): Promise<void> {
  await ensurePrivateStorage();
  const server = createServer(app);
  const io = startRealtime(server);
  server.listen(env.BACKEND_PORT, () => {
    console.log(`Backend listening on http://localhost:${env.BACKEND_PORT}`);
  });

  const shutdown = (): void => {
    // Closing Socket.IO also closes the HTTP server and every open connection.
    void io.close().finally(() => prisma.$disconnect()).finally(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((error: unknown) => {
  console.error('Backend failed to start:', error);
  process.exitCode = 1;
});
