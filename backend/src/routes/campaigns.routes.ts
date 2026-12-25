import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { authenticate, requireRoles } from '../middlewares/auth';
import {
  checkTenantAITokenBudget,
  getOrCreateAIPolicy,
  sanitizeAndValidateAIReply,
} from '../services/ai-policy-guard.service';
import {
  AUTOMATION_TRIGGER_TYPES,
  AutomationTriggerType,
  cancelPendingRunsForCampaign,
  detectFlowCycles,
  emitAutomationEvent,
  executeAutomationRun,
  executeCampaignControlled,
  processDueAutomationRuns,
  resolveCampaignAudience,
  simulateFlowDryRun,
} from '../services/automation-engine.service';
import {
  CAMPAIGN_TEMPLATES,
  FlowEdge,
  FlowNode,
  getCampaignTemplateByKey,
} from '../services/campaign-templates.service';
import {
  createOrGetReferralLink,
  generateBenefitCoupon,
  qualifyAndRewardReferral,
  redeemBenefitCoupon,
  registerReferredContact,
} from '../services/referral.service';

export async function campaignsRoutes(app: FastifyInstance) {
  // 1. Overview & KPIs Dashboard
  app.get(
    '/api/campaigns/overview',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Retorna campanhas, indicadores gerenciais (KPIs, ROI, CPA, tokens IA) e resumos',
      },
    },
    async (request, reply) => {
      const tenantId = request.tenantId;

      const [
        campaigns,
        eligibleAudience,
        runs,
        couponsCount,
        referrals,
        tasksOpen,
        assetsCount,
        tokenBudget,
      ] = await Promise.all([
        prisma.campaign.findMany({
          where: { tenantId },
          include: {
            flows: { orderBy: { version: 'desc' }, take: 1 },
            _count: { select: { runs: true, coupons: true, referralEvents: true } },
          },
          orderBy: { updatedAt: 'desc' },
        }),
        prisma.contact.count({
          where: { tenantId, lgpdConsent: true, lgpdStatus: 'ativo', marketingOptIn: true },
        }),
        prisma.automationRun.findMany({
          where: { tenantId },
          select: {
            status: true,
            responded: true,
            converted: true,
            revenueAmount: true,
            campaignId: true,
            logs: { select: { outputSummary: true, status: true } },
          },
        }),
        prisma.benefitCoupon.count({ where: { tenantId } }),
        prisma.referralProgramEvent.findMany({
          where: { tenantId },
          select: { status: true, attributedRevenue: true },
        }),
        prisma.agentTask.count({ where: { tenantId, status: 'OPEN' } }),
        prisma.mediaTemplateAsset.count({ where: { tenantId } }),
        checkTenantAITokenBudget(tenantId),
      ]);

      const runsProcessed = runs.filter((r) => r.status === 'COMPLETED').length;
      const runsWaiting = runs.filter((r) => r.status === 'WAITING').length;
      const totalFailed = runs.filter((r) => r.status === 'FAILED').length;
      let messagesDeliveredReal = 0;
      let messagesLocalOrSandbox = 0;
      for (const r of runs) {
        for (const lg of r.logs || []) {
          const out = (lg.outputSummary || {}) as Record<string, any>;
          if (out.deliveryState === 'DELIVERED_PROVIDER' || out.deliveryState === 'SENT_RESEND') {
            messagesDeliveredReal++;
          } else if (
            out.deliveryState === 'LOCAL_ONLY_DISCONNECTED' ||
            out.deliveryState === 'SANDBOX_NO_PROVIDER'
          ) {
            messagesLocalOrSandbox++;
          }
        }
      }
      const totalSent = messagesDeliveredReal + messagesLocalOrSandbox;
      const totalResponded = runs.filter((r) => r.responded).length;
      const totalConverted =
        runs.filter((r) => r.converted).length +
        referrals.filter((r) => r.status === 'REWARDED' || r.status === 'QUALIFIED').length;
      const totalReferrals = referrals.filter((r) => r.status !== 'LINK_GENERATED').length;
      const totalLeadsGenerated =
        referrals.filter((r) => ['LEAD_CAPTURED', 'QUALIFIED', 'REWARDED'].includes(r.status)).length;
      // Only active/scheduled/paused/ended campaigns count toward real campaign cost (never drafts)
      const totalBudget = campaigns
        .filter((c) => c.status !== 'DRAFT')
        .reduce((acc, c) => acc + Number(c.budgetAmount || 0), 0);
      const totalRevenue =
        campaigns.reduce((acc, c) => acc + Number(c.attributedRevenue || 0), 0) +
        runs.reduce((acc, r) => acc + Number(r.revenueAmount || 0), 0);

      const responseRatePct = totalSent > 0 ? Math.round((totalResponded / totalSent) * 100) : 0;
      const cpa = totalConverted > 0 ? Number((totalBudget / totalConverted).toFixed(2)) : 0;
      const roiPct =
        totalBudget > 0 ? Math.round(((totalRevenue - totalBudget) / totalBudget) * 100) : 0;

      // Estimated LLM cost in USD (~$0.30/1M tokens average across Flash-Lite / Ergo)
      const estimatedAiCostUsd = Number(((tokenBudget.monthlyTokensUsed / 1_000_000) * 0.3).toFixed(4));

      return reply.send({
        kpis: {
          eligibleAudience,
          runsProcessed,
          runsWaiting,
          messagesSent: totalSent,
          messagesDelivered: messagesDeliveredReal,
          messagesLocalOrSandbox,
          responseRatePct,
          leadsGenerated: totalLeadsGenerated,
          referralsCompleted: totalReferrals,
          conversions: totalConverted,
          attributedRevenue: Number(totalRevenue.toFixed(2)),
          benefitsGranted: couponsCount,
          campaignCost: Number(totalBudget.toFixed(2)),
          cpa,
          roiPct,
          executionFailures: totalFailed,
          dailyTokensUsed: tokenBudget.dailyTokensUsed,
          monthlyTokensUsed: tokenBudget.monthlyTokensUsed,
          monthlyTokenLimit: tokenBudget.monthlyLimit,
          estimatedAiCostUsd,
          openTasks: tasksOpen,
          assetsCount,
        },
        campaigns,
      });
    }
  );

  // 2. Starter Templates (12 personalizáveis)
  app.get(
    '/api/campaigns/templates',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Lista os 12 modelos prontos e personalizáveis de campanhas e automações',
      },
    },
    async (_request, reply) => {
      return reply.send({
        templates: CAMPAIGN_TEMPLATES,
        triggers: AUTOMATION_TRIGGER_TYPES,
      });
    }
  );

  // 3. Create Campaign (from scratch or from templateKey)
  app.post(
    '/api/campaigns',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Cria uma nova campanha (do zero ou a partir de modelo) com fluxo de automação',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        name: z.string().min(2),
        description: z.string().optional().default(''),
        category: z.string().optional().default('CUSTOM'),
        mode: z.enum(['SIMPLE', 'VISUAL']).optional().default('SIMPLE'),
        status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'SCHEDULED', 'ENDED']).optional().default('DRAFT'),
        templateKey: z.string().optional().nullable(),
        audienceSegment: z.record(z.any()).optional().default({}),
        scheduledAt: z.string().datetime().optional().nullable(),
        budgetAmount: z.coerce.number().min(0).optional().default(0),
        frequencyCapPerContact: z.coerce.number().int().min(0).optional().default(1),
        frequencyWindowHours: z.coerce.number().int().min(1).optional().default(24),
        aiPolicyOverride: z.record(z.any()).optional().nullable(),
        triggerType: z.string().optional(),
        triggerConfig: z.record(z.any()).optional(),
        nodes: z.array(z.any()).optional(),
        edges: z.array(z.any()).optional(),
      });

      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados da campanha inválidos.', details: parsed.error.flatten() });
      }
      const d = parsed.data;
      const tpl = d.templateKey ? getCampaignTemplateByKey(d.templateKey) : undefined;

      const nodes = (d.nodes && d.nodes.length > 0 ? d.nodes : tpl?.nodes || [
        {
          id: 'n1',
          type: 'TRIGGER',
          label: 'Novo lead recebido',
          x: 60,
          y: 120,
          config: { triggerType: d.triggerType || 'LEAD_CREATED' },
        },
        {
          id: 'n2',
          type: 'ACTION',
          label: 'Enviar mensagem WhatsApp',
          x: 340,
          y: 120,
          config: {
            actionType: 'SEND_WHATSAPP_TEXT',
            message: 'Olá {{nome}}! Obrigado por entrar em contato com a *{{empresa}}*.',
          },
        },
      ]) as FlowNode[];

      const edges = (d.edges && d.edges.length > 0 ? d.edges : tpl?.edges || [
        { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      ]) as FlowEdge[];

      const cycle = detectFlowCycles(nodes, edges);
      if (cycle.hasCycle) {
        return reply.status(400).send({
          error: `Ciclo infinito detectado no fluxo (nós: ${cycle.cycleNodes.join(', ')}). Remova o loop antes de salvar.`,
        });
      }

      const triggerNode = nodes.find((n) => n.type === 'TRIGGER');
      const triggerType =
        d.triggerType || triggerNode?.config?.triggerType || tpl?.triggerType || 'LEAD_CREATED';

      const created = await prisma.campaign.create({
        data: {
          tenantId: request.tenantId,
          name: d.name.trim(),
          description: d.description || tpl?.description || '',
          category: d.category !== 'CUSTOM' ? d.category : tpl?.category || 'CUSTOM',
          mode: d.mode,
          status: d.status,
          templateKey: d.templateKey || null,
          audienceSegment: (Object.keys(d.audienceSegment).length > 0
            ? d.audienceSegment
            : tpl?.audienceSegment || { lgpdConsent: true, marketingOptIn: true }) as any,
          scheduledAt: d.scheduledAt ? new Date(d.scheduledAt) : null,
          budgetAmount: d.budgetAmount || tpl?.defaultBudget || 0,
          frequencyCapPerContact: d.frequencyCapPerContact,
          frequencyWindowHours: d.frequencyWindowHours,
          aiPolicyOverride: (d.aiPolicyOverride ?? null) as any,
          createdByUserId: request.user?.sub ?? null,
          flows: {
            create: {
              tenantId: request.tenantId,
              name: `${d.name.trim()} — v1`,
              version: 1,
              isActive: d.status === 'ACTIVE' || d.status === 'SCHEDULED',
              triggerType,
              triggerConfig: (d.triggerConfig || tpl?.triggerConfig || {}) as any,
              nodes: nodes as any,
              edges: edges as any,
              publishedAt: d.status === 'ACTIVE' ? new Date() : null,
            },
          },
        },
        include: { flows: true },
      });

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user?.sub ?? null,
        action: 'CAMPAIGN_CREATED',
        entity: 'Campaign',
        entityId: created.id,
        metadata: { name: created.name, templateKey: created.templateKey, status: created.status },
      });

      emitToTenant(request.tenantId, 'campaign:updated', { campaignId: created.id });
      return reply.status(201).send({ campaign: created });
    }
  );

  // 4. Update Campaign & Flow (creates version bump)
  app.put(
    '/api/campaigns/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Atualiza campanha e publica nova versão do fluxo com validação anti-ciclo',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const existing = await prisma.campaign.findFirst({
        where: { id, tenantId: request.tenantId },
        include: { flows: { orderBy: { version: 'desc' }, take: 1 } },
      });
      if (!existing) return reply.status(404).send({ error: 'Campanha não encontrada.' });

      const schema = z.object({
        name: z.string().min(2).optional(),
        description: z.string().optional(),
        category: z.string().optional(),
        mode: z.enum(['SIMPLE', 'VISUAL']).optional(),
        audienceSegment: z.record(z.any()).optional(),
        scheduledAt: z.string().datetime().optional().nullable(),
        budgetAmount: z.coerce.number().min(0).optional(),
        frequencyCapPerContact: z.coerce.number().int().min(0).optional(),
        frequencyWindowHours: z.coerce.number().int().min(1).optional(),
        aiPolicyOverride: z.record(z.any()).optional().nullable(),
        triggerType: z.string().optional(),
        triggerConfig: z.record(z.any()).optional(),
        nodes: z.array(z.any()).optional(),
        edges: z.array(z.any()).optional(),
      });

      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Dados inválidos.' });
      const d = parsed.data;

      if (d.nodes && d.edges) {
        const cycle = detectFlowCycles(d.nodes as FlowNode[], d.edges as FlowEdge[]);
        if (cycle.hasCycle) {
          return reply.status(400).send({
            error: `Ciclo infinito detectado no fluxo (nós: ${cycle.cycleNodes.join(', ')}).`,
          });
        }
      }

      const nextVersion = existing.version + 1;
      const updated = await prisma.campaign.update({
        where: { id: existing.id },
        data: {
          name: d.name?.trim() ?? existing.name,
          description: d.description ?? existing.description,
          category: d.category ?? existing.category,
          mode: d.mode ?? existing.mode,
          audienceSegment: (d.audienceSegment ?? existing.audienceSegment) as any,
          scheduledAt: d.scheduledAt !== undefined ? (d.scheduledAt ? new Date(d.scheduledAt) : null) : existing.scheduledAt,
          budgetAmount: d.budgetAmount ?? existing.budgetAmount,
          frequencyCapPerContact: d.frequencyCapPerContact ?? existing.frequencyCapPerContact,
          frequencyWindowHours: d.frequencyWindowHours ?? existing.frequencyWindowHours,
          aiPolicyOverride:
            d.aiPolicyOverride !== undefined ? (d.aiPolicyOverride as any) : (existing.aiPolicyOverride as any),
          version: nextVersion,
        },
      });

      if (d.nodes || d.edges || d.triggerType) {
        const prevFlow = existing.flows[0];
        const nodes = (d.nodes ?? prevFlow?.nodes ?? []) as FlowNode[];
        const edges = (d.edges ?? prevFlow?.edges ?? []) as FlowEdge[];
        const triggerNode = nodes.find((n) => n.type === 'TRIGGER');
        const triggerType =
          d.triggerType || triggerNode?.config?.triggerType || prevFlow?.triggerType || 'LEAD_CREATED';

        await prisma.automationFlow.updateMany({
          where: { campaignId: existing.id, tenantId: request.tenantId },
          data: { isActive: false },
        });
        await prisma.automationFlow.create({
          data: {
            tenantId: request.tenantId,
            campaignId: existing.id,
            name: `${updated.name} — v${nextVersion}`,
            version: nextVersion,
            isActive: updated.status === 'ACTIVE' || updated.status === 'SCHEDULED',
            triggerType,
            triggerConfig: (d.triggerConfig ?? prevFlow?.triggerConfig ?? {}) as any,
            nodes: nodes as any,
            edges: edges as any,
            publishedAt: updated.status === 'ACTIVE' ? new Date() : null,
          },
        });
      }

      const full = await prisma.campaign.findUnique({
        where: { id: existing.id },
        include: { flows: { orderBy: { version: 'desc' }, take: 1 } },
      });

      emitToTenant(request.tenantId, 'campaign:updated', { campaignId: existing.id });
      return reply.send({ campaign: full });
    }
  );

  // 5. Change Campaign Status (ACTIVE | PAUSED | SCHEDULED | ENDED | DRAFT)
  app.patch(
    '/api/campaigns/:id/status',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Ativa, pausa, agenda ou encerra campanha (cancela execuções pendentes ao pausar/encerrar)',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = z
        .object({
          status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'SCHEDULED', 'ENDED']),
          scheduledAt: z.string().datetime().optional().nullable(),
        })
        .safeParse(request.body);
      if (!body.success) return reply.status(400).send({ error: 'Status inválido.' });

      const camp = await prisma.campaign.findFirst({
        where: { id, tenantId: request.tenantId },
        include: { flows: { orderBy: { version: 'desc' }, take: 1 } },
      });
      if (!camp) return reply.status(404).send({ error: 'Campanha não encontrada.' });

      const nextStatus = body.data.status;
      await prisma.campaign.update({
        where: { id: camp.id },
        data: {
          status: nextStatus,
          ...(body.data.scheduledAt !== undefined
            ? { scheduledAt: body.data.scheduledAt ? new Date(body.data.scheduledAt) : null }
            : {}),
        },
      });

      let cancelledRuns = 0;
      if (camp.flows[0]) {
        const shouldBeActive = nextStatus === 'ACTIVE' || nextStatus === 'SCHEDULED';
        await prisma.automationFlow.update({
          where: { id: camp.flows[0].id },
          data: {
            isActive: shouldBeActive,
            ...(nextStatus === 'ACTIVE' ? { publishedAt: new Date() } : {}),
          },
        });
      }

      if (nextStatus === 'PAUSED' || nextStatus === 'ENDED') {
        cancelledRuns = await cancelPendingRunsForCampaign(request.tenantId, camp.id);
      }

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user?.sub ?? null,
        action: 'CAMPAIGN_STATUS_CHANGED',
        entity: 'Campaign',
        entityId: camp.id,
        metadata: { status: nextStatus, cancelledRuns },
      });

      emitToTenant(request.tenantId, 'campaign:updated', { campaignId: camp.id, status: nextStatus });
      return reply.send({ ok: true, status: nextStatus, cancelledRuns });
    }
  );

  // 6. Delete Campaign
  app.delete(
    '/api/campaigns/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN')],
      schema: { tags: ['Campanhas & Automações'], summary: 'Remove uma campanha do tenant' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const existing = await prisma.campaign.findFirst({ where: { id, tenantId: request.tenantId } });
      if (!existing) return reply.status(404).send({ error: 'Campanha não encontrada.' });
      await prisma.campaign.delete({ where: { id: existing.id } });
      emitToTenant(request.tenantId, 'campaign:updated', { deletedId: id });
      return reply.send({ deleted: true });
    }
  );

  // 7. Dry-Run Simulator before publishing
  app.post(
    '/api/campaigns/simulate',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Simula passo a passo um fluxo de automação sem disparar WhatsApp real',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        nodes: z.array(z.any()),
        edges: z.array(z.any()),
        contactId: z.string().uuid().optional(),
        sampleContext: z.record(z.any()).optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Fluxo inválido para simulação.' });

      const result = await simulateFlowDryRun({
        tenantId: request.tenantId,
        nodes: parsed.data.nodes as FlowNode[],
        edges: parsed.data.edges as FlowEdge[],
        contactId: parsed.data.contactId,
        sampleContext: parsed.data.sampleContext,
      });
      return reply.send(result);
    }
  );

  // 7b. Audience Segmentation & Eligibility Preview (before creating or dispatching)
  app.post(
    '/api/campaigns/audience-preview',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Calcula prévia de destinatários elegíveis e excluídos (LGPD, opt-in, etiquetas, etapa e canal)',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        audienceSegment: z.record(z.any()).optional().default({}),
        category: z.string().optional().default('CUSTOM'),
        contactIds: z.array(z.string().uuid()).optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Segmentação inválida.' });

      const result = await resolveCampaignAudience({
        tenantId: request.tenantId,
        audienceSegment: parsed.data.audienceSegment,
        category: parsed.data.category,
        explicitContactIds: parsed.data.contactIds,
      });

      return reply.send({
        totalScanned: result.totalScanned,
        eligibleCount: result.eligible.length,
        excludedCount: result.excluded.length,
        eligibleSample: result.eligible.slice(0, 50).map((c) => ({
          id: c.id,
          name: c.name,
          phone: c.phone,
          email: c.email,
          stage: c.stage,
          tags: c.tags,
          marketingOptIn: c.marketingOptIn,
        })),
        excludedSample: result.excluded.slice(0, 50),
      });
    }
  );

  // 7c. Controlled Campaign Execution (real or dry-run, optional test contactIds, skipDelay)
  app.post(
    '/api/campaigns/:id/execute',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Executa uma campanha controlada (ou simulação dry-run) para o público elegível ou contatos de teste',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const schema = z.object({
        contactIds: z.array(z.string().uuid()).optional(),
        dryRun: z.boolean().optional().default(false),
        skipDelay: z.boolean().optional().default(true),
        batchKey: z.string().min(2).max(80).optional(),
      });
      const parsed = schema.safeParse(request.body || {});
      if (!parsed.success) return reply.status(400).send({ error: 'Parâmetros de execução inválidos.' });

      try {
        const result = await executeCampaignControlled({
          tenantId: request.tenantId,
          campaignId: id,
          contactIds: parsed.data.contactIds,
          dryRun: parsed.data.dryRun,
          skipDelay: parsed.data.skipDelay,
          batchKey: parsed.data.batchKey,
          actorUserId: request.user?.sub ?? null,
        });
        return reply.send(result);
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Erro ao executar campanha.' });
      }
    }
  );

  // 7d. Retry Failed Run
  app.post(
    '/api/campaigns/:id/runs/:runId/retry',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Reprocessa uma execução falha de campanha/automação',
      },
    },
    async (request, reply) => {
      const { id, runId } = request.params as { id: string; runId: string };
      const existing = await prisma.automationRun.findFirst({
        where: { id: runId, campaignId: id, tenantId: request.tenantId },
      });
      if (!existing) return reply.status(404).send({ error: 'Execução não encontrada.' });
      if (existing.status !== 'FAILED') {
        return reply.status(400).send({ error: 'Apenas execuções com status FAILED podem ser reprocessadas.' });
      }

      await prisma.automationRun.update({
        where: { id: existing.id },
        data: { status: 'RUNNING', errorMessage: null },
      });
      await executeAutomationRun(existing.id, { skipDelay: true, allowDraftTest: true });
      const updated = await prisma.automationRun.findUnique({
        where: { id: existing.id },
        include: { logs: { orderBy: { createdAt: 'asc' } } },
      });
      return reply.send({ ok: true, run: updated });
    }
  );

  // 8. Manual Event Trigger (for testing / operations)
  app.post(
    '/api/campaigns/trigger-event',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Dispara um evento de domínio manualmente para um contato',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        triggerType: z.enum(AUTOMATION_TRIGGER_TYPES),
        contactId: z.string().uuid(),
        payload: z.record(z.any()).optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Evento inválido.' });

      const runIds = await emitAutomationEvent({
        tenantId: request.tenantId,
        triggerType: parsed.data.triggerType as AutomationTriggerType,
        contactId: parsed.data.contactId,
        eventId: `manual:${Date.now()}`,
        payload: parsed.data.payload,
      });
      return reply.send({ ok: true, runsTriggered: runIds.length, runIds });
    }
  );

  // 9. Process due scheduled runs on demand
  app.post(
    '/api/campaigns/process-due',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
    },
    async (_request, reply) => {
      await processDueAutomationRuns();
      return reply.send({ ok: true });
    }
  );

  // 10. Execution History (Global & Per Contact)
  app.get(
    '/api/campaigns/runs',
    {
      preHandler: [authenticate],
      schema: { tags: ['Campanhas & Automações'], summary: 'Lista histórico recente de execuções' },
    },
    async (request, reply) => {
      const { campaignId, contactId } = request.query as { campaignId?: string; contactId?: string };
      const runs = await prisma.automationRun.findMany({
        where: {
          tenantId: request.tenantId,
          ...(campaignId ? { campaignId } : {}),
          ...(contactId ? { contactId } : {}),
        },
        include: {
          contact: { select: { id: true, name: true, phone: true } },
          campaign: { select: { id: true, name: true, category: true } },
          logs: { orderBy: { createdAt: 'asc' }, take: 20 },
        },
        orderBy: { startedAt: 'desc' },
        take: 50,
      });
      return reply.send({ runs });
    }
  );

  app.get(
    '/api/campaigns/contacts/:contactId/history',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Campanhas & Automações'],
        summary: 'Consulta histórico individual de participação de um contato em campanhas, indicações e cupons',
      },
    },
    async (request, reply) => {
      const { contactId } = request.params as { contactId: string };
      const [runs, coupons, referrals] = await Promise.all([
        prisma.automationRun.findMany({
          where: { tenantId: request.tenantId, contactId },
          include: { campaign: { select: { id: true, name: true } }, logs: true },
          orderBy: { startedAt: 'desc' },
          take: 30,
        }),
        prisma.benefitCoupon.findMany({
          where: { tenantId: request.tenantId, contactId },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.referralProgramEvent.findMany({
          where: {
            tenantId: request.tenantId,
            OR: [{ referrerContactId: contactId }, { referredContactId: contactId }],
          },
          include: { campaign: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
        }),
      ]);
      return reply.send({ runs, coupons, referrals });
    }
  );

  // 11. Media & Message Library (tenant-isolated)
  app.get(
    '/api/campaigns/assets',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const assets = await prisma.mediaTemplateAsset.findMany({
        where: { tenantId: request.tenantId },
        orderBy: { updatedAt: 'desc' },
      });
      return reply.send({ assets });
    }
  );

  app.post(
    '/api/campaigns/assets',
    { preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')] },
    async (request, reply) => {
      const schema = z.object({
        kind: z.enum(['MESSAGE', 'IMAGE', 'VIDEO', 'DOCUMENT']).default('MESSAGE'),
        name: z.string().min(2),
        category: z.string().optional().default('GERAL'),
        bodyText: z.string().optional().default(''),
        mediaUrl: z.string().optional().nullable(),
        buttons: z.array(z.any()).optional().default([]),
        variables: z.array(z.string()).optional().default([]),
        metaTemplateName: z.string().optional().nullable(),
        metaTemplateStatus: z.string().optional().nullable(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Asset inválido.' });

      const asset = await prisma.mediaTemplateAsset.create({
        data: {
          tenantId: request.tenantId,
          ...parsed.data,
          buttons: parsed.data.buttons as any,
        },
      });
      return reply.status(201).send({ asset });
    }
  );

  app.delete(
    '/api/campaigns/assets/:id',
    { preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const existing = await prisma.mediaTemplateAsset.findFirst({ where: { id, tenantId: request.tenantId } });
      if (!existing) return reply.status(404).send({ error: 'Item não encontrado.' });
      await prisma.mediaTemplateAsset.delete({ where: { id: existing.id } });
      return reply.send({ deleted: true });
    }
  );

  // 12. AI Commercial Policy & Guardrails
  app.get(
    '/api/campaigns/ai-policy',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const [policy, budget] = await Promise.all([
        getOrCreateAIPolicy(request.tenantId),
        checkTenantAITokenBudget(request.tenantId),
      ]);
      return reply.send({ policy, budget });
    }
  );

  app.put(
    '/api/campaigns/ai-policy',
    { preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')] },
    async (request, reply) => {
      const schema = z.object({
        objective: z.string().min(3),
        tone: z.string().min(2),
        customInstructions: z.string().optional().default(''),
        allowedServiceIds: z.array(z.string()).optional().default([]),
        allowedCampaignIds: z.array(z.string()).optional().default([]),
        maxDiscountPct: z.coerce.number().min(0).max(100),
        maxDiscountAmount: z.coerce.number().min(0),
        allowedBenefitTypes: z.array(z.string()).optional().default([]),
        negotiationLimits: z.record(z.any()).optional().default({}),
        allowedActions: z.array(z.string()).optional().default([]),
        blockedActions: z.array(z.string()).optional().default([]),
        humanApprovalRules: z.record(z.any()).optional().default({}),
        handoffCriteria: z.record(z.any()).optional().default({}),
        maxContactAttempts: z.coerce.number().int().min(1).max(20).default(3),
        leadRules: z.record(z.any()).optional().default({}),
        customerRules: z.record(z.any()).optional().default({}),
        dailyTokenLimit: z.coerce.number().int().min(1000).default(150000),
        monthlyTokenLimit: z.coerce.number().int().min(10000).default(3000000),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Política de IA inválida.' });

      const d = parsed.data;
      const saved = await prisma.aIPolicyConfig.upsert({
        where: { tenantId: request.tenantId },
        update: {
          ...d,
          negotiationLimits: d.negotiationLimits as any,
          humanApprovalRules: d.humanApprovalRules as any,
          handoffCriteria: d.handoffCriteria as any,
          leadRules: d.leadRules as any,
          customerRules: d.customerRules as any,
        },
        create: {
          tenantId: request.tenantId,
          ...d,
          negotiationLimits: d.negotiationLimits as any,
          humanApprovalRules: d.humanApprovalRules as any,
          handoffCriteria: d.handoffCriteria as any,
          leadRules: d.leadRules as any,
          customerRules: d.customerRules as any,
        },
      });

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user?.sub ?? null,
        action: 'AI_POLICY_UPDATED',
        entity: 'AIPolicyConfig',
        entityId: saved.id,
        metadata: { maxDiscountPct: saved.maxDiscountPct, maxDiscountAmount: saved.maxDiscountAmount },
      });

      return reply.send({ policy: saved });
    }
  );

  // Test AI policy guardrail against a sample reply text
  app.post(
    '/api/campaigns/ai-policy/test-guard',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { sampleReply } = (request.body || {}) as { sampleReply?: string };
      const policy = await getOrCreateAIPolicy(request.tenantId);
      const result = sanitizeAndValidateAIReply(policy, String(sampleReply || ''));
      return reply.send(result);
    }
  );

  // 13. Referrals & Coupons
  app.get(
    '/api/campaigns/referrals',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const [referrals, coupons] = await Promise.all([
        prisma.referralProgramEvent.findMany({
          where: { tenantId: request.tenantId },
          include: {
            campaign: { select: { id: true, name: true } },
            referrerContact: { select: { id: true, name: true, phone: true } },
            referredContact: { select: { id: true, name: true, phone: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        prisma.benefitCoupon.findMany({
          where: { tenantId: request.tenantId },
          include: {
            contact: { select: { id: true, name: true, phone: true } },
            campaign: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
      ]);
      return reply.send({ referrals, coupons });
    }
  );

  app.post(
    '/api/campaigns/referrals/link',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const schema = z.object({ campaignId: z.string().uuid(), referrerContactId: z.string().uuid() });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Parâmetros inválidos.' });
      const res = await createOrGetReferralLink({ tenantId: request.tenantId, ...parsed.data });
      return reply.status(201).send(res);
    }
  );

  app.post(
    '/api/campaigns/referrals/register',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const schema = z.object({ referralCode: z.string().min(3), referredContactId: z.string().uuid() });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Parâmetros inválidos.' });
      const res = await registerReferredContact({ tenantId: request.tenantId, ...parsed.data });
      if (!res.ok) return reply.status(400).send({ error: res.error });
      return reply.send(res);
    }
  );

  app.post(
    '/api/campaigns/referrals/qualify',
    { preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')] },
    async (request, reply) => {
      const schema = z.object({
        referredContactId: z.string().uuid(),
        revenueAmount: z.coerce.number().min(0).default(0),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Parâmetros inválidos.' });
      const res = await qualifyAndRewardReferral({ tenantId: request.tenantId, ...parsed.data });
      if (!res) return reply.status(404).send({ error: 'Nenhuma indicação pendente encontrada para este contato.' });
      return reply.send(res);
    }
  );

  app.post(
    '/api/campaigns/coupons',
    { preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')] },
    async (request, reply) => {
      const schema = z.object({
        contactId: z.string().uuid(),
        campaignId: z.string().uuid().optional().nullable(),
        type: z.enum(['PERCENT_DISCOUNT', 'FIXED_DISCOUNT', 'FREE_PRODUCT', 'GIFT', 'CASHBACK', 'COUPON', 'CUSTOM']),
        value: z.coerce.number().min(0),
        description: z.string().min(2),
        validityDays: z.coerce.number().int().min(1).default(30),
        maxUses: z.coerce.number().int().min(1).default(1),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Cupom inválido.' });
      const coupon = await generateBenefitCoupon({ tenantId: request.tenantId, ...parsed.data });
      return reply.status(201).send({ coupon });
    }
  );

  app.post(
    '/api/campaigns/coupons/redeem',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { code } = (request.body || {}) as { code?: string };
      if (!code) return reply.status(400).send({ error: 'Informe o código do cupom.' });
      const res = await redeemBenefitCoupon(request.tenantId, code);
      if (!res.ok) return reply.status(400).send({ error: res.error });
      return reply.send(res);
    }
  );
}
