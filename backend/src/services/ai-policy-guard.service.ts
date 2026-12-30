import { prisma } from '../lib/prisma';

export interface EffectiveAIPolicy {
  objective: string;
  tone: string;
  customInstructions: string;
  allowedServiceIds: string[];
  allowedCampaignIds: string[];
  maxDiscountPct: number;
  maxDiscountAmount: number;
  allowedBenefitTypes: string[];
  negotiationLimits: Record<string, unknown>;
  allowedActions: string[];
  blockedActions: string[];
  humanApprovalRules: {
    requireApprovalAboveDiscountPct?: number;
    requireApprovalForFreeProduct?: boolean;
    requireApprovalActions?: string[];
  };
  handoffCriteria: {
    onExplicitRequest?: boolean;
    onFrustration?: boolean;
    onOutOfPolicyDiscount?: boolean;
  };
  maxContactAttempts: number;
  leadRules: Record<string, unknown>;
  customerRules: Record<string, unknown>;
  dailyTokenLimit: number;
  monthlyTokenLimit: number;
}

export interface PolicyValidationResult {
  allowed: boolean;
  requiresHumanApproval: boolean;
  reason?: string;
}

export interface AIReplyGuardResult {
  safeText: string;
  wasModified: boolean;
  requiresHumanApproval: boolean;
  triggeredHandoff: boolean;
  violations: string[];
}

export const DEFAULT_AI_POLICY: EffectiveAIPolicy = {
  objective:
    'Atender com excelência, qualificar oportunidades e encaminhar para conversão dentro das regras da empresa.',
  tone: 'Consultivo',
  customInstructions: '',
  allowedServiceIds: [],
  allowedCampaignIds: [],
  maxDiscountPct: 10,
  maxDiscountAmount: 100,
  allowedBenefitTypes: ['PERCENT_DISCOUNT', 'COUPON'],
  negotiationLimits: { maxInstallments: 6 },
  allowedActions: ['SEND_INFO', 'OFFER_SCHEDULE', 'OFFER_AUTHORIZED_CAMPAIGN', 'GENERATE_PIX'],
  blockedActions: ['UNLIMITED_DISCOUNT', 'FREE_PRODUCT_WITHOUT_APPROVAL'],
  humanApprovalRules: {
    requireApprovalAboveDiscountPct: 10,
    requireApprovalForFreeProduct: true,
    requireApprovalActions: ['FREE_PRODUCT', 'CUSTOM_EXCEPTION'],
  },
  handoffCriteria: {
    onExplicitRequest: true,
    onFrustration: true,
    onOutOfPolicyDiscount: true,
  },
  maxContactAttempts: 3,
  leadRules: { allowPromotions: true },
  customerRules: { allowLoyaltyBenefits: true },
  dailyTokenLimit: 150000,
  monthlyTokenLimit: 3000000,
};

export async function getOrCreateAIPolicy(tenantId: string): Promise<EffectiveAIPolicy> {
  try {
    const row = await prisma.aIPolicyConfig.upsert({
      where: { tenantId },
      update: {},
      create: {
        tenantId,
        objective: DEFAULT_AI_POLICY.objective,
        tone: DEFAULT_AI_POLICY.tone,
        customInstructions: DEFAULT_AI_POLICY.customInstructions,
        allowedServiceIds: DEFAULT_AI_POLICY.allowedServiceIds,
        allowedCampaignIds: DEFAULT_AI_POLICY.allowedCampaignIds,
        maxDiscountPct: DEFAULT_AI_POLICY.maxDiscountPct,
        maxDiscountAmount: DEFAULT_AI_POLICY.maxDiscountAmount,
        allowedBenefitTypes: DEFAULT_AI_POLICY.allowedBenefitTypes,
        negotiationLimits: DEFAULT_AI_POLICY.negotiationLimits as any,
        allowedActions: DEFAULT_AI_POLICY.allowedActions,
        blockedActions: DEFAULT_AI_POLICY.blockedActions,
        humanApprovalRules: DEFAULT_AI_POLICY.humanApprovalRules as any,
        handoffCriteria: DEFAULT_AI_POLICY.handoffCriteria as any,
        maxContactAttempts: DEFAULT_AI_POLICY.maxContactAttempts,
        leadRules: DEFAULT_AI_POLICY.leadRules as any,
        customerRules: DEFAULT_AI_POLICY.customerRules as any,
        dailyTokenLimit: DEFAULT_AI_POLICY.dailyTokenLimit,
        monthlyTokenLimit: DEFAULT_AI_POLICY.monthlyTokenLimit,
      },
    });
    return mapDbPolicy(row);
  } catch (err: any) {
    if (err?.code === 'P2002') {
      const existing = await prisma.aIPolicyConfig.findUniqueOrThrow({ where: { tenantId } });
      return mapDbPolicy(existing);
    }
    throw err;
  }
}

