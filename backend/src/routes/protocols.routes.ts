import { Prisma } from '@prisma/client';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middlewares/auth';
import {
  createManualProtocol,
  PROTOCOL_INCLUDE,
  serializeProtocol,
  updateServiceProtocol,
} from '../services/protocol.service';

const createProtocolSchema = z.object({
  contactId: z.string().uuid(),
  conversationId: z.string().uuid().nullable().optional(),
  appointmentId: z.string().uuid().nullable().optional(),
  serviceId: z.string().uuid().nullable().optional(),
  serviceName: z.string().trim().min(2).optional(),
  professionalId: z.string().uuid().nullable().optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  isInPersonQuote: z.boolean().optional(),
  quoteStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  quotedAmount: z.coerce.number().min(0).optional(),
  negotiatedAmount: z.coerce.number().min(0).optional(),
  saleStatus: z.enum(['OPEN', 'SOLD', 'LOST']).optional(),
  amountReceived: z.coerce.number().min(0).optional(),
  paymentMethod: z.string().max(60).optional(),
  notes: z.string().max(2000).optional(),
});

const updateProtocolSchema = z.object({
  quoteStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  quotedAmount: z.coerce.number().min(0).optional(),
  negotiatedAmount: z.coerce.number().min(0).optional(),
  saleStatus: z.enum(['OPEN', 'SOLD', 'LOST']).optional(),
  amountReceived: z.coerce.number().min(0).optional(),
  paymentMethod: z.string().max(60).optional(),
  professionalId: z.string().uuid().nullable().optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  notes: z.string().max(2000).optional(),
});

