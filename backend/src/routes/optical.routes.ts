import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { validateCNPJ, validateCPF } from '../lib/document-validators';
import { authenticate, requireRoles } from '../middlewares/auth';
import {
  approveAndSendSupplierOrder,
  createOpticalOrder,
  createPendingSupplierApproval,
  createSupplier,
  deleteSupplier,
  listOpticalOrders,
  listSupplierApprovals,
  listSuppliers,
  OPTICAL_STAGES_META,
  rejectSupplierOrder,
  updateOpticalOrderStage,
  updateSupplier,
} from '../services/optical.service';

const supplierCpfField = z
  .string()
  .optional()
  .transform((v) => (v ?? '').trim())
  .superRefine((val, ctx) => {
    if (!val) return;
    const res = validateCPF(val);
    if (!res.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error || 'CPF inválido.' });
    }
  })
  .transform((val) => (val ? validateCPF(val).formatted || val : ''));

const supplierCnpjField = z
  .string()
  .optional()
  .transform((v) => (v ?? '').trim())
  .superRefine((val, ctx) => {
    if (!val) return;
    const res = validateCNPJ(val);
    if (!res.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error || 'CNPJ inválido.' });
    }
  })
  .transform((val) => (val ? validateCNPJ(val).formatted || val : ''));

const supplierSchema = z.object({
  name: z.string().min(2),
  legalName: z.string().optional(),
  cpf: supplierCpfField,
  cnpj: supplierCnpjField,
  contactName: z.string().optional(),
  phone: z.string().optional(),
  whatsapp: z.string().min(8),
  category: z.string().optional(),
  address: z.string().optional(),
  products: z.string().optional(),
  terms: z.string().optional(),
  notes: z.string().optional(),
  isActive: z.boolean().optional(),
});

const orderSchema = z.object({
  contactId: z.string().uuid().nullable().optional(),
  conversationId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  clientName: z.string().min(2),
  clientPhone: z.string().optional(),
  assignedStaff: z.string().optional(),
  prescription: z.string().optional(),
  frameDetails: z.string().optional(),
  lensDetails: z.string().optional(),
  estimatedDelivery: z.string().optional(),
  totalAmount: z.number().min(0).optional(),
  stage: z.string().optional(),
  notes: z.string().optional(),
  createSupplierApproval: z.boolean().optional(),
});

