import { Prisma } from '@prisma/client';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { authenticate, requireRoles } from '../middlewares/auth';
import { whatsAppManager } from '../providers/whatsapp/WhatsAppManager';
import { buildPixCopyPasteCode } from '../services/pix.service';
import { emitAutomationEvent } from '../services/automation-engine.service';
import {
  formatDateBR,
  mapPlanFromFrontend,
  mapPlanToFrontend,
  serializeConversation,
  serializeMessage,
} from '../services/serializer.service';

const PLAN_SPECS = {
  STARTER: {
    id: 'STARTER',
    name: 'Starter',
    audience: 'Para operações individuais e pequenas clínicas ou oficinas',
    price: 197,
    usersLimit: 3,
    whatsappLimit: 1,
    aiInteractionsLimit: 1500,
    features: [
      'Até 3 usuários/atendentes',
      '1 canal WhatsApp conectado',
      '1.500 interações de IA/mês',
      'Agenda Inteligente, Protocolos e CRM Kanban',
      'Suporte por chat e e-mail',
    ],
  },
  GROWTH: {
    id: 'GROWTH',
    name: 'Growth',
    audience: 'Ideal para equipes em crescimento com múltiplas unidades e fila circular',
    price: 397,
    usersLimit: 10,
    whatsappLimit: 2,
    aiInteractionsLimit: 5000,
    highlighted: true,
    features: [
      'Até 10 usuários/atendentes com Round Robin',
      '2 canais WhatsApp conectados',
      '5.000 interações de IA/mês + Base RAG',
      'Múltiplas unidades, feriados e controle financeiro de serviços',
      'Lembretes automáticos WhatsApp e Fila de Encaixes',
    ],
  },
  SCALE: {
    id: 'SCALE',
    name: 'Scale',
    audience: 'Operações de alto volume, redes multi-unidade e automações avançadas',
    price: 897,
    usersLimit: 30,
    whatsappLimit: 6,
    aiInteractionsLimit: 20000,
    features: [
      'Até 30 usuários/atendentes com governança completa',
      '6 canais WhatsApp conectados',
      '20.000 interações de IA/mês + Multi-LLM',
      'Campanhas, automações e auditoria avançada LGPD',
      'Onboarding assistido prioritário',
    ],
  },
} as const;

const updateSubscriptionSchema = z.object({
  tier: z.enum(['Starter', 'Growth', 'Scale']),
});

const generatePixSchema = z.object({
  conversationId: z.string().uuid(),
  description: z.string().min(2),
  amount: z.coerce.number().positive(),
});

const webhookPixSchema = z.object({
  pixChargeId: z.string().uuid().optional(),
  messageId: z.string().uuid().optional(),
  conversationId: z.string().uuid().optional(),
});