export async function protocolsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/protocols',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Protocolos & Financeiro de Serviços'],
        summary: 'Lista protocolos únicos de atendimento e orçamentos (com isolamento por empresa e perfil)',
      },
    },
    async (request, reply) => {
      const q = request.query as {
        contactId?: string;
        professionalId?: string;
        quoteStatus?: string;
        saleStatus?: string;
        startDate?: string;
        endDate?: string;
      };

      const isAgent = request.user!.role === 'AGENT';
      let agentScope: Prisma.ServiceProtocolWhereInput = {};
      if (isAgent) {
        const myProf = await prisma.professional.findFirst({
          where: { tenantId: request.tenantId, userId: request.user!.sub },
          select: { id: true },
        });
        agentScope = {
          OR: [
            { assignedUserId: request.user!.sub },
            ...(myProf ? [{ professionalId: myProf.id }] : []),
          ],
        };
      }

      const protocols = await prisma.serviceProtocol.findMany({
        where: {
          tenantId: request.tenantId,
          ...agentScope,
          ...(q.contactId ? { contactId: q.contactId } : {}),
          ...(q.professionalId ? { professionalId: q.professionalId } : {}),
          ...(q.quoteStatus ? { quoteStatus: q.quoteStatus } : {}),
          ...(q.saleStatus ? { saleStatus: q.saleStatus } : {}),
          ...(q.startDate || q.endDate
            ? {
                createdAt: {
                  ...(q.startDate ? { gte: new Date(`${q.startDate}T00:00:00-03:00`) } : {}),
                  ...(q.endDate ? { lte: new Date(`${q.endDate}T23:59:59-03:00`) } : {}),
                },
              }
            : {}),
        },
        include: PROTOCOL_INCLUDE,
        orderBy: { createdAt: 'desc' },
        take: 200,
      });

      return reply.send({ protocols: protocols.map(serializeProtocol) });
    }
  );

  app.get(
    '/api/protocols/financial-summary',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Protocolos & Financeiro de Serviços'],
        summary: 'Painel financeiro dos atendimentos/serviços (orçado, vendido e recebido — separado da assinatura SaaS)',
      },
    },
    async (request, reply) => {
      const q = request.query as {
        startDate?: string;
        endDate?: string;
        professionalId?: string;
        quoteStatus?: string;
      };

      const isAgent = request.user!.role === 'AGENT';
      let agentScope: Prisma.ServiceProtocolWhereInput = {};
      if (isAgent) {
        const myProf = await prisma.professional.findFirst({
          where: { tenantId: request.tenantId, userId: request.user!.sub },
          select: { id: true },
        });
        agentScope = {
          OR: [
            { assignedUserId: request.user!.sub },
            ...(myProf ? [{ professionalId: myProf.id }] : []),
          ],
        };
      }

      const protocols = await prisma.serviceProtocol.findMany({
        where: {
          tenantId: request.tenantId,
          ...agentScope,
          ...(q.professionalId ? { professionalId: q.professionalId } : {}),
          ...(q.quoteStatus ? { quoteStatus: q.quoteStatus } : {}),
          ...(q.startDate || q.endDate
            ? {
                createdAt: {
                  ...(q.startDate ? { gte: new Date(`${q.startDate}T00:00:00-03:00`) } : {}),
                  ...(q.endDate ? { lte: new Date(`${q.endDate}T23:59:59-03:00`) } : {}),
                },
              }
            : {}),
        },
        include: PROTOCOL_INCLUDE,
        orderBy: { createdAt: 'desc' },
      });

      let totalQuoted = 0;
      let totalSold = 0;
      let totalReceived = 0;
      let pendingQuotesCount = 0;
      let approvedQuotesCount = 0;
      let rejectedQuotesCount = 0;
      let inPersonQuotesCount = 0;

      for (const p of protocols) {
        totalQuoted += p.quotedAmount || 0;
        if (p.saleStatus === 'SOLD' || p.quoteStatus === 'APPROVED') {
          totalSold += p.negotiatedAmount || p.quotedAmount || 0;
        }
        totalReceived += p.amountReceived || 0;
        if (p.quoteStatus === 'PENDING') pendingQuotesCount += 1;
        if (p.quoteStatus === 'APPROVED') approvedQuotesCount += 1;
        if (p.quoteStatus === 'REJECTED') rejectedQuotesCount += 1;
        if (p.isInPersonQuote) inPersonQuotesCount += 1;
      }

      return reply.send({
        summary: {
          totalProtocols: protocols.length,
          totalQuoted,
          totalSold,
          totalReceived,
          pendingToReceive: Math.max(0, totalSold - totalReceived),
          pendingQuotesCount,
          approvedQuotesCount,
          rejectedQuotesCount,
          inPersonQuotesCount,
        },
        protocols: protocols.map(serializeProtocol),
      });
    }
  );

  app.post(
    '/api/protocols',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Protocolos & Financeiro de Serviços'],
        summary: 'Cria protocolo único de atendimento vinculado a cliente, serviço e profissional',
      },
    },
    async (request, reply) => {
      const parsed = createProtocolSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Dados do protocolo inválidos.',
          details: parsed.error.flatten(),
        });
      }

      try {
        const protocol = await createManualProtocol({
          tenantId: request.tenantId,
          ...parsed.data,
          actorUserId: request.user!.sub,
          ipAddress: request.ip,
        });
        return reply.status(201).send({ protocol });
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Erro ao criar protocolo.' });
      }
    }
  );

  app.put(
    '/api/protocols/:id',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Protocolos & Financeiro de Serviços'],
        summary: 'Atualiza orçamento presencial, valor negociado, status de venda e valor recebido no protocolo',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = updateProtocolSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Dados de atualização inválidos.',
          details: parsed.error.flatten(),
        });
      }

      // Enforce AGENT ownership server-side
      if (request.user!.role === 'AGENT') {
        const existing = await prisma.serviceProtocol.findFirst({
          where: { id, tenantId: request.tenantId },
          include: { professional: { select: { userId: true } } },
        });
        if (!existing) {
          return reply.status(404).send({ error: 'Protocolo não encontrado.' });
        }
        const ownsProtocol =
          existing.assignedUserId === request.user!.sub ||
          existing.professional?.userId === request.user!.sub;
        if (!ownsProtocol) {
          return reply.status(403).send({
            error: 'Você só pode atualizar protocolos atribuídos ao seu atendimento.',
          });
        }
      }

      try {
        const protocol = await updateServiceProtocol({
          tenantId: request.tenantId,
          protocolId: id,
          ...parsed.data,
          actorUserId: request.user!.sub,
          ipAddress: request.ip,
        });
        return reply.send({ protocol });
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Erro ao atualizar protocolo.' });
      }
    }
  );
}
