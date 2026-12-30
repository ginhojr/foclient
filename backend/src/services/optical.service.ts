import { Prisma } from '@prisma/client';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { whatsAppManager } from '../providers/whatsapp/WhatsAppManager';

export const OPTICAL_STAGES_META: Array<{
  stage: string;
  label: string;
  order: number;
}> = [
  { stage: 'VENDA_REALIZADA', label: 'Venda Realizada', order: 1 },
  { stage: 'AGUARDANDO_RECEITA', label: 'Aguardando Receita / Medidas', order: 2 },
  { stage: 'AGUARDANDO_APROVACAO_FORNECEDOR', label: 'Aguardando Aprovação Fornecedor', order: 3 },
  { stage: 'PEDIDO_ENVIADO_FORNECEDOR', label: 'Pedido Enviado ao Fornecedor', order: 4 },
  { stage: 'EM_FABRICACAO_SURFACAGEM', label: 'Em Fabricação / Surfaçagem', order: 5 },
  { stage: 'TRATAMENTO_LENTES', label: 'Tratamento (AR / Fotossensível)', order: 6 },
  { stage: 'EM_TRANSITO_LABORATORIO', label: 'Em Trânsito do Laboratório', order: 7 },
  { stage: 'EM_MONTAGEM', label: 'Em Montagem na Ótica', order: 8 },
  { stage: 'CONTROLE_QUALIDADE', label: 'Controle de Qualidade', order: 9 },
  { stage: 'PRONTO_RETIRADA', label: 'Pronto para Retirada', order: 10 },
  { stage: 'SAIU_ENTREGA', label: 'Saiu para Entrega', order: 11 },
  { stage: 'ENTREGUE', label: 'Entregue ao Cliente', order: 12 },
  { stage: 'AJUSTE_GARANTIA', label: 'Ajuste / Garantia', order: 13 },
];

// ============================================================================
// SUPPLIERS CRUD
// ============================================================================

export async function listSuppliers(tenantId: string) {
  return prisma.supplier.findMany({
    where: { tenantId },
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });
}

export async function createSupplier(params: {
  tenantId: string;
  name: string;
  legalName?: string;
  cpf?: string;
  cnpj?: string;
  contactName?: string;
  phone?: string;
  whatsapp: string;
  category?: string;
  address?: string;
  products?: string;
  terms?: string;
  notes?: string;
}) {
  const supplier = await prisma.supplier.create({
    data: {
      tenantId: params.tenantId,
      name: params.name.trim(),
      legalName: params.legalName?.trim() || null,
      cpf: params.cpf?.trim() || null,
      cnpj: params.cnpj?.trim() || null,
      contactName: params.contactName?.trim() || '',
      phone: params.phone?.trim() || params.whatsapp.trim(),
      whatsapp: params.whatsapp.trim(),
      category: params.category?.trim() || 'LABORATORIO',
      address: params.address?.trim() || '',
      products: params.products?.trim() || '',
      terms: params.terms?.trim() || '',
      notes: params.notes?.trim() || '',
      isActive: true,
    },
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    action: 'SUPPLIER_CREATED',
    entity: 'suppliers',
    entityId: supplier.id,
    metadata: { name: supplier.name, category: supplier.category },
  });

  return supplier;
}

export async function updateSupplier(
  tenantId: string,
  supplierId: string,
  data: Partial<{
    name: string;
    legalName: string | null;
    cpf: string | null;
    cnpj: string | null;
    contactName: string;
    phone: string;
    whatsapp: string;
    category: string;
    address: string;
    products: string;
    terms: string;
    notes: string;
    isActive: boolean;
  }>
) {
  const existing = await prisma.supplier.findFirst({ where: { id: supplierId, tenantId } });
  if (!existing) return null;

  return prisma.supplier.update({
    where: { id: existing.id },
    data,
  });
}

