import { Prisma } from '@prisma/client';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitAutomationEvent } from './automation-engine.service';

export const PROTOCOL_INCLUDE = {
  contact: { select: { id: true, name: true, phone: true, email: true } },
  service: {
    select: {
      id: true,
      name: true,
      price: true,
      requiresInPersonQuote: true,
      durationMinutes: true,
    },
  },
  professional: { select: { id: true, name: true, specialty: true, userId: true } },
  assignedUser: { select: { id: true, name: true, email: true, role: true } },
  appointment: {
    select: {
      id: true,
      startAt: true,
      endAt: true,
      status: true,
      unit: { select: { id: true, name: true } },
    },
  },
} as const;

export type FullServiceProtocol = Prisma.ServiceProtocolGetPayload<{
  include: typeof PROTOCOL_INCLUDE;
}>;

export function serializeProtocol(p: FullServiceProtocol) {
  return {
    id: p.id,
    tenantId: p.tenantId,
    code: p.code,
    contactId: p.contactId,
    contactName: p.contact?.name ?? 'Cliente',
    contactPhone: p.contact?.phone ?? '',
    conversationId: p.conversationId,
    appointmentId: p.appointmentId,
    appointmentStartAt: p.appointment?.startAt?.toISOString() ?? null,
    appointmentStatus: p.appointment?.status ?? null,
    unitName: p.appointment?.unit?.name ?? null,
    serviceId: p.serviceId,
    serviceName: p.serviceName,
    professionalId: p.professionalId,
    professionalName: p.professional?.name ?? null,
    assignedUserId: p.assignedUserId,
    assignedUserName: p.assignedUser?.name ?? null,
    isInPersonQuote: p.isInPersonQuote,
    quoteStatus: p.quoteStatus as 'PENDING' | 'APPROVED' | 'REJECTED',
    quotedAmount: p.quotedAmount,
    negotiatedAmount: p.negotiatedAmount,
    saleStatus: p.saleStatus as 'OPEN' | 'SOLD' | 'LOST',
    amountReceived: p.amountReceived,
    pendingAmount: Math.max(
      0,
      (p.saleStatus === 'SOLD' ? p.negotiatedAmount || p.quotedAmount : 0) - p.amountReceived
    ),
    paymentMethod: p.paymentMethod,
    paidAt: p.paidAt ? p.paidAt.toISOString() : null,
    notes: p.notes,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

async function generateNextProtocolCode(
  tx: Prisma.TransactionClient,
  tenantId: string
): Promise<string> {
  const year = new Date().getFullYear();
  const lockKey = `foclient:proto_seq:${tenantId}:${year}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

  const count = await tx.serviceProtocol.count({
    where: {
      tenantId,
      code: { startsWith: `PROT-${year}-` },
    },
  });

  const seq = String(count + 1).padStart(4, '0');
  return `PROT-${year}-${seq}`;
}

export async function createOrReuseProtocolForAppointment(params: {
  tenantId: string;
  contactId: string;
  appointmentId: string;
  serviceId?: string | null;
  serviceName: string;
  professionalId?: string | null;
  assignedUserId?: string | null;
  isInPersonQuote?: boolean;
  quotedAmount?: number;
  notes?: string;
  actorUserId?: string | null;
}) {
  const existing = await prisma.serviceProtocol.findFirst({
    where: {
      tenantId: params.tenantId,
      appointmentId: params.appointmentId,
    },
    include: PROTOCOL_INCLUDE,
  });
  if (existing) return serializeProtocol(existing);

  // Try to locate professional's linked user and latest conversation for this contact
  const [prof, latestConv] = await Promise.all([
    params.professionalId
      ? prisma.professional.findFirst({
          where: { id: params.professionalId, tenantId: params.tenantId },
          select: { userId: true },
        })
      : Promise.resolve(null),
    prisma.conversation.findFirst({
      where: { tenantId: params.tenantId, contactId: params.contactId },
      orderBy: { lastMessageAt: 'desc' },
      select: { id: true, assignedUserId: true },
    }),
  ]);

  const resolvedAssignedUserId =
    params.assignedUserId ?? prof?.userId ?? latestConv?.assignedUserId ?? null;

  const created = await prisma.$transaction(async (tx) => {
    const code = await generateNextProtocolCode(tx, params.tenantId);
    return tx.serviceProtocol.create({
      data: {
        tenantId: params.tenantId,
        code,
        contactId: params.contactId,
        conversationId: latestConv?.id ?? null,
        appointmentId: params.appointmentId,
        serviceId: params.serviceId ?? null,
        serviceName: params.serviceName,
        professionalId: params.professionalId ?? null,
        assignedUserId: resolvedAssignedUserId,
        isInPersonQuote: Boolean(params.isInPersonQuote),
        quoteStatus: params.isInPersonQuote ? 'PENDING' : 'APPROVED',
        quotedAmount: params.isInPersonQuote ? 0 : Number(params.quotedAmount || 0),
        negotiatedAmount: params.isInPersonQuote ? 0 : Number(params.quotedAmount || 0),
        saleStatus: 'OPEN',
        amountReceived: 0,
        notes: params.notes || '',
        updatedByUserId: params.actorUserId ?? null,
      },
      include: PROTOCOL_INCLUDE,
    });
  }, { maxWait: 10000, timeout: 20000 });

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actorUserId ?? null,
    action: 'PROTOCOL_CREATED',
    entity: 'service_protocols',
    entityId: created.id,
    metadata: {
      code: created.code,
      serviceName: created.serviceName,
      isInPersonQuote: created.isInPersonQuote,
      appointmentId: created.appointmentId,
    },
  });

  return serializeProtocol(created);
}

export async function createManualProtocol(params: {
  tenantId: string;
  contactId: string;
  conversationId?: string | null;
  appointmentId?: string | null;
  serviceId?: string | null;
  serviceName?: string;
  professionalId?: string | null;
  assignedUserId?: string | null;
  isInPersonQuote?: boolean;
  quoteStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
  quotedAmount?: number;
  negotiatedAmount?: number;
  saleStatus?: 'OPEN' | 'SOLD' | 'LOST';
  amountReceived?: number;
  paymentMethod?: string;
  notes?: string;
  actorUserId?: string | null;
  ipAddress?: string | null;
}) {
  const contact = await prisma.contact.findFirst({
    where: { id: params.contactId, tenantId: params.tenantId },
  });
  if (!contact) throw new Error('Cliente não encontrado nesta empresa.');

  const svc = params.serviceId
    ? await prisma.scheduleService.findFirst({
        where: { id: params.serviceId, tenantId: params.tenantId },
      })
    : null;

  const isInPerson =
    params.isInPersonQuote !== undefined
      ? params.isInPersonQuote
      : Boolean(svc?.requiresInPersonQuote);
  const serviceName = params.serviceName?.trim() || svc?.name || 'Atendimento / Serviço';
  const quotedAmount =
    params.quotedAmount !== undefined ? params.quotedAmount : isInPerson ? 0 : svc?.price ?? 0;
  const negotiatedAmount =
    params.negotiatedAmount !== undefined ? params.negotiatedAmount : quotedAmount;
  const amountReceived = Number(params.amountReceived ?? 0);

  const created = await prisma.$transaction(async (tx) => {
    const code = await generateNextProtocolCode(tx, params.tenantId);
    return tx.serviceProtocol.create({
      data: {
        tenantId: params.tenantId,
        code,
        contactId: contact.id,
        conversationId: params.conversationId ?? null,
        appointmentId: params.appointmentId ?? null,
        serviceId: svc?.id ?? null,
        serviceName,
        professionalId: params.professionalId ?? null,
        assignedUserId: params.assignedUserId ?? params.actorUserId ?? null,
        isInPersonQuote: isInPerson,
        quoteStatus: params.quoteStatus ?? (isInPerson ? 'PENDING' : 'APPROVED'),
        quotedAmount,
        negotiatedAmount,
        saleStatus: params.saleStatus ?? (amountReceived > 0 ? 'SOLD' : 'OPEN'),
        amountReceived,
        paymentMethod: params.paymentMethod ?? '',
        paidAt: amountReceived > 0 ? new Date() : null,
        notes: params.notes ?? '',
        updatedByUserId: params.actorUserId ?? null,
      },
      include: PROTOCOL_INCLUDE,
    });
  }, { maxWait: 10000, timeout: 20000 });

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actorUserId ?? null,
    action: 'PROTOCOL_CREATED',
    entity: 'service_protocols',
    entityId: created.id,
    metadata: {
      code: created.code,
      contactName: contact.name,
      serviceName: created.serviceName,
      negotiatedAmount: created.negotiatedAmount,
      amountReceived: created.amountReceived,
    },
    ipAddress: params.ipAddress ?? undefined,
  });

  return serializeProtocol(created);
}

export async function updateServiceProtocol(params: {
  tenantId: string;
  protocolId: string;
  quoteStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
  quotedAmount?: number;
  negotiatedAmount?: number;
  saleStatus?: 'OPEN' | 'SOLD' | 'LOST';
  amountReceived?: number;
  paymentMethod?: string;
  professionalId?: string | null;
  assignedUserId?: string | null;
  notes?: string;
  actorUserId?: string | null;
  ipAddress?: string | null;
}) {
  const existing = await prisma.serviceProtocol.findFirst({
    where: { id: params.protocolId, tenantId: params.tenantId },
  });
  if (!existing) throw new Error('Protocolo não encontrado nesta empresa.');

  const nextQuoteStatus = params.quoteStatus ?? existing.quoteStatus;
  const nextQuoted = params.quotedAmount !== undefined ? params.quotedAmount : existing.quotedAmount;
  const nextNegotiated =
    params.negotiatedAmount !== undefined ? params.negotiatedAmount : existing.negotiatedAmount;
  const nextReceived =
    params.amountReceived !== undefined ? params.amountReceived : existing.amountReceived;

  let nextSaleStatus = params.saleStatus ?? existing.saleStatus;
  if (params.saleStatus === undefined) {
    if (nextQuoteStatus === 'REJECTED') {
      nextSaleStatus = 'LOST';
    } else if (nextReceived > 0 || (nextQuoteStatus === 'APPROVED' && nextNegotiated > 0)) {
      nextSaleStatus = 'SOLD';
    }
  }

  const paidAt =
    nextReceived > 0 ? existing.paidAt ?? new Date() : null;

  const updated = await prisma.serviceProtocol.update({
    where: { id: existing.id },
    data: {
      quoteStatus: nextQuoteStatus,
      quotedAmount: nextQuoted,
      negotiatedAmount: nextNegotiated,
      saleStatus: nextSaleStatus,
      amountReceived: nextReceived,
      paymentMethod: params.paymentMethod !== undefined ? params.paymentMethod : existing.paymentMethod,
      paidAt,
      ...(params.professionalId !== undefined ? { professionalId: params.professionalId } : {}),
      ...(params.assignedUserId !== undefined ? { assignedUserId: params.assignedUserId } : {}),
      ...(params.notes !== undefined ? { notes: params.notes } : {}),
      updatedByUserId: params.actorUserId ?? existing.updatedByUserId,
    },
    include: PROTOCOL_INCLUDE,
  });

  // Update contact lifetime metrics when payment increases
  if (nextReceived > existing.amountReceived) {
    const delta = nextReceived - existing.amountReceived;
    await prisma.contact
      .update({
        where: { id: existing.contactId },
        data: {
          totalSpent: { increment: delta },
          lastPurchaseAt: new Date(),
          ...(existing.amountReceived === 0 ? { purchaseCount: { increment: 1 } } : {}),
          stage: 'ganho',
        },
      })
      .catch(() => {});
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actorUserId ?? null,
    action: 'PROTOCOL_UPDATED',
    entity: 'service_protocols',
    entityId: updated.id,
    metadata: {
      code: updated.code,
      previous: {
        quoteStatus: existing.quoteStatus,
        negotiatedAmount: existing.negotiatedAmount,
        saleStatus: existing.saleStatus,
        amountReceived: existing.amountReceived,
      },
      next: {
        quoteStatus: updated.quoteStatus,
        negotiatedAmount: updated.negotiatedAmount,
        saleStatus: updated.saleStatus,
        amountReceived: updated.amountReceived,
      },
    },
    ipAddress: params.ipAddress ?? undefined,
  });

  if (nextSaleStatus === 'SOLD' && existing.saleStatus !== 'SOLD') {
    void emitAutomationEvent({
      tenantId: params.tenantId,
      triggerType: 'PURCHASE_COMPLETED',
      contactId: existing.contactId,
      eventId: `protocol-sold:${updated.id}`,
      payload: {
        protocolCode: updated.code,
        serviceName: updated.serviceName,
        negotiatedAmount: updated.negotiatedAmount,
        amountReceived: updated.amountReceived,
      },
    });
  }

  return serializeProtocol(updated);
}
