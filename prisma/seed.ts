import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { PrismaClient, Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env') });

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

async function main(): Promise<void> {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD;

  if (!email || !password) {
    throw new Error('SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD must be set in backend/.env.');
  }
  if (password.length < 12) {
    throw new Error('SUPER_ADMIN_PASSWORD must contain at least 12 characters.');
  }

  const existingSuperAdmin = await prisma.user.findFirst({ where: { role: Role.SUPER_ADMIN } });
  if (existingSuperAdmin && existingSuperAdmin.email !== email) {
    throw new Error(`A Super Admin already exists (${existingSuperAdmin.email}); refusing to create another.`);
  }
  if (existingSuperAdmin) {
    console.log('Super Admin already exists; no changes made.');
    return;
  }

  const existingEmail = await prisma.user.findUnique({ where: { email } });
  if (existingEmail && existingEmail.role !== Role.SUPER_ADMIN) {
    throw new Error('The configured Super Admin email belongs to a non-Super Admin account.');
  }

  const organization = await prisma.organization.upsert({
    where: { slug: 'system' },
    update: {},
    create: { name: 'System', slug: 'system' },
  });
  const passwordHash = await bcrypt.hash(password, 12);

  await prisma.user.create({
    data: {
      email,
      displayName: 'Super Admin',
      passwordHash,
      role: Role.SUPER_ADMIN,
      organizationId: organization.id,
    },
  });

  console.log('Super Admin seed completed.');
}

main()
  .catch((error: unknown) => {
    console.error('Super Admin seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
