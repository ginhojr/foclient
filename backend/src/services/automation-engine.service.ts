import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { whatsAppManager } from '../providers/whatsapp/WhatsAppManager';
import {
  buildAIPolicyPromptSection,
  checkTenantAITokenBudget,
  getOrCreateAIPolicy,
  mergeCampaignPolicy,
  sanitizeAndValidateAIReply,
} from './ai-policy-guard.service';
import { FlowEdge, FlowNode } from './campaign-templates.service';
import { sendCampaignEmail } from './email.service';
import { generateWithConfiguredLLM } from './llm-provider.service';
import { buildPixCopyPasteCode } from './pix.service';
import { assignConversationRoundRobin } from './queue-routing.service';
import { createOrGetReferralLink, generateBenefitCoupon } from './referral.service';
import { formatPhoneDisplay, normalizePhoneDigits } from './serializer.service';

export const AUTOMATION_TRIGGER_TYPES = [
  'LEAD_CREATED',
  'CONTACT_CREATED',
  'MESSAGE_RECEIVED',
  'PURCHASE_COMPLETED',
  'ORDER_COMPLETED',
  'PAYMENT_CONFIRMED',
  'APPOINTMENT_CREATED',
  'CONTACT_BIRTHDAY',
  'CONTACT_INACTIVE',
  'DEAL_ABANDONED',
  'CRM_STAGE_CHANGED',
  'TAG_CHANGED',
  'REFERRAL_COMPLETED',
  'SCHEDULED_DATETIME',
] as const;

export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number];

export interface ConditionRule {
  field: string;
  op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'not_contains' | 'in';
  value: unknown;
}

export interface ConditionGroup {
  operator: 'AND' | 'OR';
  rules: Array<ConditionRule | ConditionGroup>;
}

const MAX_STEPS_PER_RUN = 30;

/**
 * Pure DFS cycle detector to guarantee automations cannot enter infinite loops.
 */
export function detectFlowCycles(nodes: FlowNode[], edges: FlowEdge[]): { hasCycle: boolean; cycleNodes: string[] } {
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    adj.get(e.source)!.push(e.target);
  }

  const visited = new Set<string>();
  const inStack = new Set<string>();
  const cycleNodes: string[] = [];

  const dfs = (nodeId: string): boolean => {
    visited.add(nodeId);
    inStack.add(nodeId);
    for (const next of adj.get(nodeId) || []) {
      if (!visited.has(next)) {
        if (dfs(next)) return true;
      } else if (inStack.has(next)) {
        cycleNodes.push(next);
        return true;
      }
    }
    inStack.delete(nodeId);
    return false;
  };

  for (const n of nodes) {
    if (!visited.has(n.id) && dfs(n.id)) {
      return { hasCycle: true, cycleNodes };
    }
  }
  return { hasCycle: false, cycleNodes: [] };
}

/**
 * Pure deterministic evaluator for nested AND/OR condition groups.
 * Zero LLM tokens used.
 */
export function evaluateConditionGroup(
  group: ConditionGroup,
  contact: Record<string, any>,
  context: Record<string, any> = {}
): boolean {
  const rules = Array.isArray(group?.rules) ? group.rules : [];
  if (rules.length === 0) return true;

  const evalItem = (item: ConditionRule | ConditionGroup): boolean => {
    if ('rules' in item && Array.isArray(item.rules)) {
      return evaluateConditionGroup(item, contact, context);
    }
    const rule = item as ConditionRule;
    const actual = resolveFieldValue(rule.field, contact, context);
    return compareValues(actual, rule.op, rule.value);
  };

  if (group.operator === 'OR') {
    return rules.some(evalItem);
  }
  return rules.every(evalItem);
}

function resolveFieldValue(
  field: string,
  contact: Record<string, any>,
  context: Record<string, any>
): unknown {
  if (field.startsWith('customFields.')) {
    const key = field.slice('customFields.'.length);
    return contact.customFields?.[key];
  }
  if (field === 'isNewCustomer') return Number(contact.purchaseCount ?? 0) <= 1;
  if (field === 'isRecurringCustomer') return Number(contact.purchaseCount ?? 0) >= 2;
  if (field === 'daysSinceLastPurchase') {
    if (!contact.lastPurchaseAt) return 9999;
    return Math.floor((Date.now() - new Date(contact.lastPurchaseAt).getTime()) / 86400000);
  }
  if (field === 'currentHour') return new Date().getHours();
  if (field === 'currentDayOfWeek') return new Date().getDay();
  if (field in context) return context[field];
  return contact[field];
}

function compareValues(actual: unknown, op: ConditionRule['op'], expected: unknown): boolean {
  switch (op) {
    case 'eq':
      return actual === expected || String(actual).toLowerCase() === String(expected).toLowerCase();
    case 'neq':
      return actual !== expected && String(actual).toLowerCase() !== String(expected).toLowerCase();
    case 'gt':
      return Number(actual) > Number(expected);
    case 'gte':
      return Number(actual) >= Number(expected);
    case 'lt':
      return Number(actual) < Number(expected);
    case 'lte':
      return Number(actual) <= Number(expected);
    case 'contains':
      if (Array.isArray(actual)) {
        return actual.map((x) => String(x).toLowerCase()).includes(String(expected).toLowerCase());
      }
      return String(actual ?? '')
        .toLowerCase()
        .includes(String(expected ?? '').toLowerCase());
    case 'not_contains':
      return !compareValues(actual, 'contains', expected);
    case 'in':
      if (Array.isArray(expected)) {
        return expected.map((x) => String(x).toLowerCase()).includes(String(actual ?? '').toLowerCase());
      }
      return false;
    default:
      return false;
  }
}

export function renderMessageVariables(template: string, vars: Record<string, unknown>): string {
  return String(template || '').replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key) => {
    const val = vars[key];
    return val !== undefined && val !== null && String(val).length > 0 ? String(val) : `{{${key}}}`;
  });
}

function computeDelayMs(amount: number, unit: string): number {
  const safe = Math.max(0, Number(amount) || 0);
  switch (unit) {
    case 'minutes':
      return safe * 60 * 1000;
    case 'hours':
      return safe * 60 * 60 * 1000;
    case 'days':
      return safe * 24 * 60 * 60 * 1000;
    default:
      return safe * 60 * 1000;
  }
}

