import { prisma } from '../../config/database.js';

export function findWorkspace() {
  return prisma.organization.findUnique({ where: { slug: 'system' }, select: { id: true } });
}