export async function deleteSupplier(tenantId: string, supplierId: string) {
  await prisma.supplier.deleteMany({ where: { id: supplierId, tenantId } });
  return { ok: true };
}

// ============================================================================
// OPTICAL ORDERS PIPELINE (13 STAGES)
// ============================================================================

export async function listOpticalOrders(tenantId: string, stage?: string) {
  return prisma.opticalOrder.findMany({
    where: {
      tenantId,
      ...(stage ? { stage } : {}),
    },
    include: {
      supplier: true,
      approvals: {
        orderBy: { createdAt: 'desc' },
        take: 3,
      },
    },
    orderBy: { createdAt: 'desc' },
  });
}

export async function createOpticalOrder(params: {
  tenantId: string;
  contactId?: string | null;
  conversationId?: string | null;
  supplierId?: string | null;
  clientName: string;
  clientPhone?: string;
  assignedStaff?: string;
  prescription?: string;
  frameDetails?: string;
  lensDetails?: string;
  estimatedDelivery?: string;
  totalAmount?: number;
  stage?: string;
  notes?: string;
  actorName?: string;
  createSupplierApproval?: boolean;
}) {
  const initialStage = params.stage || 'VENDA_REALIZADA';
  const initialHistory = [
    {
      stage: initialStage,
      at: new Date().toISOString(),
      actor: params.actorName || 'Painel Administrativo',
      note: 'Ordem de serviço criada.',
    },
  ];

  const order = await prisma.opticalOrder.create({
    data: {
      tenantId: params.tenantId,
      contactId: params.contactId ?? null,
      clientName: params.clientName.trim(),
      clientPhone: params.clientPhone?.trim() || '',
      supplierId: params.supplierId ?? null,
      assignedStaff: params.assignedStaff?.trim() || params.actorName || '',
      stage: initialStage,
      prescription: params.prescription?.trim() || '',
      frameDetails: params.frameDetails?.trim() || '',
      lensDetails: params.lensDetails?.trim() || '',
      estimatedDelivery: params.estimatedDelivery?.trim() || '',
      totalAmount: params.totalAmount ?? 0,
      stageHistory: initialHistory as unknown as Prisma.InputJsonValue,
      notes: params.notes?.trim() || '',
    },
    include: { supplier: true },
  });

  if (params.createSupplierApproval && params.supplierId) {
    await createPendingSupplierApproval({
      tenantId: params.tenantId,
      supplierId: params.supplierId,
      opticalOrderId: order.id,
      conversationId: params.conversationId ?? null,
      clientName: order.clientName,
      productSummary: order.lensDetails || order.frameDetails || 'Pedido Óptico',
      specifications: {
        prescription: order.prescription,
        frameDetails: order.frameDetails,
        lensDetails: order.lensDetails,
      },
    });
  }

  emitToTenant(params.tenantId, 'optics:updated', {
    tenantId: params.tenantId,
    action: 'ORDER_CREATED',
    orderId: order.id,
  });

  return order;
}

