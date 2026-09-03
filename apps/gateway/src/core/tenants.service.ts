/**
 * Tenants de Channels y su mapeo por suscriptor (TenantRef).
 *
 * Un producto habla de SU tenant (`externalRef`: publicId en Tickets, workspaceId
 * en Agents). Acá lo resolvemos al Tenant de Channels, creándolo si es la primera
 * vez. El slug se deriva del nombre y se desambigua con sufijos.
 */
import type { Tenant } from '@prisma/client';

import { AppError } from '../shared/errors';
import { newId, slugify } from '../shared/ids';
import { prisma } from '../shared/prisma';

async function uniqueSlug(base: string): Promise<string> {
  let slug = base;
  let n = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const taken = await prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (!taken) return slug;
    n += 1;
    slug = `${base}-${n}`;
  }
}

/** Resuelve (o crea) el Tenant de un suscriptor por su referencia externa. */
export async function resolveTenant(subscriberId: string, externalRef: string, name?: string): Promise<Tenant> {
  const ref = await prisma.tenantRef.findUnique({
    where: { subscriberId_externalRef: { subscriberId, externalRef } },
    include: { tenant: true },
  });
  if (ref) {
    if (name && name !== ref.tenant.name) {
      return prisma.tenant.update({ where: { id: ref.tenantId }, data: { name } });
    }
    return ref.tenant;
  }
  const tenantName = name?.trim() || externalRef;
  const tenant = await prisma.tenant.create({
    data: { id: newId('ten'), name: tenantName, slug: await uniqueSlug(slugify(tenantName)) },
  });
  await prisma.tenantRef.create({ data: { id: newId('tref'), subscriberId, tenantId: tenant.id, externalRef } });
  return tenant;
}

/** Tenant existente de un suscriptor (404 si no lo referenció nunca). */
export async function requireTenant(subscriberId: string, externalRef: string): Promise<Tenant> {
  const ref = await prisma.tenantRef.findUnique({
    where: { subscriberId_externalRef: { subscriberId, externalRef } },
    include: { tenant: true },
  });
  if (!ref) throw new AppError('NOT_FOUND', 'tenant_not_found');
  return ref.tenant;
}

/** Vincula un tenant ya existente de Channels a otro suscriptor (consola). */
export async function linkTenant(subscriberId: string, tenantId: string, externalRef: string): Promise<void> {
  await prisma.tenantRef.upsert({
    where: { subscriberId_tenantId: { subscriberId, tenantId } },
    create: { id: newId('tref'), subscriberId, tenantId, externalRef },
    update: { externalRef },
  });
}
