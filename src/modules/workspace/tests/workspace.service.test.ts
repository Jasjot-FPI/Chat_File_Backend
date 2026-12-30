import { beforeEach, describe, expect, test } from '@jest/globals';
import { createPrismaMock } from '../../../../tests/unit/helpers/database-mock.js';
import { ids } from '../../../../tests/unit/helpers/fixtures.js';

describe('getWorkspaceId', () => {
  const database = createPrismaMock();
  let getWorkspaceId: () => Promise<string>;

  // The id is cached in the module, so every test loads a fresh copy.
  beforeEach(async () => {
    database.organization.findUnique.mockReset();
    jest.resetModules();
    jest.doMock('../../../config/database.js', () => ({ prisma: database }));
    ({ getWorkspaceId } = await import('../workspace.service.js'));
  });

  test('reads the system organization once and then uses the cached id', async () => {
    database.organization.findUnique.mockResolvedValue({ id: ids.organization });
    await expect(getWorkspaceId()).resolves.toBe(ids.organization);
    await expect(getWorkspaceId()).resolves.toBe(ids.organization);
    expect(database.organization.findUnique).toHaveBeenCalledTimes(1);
    expect(database.organization.findUnique).toHaveBeenCalledWith({ where: { slug: 'system' }, select: { id: true } });
  });

  test('conflict: a missing system organization is a 409 and is not cached', async () => {
    database.organization.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: ids.organization });
    await expect(getWorkspaceId()).rejects.toMatchObject({ status: 409, code: 'SYSTEM_ORGANIZATION_MISSING' });
    await expect(getWorkspaceId()).resolves.toBe(ids.organization);
  });
});