function mapDbPolicy(row: any): EffectiveAIPolicy {
  return {
    objective: row.objective || DEFAULT_AI_POLICY.objective,
    tone: row.tone || DEFAULT_AI_POLICY.tone,
    customInstructions: row.customInstructions || '',
    allowedServiceIds: Array.isArray(row.allowedServiceIds) ? row.allowedServiceIds : [],
    allowedCampaignIds: Array.isArray(row.allowedCampaignIds) ? row.allowedCampaignIds : [],
    maxDiscountPct: Number(row.maxDiscountPct ?? DEFAULT_AI_POLICY.maxDiscountPct),
    maxDiscountAmount: Number(row.maxDiscountAmount ?? DEFAULT_AI_POLICY.maxDiscountAmount),
    allowedBenefitTypes: Array.isArray(row.allowedBenefitTypes)
      ? row.allowedBenefitTypes
      : DEFAULT_AI_POLICY.allowedBenefitTypes,
    negotiationLimits: (row.negotiationLimits ?? {}) as Record<string, unknown>,
    allowedActions: Array.isArray(row.allowedActions) ? row.allowedActions : DEFAULT_AI_POLICY.allowedActions,
    blockedActions: Array.isArray(row.blockedActions) ? row.blockedActions : DEFAULT_AI_POLICY.blockedActions,
    humanApprovalRules: (row.humanApprovalRules ?? DEFAULT_AI_POLICY.humanApprovalRules) as any,
    handoffCriteria: (row.handoffCriteria ?? DEFAULT_AI_POLICY.handoffCriteria) as any,
    maxContactAttempts: Number(row.maxContactAttempts ?? 3),
    leadRules: (row.leadRules ?? {}) as Record<string, unknown>,
    customerRules: (row.customerRules ?? {}) as Record<string, unknown>,
    dailyTokenLimit: Number(row.dailyTokenLimit ?? DEFAULT_AI_POLICY.dailyTokenLimit),
    monthlyTokenLimit: Number(row.monthlyTokenLimit ?? DEFAULT_AI_POLICY.monthlyTokenLimit),
  };
}

/**
 * Merges a tenant's global AI policy with an optional campaign-level override.
 * Discount caps in overrides are clamped so they never accidentally exceed strict global caps
 * unless explicitly permitted by policy.
 */
export function mergeCampaignPolicy(
  globalPolicy: EffectiveAIPolicy,
  override?: Partial<EffectiveAIPolicy> | null
): EffectiveAIPolicy {
  if (!override || typeof override !== 'object') return globalPolicy;
  return {
    ...globalPolicy,
    ...override,
    maxDiscountPct:
      typeof override.maxDiscountPct === 'number'
        ? Math.min(override.maxDiscountPct, globalPolicy.maxDiscountPct)
        : globalPolicy.maxDiscountPct,
    maxDiscountAmount:
      typeof override.maxDiscountAmount === 'number'
        ? Math.min(override.maxDiscountAmount, globalPolicy.maxDiscountAmount)
        : globalPolicy.maxDiscountAmount,
    humanApprovalRules: {
      ...globalPolicy.humanApprovalRules,
      ...(override.humanApprovalRules || {}),
    },
    handoffCriteria: {
      ...globalPolicy.handoffCriteria,
      ...(override.handoffCriteria || {}),
    },
  };
}