export async function updateOpticalOrderStage(params: {
  tenantId: string;
  orderId: string;
  stage: string;
  note?: string;
  actorUserId?: string | null;
  actorName: string;
  notifyClient?: boolean;
}) {
  const existing = await prisma.opticalOrder.findFirst({
    where: { id: params.orderId, tenantId: params.tenantId },
  });
  if (!existing) return null;

  const history = Array.isArray(existing.stageHistory)
    ? (existing.stageHistory as Array<Record<string, unknown>>)
    : [];

  history.push({
    previousStage: existing.stage,
    stage: params.stage,
    at: new Date().toISOString(),
    actor: params.actorName,
    note: params.note || `Etapa alterada para ${params.stage}`,
  });

  const updated = await prisma.opticalOrder.update({
    where: { id: existing.id },
    data: {
      stage: params.stage,
      stageHistory: history as unknown as Prisma.InputJsonValue,
    },
    include: { supplier: true, approvals: true },
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actorUserId ?? null,
    action: 'OPTICAL_ORDER_STAGE_UPDATED',
    entity: 'optical_orders',
    entityId: updated.id,
    metadata: {
      previousStage: existing.stage,
      nextStage: params.stage,
    },
  });

  if (params.notifyClient && params.stage === 'PRONTO_RETIRADA' && updated.clientPhone) {
    try {
      const tenant = await prisma.tenant.findUnique({ where: { id: params.tenantId } });
      const provider = await whatsAppManager.getProviderForTenant(params.tenantId);
      await provider.sendText(
        params.tenantId,
        updated.clientPhone,
        `👓 *Seu pedido está pronto! — ${tenant?.name ?? 'FOCLIENT'}*\n` +
          `Olá, ${updated.clientName}! Seus óculos (${updated.lensDetails || updated.frameDetails || 'pedido óptico'}) passaram pelo controle de qualidade e já estão prontos para retirada!`
      );
    } catch {
      // Non-blocking
    }
  }

  emitToTenant(params.tenantId, 'optics:updated', {
    tenantId: params.tenantId,
    action: 'STAGE_UPDATED',
    orderId: updated.id,
    stage: params.stage,
  });

  return updated;
}

// ============================================================================
// HUMAN APPROVAL CENTER (MANDATORY GATE BEFORE SUPPLIER WHATSAPP DISPATCH)
// ============================================================================

export async function createPendingSupplierApproval(params: {
  tenantId: string;
  supplierId: string;
  opticalOrderId?: string | null;
  conversationId?: string | null;
  clientName: string;
  category?: string;
  productSummary: string;
  specifications?: Record<string, unknown>;
  customDraftMessage?: string | null;
}) {
  const [tenant, supplier] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: params.tenantId } }),
    prisma.supplier.findFirst({ where: { id: params.supplierId, tenantId: params.tenantId } }),
  ]);

  if (!supplier) {
    throw new Error('Fornecedor não encontrado nesta empresa.');
  }

  const specs = params.specifications ?? {};
  const preparedMessage =
    params.customDraftMessage?.trim() ||
    [
      `📦 *Solicitação de Pedido — ${tenant?.name ?? 'FOCLIENT'}*`,
      `Olá, ${supplier.contactName || supplier.name}! Gostaria de confirmar o seguinte pedido de produção:`,
      `• *Produto:* ${params.productSummary}`,
      `• *Cliente:* ${params.clientName}`,
      specs.lensDetails ? `• *Lente:* ${String(specs.lensDetails)}` : '',
      specs.frameDetails ? `• *Armação:* ${String(specs.frameDetails)}` : '',
      specs.prescription ? `• *Receita/Grau:* ${String(specs.prescription)}` : '',
      `Por favor, confirme o recebimento e a previsão de entrega. Obrigado!`,
    ]
      .filter(Boolean)
      .join('\n');

  const approval = await prisma.supplierOrderApproval.create({
    data: {
      tenantId: params.tenantId,
      supplierId: supplier.id,
      supplierName: supplier.name,
      supplierWhatsapp: supplier.whatsapp || supplier.phone,
      opticalOrderId: params.opticalOrderId ?? null,
      conversationId: params.conversationId ?? null,
      clientName: params.clientName,
      category: params.category || supplier.category || 'LENTES',
      productSummary: params.productSummary,
      specifications: specs as Prisma.InputJsonValue,
      preparedMessage,
      status: 'PENDING',
    },
    include: {
      supplier: true,
      opticalOrder: true,
    },
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    action: 'SUPPLIER_APPROVAL_CREATED',
    entity: 'supplier_order_approvals',
    entityId: approval.id,
    metadata: {
      supplierId: supplier.id,
      supplierName: supplier.name,
      productSummary: approval.productSummary,
    },
  });

  emitToTenant(params.tenantId, 'optics:approval_pending', {
    tenantId: params.tenantId,
    approvalId: approval.id,
    supplierName: supplier.name,
    clientName: approval.clientName,
  });

  return approval;
}

