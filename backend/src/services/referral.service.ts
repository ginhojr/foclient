import crypto from 'crypto';
import { env } from '../config/env';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { whatsAppManager } from '../providers/whatsapp/WhatsAppManager';
import { getOrCreateAIPolicy, validateCommercialAction } from './ai-policy-guard.service';

export function buildShortCode(prefix: string): string {
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${rand}`;
}

export async function generateBenefitCoupon(params: {
  tenantId: string;
  contactId: string;
  campaignId?: string | null;
  type: string;
  value: number;
  description: string;
  validityDays?: number;
  maxUses?: number;
  enforcedByPolicy?: boolean;
}) {
  if (params.enforcedByPolicy) {
    const policy = await getOrCreateAIPolicy(params.tenantId);
    const check = validateCommercialAction(policy, {
      benefitType: params.type,
      discountPct: params.type === 'PERCENT_DISCOUNT' ? params.value : undefined,
      discountAmount: params.type === 'FIXED_DISCOUNT' ? params.value : undefined,
    });
    if (!check.allowed) {
      throw new Error(check.reason || 'Benefício bloqueado pela política comercial da empresa.');
    }
  }

  const code = buildShortCode('FC');
  const expiresAt = params.validityDays
    ? new Date(Date.now() + params.validityDays * 86400000)
    : new Date(Date.now() + 30 * 86400000);

  const coupon = await prisma.benefitCoupon.create({
    data: {
      tenantId: params.tenantId,
      campaignId: params.campaignId || null,
      contactId: params.contactId,
      code,
      type: params.type,
      value: params.value,
      description: params.description,
      expiresAt,
      maxUses: Math.max(1, params.maxUses ?? 1),
      usedCount: 0,
      status: 'ACTIVE',
    },
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    action: 'COUPON_GENERATED',
    entity: 'BenefitCoupon',
    entityId: coupon.id,
    metadata: { code: coupon.code, type: coupon.type, value: coupon.value, contactId: params.contactId },
  });

  return coupon;
}

export async function redeemBenefitCoupon(tenantId: string, code: string) {
  const coupon = await prisma.benefitCoupon.findUnique({
    where: { tenantId_code: { tenantId, code: code.trim().toUpperCase() } },
  });

  if (!coupon) {
    return { ok: false, error: 'Cupom não encontrado nesta empresa.' };
  }
  if (coupon.status !== 'ACTIVE') {
    return { ok: false, error: `Cupom indisponível (status: ${coupon.status}).` };
  }
  if (coupon.expiresAt && coupon.expiresAt < new Date()) {
    await prisma.benefitCoupon.update({ where: { id: coupon.id }, data: { status: 'EXPIRED' } });
    return { ok: false, error: 'Cupom expirado.' };
  }
  if (coupon.usedCount >= coupon.maxUses) {
    await prisma.benefitCoupon.update({ where: { id: coupon.id }, data: { status: 'REDEEMED' } });
    return { ok: false, error: 'Limite de utilizações do cupom atingido.' };
  }

  const nextUses = coupon.usedCount + 1;
  const updated = await prisma.benefitCoupon.update({
    where: { id: coupon.id },
    data: {
      usedCount: nextUses,
      status: nextUses >= coupon.maxUses ? 'REDEEMED' : 'ACTIVE',
    },
  });

  await recordAuditLog({
    tenantId,
    action: 'COUPON_REDEEMED',
    entity: 'BenefitCoupon',
    entityId: updated.id,
    metadata: { code: updated.code, usedCount: updated.usedCount },
  });

  return { ok: true, coupon: updated };
}

export async function createOrGetReferralLink(params: {
  tenantId: string;
  campaignId: string;
  referrerContactId: string;
}) {
  const existing = await prisma.referralProgramEvent.findFirst({
    where: {
      tenantId: params.tenantId,
      campaignId: params.campaignId,
      referrerContactId: params.referrerContactId,
      referredContactId: null,
      status: 'LINK_GENERATED',
    },
  });

  const baseUrl = (env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
  if (existing) {
    return {
      event: existing,
      code: existing.referralCode,
      url: `${baseUrl}/?ref=${existing.referralCode}`,
    };
  }

  const referralCode = buildShortCode('IND');
  const created = await prisma.referralProgramEvent.create({
    data: {
      tenantId: params.tenantId,
      campaignId: params.campaignId,
      referrerContactId: params.referrerContactId,
      referralCode,
      status: 'LINK_GENERATED',
    },
  });

  return {
    event: created,
    code: created.referralCode,
    url: `${baseUrl}/?ref=${created.referralCode}`,
  };
}

/**
 * Links a newly arrived contact to an existing referral code with strict anti-fraud checks:
 * 1. Prevents self-referral (same contactId, phoneNormalized, or non-empty email).
 * 2. Prevents duplicate rewards for the same referred contact within the same campaign.
 */
export async function registerReferredContact(params: {
  tenantId: string;
  referralCode: string;
  referredContactId: string;
}) {
  const code = params.referralCode.trim().toUpperCase();
  const baseEvent = await prisma.referralProgramEvent.findUnique({
    where: { tenantId_referralCode: { tenantId: params.tenantId, referralCode: code } },
    include: { referrerContact: true },
  });

  if (!baseEvent) {
    return { ok: false, error: 'Código de indicação inválido.' };
  }

  const referred = await prisma.contact.findFirst({
    where: { id: params.referredContactId, tenantId: params.tenantId },
  });
  if (!referred) {
    return { ok: false, error: 'Contato indicado não encontrado.' };
  }

  // Anti-fraud #1: self-referral check
  const samePerson =
    baseEvent.referrerContactId === referred.id ||
    (baseEvent.referrerContact.phoneNormalized &&
      baseEvent.referrerContact.phoneNormalized === referred.phoneNormalized) ||
    (baseEvent.referrerContact.email &&
      referred.email &&
      baseEvent.referrerContact.email.toLowerCase() === referred.email.toLowerCase());

  if (samePerson) {
    await recordAuditLog({
      tenantId: params.tenantId,
      action: 'REFERRAL_FRAUD_BLOCKED',
      entity: 'ReferralProgramEvent',
      entityId: baseEvent.id,
      metadata: { reason: 'self_referral', referralCode: code, referredContactId: referred.id },
    });
    return { ok: false, error: 'Autoindicação não permitida pelas regras antifraude.' };
  }

  // Anti-fraud #2: prevent duplicate participation for the same campaign + referred contact
  const duplicate = await prisma.referralProgramEvent.findFirst({
    where: {
      tenantId: params.tenantId,
      campaignId: baseEvent.campaignId,
      referredContactId: referred.id,
      status: { in: ['LEAD_CAPTURED', 'QUALIFIED', 'REWARDED'] },
    },
  });
  if (duplicate) {
    return { ok: false, error: 'Este contato já foi indicado nesta campanha.' };
  }

  // If baseEvent already had a referredContact, spawn a new child event for this second friend
  if (baseEvent.referredContactId) {
    const childCode = `${code}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const child = await prisma.referralProgramEvent.create({
      data: {
        tenantId: params.tenantId,
        campaignId: baseEvent.campaignId,
        referrerContactId: baseEvent.referrerContactId,
        referredContactId: referred.id,
        referralCode: childCode,
        status: 'LEAD_CAPTURED',
        notes: `Indicado via código ${code}`,
      },
    });
    return { ok: true, event: child };
  }

  const updated = await prisma.referralProgramEvent.update({
    where: { id: baseEvent.id },
    data: {
      referredContactId: referred.id,
      status: 'LEAD_CAPTURED',
    },
  });

  emitToTenant(params.tenantId, 'campaign:updated', { campaignId: baseEvent.campaignId });
  return { ok: true, event: updated };
}

