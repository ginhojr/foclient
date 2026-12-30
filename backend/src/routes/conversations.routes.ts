import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { authenticate, requireRoles } from '../middlewares/auth';
import { whatsAppManager } from '../providers/whatsapp/WhatsAppManager';
import {
  assignConversationRoundRobin,
  reassignConversations,
} from '../services/queue-routing.service';
import {
  serializeConversation,
  serializeMessage,
} from '../services/serializer.service';

const CONV_INCLUDE = {
  assignedUser: { select: { id: true, name: true, role: true } },
  messages: {
    include: { pixCharge: true },
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

const sendMessageSchema = z.object({
  content: z.string().min(1),
  mode: z.enum(['client_reply', 'internal_note']).default('client_reply'),
});

const openContactSchema = z.object({
  contactId: z.string().uuid(),
});

const handoffSchema = z.object({
  aiActive: z.boolean().optional(),
});

export async function conversationsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/conversations',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Inbox & Chat'],
        summary: 'Lista todas as conversas do tenant com mensagens e status de IA',
      },
    },
    async (request, reply) => {
      const isAgent = request.user!.role === 'AGENT';
      const conversations = await prisma.conversation.findMany({
        where: {
          tenantId: request.tenantId,
          ...(isAgent ? { assignedUserId: request.user!.sub } : {}),
        },
        orderBy: { lastMessageAt: 'desc' },
        include: CONV_INCLUDE,
      });

      return reply.send({
        conversations: conversations.map(serializeConversation),
      });
    }
  );

  app.post(
    '/api/conversations/open',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Inbox & Chat'],
        summary: 'Localiza ou inicia uma conversa para um contato específico',
      },
    },
    async (request, reply) => {
      const parsed = openContactSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'contactId inválido.' });
      }

      const { contactId } = parsed.data;
      const contact = await prisma.contact.findFirst({
        where: { id: contactId, tenantId: request.tenantId },
      });

      if (!contact) {
        return reply.status(404).send({ error: 'Contato não encontrado neste tenant.' });
      }

      let conv = await prisma.conversation.findFirst({
        where: { tenantId: request.tenantId, contactId },
        include: CONV_INCLUDE,
      });

      if (!conv) {
        conv = await prisma.conversation.create({
          data: {
            tenantId: request.tenantId,
            contactId,
            assignedUserId: request.user?.sub ?? null,
            status: 'OPEN',
            unreadCount: 0,
            channel: 'WhatsApp Oficial',
            aiSummary: `Conversa iniciada manualmente pelo painel para ${contact.name} (${contact.origin}).`,
            messages: {
              create: {
                tenantId: request.tenantId,
                senderType: 'INTERNAL_NOTE',
                senderName: 'Sistema FOCLIENT',
                content: `Canal WhatsApp pronto para iniciar conversa ativa com ${contact.name} (${contact.phone}).`,
              },
            },
          },
          include: CONV_INCLUDE,
        });
      }

      return reply.send({ conversation: serializeConversation(conv) });
    }
  );

  app.get(
    '/api/conversations/:id/messages',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Inbox & Chat'],
        summary: 'Retorna histórico completo de mensagens da conversa e zera não-lidas',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };

      const isAgent = request.user!.role === 'AGENT';
      const conv = await prisma.conversation.findFirst({
        where: {
          id,
          tenantId: request.tenantId,
          ...(isAgent ? { assignedUserId: request.user!.sub } : {}),
        },
        include: CONV_INCLUDE,
      });

      if (!conv) {
        return reply.status(404).send({ error: 'Conversa não encontrada.' });
      }

      if (conv.unreadCount > 0) {
        await prisma.conversation.update({
          where: { id: conv.id },
          data: { unreadCount: 0 },
        });
      }

      return reply.send({
        conversationId: conv.id,
        messages: conv.messages.map(serializeMessage),
      });
    }
  );

  app.post(
    '/api/conversations/:id/messages',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Inbox & Chat'],
        summary: 'Envia mensagem pela Inbox (salva no Neon e dispara no WhatsApp real)',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = sendMessageSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Mensagem inválida.' });
      }

      const isAgent = request.user!.role === 'AGENT';
      const conv = await prisma.conversation.findFirst({
        where: {
          id,
          tenantId: request.tenantId,
          ...(isAgent ? { assignedUserId: request.user!.sub } : {}),
        },
        include: { contact: true },
      });

      if (!conv) {
        return reply.status(404).send({ error: 'Conversa não encontrada ou não atribuída a você.' });
      }

      const { content, mode } = parsed.data;
      const isNote = mode === 'internal_note';
      const wasBotMode = conv.status === 'BOT';
      let externalId: string | undefined;
      let deliveredVia = 'internal-note';

      // Dispatch to real WhatsApp if replying to client!
      if (!isNote) {
        try {
          const provider = await whatsAppManager.getProviderForTenant(request.tenantId);
          const sent = await provider.sendText(request.tenantId, conv.contact.phone, content.trim());
          externalId = sent.externalId;
          deliveredVia = sent.deliveredVia;
        } catch (err: any) {
          console.warn('[Inbox Send] WhatsApp dispatch warning:', err?.message || err);
        }
      }

      const senderName = isNote
        ? `${request.user?.name ?? 'Atendente'} (Nota Interna)`
        : `${request.user?.name ?? 'Você'} (Atendente)`;

      if (!isNote && wasBotMode) {
        await prisma.message.create({
          data: {
            tenantId: request.tenantId,
            conversationId: conv.id,
            senderType: 'INTERNAL_NOTE',
            senderName: 'Controle de Atendimento',
            content: `IA pausada automaticamente após intervenção humana de ${request.user?.name ?? 'atendente'}. Clique em "Devolver para IA" quando desejar retomar o atendimento automático.`,
          },
        });
      }

      const message = await prisma.message.create({
        data: {
          tenantId: request.tenantId,
          conversationId: conv.id,
          senderType: isNote ? 'INTERNAL_NOTE' : 'AGENT',
          senderName,
          content: content.trim(),
          externalId,
        },
        include: { pixCharge: true },
      });

      const nextStatus = !isNote ? 'OPEN' : conv.status;
      const updatedConv = await prisma.conversation.update({
        where: { id: conv.id },
        data: {
          status: nextStatus,
          unreadCount: 0,
          assignedUserId: conv.assignedUserId ?? request.user?.sub,
          lastMessageAt: new Date(),
        },
        include: CONV_INCLUDE,
      });

      const serializedMsg = serializeMessage(message);
      const serializedConv = serializeConversation(updatedConv);

      emitToTenant(request.tenantId, 'message:new', {
        tenantId: request.tenantId,
        conversationId: conv.id,
        conversation: serializedConv,
        message: serializedMsg,
      });

      return reply.status(201).send({
        message: serializedMsg,
        conversation: serializedConv,
        deliveredVia,
      });
    }
  );

  app.post(
    '/api/conversations/:id/handoff',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Inbox & Chat'],
        summary: 'Alterna conversa entre Agente de IA (BOT) e Atendimento Humano (OPEN)',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = handoffSchema.safeParse(request.body ?? {});

      const conv = await prisma.conversation.findFirst({
        where: { id, tenantId: request.tenantId },
        include: { contact: true },
      });

      if (!conv) {
        return reply.status(404).send({ error: 'Conversa não encontrada.' });
      }

      const aiAgent = await prisma.aIAgent.findUnique({
        where: { tenantId: request.tenantId },
      });
      const agentName = aiAgent?.name ?? 'Clara IA';

      const targetAiActive =
        parsed.success && parsed.data.aiActive !== undefined
          ? parsed.data.aiActive
          : conv.status !== 'BOT';

      const nextStatus = targetAiActive ? 'BOT' : 'OPEN';
      const noteText = targetAiActive
        ? `Conversa devolvida para o agente ${agentName}.`
        : `Atendimento assumido manualmente por ${request.user?.name ?? 'atendente humano'}.`;

      await prisma.conversation.update({
        where: { id: conv.id },
        data: {
          status: nextStatus,
          assignedUserId: targetAiActive ? null : request.user?.sub,
          lastMessageAt: new Date(),
        },
      });

      await prisma.message.create({
        data: {
          tenantId: request.tenantId,
          conversationId: conv.id,
          senderType: 'INTERNAL_NOTE',
          senderName: 'Controle de Atendimento',
          content: noteText,
        },
      });

      const updated = await prisma.conversation.findUniqueOrThrow({
        where: { id: conv.id },
        include: CONV_INCLUDE,
      });

      const serializedConv = serializeConversation(updated);

      emitToTenant(request.tenantId, 'conversation:handoff', {
        tenantId: request.tenantId,
        conversationId: conv.id,
        aiActive: targetAiActive,
        conversation: serializedConv,
      });

      return reply.send({
        aiActive: targetAiActive,
        conversation: serializedConv,
      });
    }
  );

  // Transfer conversation to another attendant or Round Robin queue (Admin / Manager)
  app.post(
    '/api/conversations/:id/transfer',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Inbox & Chat'],
        summary: 'Transfere atendimento para outro atendente ou para a fila Round Robin preservando histórico',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const bodySchema = z.object({
        targetUserId: z.string().uuid().nullable().optional(),
        reason: z.string().max(240).optional(),
      });
      const parsed = bodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados de transferência inválidos.' });
      }

      const conv = await prisma.conversation.findFirst({
        where: { id, tenantId: request.tenantId },
      });
      if (!conv) {
        return reply.status(404).send({ error: 'Conversa não encontrada.' });
      }

      try {
        if (!parsed.data.targetUserId) {
          const rr = await assignConversationRoundRobin({
            tenantId: request.tenantId,
            conversationId: conv.id,
            reason: parsed.data.reason || `Distribuição manual por ${request.user!.name}`,
            actorUserId: request.user!.sub,
            ipAddress: request.ip,
          });
          const refreshed = await prisma.conversation.findUniqueOrThrow({
            where: { id: conv.id },
            include: CONV_INCLUDE,
          });
          const serialized = serializeConversation(refreshed);
          emitToTenant(request.tenantId, 'conversation:handoff', {
            tenantId: request.tenantId,
            conversationId: conv.id,
            aiActive: false,
            conversation: serialized,
          });
          return reply.send({ ok: true, ...rr, conversation: serialized });
        }

        const result = await reassignConversations({
          tenantId: request.tenantId,
          conversationIds: [conv.id],
          targetUserId: parsed.data.targetUserId,
          reason: parsed.data.reason,
          actorUserId: request.user!.sub,
          actorName: request.user!.name,
          ipAddress: request.ip,
        });
        const refreshed = await prisma.conversation.findUniqueOrThrow({
          where: { id: conv.id },
          include: CONV_INCLUDE,
        });
        return reply.send({
          ok: true,
          ...result,
          conversation: serializeConversation(refreshed),
        });
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Erro ao transferir conversa.' });
      }
    }
  );

  app.patch(
    '/api/conversations/:id/messages/:messageId/feedback',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Inbox & Chat'],
        summary: 'Avalia resposta da IA (GOOD/BAD + nota) para melhoria contínua do atendimento',
      },
    },
    async (request, reply) => {
      const { id, messageId } = request.params as { id: string; messageId: string };
      const bodySchema = z.object({
        rating: z.enum(['GOOD', 'BAD']),
        note: z.string().optional().default(''),
      });
      const parsed = bodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Informe rating GOOD ou BAD.' });
      }

      const existing = await prisma.message.findFirst({
        where: { id: messageId, conversationId: id, tenantId: request.tenantId },
      });
      if (!existing) {
        return reply.status(404).send({ error: 'Mensagem não encontrada nesta conversa.' });
      }

      const updated = await prisma.message.update({
        where: { id: existing.id },
        data: {
          aiRating: parsed.data.rating,
          aiFeedbackNote: parsed.data.note || null,
        },
        include: { pixCharge: true },
      });

      return reply.send({ message: serializeMessage(updated) });
    }
  );

  app.delete(
    '/api/conversations/:id',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Inbox & Chat'],
        summary: 'Apaga uma conversa inteira e todas as suas mensagens no Inbox Omnichannel',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };

      const conv = await prisma.conversation.findFirst({
        where: { id, tenantId: request.tenantId },
        include: { contact: { select: { name: true, phone: true } } },
      });

      if (!conv) {
        return reply.status(404).send({ error: 'Conversa não encontrada.' });
      }

      await prisma.conversation.delete({
        where: { id: conv.id },
      });

      await prisma.auditLog
        .create({
          data: {
            tenantId: request.tenantId,
            userId: request.user?.sub ?? null,
            action: 'CONVERSATION_DELETED',
            entity: 'conversations',
            entityId: conv.id,
            metadata: {
              contactName: conv.contact?.name ?? null,
              contactPhone: conv.contact?.phone ?? null,
            },
            ipAddress: request.ip,
          },
        })
        .catch(() => {});

      emitToTenant(request.tenantId, 'conversation:deleted', {
        tenantId: request.tenantId,
        conversationId: conv.id,
      });

      return reply.send({ ok: true, deletedConversationId: conv.id });
    }
  );
}