export async function listSupplierApprovals(tenantId: string, status?: string) {
  return prisma.supplierOrderApproval.findMany({
    where: {
      tenantId,
      ...(status ? { status } : {}),
    },
    include: {
      supplier: true,
      opticalOrder: true,
    },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
  });
}

/**
 * Approves a pending supplier order and dispatches the WhatsApp message to the supplier.
 * Enforces strict idempotency (deduplication): already-processed approvals cannot be resent.
 */
export async function approveAndSendSupplierOrder(params: {
  tenantId: string;
  approvalId: string;
  actorUserId?: string | null;
  actorName: string;
  editedMessage?: string | null;
}) {
  const existing = await prisma.supplierOrderApproval.findFirst({
    where: { id: params.approvalId, tenantId: params.tenantId },
    include: { supplier: true, opticalOrder: true },
  });

  if (!existing) {
    throw new Error('Aprovação de pedido não encontrada.');
  }

  if (existing.status !== 'PENDING') {
    throw new Error(
      `Este pedido já foi processado com status "${existing.status}" (proteção contra envio duplicado).`
    );
  }

  const approvedMessage = params.editedMessage?.trim() || existing.preparedMessage;
  const targetWhatsapp = existing.supplierWhatsapp || existing.supplier?.whatsapp || '';
  let deliveredVia = 'offline-audit';
  let isActuallySent = false;
  let errorMessage: string | null = null;

  try {
    const provider = await whatsAppManager.getProviderForTenant(params.tenantId);
    const sendRes = await provider.sendText(params.tenantId, targetWhatsapp, approvedMessage);
    deliveredVia = sendRes.deliveredVia;
    isActuallySent = !sendRes.deliveredVia.includes('desconectado');
  } catch (err: any) {
    errorMessage = err?.message || 'falha no envio';
    deliveredVia = `erro: ${errorMessage}`;
  }

  const updated = await prisma.supplierOrderApproval.update({
    where: { id: existing.id },
    data: {
      status: errorMessage ? 'FAILED_SEND' : 'APPROVED_SENT',
      approvedMessage,
      approvedByUserId: params.actorUserId ?? null,
      approvedByName: params.actorName,
      approvedAt: new Date(),
      sentExternalId: isActuallySent ? `wa-${Date.now()}` : null,
      errorMessage:
        errorMessage ??
        (isActuallySent
          ? null
          : 'Aprovado e auditado; WhatsApp desconectado no momento do disparo.'),
    },
    include: { supplier: true, opticalOrder: true },
  });

  if (existing.opticalOrderId) {
    await updateOpticalOrderStage({
      tenantId: params.tenantId,
      orderId: existing.opticalOrderId,
      stage: 'PEDIDO_ENVIADO_FORNECEDOR',
      note: `Pedido aprovado por ${params.actorName} e encaminhado ao fornecedor ${existing.supplierName} (${deliveredVia}).`,
      actorUserId: params.actorUserId,
      actorName: params.actorName,
    });
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actorUserId ?? null,
    action: 'SUPPLIER_ORDER_APPROVED_AND_SENT',
    entity: 'supplier_order_approvals',
    entityId: updated.id,
    metadata: {
      supplierId: existing.supplierId,
      supplierName: existing.supplierName,
      supplierWhatsapp: targetWhatsapp,
      approvedBy: params.actorName,
      deliveredVia,
      isActuallySent,
    },
  });

  emitToTenant(params.tenantId, 'optics:updated', {
    tenantId: params.tenantId,
    action: 'APPROVAL_SENT',
    approvalId: updated.id,
  });

  return {
    approval: updated,
    deliveredVia,
    isActuallySent,
  };
}