export async function billingRoutes(app: FastifyInstance): Promise<void> {
  // Public plans & pricing catalog (no auth required — accessible before sign up)
  app.get(
    '/api/public/plans',
    {
      schema: {
        tags: ['Financeiro & Pix'],
        summary: 'Lista pública de planos, recursos, limites e condições do teste gratuito de 1 mês',
      },
    },
    async (_request, reply) => {
      const firstChargeDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      return reply.send({
        trialDays: 30,
        sandboxMode: true,
        firstChargeDate: formatDateBR(firstChargeDate),
        firstChargeDateIso: firstChargeDate.toISOString(),
        trialTerms:
          'Teste gratuito de 30 dias para novos clientes com cartão tokenizado (sem cobrança imediata). Cancele a qualquer momento durante o teste sem nenhum valor cobrado.',
        plans: [PLAN_SPECS.STARTER, PLAN_SPECS.GROWTH, PLAN_SPECS.SCALE],
      });
    }
  );

  app.get(
    '/api/billing/subscription',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Financeiro & Pix'],
        summary: 'Retorna consumo da assinatura SaaS e extrato de faturas / Pix',
      },
    },
    async (request, reply) => {
      const tenant = await prisma.tenant.findUnique({
        where: { id: request.tenantId },
        include: {
          users: { select: { id: true } },
          whatsappInstances: true,
          billingInvoices: { orderBy: { issuedAt: 'desc' } },
        },
      });

      if (!tenant) {
        return reply.status(404).send({ error: 'Tenant não encontrado.' });
      }

      return reply.send({
        billing: {
          tier: mapPlanToFrontend(tenant.plan),
          monthlyPrice: tenant.mrr,
          usersUsed: Math.max(1, tenant.users.length),
          usersLimit: tenant.usersLimit,
          whatsappUsed: Math.max(
            1,
            tenant.whatsappInstances.filter((w) => w.status === 'CONNECTED').length || 1
          ),
          whatsappLimit: tenant.whatsappLimit,
          aiInteractionsUsed: tenant.aiInteractionsUsed,
          aiInteractionsLimit: tenant.aiInteractionsLimit,
          renewalDate: tenant.renewalDate,
          subscriptionStatus: tenant.subscriptionStatus,
          trialEndsAt: tenant.trialEndsAt ? tenant.trialEndsAt.toISOString() : null,
          cardBrand: tenant.cardBrand,
          cardLast4: tenant.cardLast4,
          cancelledAt: tenant.cancelledAt ? tenant.cancelledAt.toISOString() : null,
        },
        invoices: tenant.billingInvoices.map((inv) => ({
          id: inv.id,
          date: formatDateBR(inv.issuedAt),
          description: inv.description,
          type: inv.type,
          clientOrRef: inv.clientOrRef,
          amount: inv.amount,
          status: inv.status,
        })),
      });
    }
  );

  app.patch(
    '/api/billing/subscription',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN')],
      schema: {
        tags: ['Financeiro & Pix'],
        summary: 'Altera plano da empresa (Starter / Growth / Scale) e atualiza franquias',
      },
    },
    async (request, reply) => {
      const parsed = updateSubscriptionSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Plano inválido.' });
      }

      const planEnum = mapPlanFromFrontend(parsed.data.tier);
      const spec = PLAN_SPECS[planEnum];

      const updated = await prisma.tenant.update({
        where: { id: request.tenantId },
        data: {
          plan: planEnum,
          mrr: spec.price,
          usersLimit: spec.usersLimit,
          whatsappLimit: spec.whatsappLimit,
          aiInteractionsLimit: spec.aiInteractionsLimit,
        },
      });

      return reply.send({
        tier: mapPlanToFrontend(updated.plan),
        monthlyPrice: updated.mrr,
        usersLimit: updated.usersLimit,
        whatsappLimit: updated.whatsappLimit,
        aiInteractionsLimit: updated.aiInteractionsLimit,
      });
    }
  );

  // Save tokenized payment card (sandbox/gateway token ONLY — never full PAN or CVV)
  app.post(
    '/api/billing/subscription/payment-method',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN')],
      schema: {
        tags: ['Financeiro & Pix'],
        summary: 'Salva cartão tokenizado do gateway para assinatura SaaS (sem armazenar número completo)',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        cardToken: z.string().trim().min(8).max(120),
        cardBrand: z.string().trim().min(2).max(40),
        cardLast4: z.string().trim().regex(/^\d{4}$/, 'Informe os 4 últimos dígitos.'),
        billingConsent: z.boolean().refine((v) => v === true, 'Confirme o consentimento da recorrência.'),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message || 'Dados do cartão tokenizado inválidos.',
        });
      }

      const updated = await prisma.tenant.update({
        where: { id: request.tenantId },
        data: {
          cardToken: parsed.data.cardToken,
          cardBrand: parsed.data.cardBrand,
          cardLast4: parsed.data.cardLast4,
          billingConsentAt: new Date(),
        },
      });

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user!.sub,
        action: 'BILLING_CARD_TOKEN_SAVED',
        entity: 'tenants',
        entityId: updated.id,
        metadata: { cardBrand: updated.cardBrand, cardLast4: updated.cardLast4 },
        ipAddress: request.ip,
      });

      return reply.send({
        ok: true,
        cardBrand: updated.cardBrand,
        cardLast4: updated.cardLast4,
        billingConsentAt: updated.billingConsentAt?.toISOString() ?? null,
      });
    }
  );

  // Cancel during 30-day free trial without any charge
  app.post(
    '/api/billing/subscription/cancel-trial',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN')],
      schema: {
        tags: ['Financeiro & Pix'],
        summary: 'Cancela a renovação automática durante o período de teste gratuito sem cobrança',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        reason: z.string().max(300).optional(),
      });
      const parsed = schema.safeParse(request.body ?? {});

      const tenant = await prisma.tenant.findUnique({ where: { id: request.tenantId } });
      if (!tenant) {
        return reply.status(404).send({ error: 'Empresa não encontrada.' });
      }

      const now = new Date();
      const updated = await prisma.tenant.update({
        where: { id: tenant.id },
        data: {
          subscriptionStatus: 'CANCELLED',
          cancelledAt: now,
        },
      });

      await recordAuditLog({
        tenantId: tenant.id,
        userId: request.user!.sub,
        action: 'BILLING_TRIAL_CANCELLED',
        entity: 'tenants',
        entityId: tenant.id,
        metadata: {
          reason: parsed.success ? parsed.data.reason || null : null,
          trialEndsAt: tenant.trialEndsAt?.toISOString() ?? null,
        },
        ipAddress: request.ip,
      });

      return reply.send({
        ok: true,
        subscriptionStatus: updated.subscriptionStatus,
        cancelledAt: updated.cancelledAt?.toISOString() ?? null,
        message: 'Renovação automática cancelada com sucesso. Nenhuma cobrança será realizada.',
      });
    }
  );

  app.post(
    '/api/pix/generate',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Financeiro & Pix'],
        summary: 'Gera cobrança Pix Copia e Cola, insere card no chat e dispara no WhatsApp real',
      },
    },
    async (request, reply) => {
      const parsed = generatePixSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Informe conversa, descrição e valor > 0.' });
      }

      const { conversationId, description, amount } = parsed.data;

      const conv = await prisma.conversation.findFirst({
        where: { id: conversationId, tenantId: request.tenantId },
        include: { contact: true, tenant: { include: { aiAgent: true } } },
      });

      if (!conv) {
        return reply.status(404).send({ error: 'Conversa não encontrada.' });
      }

      const copyPasteCode = buildPixCopyPasteCode(
        conv.tenant.name,
        amount,
        `${Date.now()}`
      );

      const pixCharge = await prisma.pixCharge.create({
        data: {
          tenantId: request.tenantId,
          conversationId: conv.id,
          contactId: conv.contactId,
          description,
          amount,
          copyPasteCode,
          status: 'PENDING',
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      });

      const isBot = conv.status === 'BOT';
      const senderName = isBot
        ? conv.tenant.aiAgent?.name ?? 'Clara IA'
        : `${request.user?.name ?? 'Você'} (Atendente)`;
      const msgContent = `Cobrança Pix gerada para "${description}". Assim que o pagamento for efetuado, a confirmação aparece automaticamente aqui.`;

      // Also dispatch real WhatsApp message with Pix Copy-and-Paste if connected!
      let externalId: string | undefined;
      try {
        const provider = await whatsAppManager.getProviderForTenant(request.tenantId);
        const formattedBRL = new Intl.NumberFormat('pt-BR', {
          style: 'currency',
          currency: 'BRL',
        }).format(amount);
        const waPixText = `💳 *Cobrança Pix — ${conv.tenant.name}*\n📌 Descrição: ${description}\n💰 Valor: *${formattedBRL}*\n\nCopie e cole o código Pix abaixo no app do seu banco:\n\n${copyPasteCode}`;
        const sent = await provider.sendText(request.tenantId, conv.contact.phone, waPixText);
        externalId = sent.externalId;
      } catch (err) {
        console.warn('[Pix Generate] WhatsApp send skipped:', err);
      }

      const message = await prisma.message.create({
        data: {
          tenantId: request.tenantId,
          conversationId: conv.id,
          senderType: isBot ? 'AI' : 'AGENT',
          senderName,
          content: msgContent,
          externalId,
          pixChargeId: pixCharge.id,
        },
        include: { pixCharge: true },
      });

      await Promise.all([
        prisma.conversation.update({
          where: { id: conv.id },
          data: { lastMessageAt: new Date() },
        }),
        prisma.contact.update({
          where: { id: conv.contactId },
          data: { stage: 'aguardando_pagamento' },
        }),
        prisma.deal.updateMany({
          where: { contactId: conv.contactId, tenantId: request.tenantId },
          data: { stage: 'aguardando_pagamento', lastInteractionAt: new Date() },
        }),
      ]);

      const updatedConv = await prisma.conversation.findUnique({
        where: { id: conv.id },
        include: {
          messages: {
            include: { pixCharge: true },
            orderBy: { createdAt: 'asc' },
          },
        },
      });

      const serializedMsg = serializeMessage(message);
      const serializedConv = updatedConv ? serializeConversation(updatedConv) : null;

      emitToTenant(request.tenantId, 'message:new', {
        tenantId: request.tenantId,
        conversationId: conv.id,
        conversation: serializedConv,
        message: serializedMsg,
      });

      return reply.status(201).send({
        pixCharge: serializedMsg.pix,
        message: serializedMsg,
        conversation: serializedConv,
      });
    }
  );

  app.post(
    '/api/pix/webhook',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Financeiro & Pix'],
        summary: 'Confirma pagamento Pix (Webhook/Simulação), avança CRM para Ganho e gera fatura',
      },
    },
    async (request, reply) => {
      const parsed = webhookPixSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Payload de confirmação Pix inválido.' });
      }

      const { pixChargeId, messageId } = parsed.data;

      let targetCharge = pixChargeId
        ? await prisma.pixCharge.findFirst({
            where: { id: pixChargeId, tenantId: request.tenantId },
            include: { contact: true, message: true },
          })
        : null;

      if (!targetCharge && messageId) {
        const msg = await prisma.message.findFirst({
          where: { id: messageId, tenantId: request.tenantId },
          include: { pixCharge: { include: { contact: true, message: true } } },
        });
        targetCharge = msg?.pixCharge ?? null;
      }

      if (!targetCharge) {
        return reply.status(404).send({ error: 'Cobrança Pix não localizada.' });
      }

      if (targetCharge.status === 'PAID') {
        return reply.send({ ok: true, alreadyPaid: true });
      }

      const now = new Date();
      const paidCharge = await prisma.pixCharge.update({
        where: { id: targetCharge.id },
        data: { status: 'PAID', paidAt: now },
      });

      if (targetCharge.contactId) {
        void emitAutomationEvent({
          tenantId: request.tenantId,
          triggerType: 'PAYMENT_CONFIRMED',
          contactId: targetCharge.contactId,
          eventId: `pix-paid:${paidCharge.id}`,
          payload: { amount: paidCharge.amount, description: paidCharge.description },
        });
      }

      const clientName = targetCharge.contact?.name ?? 'Cliente WhatsApp';

      const invoice = await prisma.billingInvoice.create({
        data: {
          tenantId: request.tenantId,
          description: `Pix recebido — ${targetCharge.description}`,
          type: 'Pix no Chat',
          clientOrRef: clientName,
          amount: targetCharge.amount,
          status: 'Pago',
          issuedAt: now,
        },
      });

      if (targetCharge.contactId) {
        await Promise.all([
          prisma.contact.update({
            where: { id: targetCharge.contactId },
            data: { stage: 'ganho' },
          }),
          prisma.deal.updateMany({
            where: { contactId: targetCharge.contactId, tenantId: request.tenantId },
            data: { stage: 'ganho', lastInteractionAt: now },
          }),
        ]);
      }

      // Append to tenant recentActivity
      const tenant = await prisma.tenant.findUnique({ where: { id: request.tenantId } });
      if (tenant) {
        const settings = (tenant.settings ?? {}) as Record<string, unknown>;
        const existingActs = Array.isArray(settings.recentActivity)
          ? settings.recentActivity
          : [];
        const newAct = {
          id: `act-${Date.now()}`,
          type: 'pix_confirmed',
          title: `Pix confirmado — ${clientName}`,
          subtitle: targetCharge.description,
          timestamp: 'Agora mesmo',
          amount: targetCharge.amount,
        };
        await prisma.tenant.update({
          where: { id: tenant.id },
          data: {
            settings: {
              ...settings,
              recentActivity: [newAct, ...existingActs.slice(0, 14)],
            } as Prisma.InputJsonValue,
          },
        });

        // Notify customer on WhatsApp if connected
        if (targetCharge.contact?.phone) {
          try {
            const provider = await whatsAppManager.getProviderForTenant(request.tenantId);
            const formattedBRL = new Intl.NumberFormat('pt-BR', {
              style: 'currency',
              currency: 'BRL',
            }).format(targetCharge.amount);
            await provider.sendText(
              request.tenantId,
              targetCharge.contact.phone,
              `✅ *Pagamento Pix Confirmado!*\nRecebemos seu Pix de *${formattedBRL}* referente a "${targetCharge.description}". Muito obrigado pela confiança na ${tenant.name}!`
            );
          } catch {
            // ignore if disconnected
          }
        }
      }

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user?.sub,
        action: 'PIX_PAYMENT_CONFIRMED',
        entity: 'pix_charges',
        entityId: paidCharge.id,
        metadata: { amount: paidCharge.amount, description: paidCharge.description },
        ipAddress: request.ip,
      });

      const updatedConv = targetCharge.conversationId
        ? await prisma.conversation.findUnique({
            where: { id: targetCharge.conversationId },
            include: {
              messages: {
                include: { pixCharge: true },
                orderBy: { createdAt: 'asc' },
              },
            },
          })
        : null;

      emitToTenant(request.tenantId, 'pix:confirmed', {
        tenantId: request.tenantId,
        pixChargeId: paidCharge.id,
        conversationId: targetCharge.conversationId,
        conversation: updatedConv ? serializeConversation(updatedConv) : null,
        invoice: {
          id: invoice.id,
          date: formatDateBR(invoice.issuedAt),
          description: invoice.description,
          type: invoice.type,
          clientOrRef: invoice.clientOrRef,
          amount: invoice.amount,
          status: invoice.status,
        },
      });

      return reply.send({
        ok: true,
        conversation: updatedConv ? serializeConversation(updatedConv) : null,
        invoice: {
          id: invoice.id,
          date: formatDateBR(invoice.issuedAt),
          description: invoice.description,
          type: invoice.type,
          clientOrRef: invoice.clientOrRef,
          amount: invoice.amount,
          status: invoice.status,
        },
      });
    }
  );
}