/**
 * Qualifies a pending referral when the referred contact completes a purchase/payment,
 * issues configured rewards to referrer (and optionally referred), prevents duplicate rewards,
 * and sends WhatsApp notification to the referrer.
 */
export async function qualifyAndRewardReferral(params: {
  tenantId: string;
  referredContactId: string;
  revenueAmount: number;
  rewardConfig?: {
    referrerRewardType?: string;
    referrerRewardValue?: number;
    referrerRewardDescription?: string;
    referredRewardType?: string;
    referredRewardValue?: number;
    referredRewardDescription?: string;
    validityDays?: number;
  };
}) {
  const pending = await prisma.referralProgramEvent.findFirst({
    where: {
      tenantId: params.tenantId,
      referredContactId: params.referredContactId,
      status: 'LEAD_CAPTURED',
    },
    include: {
      campaign: { include: { flows: { orderBy: { version: 'desc' }, take: 1 } } },
      referrerContact: true,
      referredContact: true,
    },
  });

  if (!pending) return null;

  // Read reward config from campaign flow node if not passed explicitly
  const flowNodes = Array.isArray(pending.campaign.flows[0]?.nodes)
    ? (pending.campaign.flows[0].nodes as any[])
    : [];
  const refNode = flowNodes.find((n) => n?.config?.actionType === 'GENERATE_REFERRAL_LINK');
  const cfg = {
    referrerRewardType: params.rewardConfig?.referrerRewardType || refNode?.config?.referrerRewardType || 'FREE_PRODUCT',
    referrerRewardValue: Number(params.rewardConfig?.referrerRewardValue ?? refNode?.config?.referrerRewardValue ?? 1),
    referrerRewardDescription:
      params.rewardConfig?.referrerRewardDescription ||
      refNode?.config?.referrerRewardDescription ||
      'Benefício de Indicação Conquistado',
    referredRewardType: params.rewardConfig?.referredRewardType || refNode?.config?.referredRewardType,
    referredRewardValue: Number(params.rewardConfig?.referredRewardValue ?? refNode?.config?.referredRewardValue ?? 0),
    referredRewardDescription:
      params.rewardConfig?.referredRewardDescription ||
      refNode?.config?.referredRewardDescription ||
      'Benefício de Boas-vindas por Indicação',
    validityDays: Number(params.rewardConfig?.validityDays ?? refNode?.config?.validityDays ?? 30),
  };

  // Issue referrer reward coupon
  const referrerCoupon = await generateBenefitCoupon({
    tenantId: params.tenantId,
    contactId: pending.referrerContactId,
    campaignId: pending.campaignId,
    type: cfg.referrerRewardType,
    value: cfg.referrerRewardValue,
    description: cfg.referrerRewardDescription,
    validityDays: cfg.validityDays,
    maxUses: 1,
  });

  let referredCouponId: string | null = null;
  if (cfg.referredRewardType && cfg.referredRewardValue > 0) {
    const referredCoupon = await generateBenefitCoupon({
      tenantId: params.tenantId,
      contactId: params.referredContactId,
      campaignId: pending.campaignId,
      type: cfg.referredRewardType,
      value: cfg.referredRewardValue,
      description: cfg.referredRewardDescription,
      validityDays: cfg.validityDays,
      maxUses: 1,
    });
    referredCouponId = referredCoupon.id;
  }

  const now = new Date();
  const rewarded = await prisma.referralProgramEvent.update({
    where: { id: pending.id },
    data: {
      status: 'REWARDED',
      attributedRevenue: params.revenueAmount,
      referrerCouponId: referrerCoupon.id,
      referredCouponId,
      qualifiedAt: now,
      rewardedAt: now,
    },
  });

  await prisma.campaign.update({
    where: { id: pending.campaignId },
    data: {
      attributedRevenue: { increment: params.revenueAmount },
    },
  });

  // Notify referrer on WhatsApp if LGPD consented
  if (
    pending.referrerContact.lgpdConsent &&
    pending.referrerContact.lgpdStatus === 'ativo' &&
    pending.referrerContact.phone
  ) {
    const validStr = referrerCoupon.expiresAt
      ? referrerCoupon.expiresAt.toLocaleDateString('pt-BR')
      : '30 dias';
    const msg = `Parabéns ${pending.referrerContact.name}! 🎉\n\nSua indicação (${pending.referredContact?.name || 'seu amigo'}) concluiu a compra na campanha *${pending.campaign.name}*!\n\n🎁 *Seu benefício foi liberado:* ${referrerCoupon.description}\n🔑 *Código:* ${referrerCoupon.code}\n📅 *Validade:* até ${validStr}\n\nApresente este código na próxima visita ou responda por aqui!`;
    await whatsAppManager
      .sendText(params.tenantId, pending.referrerContact.phone, msg)
      .catch(() => {});
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    action: 'REFERRAL_REWARDED',
    entity: 'ReferralProgramEvent',
    entityId: rewarded.id,
    metadata: {
      campaignId: pending.campaignId,
      referrerCouponCode: referrerCoupon.code,
      attributedRevenue: params.revenueAmount,
    },
  });

  emitToTenant(params.tenantId, 'campaign:updated', { campaignId: pending.campaignId });
  return { event: rewarded, referrerCoupon };
}