export async function opticalRoutes(app: FastifyInstance) {
  app.get(
    '/api/optics/overview',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Ótica & Fornecedores'],
        summary: 'Retorna fornecedores, esteira de 13 etapas e central de aprovações pendentes',
      },
    },
    async (request, reply) => {
      const [suppliers, orders, approvals] = await Promise.all([
        listSuppliers(request.tenantId),
        listOpticalOrders(request.tenantId),
        listSupplierApprovals(request.tenantId),
      ]);
      return reply.send({
        stages: OPTICAL_STAGES_META,
        suppliers,
        orders,
        approvals,
      });
    }
  );

  app.get(
    '/api/optics/suppliers',
    {
      preHandler: [authenticate],
      schema: { tags: ['Ótica & Fornecedores'], summary: 'Lista fornecedores da empresa' },
    },
    async (request, reply) => {
      const suppliers = await listSuppliers(request.tenantId);
      return reply.send({ suppliers });
    }
  );

  app.post(
    '/api/optics/suppliers',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Ótica & Fornecedores'], summary: 'Cadastra fornecedor/laboratório' },
    },
    async (request, reply) => {
      const parsed = supplierSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message || 'Dados do fornecedor inválidos.',
        });
      }
      const supplier = await createSupplier({
        tenantId: request.tenantId,
        ...parsed.data,
      });
      return reply.status(201).send({ supplier });
    }
  );

  app.put(
    '/api/optics/suppliers/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Ótica & Fornecedores'], summary: 'Atualiza fornecedor' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = supplierSchema.partial().safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message || 'Dados inválidos.',
        });
      }
      const supplier = await updateSupplier(request.tenantId, id, parsed.data);
      if (!supplier) return reply.status(404).send({ error: 'Fornecedor não encontrado.' });
      return reply.send({ supplier });
    }
  );

  app.delete(
    '/api/optics/suppliers/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Ótica & Fornecedores'], summary: 'Remove fornecedor' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      await deleteSupplier(request.tenantId, id);
      return reply.send({ ok: true });
    }
  );

  app.get(
    '/api/optics/orders',
    {
      preHandler: [authenticate],
      schema: { tags: ['Ótica & Fornecedores'], summary: 'Lista ordens de serviço ópticas' },
    },
    async (request, reply) => {
      const { stage } = request.query as { stage?: string };
      const orders = await listOpticalOrders(request.tenantId, stage);
      return reply.send({ orders, stages: OPTICAL_STAGES_META });
    }
  );

  app.post(
    '/api/optics/orders',
    {
      preHandler: [authenticate],
      schema: { tags: ['Ótica & Fornecedores'], summary: 'Cria ordem de serviço óptica' },
    },
    async (request, reply) => {
      const parsed = orderSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados da ordem de serviço inválidos.' });
      }
      const order = await createOpticalOrder({
        tenantId: request.tenantId,
        ...parsed.data,
        actorName: request.user?.name || 'Operador',
      });
      return reply.status(201).send({ order });
    }
  );

  app.patch(
    '/api/optics/orders/:id/stage',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Ótica & Fornecedores'],
        summary: 'Avança etapa da ordem de serviço óptica (13 etapas)',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const schema = z.object({
        stage: z.string().min(2),
        note: z.string().optional(),
        notifyClient: z.boolean().optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Etapa inválida.' });
      }
      const order = await updateOpticalOrderStage({
        tenantId: request.tenantId,
        orderId: id,
        stage: parsed.data.stage,
        note: parsed.data.note,
        notifyClient: parsed.data.notifyClient,
        actorUserId: request.user?.sub,
        actorName: request.user?.name || 'Operador',
      });
      if (!order) return reply.status(404).send({ error: 'Ordem de serviço não encontrada.' });
      return reply.send({ order });
    }
  );

  app.get(
    '/api/optics/approvals',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Ótica & Fornecedores'],
        summary: 'Lista pedidos ao fornecedor na Central de Aprovação Humana',
      },
    },
    async (request, reply) => {
      const { status } = request.query as { status?: string };
      const approvals = await listSupplierApprovals(request.tenantId, status);
      return reply.send({ approvals });
    }
  );

  app.post(
    '/api/optics/approvals',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Ótica & Fornecedores'],
        summary: 'Cria rascunho de pedido ao fornecedor para aprovação humana',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        supplierId: z.string().uuid(),
        opticalOrderId: z.string().uuid().nullable().optional(),
        clientName: z.string().min(2),
        category: z.string().optional(),
        productSummary: z.string().min(2),
        customDraftMessage: z.string().nullable().optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados inválidos para aprovação.' });
      }
      try {
        const approval = await createPendingSupplierApproval({
          tenantId: request.tenantId,
          ...parsed.data,
        });
        return reply.status(201).send({ approval });
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Erro ao criar rascunho.' });
      }
    }
  );

  app.post(
    '/api/optics/approvals/:id/approve',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Ótica & Fornecedores'],
        summary: 'Aprova e dispara pedido ao fornecedor via WhatsApp (com dedupe e auditoria)',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const schema = z.object({
        editedMessage: z.string().nullable().optional(),
      });
      const parsed = schema.safeParse(request.body ?? {});
      try {
        const result = await approveAndSendSupplierOrder({
          tenantId: request.tenantId,
          approvalId: id,
          actorUserId: request.user?.sub,
          actorName: request.user?.name || 'Gestor',
          editedMessage: parsed.success ? parsed.data.editedMessage : undefined,
        });
        return reply.send(result);
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Não foi possível aprovar.' });
      }
    }
  );

  app.post(
    '/api/optics/approvals/:id/reject',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Ótica & Fornecedores'],
        summary: 'Rejeita envio de pedido ao fornecedor na Central de Aprovação Humana',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const schema = z.object({
        reason: z.string().optional(),
      });
      const parsed = schema.safeParse(request.body ?? {});
      try {
        const approval = await rejectSupplierOrder({
          tenantId: request.tenantId,
          approvalId: id,
          actorUserId: request.user?.sub,
          actorName: request.user?.name || 'Gestor',
          reason: parsed.success ? parsed.data.reason : undefined,
        });
        return reply.send({ approval });
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Não foi possível rejeitar.' });
      }
    }
  );
}
