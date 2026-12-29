import { createPrismaMock } from './database-mock.js';
import { waitFor } from './wait-for.js';

/** Runs a Prisma command-line script against a mock database. No .env file is read. */
export async function runScript(load: () => Promise<unknown>, database: ReturnType<typeof createPrismaMock>) {
  jest.resetModules();
  jest.doMock('dotenv', () => ({ config: jest.fn() }));
  jest.doMock('@prisma/adapter-pg', () => ({ PrismaPg: jest.fn() }));
  jest.doMock('bcryptjs', () => ({ __esModule: true, default: { hash: async (value: string) => `hash(${value})` } }));
  jest.doMock('@prisma/client', () => ({
    PrismaClient: jest.fn(() => database), Role: { SUPER_ADMIN: 'SUPER_ADMIN', USER: 'USER' },
  }));
  database.$transaction.mockImplementation(async (work: (db: unknown) => unknown) => work(database));
  database.$disconnect.mockResolvedValue(undefined);

  const lines: string[] = [];
  const record = (...values: unknown[]) => { lines.push(values.map(String).join(' ')); };
  const spies = [jest.spyOn(console, 'log'), jest.spyOn(console, 'error')].map((spy) => spy.mockImplementation(record));
  const previous = process.exitCode;
  process.exitCode = undefined;
  try {
    await load();
    // The scripts do not export their promise, but every outcome ends with one line of output.
    await waitFor(() => lines.length > 0);
    return { output: lines.join('\n'), exitCode: process.exitCode };
  } finally {
    process.exitCode = previous;
    spies.forEach((spy) => spy.mockRestore());
  }
}