export async function rejectSupplierOrder(params: {
  tenantId: string;
  approvalId: string;
  actorUserId?: string | null;
  actorName: string;
  reason?: string;
}) {
  const existing = await prisma.supplierOrderApproval.findFirst({
    where: { id: params.approvalId, tenantId: params.tenantId },
  });

  if (!existing) {
    throw new Error('Aprovação de pedido não encontrada.');
  }
  if (existing.status !== 'PENDING') {
    throw new Error(`Este pedido já foi processado com status "${existing.status}".`);
  }

  const updated = await prisma.supplierOrderApproval.update({
    where: { id: existing.id },
    data: {
      status: 'REJECTED',
      approvedByUserId: params.actorUserId ?? null,
      approvedByName: params.actorName,
      approvedAt: new Date(),
      errorMessage: params.reason?.trim() || 'Rejeitado na Central de Aprovação Humana.',
    },
    include: { supplier: true, opticalOrder: true },
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actorUserId ?? null,
    action: 'SUPPLIER_ORDER_REJECTED',
    entity: 'supplier_order_approvals',
    entityId: updated.id,
    metadata: {
      approvedBy: params.actorName,
      reason: updated.errorMessage,
    },
  });

  emitToTenant(params.tenantId, 'optics:updated', {
    tenantId: params.tenantId,
    action: 'APPROVAL_REJECTED',
    approvalId: updated.id,
  });

  return updated;
}

/**
 * Automatic confirmed-order detector for Optics / Supplier-enabled tenants.
 * STRICT RULE: Only triggers on explicit purchase confirmation, NEVER on questions or quotes.
 * Always creates a PENDING human approval — NEVER sends directly to supplier!
 */
export async function detectConfirmedOrderAndPrepareApproval(params: {
  tenantId: string;
  contactId?: string | null;
  conversationId?: string | null;
  clientName: string;
  clientPhone: string;
  userMessage: string;
}): Promise<{ detected: boolean; orderId?: string; approvalId?: string; replyText?: string }> {
  const norm = params.userMessage
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  // Reject questions / quotes immediately
  if (
    norm.includes('?') ||
    /\b(quanto custa|qual valor|preco|orcamento|tem lente|voces fazem|gostaria de saber)\b/.test(
      norm
    )
  ) {
    return { detected: false };
  }

  const hasConfirmation =
    /\b(fechado|confirmo a compra|pode encomendar|pode pedir|aprovado o orcamento|vou fechar o pedido|confirmo o pedido)\b/.test(
      norm
    );
  const hasOpticalItem =
    /\b(lente|oculos|armacao|multifocal|antireflexo|antirreflexo|grau|transitions|fotossensivel|solar)\b/.test(
      norm
    );

  if (!hasConfirmation || !hasOpticalItem) {
    return { detected: false };
  }

  const supplier = await prisma.supplier.findFirst({
    where: { tenantId: params.tenantId, isActive: true },
    orderBy: { createdAt: 'asc' },
  });

  if (!supplier) {
    return { detected: false };
  }

  const order = await createOpticalOrder({
    tenantId: params.tenantId,
    contactId: params.contactId,
    conversationId: params.conversationId,
    supplierId: supplier.id,
    clientName: params.clientName || 'Cliente WhatsApp',
    clientPhone: params.clientPhone || '',
    lensDetails: params.userMessage.slice(0, 180),
    stage: 'AGUARDANDO_APROVACAO_FORNECEDOR',
    actorName: 'Detecção Automática IA',
    createSupplierApproval: true,
  });

  const latestApproval = await prisma.supplierOrderApproval.findFirst({
    where: { tenantId: params.tenantId, opticalOrderId: order.id },
    orderBy: { createdAt: 'desc' },
  });

  return {
    detected: true,
    orderId: order.id,
    approvalId: latestApproval?.id,
    replyText:
      `Excelente! Registrei seu pedido na nossa esteira de produção.\n` +
      `Nossa equipe técnica já recebeu o rascunho na Central de Aprovação Humana para conferência final antes de enviar ao laboratório (${supplier.name}). Assim que avançar de etapa, eu te mantenho informado por aqui!`,
  };
}
