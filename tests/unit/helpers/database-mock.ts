import { jest } from '@jest/globals';

/*
 * Stand-in for src/config/database.ts. Use it with:
 *   jest.mock('<path>/src/config/database.js', () => jest.requireActual('../helpers/database-mock.js'));
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AsyncMock = jest.Mock<(...args: any[]) => Promise<any>>;
const methods = [
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
  'create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany', 'count',
] as const;
type ModelMock = Record<typeof methods[number], AsyncMock>;

// Like Prisma, every method returns a promise even when a test has not set a result.
const asyncMock = (): AsyncMock => (jest.fn() as AsyncMock).mockResolvedValue(undefined);
const model = (): ModelMock => Object.fromEntries(methods.map((name) => [name, asyncMock()])) as ModelMock;

export const createPrismaMock = () => ({
  user: model(),
  organization: model(),
  refreshToken: model(),
  passwordResetCode: model(),
  conversation: model(),
  conversationMember: model(),
  message: model(),
  messageAttachment: model(),
  messageReaction: model(),
  hiddenMessage: model(),
  folder: model(),
  file: model(),
  $queryRaw: asyncMock(),
  $executeRaw: asyncMock(),
  $disconnect: asyncMock(),
  $transaction: asyncMock(),
});

export const prisma = createPrismaMock();

/** Clears every call and queued result, then restores both $transaction forms. */
export function resetDatabase(): void {
  for (const entry of Object.values(prisma)) {
    const mocks = typeof entry === 'function' ? [entry] : Object.values(entry);
    mocks.forEach((method) => method.mockReset().mockResolvedValue(undefined));
  }
  prisma.$transaction.mockImplementation(async (work: unknown) => (
    typeof work === 'function' ? work(prisma) : Promise.all(work as Promise<unknown>[])
  ));
}

resetDatabase();