/**
 * Dry-run simulator: executes all nodes deterministically in memory without sending WhatsApp
 * or mutating database records, returning a full step-by-step execution preview.
 */
export async function simulateFlowDryRun(params: {
  tenantId: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  contactId?: string;
  sampleContext?: Record<string, unknown>;
}) {
  const cycle = detectFlowCycles(params.nodes, params.edges);
  if (cycle.hasCycle) {
    return {
      ok: false,
      error: `Ciclo infinito detectado no fluxo (nós: ${cycle.cycleNodes.join(', ')}).`,
      steps: [],
    };
  }

  const tenant = await prisma.tenant.findUnique({ where: { id: params.tenantId } });
  const dbContact = params.contactId
    ? await prisma.contact.findFirst({ where: { id: params.contactId, tenantId: params.tenantId } })
    : await prisma.contact.findFirst({ where: { tenantId: params.tenantId }, orderBy: { createdAt: 'desc' } });

  const contact: Record<string, any> = dbContact || {
    id: 'sim-contact',
    name: 'Cliente Exemplo',
    phone: '+5511999999999',
    stage: 'novo_lead',
    tags: ['WhatsApp Real'],
    lgpdConsent: true,
    lgpdStatus: 'ativo',
    marketingOptIn: true,
    purchaseCount: 1,
    totalSpent: 350,
    customFields: {},
  };

  const vars: Record<string, unknown> = {
    nome: contact.name,
    empresa: tenant?.name || 'Sua Empresa',
    produto: params.sampleContext?.produto || 'Serviço / Produto',
    desconto: '10%',
    beneficio: 'Armação Gratuita',
    validade: new Date(Date.now() + 30 * 86400000).toLocaleDateString('pt-BR'),
    link_indicacao: 'https://foclient.app/?ref=IND-DEMO01',
    codigo_indicacao: 'IND-DEMO01',
    codigo_cupom: 'FC-DEMO01',
    ...(params.sampleContext || {}),
  };

  const steps: Array<{
    step: number;
    nodeId: string;
    type: string;
    label: string;
    status: string;
    preview: string;
  }> = [];

  let current: FlowNode | undefined = params.nodes.find((n) => n.type === 'TRIGGER') || params.nodes[0];
  let guard = 0;

  while (current && guard < MAX_STEPS_PER_RUN) {
    guard++;
    let nextBranch: 'default' | 'true' | 'false' = 'default';
    let preview = '';
    let status = 'SIMULATED_OK';

    if (current.type === 'TRIGGER') {
      preview = `Gatilho disparado: ${current.config?.triggerType || current.label}`;
    } else if (current.type === 'DELAY') {
      preview = `Agendaria espera de ${current.config?.amount ?? 1} ${current.config?.unit || 'hours'} (pulado na simulação)`;
    } else if (current.type === 'CONDITION') {
      const passed = evaluateConditionGroup(current.config as ConditionGroup, contact, vars);
      nextBranch = passed ? 'true' : 'false';
      preview = `Condição (${current.config?.operator || 'AND'}) avaliada como: ${passed ? 'VERDADEIRO' : 'FALSO'}`;
    } else if (current.type === 'AI_AGENT') {
      preview = `Acionaria agente de IA respeitando limites comerciais do backend (${current.config?.promptHint || 'atendimento consultivo'})`;
    } else if (current.type === 'ACTION') {
      const actionType = current.config?.actionType || 'SEND_WHATSAPP_TEXT';
      if (actionType === 'SEND_WHATSAPP_TEXT' || actionType === 'SEND_WHATSAPP_MEDIA') {
        preview = renderMessageVariables(current.config?.message || '', vars);
      } else if (actionType === 'SEND_EMAIL') {
        const subj = renderMessageVariables(current.config?.subject || `Comunicado — ${vars.empresa}`, vars);
        const body = renderMessageVariables(current.config?.message || '', vars);
        preview = `[E-MAIL] Assunto: "${subj}" → ${contact.email || '(sem e-mail)'} | ${body.slice(0, 120)}`;
      } else if (actionType === 'GENERATE_COUPON') {
        preview = `Geraria cupom (${current.config?.type || 'PERCENT_DISCOUNT'}: ${current.config?.value ?? 10}) — código simulado: ${vars.codigo_cupom}`;
      } else if (actionType === 'GENERATE_REFERRAL_LINK') {
        preview = `Geraria link exclusivo de indicação: ${vars.link_indicacao}`;
      } else {
        preview = `Executaria ação ${actionType} (${current.label})`;
      }
    }

    steps.push({
      step: guard,
      nodeId: current.id,
      type: current.type,
      label: current.label,
      status,
      preview,
    });

    const outEdge =
      params.edges.find((e) => e.source === current!.id && (e.branch || 'default') === nextBranch) ||
      (nextBranch === 'default' ? params.edges.find((e) => e.source === current!.id) : undefined);

    if (!outEdge) break;
    current = params.nodes.find((n) => n.id === outEdge.target);
  }

  return {
    ok: true,
    contactName: contact.name,
    stepsExecuted: steps.length,
    steps,
  };
}

/**
 * Main entry point called by domain hooks (new lead, message, Pix paid, CRM stage, appointment, etc.).
 * Non-blocking, tenant-isolated, LGPD-compliant, deduplicated, and frequency-capped.
 */
