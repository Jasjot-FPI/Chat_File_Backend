import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { PrismaClient, Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env') });

class SafeResetError extends Error {}

async function main(): Promise<void> {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD;

  if (!email || !password) {
    console.error('SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD must both be set in backend/.env.');
    process.exitCode = 1;
    return;
  }
  if (password.length < 12) {
    console.error('SUPER_ADMIN_PASSWORD must contain at least 12 characters.');
    process.exitCode = 1;
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL must be set in backend/.env.');
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });

  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true },
    });
    if (!user) {
      throw new SafeResetError('No existing account was found for SUPER_ADMIN_EMAIL.');
    }
    if (user.role !== Role.SUPER_ADMIN) {
      throw new SafeResetError('The configured account does not have the SUPER_ADMIN role.');
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await prisma.$transaction(async (transaction) => {
      const updated = await transaction.user.updateMany({
        where: { id: user.id, role: Role.SUPER_ADMIN },
        data: { passwordHash },
      });
      if (updated.count !== 1) {
        throw new SafeResetError('The Super Admin account changed during the reset; no changes were applied.');
      }
      await transaction.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });

    console.log('Super Admin password reset completed; active refresh tokens were revoked.');
  } catch (error) {
    if (error instanceof SafeResetError) {
      console.error(error.message);
    } else {
      console.error('Super Admin password reset failed due to a database or runtime error.');
    }
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch(() => {
  console.error('Super Admin password reset failed due to a startup error.');
  process.exitCode = 1;
});