/**
 * Deterministic backend validation for commercial actions (discounts, benefits, actions).
 * Never relies solely on LLM prompts.
 */
export function validateCommercialAction(
  policy: EffectiveAIPolicy,
  action: {
    actionType?: string;
    benefitType?: string;
    discountPct?: number;
    discountAmount?: number;
  }
): PolicyValidationResult {
  if (action.actionType && policy.blockedActions.includes(action.actionType)) {
    return {
      allowed: false,
      requiresHumanApproval: true,
      reason: `Ação "${action.actionType}" está bloqueada pela política comercial da empresa.`,
    };
  }

  if (
    action.benefitType &&
    policy.allowedBenefitTypes.length > 0 &&
    !policy.allowedBenefitTypes.includes(action.benefitType)
  ) {
    const needsApproval =
      action.benefitType === 'FREE_PRODUCT' &&
      Boolean(policy.humanApprovalRules?.requireApprovalForFreeProduct);
    return {
      allowed: false,
      requiresHumanApproval: needsApproval || true,
      reason: `Tipo de benefício "${action.benefitType}" não está autorizado para concessão automática pela IA.`,
    };
  }

  if (typeof action.discountPct === 'number' && action.discountPct > policy.maxDiscountPct) {
    return {
      allowed: false,
      requiresHumanApproval: true,
      reason: `Desconto solicitado (${action.discountPct}%) excede o teto autorizado pela empresa (${policy.maxDiscountPct}%).`,
    };
  }

  if (typeof action.discountAmount === 'number' && action.discountAmount > policy.maxDiscountAmount) {
    return {
      allowed: false,
      requiresHumanApproval: true,
      reason: `Desconto de R$ ${action.discountAmount.toFixed(2)} excede o limite máximo autorizado (R$ ${policy.maxDiscountAmount.toFixed(2)}).`,
    };
  }

  const approvalThreshold = policy.humanApprovalRules?.requireApprovalAboveDiscountPct;
  if (
    typeof approvalThreshold === 'number' &&
    typeof action.discountPct === 'number' &&
    action.discountPct > approvalThreshold
  ) {
    return {
      allowed: true,
      requiresHumanApproval: true,
      reason: `Desconto de ${action.discountPct}% requer aprovação humana.`,
    };
  }

  return { allowed: true, requiresHumanApproval: false };
}

/**
 * Inspects an LLM-generated reply BEFORE it is sent to the customer.
 * Blocks unauthorized percentage/fixed discounts or free product promises directly in the backend.
 */