export async function emitAutomationEvent(params: {
  tenantId: string;
  triggerType: AutomationTriggerType;
  contactId: string;
  eventId?: string;
  payload?: Record<string, unknown>;
}) {
  try {
    const [contact, activeFlows] = await Promise.all([
      prisma.contact.findFirst({ where: { id: params.contactId, tenantId: params.tenantId } }),
      prisma.automationFlow.findMany({
        where: {
          tenantId: params.tenantId,
          triggerType: params.triggerType,
          isActive: true,
          OR: [{ campaignId: null }, { campaign: { status: 'ACTIVE' } }],
        },
        include: { campaign: true },
      }),
    ]);

    if (!contact || activeFlows.length === 0) return [];

    // Hard LGPD gate
    if (!contact.lgpdConsent || contact.lgpdStatus !== 'ativo') {
      return [];
    }

    const runsCreated: string[] = [];

    for (const flow of activeFlows) {
      // Marketing opt-in gate for promotional campaigns
      const isTransactional =
        flow.campaign?.category === 'REMINDER' || flow.campaign?.category === 'POST_SALE';
      if (!isTransactional && !contact.marketingOptIn) {
        continue;
      }

      // Frequency cap per contact
      const cap = flow.campaign?.frequencyCapPerContact ?? 1;
      const windowHours = flow.campaign?.frequencyWindowHours ?? 24;
      if (cap > 0) {
        const since = new Date(Date.now() - windowHours * 3600000);
        const recentCount = await prisma.automationRun.count({
          where: {
            tenantId: params.tenantId,
            flowId: flow.id,
            contactId: contact.id,
            startedAt: { gte: since },
            status: { not: 'CANCELLED' },
          },
        });
        if (recentCount >= cap) continue;
      }

      const eventBucket = params.eventId || `${new Date().toISOString().slice(0, 13)}`;
      const dedupeKey = `${params.tenantId}:${flow.id}:${contact.id}:${eventBucket}`;

      const exists = await prisma.automationRun.findUnique({ where: { dedupeKey } });
      if (exists) continue;

      const nodes = (Array.isArray(flow.nodes) ? flow.nodes : []) as unknown as FlowNode[];
      const startNode = nodes.find((n) => n.type === 'TRIGGER') || nodes[0];
      if (!startNode) continue;

      const run = await prisma.automationRun.create({
        data: {
          tenantId: params.tenantId,
          campaignId: flow.campaignId,
          flowId: flow.id,
          flowVersion: flow.version,
          contactId: contact.id,
          status: 'RUNNING',
          currentNodeId: startNode.id,
          dedupeKey,
          context: (params.payload || {}) as any,
        },
      });

      runsCreated.push(run.id);
      await executeAutomationRun(run.id);
    }

    return runsCreated;
  } catch (err) {
    console.warn(`[AutomationEngine] Non-blocking event error (${params.triggerType}):`, err);
    return [];
  }
}

export async function executeAutomationRun(
  runId: string,
  options?: { skipDelay?: boolean; allowDraftTest?: boolean }
) {
  const run = await prisma.automationRun.findUnique({
    where: { id: runId },
    include: {
      flow: true,
      campaign: true,
      contact: true,
      tenant: true,
    },
  });
  if (!run || run.status === 'CANCELLED' || run.status === 'COMPLETED') return;
  if (run.campaign && run.campaign.status !== 'ACTIVE' && !options?.allowDraftTest) {
    await prisma.automationRun.update({ where: { id: run.id }, data: { status: 'CANCELLED' } });
    return;
  }

  const nodes = (Array.isArray(run.flow.nodes) ? run.flow.nodes : []) as unknown as FlowNode[];
  const edges = (Array.isArray(run.flow.edges) ? run.flow.edges : []) as unknown as FlowEdge[];
  const context: Record<string, any> = { ...((run.context as any) || {}) };

  let currentNode = nodes.find((n) => n.id === run.currentNodeId);
  let stepsExecuted = run.stepsExecuted;

  try {
    while (currentNode && stepsExecuted < MAX_STEPS_PER_RUN) {
      const t0 = Date.now();
      stepsExecuted++;

      // Re-check LGPD on every step (in case contact opted out during a delay)
      const freshContact = await prisma.contact.findFirst({
        where: { id: run.contactId, tenantId: run.tenantId },
      });
      if (!freshContact || !freshContact.lgpdConsent || freshContact.lgpdStatus !== 'ativo') {
        await prisma.automationRun.update({
          where: { id: run.id },
          data: { status: 'CANCELLED', errorMessage: 'Contato revogou consentimento LGPD.' },
        });
        return;
      }

      let nextBranch: 'default' | 'true' | 'false' = 'default';
      let logStatus = 'SUCCESS';
      let outputSummary: Record<string, unknown> = {};

      if (currentNode.type === 'DELAY') {
        const delayMs = computeDelayMs(currentNode.config?.amount ?? 0, currentNode.config?.unit || 'hours');
        // Only pause if delay > 0, not skipped by immediate execution, and not already resumed
        if (delayMs > 0 && !options?.skipDelay && context.__resumedNodeId !== currentNode.id) {
          const nextRunAt = new Date(Date.now() + delayMs);
          await prisma.automationRunLog.create({
            data: {
              tenantId: run.tenantId,
              runId: run.id,
              nodeId: currentNode.id,
              nodeType: 'DELAY',
              status: 'WAITING',
              outputSummary: { nextRunAt: nextRunAt.toISOString() } as any,
              durationMs: Date.now() - t0,
            },
          });
          await prisma.automationRun.update({
            where: { id: run.id },
            data: {
              status: 'WAITING',
              currentNodeId: currentNode.id,
              nextRunAt,
              stepsExecuted,
              context: { ...context, __resumedNodeId: currentNode.id } as any,
            },
          });
          return;
        }
        delete context.__resumedNodeId;
        outputSummary = { resumed: true, skippedImmediate: delayMs === 0 || Boolean(options?.skipDelay) };
      } else if (currentNode.type === 'CONDITION') {
        const passed = evaluateConditionGroup(currentNode.config as ConditionGroup, freshContact, context);
        nextBranch = passed ? 'true' : 'false';
        outputSummary = { passed };
      } else if (currentNode.type === 'AI_AGENT') {
        const globalPolicy = await getOrCreateAIPolicy(run.tenantId);
        const policy = mergeCampaignPolicy(globalPolicy, run.campaign?.aiPolicyOverride as any);
        const budget = await checkTenantAITokenBudget(run.tenantId, policy);

        if (!budget.allowed) {
          logStatus = 'BLOCKED_POLICY';
          outputSummary = { reason: budget.reason };
        } else {
          const dbAgent = await prisma.aIAgent.findUnique({ where: { tenantId: run.tenantId } });
          const sysPrompt = `${buildAIPolicyPromptSection(policy)}\nVocê é ${dbAgent?.name || 'Clara IA'} da empresa ${run.tenant.name}.`;
          const usrPrompt = `Cliente: ${freshContact.name}. Contexto da campanha "${run.campaign?.name || run.flow.name}": ${currentNode.config?.promptHint || 'Envie uma mensagem consultiva e natural.'}`;
          const llmRes = await generateWithConfiguredLLM({
            tenantId: run.tenantId,
            systemPrompt: sysPrompt,
            userPrompt: usrPrompt,
            provider: dbAgent?.llmProvider,
            model: dbAgent?.llmModel,
            fallbackProvider: dbAgent?.llmFallbackProvider,
            fallbackModel: dbAgent?.llmFallbackModel,
            geminiApiKey: dbAgent?.encryptedApiKey,
            openRouterApiKey: dbAgent?.encryptedOpenRouterKey,
            coArenaApiKey: dbAgent?.encryptedCoArenaKey,
          });

          if (llmRes?.text) {
            const guarded = sanitizeAndValidateAIReply(policy, llmRes.text);
            await whatsAppManager.sendText(run.tenantId, freshContact.phone, guarded.safeText);
            outputSummary = {
              sent: true,
              provider: llmRes.provider,
              wasPolicyModified: guarded.wasModified,
              violations: guarded.violations,
            };
          } else {
            logStatus = 'SKIPPED';
            outputSummary = { reason: 'Sem provedor LLM ativo' };
          }
        }
      } else if (currentNode.type === 'ACTION') {
        const actionRes = await executeActionNode({
          run,
          contact: freshContact,
          node: currentNode,
          context,
        });
        logStatus = actionRes.status;
        outputSummary = actionRes.output;
      }

      await prisma.automationRunLog.create({
        data: {
          tenantId: run.tenantId,
          runId: run.id,
          nodeId: currentNode.id,
          nodeType: currentNode.type,
          status: logStatus,
          outputSummary: outputSummary as any,
          durationMs: Date.now() - t0,
        },
      });

      const outEdge =
        edges.find((e) => e.source === currentNode!.id && (e.branch || 'default') === nextBranch) ||
        (nextBranch === 'default' ? edges.find((e) => e.source === currentNode!.id) : undefined);

      if (!outEdge) break;
      currentNode = nodes.find((n) => n.id === outEdge.target);
    }

    await prisma.automationRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        stepsExecuted,
        context: context as any,
        completedAt: new Date(),
        nextRunAt: null,
      },
    });
    emitToTenant(run.tenantId, 'automation:run', { runId: run.id, campaignId: run.campaignId, status: 'COMPLETED' });
  } catch (err: any) {
    await prisma.automationRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        stepsExecuted,
        errorMessage: String(err?.message || err).slice(0, 400),
      },
    });
  }
}

