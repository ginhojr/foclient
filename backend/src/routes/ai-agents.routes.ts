import { Prisma } from '@prisma/client';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { encryptSecret } from '../lib/crypto';
import { prisma } from '../lib/prisma';
import { authenticate, requireRoles } from '../middlewares/auth';
import { generateAgentReply, KnowledgeDoc } from '../services/ai.service';
import { fetchCoArenaCatalog, fetchOpenRouterCatalog } from '../services/llm-provider.service';
import { serializeAIAgent } from '../services/serializer.service';
import {
  listAllSkillModules,
  updateSkillModuleContent,
} from '../services/skill-loader.service';

const updateAgentSchema = z.object({
  name: z.string().min(1).optional(),
  roleTitle: z.string().optional(),
  tone: z.enum(['Consultivo', 'Amigável', 'Direto']).optional(),
  systemPrompt: z.string().optional(),
  skills: z
    .object({
      transcribeAudio: z.boolean().optional(),
      generatePixLink: z.boolean().optional(),
      handoffOnFrustration: z.boolean().optional(),
    })
    .optional(),
  knowledgeBase: z
    .array(
      z.object({
        id: z.string(),
        type: z.enum(['pdf', 'url']),
        title: z.string(),
        sizeOrUrl: z.string(),
        addedAt: z.string(),
        snippet: z.string(),
      })
    )
    .optional(),
  businessProfile: z.record(z.string(), z.any()).optional(),
  apiKey: z.string().optional(),
});

const addKnowledgeSchema = z.object({
  type: z.enum(['pdf', 'url']),
  title: z.string().min(1),
  sizeOrUrl: z.string().min(1),
  snippet: z.string().min(1),
});

const simulateSchema = z.object({
  message: z.string().min(1),
  sessionKey: z.string().optional(),
  conversationId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  contactName: z.string().optional(),
  contactPhone: z.string().optional(),
  config: updateAgentSchema.optional(),
});