export function sanitizeAndValidateAIReply(
  policy: EffectiveAIPolicy,
  replyText: string
): AIReplyGuardResult {
  const violations: string[] = [];
  let requiresHumanApproval = false;
  let triggeredHandoff = false;

  // Check prompt leakage (never expose internal prompt blocks!)
  if (
    /REGRA ABSOLUTA DE AGENDA|POL[ÍI]TICA COMERCIAL OBRIGAT[ÓO]RIA DA EMPRESA|systemPrompt|Instru[çc][õo]es da empresa:/i.test(
      replyText
    )
  ) {
    return {
      safeText:
        'Posso te ajudar com informações sobre nossos serviços, valores, convênios, unidades ou agendamentos. Como posso te ajudar hoje?',
      wasModified: true,
      requiresHumanApproval: false,
      triggeredHandoff: false,
      violations: ['Tentativa de vazamento de instruções internas bloqueada.'],
    };
  }

  // Check percentage discounts promised in text (e.g., "25% de desconto", "desconto de 30%")
  const pctRegex =
    /(?:desconto\s+de\s+|com\s+|ganhe\s+|ofere[çc]o\s+|te\s+dou\s+)?(\d{1,3}(?:[.,]\d+)?)\s*%\s*(?:de\s+)?(?:desconto|off|abatimento)?/gi;
  let match: RegExpExecArray | null;
  let hasAuthorizedPctMention = false;
  while ((match = pctRegex.exec(replyText)) !== null) {
    const contextSlice = replyText
      .slice(Math.max(0, match.index - 35), Math.min(replyText.length, match.index + match[0].length + 35))
      .toLowerCase();
    const looksLikeDiscount = /(desconto|off|abatimento|cupom|promo|redu[çc][ãa]o)/.test(contextSlice);
    if (!looksLikeDiscount) continue;
    // Skip negation contexts ("não posso oferecer 25% de desconto", "não conseguimos dar 50%")
    const isRefusal =
      /(n[ãa]o\s+(?:posso|consigo|podemos|conseguimos|oferecemos|temos|autoriz)|acima\s+do|limite|m[áa]ximo\s+(?:de|autorizado))/.test(
        contextSlice
      );
    if (isRefusal) continue;
    const pct = parseFloat(match[1].replace(',', '.'));
    if (!Number.isNaN(pct)) {
      if (pct <= policy.maxDiscountPct) {
        hasAuthorizedPctMention = true;
      } else {
        violations.push(`Desconto percentual (${pct}%) acima do limite (${policy.maxDiscountPct}%).`);
        requiresHumanApproval = true;
      }
    }
  }

  // Check fixed BRL discounts promised in text (e.g., "R$ 250 de desconto")
  // Do NOT falsely block a BRL calculation that comes directly from an authorized percentage (e.g., 10% off R$ 1.290 = R$ 129)
  const brlRegex = /r\$\s*(\d+(?:[.,]\d{1,2})?)\s*(?:de\s+)?(?:desconto|off|abatimento)/gi;
  while ((match = brlRegex.exec(replyText)) !== null) {
    const contextSlice = replyText
      .slice(Math.max(0, match.index - 35), Math.min(replyText.length, match.index + match[0].length + 35))
      .toLowerCase();
    if (/(n[ãa]o\s+(?:posso|consigo|podemos|conseguimos))/.test(contextSlice)) continue;
    const val = parseFloat(match[1].replace(',', '.'));
    if (!Number.isNaN(val) && val > policy.maxDiscountAmount && !hasAuthorizedPctMention) {
      violations.push(
        `Desconto fixo (R$ ${val.toFixed(2)}) acima do limite (R$ ${policy.maxDiscountAmount.toFixed(2)}).`
      );
      requiresHumanApproval = true;
    }
  }

  // Check unauthorized free product/gift promises (ignoring polite refusals like "não oferecemos limpeza grátis")
  const freeRegex =
    /\b(produto\s+gr[áa]tis|produto\s+gratuito|arma[çc][ãa]o\s+gratuita|brinde\s+gr[áa]tis|100%\s+gr[áa]tis|totalmente\s+gratuito|limpeza\s+gr[áa]tis|limpeza\s+gratuita|ganha\s+a\s+limpeza)\b/i;
  const freeMatch = freeRegex.exec(replyText);
  if (
    freeMatch &&
    !policy.allowedBenefitTypes.includes('FREE_PRODUCT') &&
    !policy.allowedBenefitTypes.includes('GIFT')
  ) {
    const around = replyText
      .slice(Math.max(0, freeMatch.index - 40), Math.min(replyText.length, freeMatch.index + freeMatch[0].length + 30))
      .toLowerCase();
    const isRefusal = /(n[ãa]o\s+(?:oferecemos|temos|podemos|posso|est[áa]\s+inclus|damos|inclu))/.test(around);
    if (!isRefusal) {
      violations.push('Oferta de produto/brinde gratuito não autorizada na política comercial.');
      requiresHumanApproval = true;
    }
  }

  if (violations.length > 0) {
    triggeredHandoff = Boolean(policy.handoffCriteria?.onOutOfPolicyDiscount ?? true);
    const safeText =
      'Para garantir a melhor condição comercial dentro das regras da nossa empresa, vou encaminhar sua solicitação para um de nossos consultores validar essa oferta especial com você. Um instante!';
    return {
      safeText,
      wasModified: true,
      requiresHumanApproval,
      triggeredHandoff,
      violations,
    };
  }

  return {
    safeText: replyText,
    wasModified: false,
    requiresHumanApproval: false,
    triggeredHandoff: false,
    violations: [],
  };
}