async function recordOutboundCampaignMessage(params: {
  tenantId: string;
  contactId: string;
  senderName: string;
  content: string;
  externalId?: string | null;
}) {
  let conv = await prisma.conversation.findFirst({
    where: { tenantId: params.tenantId, contactId: params.contactId },
    orderBy: { lastMessageAt: 'desc' },
  });
  if (!conv) {
    conv = await prisma.conversation.create({
      data: {
        tenantId: params.tenantId,
        contactId: params.contactId,
        status: 'BOT',
        channel: 'WhatsApp Oficial',
        unreadCount: 0,
        lastMessageAt: new Date(),
      },
    });
  } else {
    await prisma.conversation.update({
      where: { id: conv.id },
      data: { lastMessageAt: new Date() },
    });
  }

  await prisma.message.create({
    data: {
      tenantId: params.tenantId,
      conversationId: conv.id,
      senderType: 'AGENT',
      senderName: params.senderName,
      content: params.content,
      externalId: params.externalId ?? null,
    },
  });
}

async function executeActionNode(params: {
  run: any;
  contact: any;
  node: FlowNode;
  context: Record<string, any>;
}): Promise<{ status: string; output: Record<string, unknown> }> {
  const { run, contact, node, context } = params;
  const actionType = String(node.config?.actionType || 'SEND_WHATSAPP_TEXT');

  const vars: Record<string, unknown> = {
    nome: contact.name,
    empresa: run.tenant.name,
    produto: context.produto || 'seu pedido',
    desconto: context.desconto || '',
    beneficio: context.beneficio || '',
    validade: context.validade || '',
    link_indicacao: context.link_indicacao || '',
    codigo_indicacao: context.codigo_indicacao || '',
    codigo_cupom: context.codigo_cupom || '',
    ...context,
  };

  switch (actionType) {
    case 'SEND_WHATSAPP_TEXT': {
      const text = renderMessageVariables(node.config?.message || '', vars);
      if (!text.trim()) {
        return { status: 'SKIPPED', output: { reason: 'Mensagem vazia' } };
      }
      const sent = await whatsAppManager.sendText(run.tenantId, contact.phone, text);
      const isReal =
        sent.deliveredVia === 'baileys-whatsapp-real' || sent.deliveredVia === 'meta-cloud-api';
      await recordOutboundCampaignMessage({
        tenantId: run.tenantId,
        contactId: contact.id,
        senderName: `Campanha · ${run.campaign?.name || run.flow.name}`,
        content: text,
        externalId: sent.externalId,
      });
      return {
        status: 'SUCCESS',
        output: {
          channel: 'WHATSAPP',
          deliveryState: isReal ? 'DELIVERED_PROVIDER' : 'LOCAL_ONLY_DISCONNECTED',
          deliveredVia: sent.deliveredVia,
          externalId: sent.externalId ?? null,
          toPhone: formatPhoneDisplay(normalizePhoneDigits(contact.phone) || contact.phone),
          preview: text.slice(0, 140),
        },
      };
    }

    case 'SEND_WHATSAPP_MEDIA': {
      const caption = renderMessageVariables(node.config?.message || '', vars);
      const mediaUrl = String(node.config?.mediaUrl || '').trim();
      const mediaType = (node.config?.mediaType || 'image') as 'image' | 'video' | 'document' | 'audio';
      const sent = mediaUrl
        ? await whatsAppManager.sendMedia(run.tenantId, contact.phone, mediaUrl, caption, mediaType)
        : await whatsAppManager.sendText(run.tenantId, contact.phone, caption);
      const isReal =
        sent.deliveredVia === 'baileys-whatsapp-real' || sent.deliveredVia === 'meta-cloud-api';
      await recordOutboundCampaignMessage({
        tenantId: run.tenantId,
        contactId: contact.id,
        senderName: `Campanha · ${run.campaign?.name || run.flow.name}`,
        content: mediaUrl ? `[${mediaType.toUpperCase()}: ${mediaUrl}]\n${caption}` : caption,
        externalId: sent.externalId,
      });
      return {
        status: 'SUCCESS',
        output: {
          channel: 'WHATSAPP',
          deliveryState: isReal ? 'DELIVERED_PROVIDER' : 'LOCAL_ONLY_DISCONNECTED',
          deliveredVia: sent.deliveredVia,
          externalId: sent.externalId ?? null,
          mediaType: mediaUrl ? mediaType : 'text-fallback',
          preview: caption.slice(0, 140),
        },
      };
    }

    case 'SEND_EMAIL': {
      const subject = renderMessageVariables(
        node.config?.subject || `Novidade de ${run.tenant.name}`,
        vars
      );
      const text = renderMessageVariables(node.config?.message || '', vars);
      if (!contact.email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(contact.email).trim())) {
        return {
          status: 'SKIPPED',
          output: {
            channel: 'EMAIL',
            deliveryState: 'SKIPPED_NO_EMAIL',
            reason: 'Contato sem endereço de e-mail válido.',
          },
        };
      }
      const res = await sendCampaignEmail({
        to: contact.email,
        contactName: contact.name,
        companyName: run.tenant.name,
        subject,
        text,
      });
      return {
        status: 'SUCCESS',
        output: {
          channel: 'EMAIL',
          deliveryState: res.deliveryMode === 'resend' ? 'SENT_RESEND' : 'SANDBOX_NO_PROVIDER',
          deliveryMode: res.deliveryMode,
          sentReal: res.sent,
          to: contact.email,
          subject,
          message: res.message,
        },
      };
    }

    case 'ADD_REMOVE_TAG': {
      const tag = String(node.config?.tag || '').trim();
      if (!tag) return { status: 'SKIPPED', output: { reason: 'Tag vazia' } };
      const currentTags: string[] = Array.isArray(contact.tags) ? contact.tags : [];
      const nextTags =
        node.config?.mode === 'remove'
          ? currentTags.filter((t) => t !== tag)
          : Array.from(new Set([...currentTags, tag]));
      await prisma.contact.update({ where: { id: contact.id }, data: { tags: nextTags } });
      return { status: 'SUCCESS', output: { mode: node.config?.mode || 'add', tag } };
    }

    case 'UPDATE_CRM_STAGE': {
      const stage = node.config?.stage;
      if (!stage) return { status: 'SKIPPED', output: { reason: 'Etapa vazia' } };
      await prisma.contact.update({ where: { id: contact.id }, data: { stage } });
      await prisma.deal.updateMany({ where: { tenantId: run.tenantId, contactId: contact.id }, data: { stage } });
      return { status: 'SUCCESS', output: { stage } };
    }

    case 'GENERATE_COUPON': {
      const coupon = await generateBenefitCoupon({
        tenantId: run.tenantId,
        contactId: contact.id,
        campaignId: run.campaignId,
        type: node.config?.type || 'PERCENT_DISCOUNT',
        value: Number(node.config?.value ?? 10),
        description: node.config?.description || 'Benefício de Campanha',
        validityDays: Number(node.config?.validityDays ?? 30),
        maxUses: Number(node.config?.maxUses ?? 1),
      });
      context.codigo_cupom = coupon.code;
      context.desconto =
        coupon.type === 'PERCENT_DISCOUNT' ? `${coupon.value}%` : `R$ ${coupon.value.toFixed(2)}`;
      context.beneficio = coupon.description;
      context.validade = coupon.expiresAt ? coupon.expiresAt.toLocaleDateString('pt-BR') : '30 dias';
      return { status: 'SUCCESS', output: { couponCode: coupon.code } };
    }

    case 'GENERATE_REFERRAL_LINK': {
      if (!run.campaignId) return { status: 'SKIPPED', output: { reason: 'Sem campanha vinculada' } };
      const ref = await createOrGetReferralLink({
        tenantId: run.tenantId,
        campaignId: run.campaignId,
        referrerContactId: contact.id,
      });
      context.link_indicacao = ref.url;
      context.codigo_indicacao = ref.code;
      return { status: 'SUCCESS', output: { referralCode: ref.code, url: ref.url } };
    }

    case 'CREATE_DEAL': {
      const title = renderMessageVariables(node.config?.title || 'Oportunidade de Campanha — {{nome}}', vars);
      const deal = await prisma.deal.create({
        data: {
          tenantId: run.tenantId,
          contactId: contact.id,
          title,
          value: Number(node.config?.value ?? 0),
          stage: node.config?.stage || 'novo_lead',
          origin: `Campanha: ${run.campaign?.name || run.flow.name}`,
        },
      });
      return { status: 'SUCCESS', output: { dealId: deal.id } };
    }

    case 'CREATE_TASK': {
      const title = renderMessageVariables(node.config?.title || 'Acompanhar {{nome}}', vars);
      const task = await prisma.agentTask.create({
        data: {
          tenantId: run.tenantId,
          contactId: contact.id,
          campaignId: run.campaignId,
          title,
          description: renderMessageVariables(node.config?.description || '', vars),
          dueAt: new Date(Date.now() + 24 * 3600000),
        },
      });
      return { status: 'SUCCESS', output: { taskId: task.id } };
    }

    case 'GENERATE_PIX': {
      const amount = Number(node.config?.amount ?? 0);
      if (amount <= 0) return { status: 'SKIPPED', output: { reason: 'Valor Pix inválido' } };
      const txRef = `CAMP-${Date.now()}`;
      const copyPasteCode = buildPixCopyPasteCode(run.tenant.name, amount, txRef);
      const pix = await prisma.pixCharge.create({
        data: {
          tenantId: run.tenantId,
          contactId: contact.id,
          amount,
          description: renderMessageVariables(node.config?.description || 'Cobrança {{empresa}}', vars),
          copyPasteCode,
          status: 'PENDING',
          expiresAt: new Date(Date.now() + 24 * 3600000),
        },
      });
      context.pix_codigo = copyPasteCode;
      return { status: 'SUCCESS', output: { pixId: pix.id, amount } };
    }

    case 'HANDOFF_HUMAN': {
      let conv = await prisma.conversation.findFirst({
        where: { tenantId: run.tenantId, contactId: contact.id },
        orderBy: { lastMessageAt: 'desc' },
      });
      if (!conv) {
        conv = await prisma.conversation.create({
          data: {
            tenantId: run.tenantId,
            contactId: contact.id,
            status: 'OPEN',
            channel: 'WhatsApp Oficial',
            lastMessageAt: new Date(),
          },
        });
      }
      const rr = await assignConversationRoundRobin({
        tenantId: run.tenantId,
        conversationId: conv.id,
      });
      emitToTenant(run.tenantId, 'conversation:handoff', {
        contactId: contact.id,
        conversationId: conv.id,
        assignedUserId: rr.assignedUser?.id ?? null,
      });
      return {
        status: 'SUCCESS',
        output: {
          handoff: true,
          assignedUserName: rr.assignedUser?.name ?? null,
          queuedPending: !rr.assignedUser,
        },
      };
    }

    case 'NOTIFY_MANAGER': {
      const note = renderMessageVariables(node.config?.message || 'Alerta de automação para {{nome}}', vars);
      await recordAuditLog({
        tenantId: run.tenantId,
        action: 'MANAGER_NOTIFIED',
        entity: 'Campaign',
        entityId: run.campaignId || run.flowId,
        metadata: { contactId: contact.id, message: note },
      });
      emitToTenant(run.tenantId, 'campaign:updated', { notification: note, contactId: contact.id });
      return { status: 'SUCCESS', output: { notified: true } };
    }

    case 'END_OR_JUMP_AUTOMATION': {
      const targetFlowId = node.config?.targetFlowId;
      if (targetFlowId && targetFlowId !== run.flowId) {
        const target = await prisma.automationFlow.findFirst({
          where: { id: targetFlowId, tenantId: run.tenantId, isActive: true },
        });
        if (target) {
          await emitAutomationEvent({
            tenantId: run.tenantId,
            triggerType: target.triggerType as AutomationTriggerType,
            contactId: contact.id,
            eventId: `jump:${run.id}`,
            payload: context,
          });
        }
      }
      return { status: 'SUCCESS', output: { jumpedTo: targetFlowId || null } };
    }

    default:
      return { status: 'SKIPPED', output: { reason: `Ação desconhecida: ${actionType}` } };
  }
}

