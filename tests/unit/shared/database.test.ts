import { expect, test } from '@jest/globals';

test('one Prisma client is created with the configured connection string', async () => {
  const PrismaPg = jest.fn();
  const PrismaClient = jest.fn();
  jest.doMock('@prisma/adapter-pg', () => ({ PrismaPg }));
  jest.doMock('@prisma/client', () => ({ PrismaClient }));

  const { prisma } = await import('../../../src/config/database.js');

  expect(PrismaPg).toHaveBeenCalledWith({ connectionString: process.env.DATABASE_URL });
  expect(PrismaClient).toHaveBeenCalledTimes(1);
  expect(PrismaClient).toHaveBeenCalledWith({ adapter: PrismaPg.mock.instances[0] });
  expect(prisma).toBe(PrismaClient.mock.instances[0]);
});