/**
 * Checks daily and monthly LLM token consumption for a tenant to control API costs.
 */
export async function checkTenantAITokenBudget(
  tenantId: string,
  policy?: EffectiveAIPolicy
): Promise<{
  allowed: boolean;
  dailyTokensUsed: number;
  monthlyTokensUsed: number;
  dailyLimit: number;
  monthlyLimit: number;
  reason?: string;
}> {
  const effective = policy || (await getOrCreateAIPolicy(tenantId));
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const [dailyAgg, monthlyAgg] = await Promise.all([
    prisma.lLMUsageLog.aggregate({
      where: { tenantId, createdAt: { gte: startOfDay } },
      _sum: { promptTokens: true, outputTokens: true },
    }),
    prisma.lLMUsageLog.aggregate({
      where: { tenantId, createdAt: { gte: startOfMonth } },
      _sum: { promptTokens: true, outputTokens: true },
    }),
  ]);

  const dailyTokensUsed = (dailyAgg._sum.promptTokens ?? 0) + (dailyAgg._sum.outputTokens ?? 0);
  const monthlyTokensUsed =
    (monthlyAgg._sum.promptTokens ?? 0) + (monthlyAgg._sum.outputTokens ?? 0);

  if (effective.dailyTokenLimit > 0 && dailyTokensUsed >= effective.dailyTokenLimit) {
    return {
      allowed: false,
      dailyTokensUsed,
      monthlyTokensUsed,
      dailyLimit: effective.dailyTokenLimit,
      monthlyLimit: effective.monthlyTokenLimit,
      reason: `Limite diário de tokens de IA atingido (${dailyTokensUsed}/${effective.dailyTokenLimit}).`,
    };
  }

  if (effective.monthlyTokenLimit > 0 && monthlyTokensUsed >= effective.monthlyTokenLimit) {
    return {
      allowed: false,
      dailyTokensUsed,
      monthlyTokensUsed,
      dailyLimit: effective.dailyTokenLimit,
      monthlyLimit: effective.monthlyTokenLimit,
      reason: `Limite mensal de tokens de IA atingido (${monthlyTokensUsed}/${effective.monthlyTokenLimit}).`,
    };
  }

  return {
    allowed: true,
    dailyTokensUsed,
    monthlyTokensUsed,
    dailyLimit: effective.dailyTokenLimit,
    monthlyLimit: effective.monthlyTokenLimit,
  };
}

export function buildAIPolicyPromptSection(policy: EffectiveAIPolicy): string {
  const lines = [
    '=== POLÍTICA COMERCIAL OBRIGATÓRIA DA EMPRESA (VALIDADA PELO BACKEND) ===',
    `Objetivo: ${policy.objective}`,
    `Tom de comunicação: ${policy.tone}`,
    `Desconto máximo autorizado: ${policy.maxDiscountPct}% ou R$ ${policy.maxDiscountAmount.toFixed(2)}.`,
    `Benefícios permitidos: ${policy.allowedBenefitTypes.join(', ') || 'Nenhum benefício automático'}.`,
    `Ações permitidas: ${policy.allowedActions.join(', ') || 'Somente atendimento informativo'}.`,
    `Ações proibidas: ${policy.blockedActions.join(', ') || 'Nenhuma'}.`,
    'REGRA CRÍTICA: Nunca prometa descontos, brindes ou produtos gratuitos acima dos limites acima. Se o cliente pedir exceção, informe que um consultor humano vai avaliar.',
  ];
  if (policy.customInstructions?.trim()) {
    lines.push(`Instruções adicionais: ${policy.customInstructions.trim()}`);
  }
  return lines.join('\n');
}