export async function cancelPendingRunsForCampaign(tenantId: string, campaignId: string) {
  const res = await prisma.automationRun.updateMany({
    where: { tenantId, campaignId, status: { in: ['RUNNING', 'WAITING'] } },
    data: { status: 'CANCELLED', nextRunAt: null, errorMessage: 'Campanha pausada ou encerrada.' },
  });
  return res.count;
}

export interface AudienceSegmentSpec {
  tags?: string[];
  excludeTags?: string[];
  stages?: string[];
  contactIds?: string[];
  requireMarketingOptIn?: boolean;
  channel?: 'WHATSAPP' | 'EMAIL' | 'BOTH';
}

export async function resolveCampaignAudience(params: {
  tenantId: string;
  audienceSegment?: AudienceSegmentSpec | Record<string, any> | null;
  category?: string;
  explicitContactIds?: string[];
}) {
  const seg = (params.audienceSegment || {}) as AudienceSegmentSpec;
  const isTransactional = params.category === 'REMINDER' || params.category === 'POST_SALE';
  const requireOptIn =
    seg.requireMarketingOptIn !== undefined ? Boolean(seg.requireMarketingOptIn) : !isTransactional;
  const channel = seg.channel || 'WHATSAPP';

  const filterIds =
    params.explicitContactIds && params.explicitContactIds.length > 0
      ? params.explicitContactIds
      : Array.isArray(seg.contactIds) && seg.contactIds.length > 0
        ? seg.contactIds
        : null;

  const includeTags = Array.isArray(seg.tags)
    ? seg.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [];
  const excludeTags = Array.isArray(seg.excludeTags)
    ? seg.excludeTags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [];
  const stages = Array.isArray(seg.stages)
    ? seg.stages.map((s) => String(s).trim()).filter(Boolean)
    : [];

  const allContacts = await prisma.contact.findMany({
    where: { tenantId: params.tenantId },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });

  const eligible: typeof allContacts = [];
  const excluded: Array<{ id: string; name: string; phone: string; email: string; reason: string }> = [];

  for (const c of allContacts) {
    if (filterIds && !filterIds.includes(c.id)) {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: 'Não incluído na seleção manual de contatos',
      });
      continue;
    }
    if (!c.lgpdConsent || c.lgpdStatus !== 'ativo') {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: `Bloqueado LGPD (${c.lgpdStatus})`,
      });
      continue;
    }
    if (requireOptIn && !c.marketingOptIn) {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: 'Sem opt-in promocional',
      });
      continue;
    }
    const cTags = (Array.isArray(c.tags) ? c.tags : []).map((t) => String(t).toLowerCase());
    if (includeTags.length > 0 && !includeTags.some((t) => cTags.includes(t))) {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: 'Não possui etiqueta da segmentação',
      });
      continue;
    }
    if (excludeTags.length > 0 && excludeTags.some((t) => cTags.includes(t))) {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: 'Possui etiqueta excluída',
      });
      continue;
    }
    if (stages.length > 0 && !stages.includes(c.stage)) {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: `Etapa atual (${c.stage}) fora do filtro`,
      });
      continue;
    }
    const hasPhone = normalizePhoneDigits(c.phone).length >= 8;
    const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(c.email || '').trim());
    if (channel === 'WHATSAPP' && !hasPhone) {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: 'Sem número de WhatsApp válido',
      });
      continue;
    }
    if (channel === 'EMAIL' && !hasEmail) {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: 'Sem endereço de e-mail válido',
      });
      continue;
    }
    if (channel === 'BOTH' && !hasPhone && !hasEmail) {
      excluded.push({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        reason: 'Sem WhatsApp nem e-mail válido',
      });
      continue;
    }
    eligible.push(c);
  }

  return {
    totalScanned: allContacts.length,
    eligible,
    excluded,
  };
}