export async function aiAgentsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/ai-agents',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Obtém configuração atual do Agente de IA e base RAG do tenant',
      },
    },
    async (request, reply) => {
      const tenant = await prisma.tenant.findUnique({
        where: { id: request.tenantId },
        include: { aiAgent: true },
      });

      if (!tenant) {
        return reply.status(404).send({ error: 'Tenant não encontrado.' });
      }

      return reply.send({
        agentConfig: serializeAIAgent(tenant.aiAgent, tenant.name),
      });
    }
  );

  app.put(
    '/api/ai-agents',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Salva configurações de persona, tom de voz, habilidades e base RAG no Neon',
      },
    },
    async (request, reply) => {
      const parsed = updateAgentSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Configuração inválida.', details: parsed.error.flatten() });
      }

      const tenant = await prisma.tenant.findUnique({
        where: { id: request.tenantId },
        include: { aiAgent: true },
      });
      if (!tenant) {
        return reply.status(404).send({ error: 'Tenant não encontrado.' });
      }

      const d = parsed.data;
      const encryptedApiKey = d.apiKey?.trim() ? encryptSecret(d.apiKey.trim()) : undefined;

      const updated = await prisma.aIAgent.upsert({
        where: { tenantId: request.tenantId },
        update: {
          name: d.name,
          roleTitle: d.roleTitle,
          tone: d.tone,
          systemPrompt: d.systemPrompt,
          transcribeAudio: d.skills?.transcribeAudio,
          generatePixLink: d.skills?.generatePixLink,
          handoffOnFrustration: d.skills?.handoffOnFrustration,
          knowledgeDocuments:
            d.knowledgeBase !== undefined
              ? (d.knowledgeBase as unknown as Prisma.InputJsonValue)
              : undefined,
          businessProfile:
            d.businessProfile !== undefined
              ? (d.businessProfile as unknown as Prisma.InputJsonValue)
              : undefined,
          encryptedApiKey,
        },
        create: {
          tenantId: request.tenantId,
          name: d.name ?? 'Clara IA',
          roleTitle: d.roleTitle ?? `Especialista Digital — ${tenant.name}`,
          tone: d.tone ?? 'Consultivo',
          systemPrompt:
            d.systemPrompt ?? `Atue como especialista comercial digital da ${tenant.name}.`,
          transcribeAudio: d.skills?.transcribeAudio ?? true,
          generatePixLink: d.skills?.generatePixLink ?? true,
          handoffOnFrustration: d.skills?.handoffOnFrustration ?? true,
          knowledgeDocuments: (d.knowledgeBase ?? []) as unknown as Prisma.InputJsonValue,
          encryptedApiKey: encryptedApiKey ?? null,
        },
      });

      return reply.send({
        agentConfig: serializeAIAgent(updated, tenant.name),
      });
    }
  );

  app.post(
    '/api/ai-agents/knowledge',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Adiciona documento PDF ou URL à base de conhecimento RAG do agente',
      },
    },
    async (request, reply) => {
      const parsed = addKnowledgeSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Fonte RAG inválida.' });
      }

      const existing = await prisma.aIAgent.findUnique({
        where: { tenantId: request.tenantId },
      });

      const currentDocs: KnowledgeDoc[] = Array.isArray(existing?.knowledgeDocuments)
        ? (existing!.knowledgeDocuments as unknown as KnowledgeDoc[])
        : [];

      const newDoc: KnowledgeDoc = {
        id: `kb-${Date.now()}`,
        ...parsed.data,
        addedAt: 'Hoje',
      };

      const nextDocs = [newDoc, ...currentDocs];

      await prisma.aIAgent.upsert({
        where: { tenantId: request.tenantId },
        update: {
          knowledgeDocuments: nextDocs as unknown as Prisma.InputJsonValue,
        },
        create: {
          tenantId: request.tenantId,
          systemPrompt: 'Especialista comercial inteligente.',
          knowledgeDocuments: nextDocs as unknown as Prisma.InputJsonValue,
        },
      });

      return reply.status(201).send({ source: newDoc });
    }
  );

  app.delete(
    '/api/ai-agents/knowledge/:sourceId',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Remove documento da base de conhecimento RAG',
      },
    },
    async (request, reply) => {
      const { sourceId } = request.params as { sourceId: string };
      const existing = await prisma.aIAgent.findUnique({
        where: { tenantId: request.tenantId },
      });

      if (!existing) {
        return reply.send({ ok: true });
      }

      const currentDocs: KnowledgeDoc[] = Array.isArray(existing.knowledgeDocuments)
        ? (existing.knowledgeDocuments as unknown as KnowledgeDoc[])
        : [];

      const filtered = currentDocs.filter((doc) => doc.id !== sourceId);

      await prisma.aIAgent.update({
        where: { tenantId: request.tenantId },
        data: {
          knowledgeDocuments: filtered as unknown as Prisma.InputJsonValue,
        },
      });

      return reply.send({ ok: true });
    }
  );

  app.post(
    '/api/ai-agents/simulate',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Executa simulação em tempo real do Agente de IA (Gemini ou Smart RAG)',
      },
    },
    async (request, reply) => {
      const parsed = simulateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Informe a mensagem para simulação.' });
      }

      const replyData = await generateAgentReply({
        tenantId: request.tenantId,
        userMessage: parsed.data.message,
        conversationId: parsed.data.conversationId,
        sessionKey: parsed.data.sessionKey,
        contactId: parsed.data.contactId,
        contactName: parsed.data.contactName ?? request.user?.name ?? 'Cliente Simulador',
        contactPhone: parsed.data.contactPhone ?? '+55 (11) 99999-0001',
        overrideConfig: parsed.data.config,
      });

      return reply.send(replyData);
    }
  );

  // AI ENRICHMENT: List unanswered questions captured by Clara IA
  app.get(
    '/api/ai-agents/enrichment',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Lista dúvidas não respondidas pela IA para revisão e enriquecimento da base',
      },
    },
    async (request, reply) => {
      const questions = await prisma.aIUnansweredQuestion.findMany({
        where: { tenantId: request.tenantId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return reply.send({ questions });
    }
  );

  // AI ENRICHMENT: Approve admin answer & incorporate into tenant's RAG knowledge base
  app.post(
    '/api/ai-agents/enrichment/:id/approve',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Aprova resposta do administrador e incorpora oficialmente na base RAG da empresa',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const bodySchema = z.object({
        title: z.string().min(2).optional(),
        answer: z.string().min(3),
      });
      const parsed = bodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Informe a resposta oficial para aprovar.' });
      }

      const item = await prisma.aIUnansweredQuestion.findFirst({
        where: { id, tenantId: request.tenantId },
      });
      if (!item) {
        return reply.status(404).send({ error: 'Pergunta não encontrada nesta empresa.' });
      }

      const agent = await prisma.aIAgent.findUnique({ where: { tenantId: request.tenantId } });
      const currentDocs: KnowledgeDoc[] = Array.isArray(agent?.knowledgeDocuments)
        ? (agent!.knowledgeDocuments as unknown as KnowledgeDoc[])
        : [];

      const newDoc: KnowledgeDoc = {
        id: `kb-enrich-${Date.now()}`,
        type: 'url',
        title: parsed.data.title?.trim() || `FAQ: ${item.question.slice(0, 60)}`,
        sizeOrUrl: 'Enriquecimento Aprovado',
        addedAt: new Date().toLocaleDateString('pt-BR'),
        snippet: `${item.question} — ${parsed.data.answer.trim()}`,
      };

      await prisma.$transaction([
        prisma.aIUnansweredQuestion.update({
          where: { id: item.id },
          data: {
            status: 'APPROVED',
            adminAnswer: parsed.data.answer.trim(),
            resolvedAt: new Date(),
          },
        }),
        prisma.aIAgent.upsert({
          where: { tenantId: request.tenantId },
          update: {
            knowledgeDocuments: [newDoc, ...currentDocs] as unknown as Prisma.InputJsonValue,
          },
          create: {
            tenantId: request.tenantId,
            systemPrompt: 'Especialista comercial digital.',
            knowledgeDocuments: [newDoc] as unknown as Prisma.InputJsonValue,
          },
        }),
      ]);

      return reply.send({ ok: true, addedSource: newDoc });
    }
  );

  app.patch(
    '/api/ai-agents/enrichment/:id/ignore',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Ignora/arquiva uma pergunta na fila de enriquecimento da IA',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      await prisma.aIUnansweredQuestion.updateMany({
        where: { id, tenantId: request.tenantId },
        data: { status: 'IGNORED', resolvedAt: new Date() },
      });
      return reply.send({ ok: true });
    }
  );

  // ============================================================================
  // HEALTH / DENTAL INSURANCES CRUD (Convênios Médicos / Odontológicos)
  // ============================================================================
  const insuranceSchema = z.object({
    name: z.string().min(2),
    category: z.string().default('ODONTOLOGICO'),
    isAccepted: z.boolean().default(true),
    coveredServices: z.array(z.string()).default([]),
    uncoveredServices: z.array(z.string()).default([]),
    privateOnlyServices: z.array(z.string()).default([]),
    restrictions: z.string().default(''),
    waitingPeriod: z.string().default(''),
    conditions: z.string().default(''),
  });

  app.get(
    '/api/ai-agents/insurances',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Lista convênios aceitos/não aceitos e cobertura por procedimento',
      },
    },
    async (request, reply) => {
      const insurances = await prisma.healthInsurance.findMany({
        where: { tenantId: request.tenantId },
        orderBy: [{ isAccepted: 'desc' }, { name: 'asc' }],
      });
      return reply.send({ insurances });
    }
  );

  app.post(
    '/api/ai-agents/insurances',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agentes de IA'], summary: 'Cadastra convênio médico/odontológico' },
    },
    async (request, reply) => {
      const parsed = insuranceSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados do convênio inválidos.' });
      }
      const insurance = await prisma.healthInsurance.create({
        data: {
          tenantId: request.tenantId,
          ...parsed.data,
        },
      });
      return reply.status(201).send({ insurance });
    }
  );

  app.put(
    '/api/ai-agents/insurances/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agentes de IA'], summary: 'Atualiza convênio médico/odontológico' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = insuranceSchema.partial().safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados do convênio inválidos.' });
      }
      const existing = await prisma.healthInsurance.findFirst({
        where: { id, tenantId: request.tenantId },
      });
      if (!existing) return reply.status(404).send({ error: 'Convênio não encontrado.' });

      const insurance = await prisma.healthInsurance.update({
        where: { id: existing.id },
        data: parsed.data,
      });
      return reply.send({ insurance });
    }
  );

  app.delete(
    '/api/ai-agents/insurances/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agentes de IA'], summary: 'Remove convênio médico/odontológico' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      await prisma.healthInsurance.deleteMany({ where: { id, tenantId: request.tenantId } });
      return reply.send({ ok: true });
    }
  );

  // ============================================================================
  // MULTI-PROVIDER LLM (Gemini + OpenRouter Dynamic Catalog + Usage Logs)
  // ============================================================================
  const GEMINI_STATIC_MODELS = [
    {
      id: 'gemini-3.1-flash-lite',
      name: 'Gemini 3.1 Flash-Lite (Recomendado — Ativo)',
      provider: 'GEMINI',
      isFree: false,
      contextLength: 1000000,
    },
    {
      id: 'gemini-flash-latest',
      name: 'Gemini Flash Latest (Sempre Atualizado)',
      provider: 'GEMINI',
      isFree: false,
      contextLength: 1000000,
    },
    {
      id: 'gemini-3-flash-preview',
      name: 'Gemini 3 Flash Preview',
      provider: 'GEMINI',
      isFree: false,
      contextLength: 1000000,
    },
    {
      id: 'gemini-3.1-pro-preview',
      name: 'Gemini 3.1 Pro Preview (Alta Complexidade)',
      provider: 'GEMINI',
      isFree: false,
      contextLength: 1000000,
    },
  ];

  app.get(
    '/api/ai-agents/llm/models',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Lista catálogo dinâmico de modelos Gemini e OpenRouter (com filtro gratuitos)',
      },
    },
    async (request, reply) => {
      const { provider, freeOnly, search } = request.query as {
        provider?: string;
        freeOnly?: string;
        search?: string;
      };

      const wantFreeOnly = freeOnly === 'true' || freeOnly === '1';

      if (provider === 'GEMINI') {
        return reply.send({
          provider: 'GEMINI',
          models: GEMINI_STATIC_MODELS,
          source: 'curated',
        });
      }

      if (provider === 'COARENA') {
        let coArenaModels = await fetchCoArenaCatalog();
        if (search?.trim()) {
          const q = search.trim().toLowerCase();
          coArenaModels = coArenaModels.filter(
            (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
          );
        }
        return reply.send({
          provider: 'COARENA',
          models: coArenaModels,
          source: 'coarena',
        });
      }

      let [openRouterModels, coArenaModels] = await Promise.all([
        fetchOpenRouterCatalog(wantFreeOnly),
        fetchCoArenaCatalog(),
      ]);
      if (search?.trim()) {
        const q = search.trim().toLowerCase();
        openRouterModels = openRouterModels.filter(
          (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
        );
        coArenaModels = coArenaModels.filter(
          (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
        );
      }

      return reply.send({
        provider: provider || 'ALL',
        geminiModels: GEMINI_STATIC_MODELS,
        openRouterModels,
        coArenaModels,
        totalOpenRouter: openRouterModels.length,
        totalCoArena: coArenaModels.length,
      });
    }
  );

  app.put(
    '/api/ai-agents/llm/config',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Configura provedor de IA (Gemini ou OpenRouter), modelo, fallback e chaves criptografadas',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        llmProvider: z.enum(['GEMINI', 'OPENROUTER', 'COARENA']),
        llmModel: z.string().min(2),
        llmFallbackProvider: z.enum(['GEMINI', 'OPENROUTER', 'COARENA']).nullable().optional(),
        llmFallbackModel: z.string().nullable().optional(),
        geminiApiKey: z.string().optional(),
        openRouterApiKey: z.string().optional(),
        coArenaApiKey: z.string().optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Configuração de LLM inválida.' });
      }

      const d = parsed.data;
      const tenant = await prisma.tenant.findUnique({ where: { id: request.tenantId } });
      if (!tenant) return reply.status(404).send({ error: 'Tenant não encontrado.' });

      const encryptedApiKey = d.geminiApiKey?.trim()
        ? encryptSecret(d.geminiApiKey.trim())
        : undefined;
      const encryptedOpenRouterKey = d.openRouterApiKey?.trim()
        ? encryptSecret(d.openRouterApiKey.trim())
        : undefined;
      const encryptedCoArenaKey = d.coArenaApiKey?.trim()
        ? encryptSecret(d.coArenaApiKey.trim())
        : undefined;

      const updated = await prisma.aIAgent.upsert({
        where: { tenantId: request.tenantId },
        update: {
          llmProvider: d.llmProvider,
          llmModel: d.llmModel.trim(),
          llmFallbackProvider:
            d.llmFallbackProvider !== undefined ? d.llmFallbackProvider : undefined,
          llmFallbackModel:
            d.llmFallbackModel !== undefined ? d.llmFallbackModel?.trim() || null : undefined,
          ...(encryptedApiKey ? { encryptedApiKey } : {}),
          ...(encryptedOpenRouterKey ? { encryptedOpenRouterKey } : {}),
          ...(encryptedCoArenaKey ? { encryptedCoArenaKey } : {}),
        },
        create: {
          tenantId: request.tenantId,
          systemPrompt: `Especialista digital da ${tenant.name}.`,
          llmProvider: d.llmProvider,
          llmModel: d.llmModel.trim(),
          llmFallbackProvider: d.llmFallbackProvider ?? null,
          llmFallbackModel: d.llmFallbackModel?.trim() || null,
          encryptedApiKey: encryptedApiKey ?? null,
          encryptedOpenRouterKey: encryptedOpenRouterKey ?? null,
          encryptedCoArenaKey: encryptedCoArenaKey ?? null,
        },
      });

      return reply.send({
        agentConfig: serializeAIAgent(updated, tenant.name),
      });
    }
  );

  app.get(
    '/api/ai-agents/llm/usage',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Lista logs de uso, latência, fallback e tokens consumidos pelos modelos de IA',
      },
    },
    async (request, reply) => {
      const logs = await prisma.lLMUsageLog.findMany({
        where: { tenantId: request.tenantId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });

      const totalCalls = logs.length;
      const successCalls = logs.filter((l) => l.success).length;
      const fallbackCalls = logs.filter((l) => l.usedFallback).length;
      const totalTokens = logs.reduce((acc, l) => acc + l.promptTokens + l.outputTokens, 0);
      const avgLatencyMs =
        totalCalls > 0
          ? Math.round(logs.reduce((acc, l) => acc + l.latencyMs, 0) / totalCalls)
          : 0;

      return reply.send({
        summary: {
          totalCalls,
          successCalls,
          fallbackCalls,
          totalTokens,
          avgLatencyMs,
        },
        logs,
      });
    }
  );

  // ============================================================================
  // CENTRAL MODULAR SKILL IN RUNTIME (Markdown Modules)
  // ============================================================================
  app.get(
    '/api/ai-agents/skills',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Lista módulos Markdown da Skill Central carregados em runtime',
      },
    },
    async (_request, reply) => {
      const modules = listAllSkillModules();
      return reply.send({ modules });
    }
  );

  app.put(
    '/api/ai-agents/skills/:name',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN')],
      schema: {
        tags: ['Agentes de IA'],
        summary: 'Atualiza conteúdo de um módulo Markdown da Skill Central em runtime',
      },
    },
    async (request, reply) => {
      const { name } = request.params as { name: string };
      const schema = z.object({ content: z.string().min(20) });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Conteúdo da skill inválido.' });
      }
      try {
        const updated = updateSkillModuleContent(name, parsed.data.content);
        return reply.send({ module: updated });
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Erro ao atualizar skill.' });
      }
    }
  );
}
