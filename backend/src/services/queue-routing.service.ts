import { Prisma } from '@prisma/client';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { serializeConversation } from './serializer.service';

export interface AssignedAttendantResult {
  assignedUser: { id: string; name: string; email: string; role: string } | null;
  queueStatus: 'ASSIGNED' | 'WAITING_QUEUE';
}

/**
 * Atomic Round Robin distributor backed by a PostgreSQL transactional advisory lock.
 * Guarantees zero duplicate/race assignments across concurrent requests.
 * Eligible attendants: active users of the tenant with isAvailableForQueue = true and isOnVacation = false
 * (includes TENANT_ADMIN/MANAGER who opted into the queue + AGENTs, excluding SUPER_ADMIN).
 */
export async function assignConversationRoundRobin(params: {
  tenantId: string;
  conversationId: string;
  reason?: string;
  excludeUserIds?: string[];
  actorUserId?: string | null;
  ipAddress?: string | null;
}): Promise<AssignedAttendantResult> {
  const { tenantId, conversationId, reason, excludeUserIds = [], actorUserId, ipAddress } = params;

  const result = await prisma.$transaction(async (tx) => {
    const lockKey = `foclient:round_robin:${tenantId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

    const [tenant, eligibleUsers] = await Promise.all([
      tx.tenant.findUnique({
        where: { id: tenantId },
        select: { id: true, roundRobinCursor: true },
      }),
      tx.user.findMany({
        where: {
          tenantId,
          isActive: true,
          isAvailableForQueue: true,
          isOnVacation: false,
          role: { in: ['TENANT_ADMIN', 'MANAGER', 'AGENT'] },
          ...(excludeUserIds.length > 0 ? { id: { notIn: excludeUserIds } } : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, email: true, role: true },
      }),
    ]);

    if (!tenant || eligibleUsers.length === 0) {
      await tx.conversation.updateMany({
        where: { id: conversationId, tenantId },
        data: {
          assignedUserId: null,
          status: 'PENDING',
          lastMessageAt: new Date(),
        },
      });
      await tx.message.create({
        data: {
          tenantId,
          conversationId,
          senderType: 'INTERNAL_NOTE',
          senderName: 'Distribuição de Fila',
          content:
            'Nenhum atendente disponível no momento. Conversa mantida pendente na fila de espera.',
        },
      });
      return { assignedUser: null, queueStatus: 'WAITING_QUEUE' as const };
    }

    const lastIdx = tenant.roundRobinCursor
      ? eligibleUsers.findIndex((u) => u.id === tenant.roundRobinCursor)
      : -1;
    const nextIdx = lastIdx >= 0 ? (lastIdx + 1) % eligibleUsers.length : 0;
    const chosen = eligibleUsers[nextIdx];

    await Promise.all([
      tx.tenant.update({
        where: { id: tenantId },
        data: { roundRobinCursor: chosen.id },
      }),
      tx.conversation.updateMany({
        where: { id: conversationId, tenantId },
        data: {
          assignedUserId: chosen.id,
          status: 'PENDING',
          lastMessageAt: new Date(),
        },
      }),
      tx.serviceProtocol.updateMany({
        where: { tenantId, conversationId, saleStatus: 'OPEN' },
        data: { assignedUserId: chosen.id },
      }),
      tx.message.create({
        data: {
          tenantId,
          conversationId,
          senderType: 'INTERNAL_NOTE',
          senderName: 'Distribuição Round Robin',
          content: `Atendimento atribuído automaticamente para ${chosen.name} via fila circular.${reason ? ` Motivo: ${reason}` : ''}`,
        },
      }),
    ]);

    return { assignedUser: chosen, queueStatus: 'ASSIGNED' as const };
  });

  if (result.assignedUser) {
    await recordAuditLog({
      tenantId,
      userId: actorUserId ?? null,
      action: 'CONVERSATION_ROUND_ROBIN_ASSIGNED',
      entity: 'conversations',
      entityId: conversationId,
      metadata: {
        assignedUserId: result.assignedUser.id,
        assignedUserName: result.assignedUser.name,
        reason: reason || 'Handoff / Nova entrada em fila',
      },
      ipAddress: ipAddress ?? undefined,
    });
  }

  return result;
}

/**
 * Reassign one or multiple conversations (and open protocols) from an attendant (e.g. vacation/absence)
 * to a specific target user OR automatically via Round Robin, preserving full history and protocols.
 */
export async function reassignConversations(params: {
  tenantId: string;
  fromUserId?: string | null;
  conversationIds?: string[];
  targetUserId?: string | null; // null => auto Round Robin
  reason?: string;
  actorUserId: string;
  actorName: string;
  ipAddress?: string | null;
}) {
  const {
    tenantId,
    fromUserId,
    conversationIds,
    targetUserId,
    reason,
    actorUserId,
    actorName,
    ipAddress,
  } = params;

  const whereClause: Prisma.ConversationWhereInput = {
    tenantId,
    status: { in: ['OPEN', 'PENDING'] },
    ...(conversationIds && conversationIds.length > 0 ? { id: { in: conversationIds } } : {}),
    ...(fromUserId ? { assignedUserId: fromUserId } : {}),
  };

  const targetConversations = await prisma.conversation.findMany({
    where: whereClause,
    include: {
      contact: { select: { id: true, name: true } },
      assignedUser: { select: { id: true, name: true } },
    },
    orderBy: { lastMessageAt: 'desc' },
  });

  if (targetConversations.length === 0) {
    return { transferredCount: 0, details: [] as { conversationId: string; toUserName: string | null }[] };
  }

  let fixedTarget: { id: string; name: string } | null = null;
  if (targetUserId) {
    fixedTarget = await prisma.user.findFirst({
      where: { id: targetUserId, tenantId, isActive: true },
      select: { id: true, name: true },
    });
    if (!fixedTarget) {
      throw new Error('Atendente de destino não encontrado ou inativo nesta empresa.');
    }
  }

  const details: { conversationId: string; toUserId: string | null; toUserName: string | null }[] = [];

  for (const conv of targetConversations) {
    let chosenUser: { id: string; name: string } | null = fixedTarget;

    if (!chosenUser) {
      const rr = await assignConversationRoundRobin({
        tenantId,
        conversationId: conv.id,
        reason: reason || `Remanejamento por ${actorName}`,
        excludeUserIds: fromUserId ? [fromUserId] : [],
        actorUserId,
        ipAddress,
      });
      chosenUser = rr.assignedUser ? { id: rr.assignedUser.id, name: rr.assignedUser.name } : null;
    } else {
      await prisma.$transaction(async (tx) => {
        await tx.conversation.update({
          where: { id: conv.id },
          data: {
            assignedUserId: chosenUser!.id,
            status: conv.status === 'BOT' ? 'OPEN' : conv.status,
            lastMessageAt: new Date(),
          },
        });
        await tx.serviceProtocol.updateMany({
          where: { tenantId, conversationId: conv.id, saleStatus: 'OPEN' },
          data: { assignedUserId: chosenUser!.id },
        });
        await tx.message.create({
          data: {
            tenantId,
            conversationId: conv.id,
            senderType: 'INTERNAL_NOTE',
            senderName: 'Transferência de Atendimento',
            content: `Atendimento transferido de ${conv.assignedUser?.name || 'Fila'} para ${chosenUser!.name} por ${actorName}.${reason ? ` Motivo: ${reason}` : ''} Histórico e protocolo preservados.`,
          },
        });
      });

      await recordAuditLog({
        tenantId,
        userId: actorUserId,
        action: 'CONVERSATION_REASSIGNED',
        entity: 'conversations',
        entityId: conv.id,
        metadata: {
          fromUserId: conv.assignedUserId,
          fromUserName: conv.assignedUser?.name || null,
          toUserId: chosenUser.id,
          toUserName: chosenUser.name,
          reason: reason || null,
        },
        ipAddress: ipAddress ?? undefined,
      });
    }

    const updatedConv = await prisma.conversation.findUnique({
      where: { id: conv.id },
      include: {
        assignedUser: { select: { id: true, name: true, role: true } },
        messages: { include: { pixCharge: true }, orderBy: { createdAt: 'asc' } },
      },
    });

    if (updatedConv) {
      emitToTenant(tenantId, 'conversation:handoff', {
        tenantId,
        conversationId: conv.id,
        aiActive: updatedConv.status === 'BOT',
        conversation: serializeConversation(updatedConv),
      });
    }

    details.push({
      conversationId: conv.id,
      toUserId: chosenUser?.id ?? null,
      toUserName: chosenUser?.name ?? null,
    });
  }

  return {
    transferredCount: details.length,
    details,
  };
}