export async function executeCampaignControlled(params: {
  tenantId: string;
  campaignId: string;
  contactIds?: string[];
  dryRun?: boolean;
  skipDelay?: boolean;
  batchKey?: string;
  actorUserId?: string | null;
}) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: params.campaignId, tenantId: params.tenantId },
    include: { flows: { orderBy: { version: 'desc' }, take: 1 } },
  });
  if (!campaign) {
    throw new Error('Campanha não encontrada nesta empresa.');
  }
  const flow = campaign.flows[0];
  if (!flow) {
    throw new Error('Campanha não possui fluxo de automação configurado.');
  }

  const audience = await resolveCampaignAudience({
    tenantId: params.tenantId,
    audienceSegment: (campaign.audienceSegment as any) || {},
    category: campaign.category,
    explicitContactIds: params.contactIds,
  });

  const nodes = (Array.isArray(flow.nodes) ? flow.nodes : []) as unknown as FlowNode[];
  const edges = (Array.isArray(flow.edges) ? flow.edges : []) as unknown as FlowEdge[];

  if (params.dryRun) {
    const previews = [];
    for (const c of audience.eligible.slice(0, 10)) {
      const sim = await simulateFlowDryRun({
        tenantId: params.tenantId,
        nodes,
        edges,
        contactId: c.id,
      });
      previews.push({ contactId: c.id, contactName: c.name, phone: c.phone, email: c.email, ...sim });
    }
    return {
      dryRun: true,
      campaignId: campaign.id,
      campaignName: campaign.name,
      eligibleCount: audience.eligible.length,
      excludedCount: audience.excluded.length,
      excludedSample: audience.excluded.slice(0, 20),
      previews,
    };
  }

  const startNode = nodes.find((n) => n.type === 'TRIGGER') || nodes[0];
  if (!startNode) {
    throw new Error('Fluxo da campanha sem bloco inicial.');
  }

  const batchKey = params.batchKey || `exec:${Date.now()}`;
  const isExplicitTest = Boolean(params.contactIds && params.contactIds.length > 0);
  const summary = {
    dryRun: false,
    campaignId: campaign.id,
    campaignName: campaign.name,
    eligibleCount: audience.eligible.length,
    excludedCount: audience.excluded.length,
    runsCreated: 0,
    completed: 0,
    waitingDelay: 0,
    failed: 0,
    skippedDedupeOrCap: 0,
    whatsappDeliveredProvider: 0,
    whatsappLocalOnly: 0,
    emailSentReal: 0,
    emailSandbox: 0,
    runIds: [] as string[],
    details: [] as Array<{
      contactId: string;
      contactName: string;
      runId?: string;
      status: string;
      deliveries: Array<Record<string, unknown>>;
      errorMessage?: string | null;
    }>,
  };

  for (const contact of audience.eligible) {
    // Frequency cap enforcement
    const cap = campaign.frequencyCapPerContact ?? 1;
    const windowHours = campaign.frequencyWindowHours ?? 24;
    if (cap > 0) {
      const since = new Date(Date.now() - windowHours * 3600000);
      const recentCount = await prisma.automationRun.count({
        where: {
          tenantId: params.tenantId,
          flowId: flow.id,
          contactId: contact.id,
          startedAt: { gte: since },
          status: { not: 'CANCELLED' },
        },
      });
      if (recentCount >= cap) {
        summary.skippedDedupeOrCap++;
        summary.details.push({
          contactId: contact.id,
          contactName: contact.name,
          status: 'SKIPPED_FREQUENCY_CAP',
          deliveries: [],
        });
        continue;
      }
    }

    const dedupeKey = `${params.tenantId}:${flow.id}:${contact.id}:${batchKey}`;
    const exists = await prisma.automationRun.findUnique({ where: { dedupeKey } });
    if (exists) {
      summary.skippedDedupeOrCap++;
      summary.details.push({
        contactId: contact.id,
        contactName: contact.name,
        status: 'SKIPPED_DUPLICATE',
        deliveries: [],
      });
      continue;
    }

    const run = await prisma.automationRun.create({
      data: {
        tenantId: params.tenantId,
        campaignId: campaign.id,
        flowId: flow.id,
        flowVersion: flow.version,
        contactId: contact.id,
        status: 'RUNNING',
        currentNodeId: startNode.id,
        dedupeKey,
        context: { batchKey, controlledExecution: true } as any,
      },
    });
    summary.runsCreated++;
    summary.runIds.push(run.id);

    await executeAutomationRun(run.id, {
      skipDelay: Boolean(params.skipDelay),
      allowDraftTest: isExplicitTest || campaign.status === 'ACTIVE' || campaign.status === 'SCHEDULED',
    });

    const finished = await prisma.automationRun.findUnique({
      where: { id: run.id },
      include: { logs: { orderBy: { createdAt: 'asc' } } },
    });

    const deliveries: Array<Record<string, unknown>> = [];
    if (finished) {
      if (finished.status === 'COMPLETED') summary.completed++;
      else if (finished.status === 'WAITING') summary.waitingDelay++;
      else if (finished.status === 'FAILED') summary.failed++;

      for (const lg of finished.logs) {
        const out = (lg.outputSummary || {}) as Record<string, any>;
        if (out.deliveryState === 'DELIVERED_PROVIDER') summary.whatsappDeliveredProvider++;
        else if (out.deliveryState === 'LOCAL_ONLY_DISCONNECTED') summary.whatsappLocalOnly++;
        else if (out.deliveryState === 'SENT_RESEND') summary.emailSentReal++;
        else if (out.deliveryState === 'SANDBOX_NO_PROVIDER') summary.emailSandbox++;
        if (out.channel || out.deliveryState) {
          deliveries.push(out);
        }
      }

      summary.details.push({
        contactId: contact.id,
        contactName: contact.name,
        runId: finished.id,
        status: finished.status,
        deliveries,
        errorMessage: finished.errorMessage,
      });
    }
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actorUserId ?? null,
    action: 'CAMPAIGN_EXECUTED_CONTROLLED',
    entity: 'Campaign',
    entityId: campaign.id,
    metadata: {
      batchKey,
      eligibleCount: summary.eligibleCount,
      runsCreated: summary.runsCreated,
      whatsappDeliveredProvider: summary.whatsappDeliveredProvider,
      emailSentReal: summary.emailSentReal,
      emailSandbox: summary.emailSandbox,
      failed: summary.failed,
    },
  });

  emitToTenant(params.tenantId, 'campaign:updated', { campaignId: campaign.id, executed: true });
  return summary;
}

/**
 * Resumes WAITING runs whose timer has expired + processes scheduled campaigns.
 */
export async function processDueAutomationRuns() {
  const now = new Date();

  // 1. Resume waiting delay runs
  const dueRuns = await prisma.automationRun.findMany({
    where: { status: 'WAITING', nextRunAt: { lte: now } },
    take: 30,
  });
  for (const r of dueRuns) {
    await prisma.automationRun.update({ where: { id: r.id }, data: { status: 'RUNNING' } });
    await executeAutomationRun(r.id);
  }

  // 2. Activate scheduled campaigns whose scheduledAt <= now (scoped ONLY to each campaign + its audienceSegment!)
  const dueCampaigns = await prisma.campaign.findMany({
    where: { status: 'SCHEDULED', scheduledAt: { lte: now } },
    include: { flows: { orderBy: { version: 'desc' }, take: 1 } },
  });
  for (const camp of dueCampaigns) {
    await prisma.campaign.update({ where: { id: camp.id }, data: { status: 'ACTIVE' } });
    if (camp.flows[0]) {
      await prisma.automationFlow.update({
        where: { id: camp.flows[0].id },
        data: { isActive: true, publishedAt: now },
      });
    }
    await executeCampaignControlled({
      tenantId: camp.tenantId,
      campaignId: camp.id,
      batchKey: `sched:${camp.id}:${camp.scheduledAt?.toISOString().slice(0, 16) || 'now'}`,
    });
  }
}

const DEFAULT_AUTOMATION_IDLE_POLL_MS =
  process.env.AUTOMATION_IDLE_POLL_MS !== undefined
    ? Math.max(60_000, Number(process.env.AUTOMATION_IDLE_POLL_MS) || 15 * 60_000)
    : process.env.NODE_ENV === 'production'
      ? 15 * 60_000 // 15 min idle in prod so Neon PostgreSQL can auto-suspend cleanly!
      : 60_000;
const AUTOMATION_ERROR_BACKOFF_MS = 15 * 60_000;

let automationSchedulerHandle: NodeJS.Timeout | null = null;
let automationNextWakeAt = 0;

function isAutomationDbUnavailableError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? err ?? '');
  return (
    (err as any)?.name === 'PrismaClientInitializationError' ||
    /Can't reach database server|exceeded the quota|402 Payment Required|ECONNREFUSED|ETIMEDOUT/i.test(
      msg
    )
  );
}

function scheduleNextAutomationTick(delayMs: number) {
  const maxDelay = Math.max(DEFAULT_AUTOMATION_IDLE_POLL_MS, AUTOMATION_ERROR_BACKOFF_MS);
  const safeDelay = Math.max(30_000, Math.min(delayMs, maxDelay));
  const targetAt = Date.now() + safeDelay;
  if (automationSchedulerHandle) clearTimeout(automationSchedulerHandle);
  automationNextWakeAt = targetAt;
  automationSchedulerHandle = setTimeout(() => {
    automationSchedulerHandle = null;
    void runAutomationSchedulerTick();
  }, safeDelay);
  automationSchedulerHandle.unref?.();
}

export function nudgeAutomationScheduler(nextRunAt?: Date | null) {
  if (!automationSchedulerHandle) return;
  const targetMs = nextRunAt ? Math.max(30_000, nextRunAt.getTime() - Date.now() + 5_000) : 30_000;
  if (Date.now() + targetMs < automationNextWakeAt - 10_000) {
    scheduleNextAutomationTick(targetMs);
  }
}

async function runAutomationSchedulerTick() {
  try {
    await processDueAutomationRuns();
    const [nextRun, nextCampaign] = await Promise.all([
      prisma.automationRun.findFirst({
        where: { status: 'WAITING', nextRunAt: { not: null } },
        orderBy: { nextRunAt: 'asc' },
        select: { nextRunAt: true },
      }),
      prisma.campaign.findFirst({
        where: { status: 'SCHEDULED', scheduledAt: { not: null } },
        orderBy: { scheduledAt: 'asc' },
        select: { scheduledAt: true },
      }),
    ]);

    const candidates = [nextRun?.nextRunAt?.getTime(), nextCampaign?.scheduledAt?.getTime()].filter(
      (t): t is number => typeof t === 'number'
    );
    if (candidates.length > 0) {
      const soonestDiff = Math.min(...candidates) - Date.now() + 5_000;
      if (soonestDiff <= DEFAULT_AUTOMATION_IDLE_POLL_MS) {
        scheduleNextAutomationTick(Math.max(60_000, soonestDiff));
        return;
      }
    }
    scheduleNextAutomationTick(DEFAULT_AUTOMATION_IDLE_POLL_MS);
  } catch (err) {
    if (isAutomationDbUnavailableError(err)) {
      console.warn(
        `[AutomationScheduler] Banco indisponível/suspenso — aguardando ${Math.round(AUTOMATION_ERROR_BACKOFF_MS / 60_000)} min.`
      );
      scheduleNextAutomationTick(AUTOMATION_ERROR_BACKOFF_MS);
    } else {
      console.warn('[AutomationScheduler] Tick warning:', err);
      scheduleNextAutomationTick(DEFAULT_AUTOMATION_IDLE_POLL_MS);
    }
  }
}

export function startAutomationScheduler() {
  if (automationSchedulerHandle) return;
  scheduleNextAutomationTick(process.env.NODE_ENV === 'production' ? 3 * 60_000 : 60_000);
}
