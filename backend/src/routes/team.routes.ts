import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { env } from '../config/env';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { authenticate, requireRoles } from '../middlewares/auth';
import {
  generateInviteToken,
  hashSecretToken,
  sendTeamInviteEmail,
} from '../services/email.service';
import { reassignConversations } from '../services/queue-routing.service';

const ROLE_LABELS: Record<string, string> = {
  TENANT_ADMIN: 'Administrador',
  MANAGER: 'Gestor',
  AGENT: 'Atendente',
};

const cleanEmailSchema = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .refine((v) => !/\s/.test(v), 'O e-mail não pode conter espaços.')
  .refine((v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Informe um e-mail válido.');

const createMemberSchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome do colaborador.'),
  email: cleanEmailSchema,
  role: z.enum(['TENANT_ADMIN', 'MANAGER', 'AGENT']).default('AGENT'),
  professionalId: z.string().uuid().nullable().optional(),
  isAvailableForQueue: z.boolean().optional().default(true),
  permissions: z.record(z.string(), z.boolean()).optional().default({}),
  sendInvite: z.boolean().optional().default(true),
  initialPassword: z
    .string()
    .min(8, 'A senha inicial deve ter pelo menos 8 caracteres.')
    .optional(),
});

const updateMemberSchema = z.object({
  name: z.string().trim().min(2).optional(),
  role: z.enum(['TENANT_ADMIN', 'MANAGER', 'AGENT']).optional(),
  isActive: z.boolean().optional(),
  isAvailableForQueue: z.boolean().optional(),
  isOnVacation: z.boolean().optional(),
  vacationNote: z.string().max(240).optional(),
  permissions: z.record(z.string(), z.boolean()).optional(),
  professionalId: z.string().uuid().nullable().optional(),
});

const reassignSchema = z.object({
  targetUserId: z.string().uuid().nullable().optional(), // null => Round Robin automático
  conversationIds: z.array(z.string().uuid()).optional(),
  reason: z.string().max(240).optional(),
});

export async function teamRoutes(app: FastifyInstance): Promise<void> {
  // List all team members of the active tenant with live queue & appointment counts
  app.get(
    '/api/team/members',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Equipe & Permissões'],
        summary: 'Lista contas individuais de profissionais/atendentes da empresa com carga da fila',
      },
    },
    async (request, reply) => {
      const [users, professionals, convCounts, unassignedQueueCount] = await Promise.all([
        prisma.user.findMany({
          where: { tenantId: request.tenantId },
          orderBy: [{ createdAt: 'asc' }],
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            isActive: true,
            emailVerified: true,
            isAvailableForQueue: true,
            isOnVacation: true,
            vacationNote: true,
            permissions: true,
            inviteExpiresAt: true,
            createdAt: true,
          },
        }),
        prisma.professional.findMany({
          where: { tenantId: request.tenantId, isActive: true },
          select: { id: true, name: true, specialty: true, userId: true },
        }),
        prisma.conversation.groupBy({
          by: ['assignedUserId'],
          where: {
            tenantId: request.tenantId,
            status: { in: ['OPEN', 'PENDING'] },
            assignedUserId: { not: null },
          },
          _count: { _all: true },
        }),
        prisma.conversation.count({
          where: {
            tenantId: request.tenantId,
            status: 'PENDING',
            assignedUserId: null,
          },
        }),
      ]);

      const countMap = new Map<string, number>();
      for (const row of convCounts) {
        if (row.assignedUserId) countMap.set(row.assignedUserId, row._count._all);
      }

      const profByUser = new Map(
        professionals.filter((p) => p.userId).map((p) => [p.userId!, p])
      );

      return reply.send({
        members: users.map((u) => {
          const linkedProf = profByUser.get(u.id) ?? null;
          return {
            ...u,
            permissions: (u.permissions ?? {}) as Record<string, boolean>,
            invitePending: Boolean(u.inviteExpiresAt && u.inviteExpiresAt.getTime() > Date.now()),
            activeConversationsCount: countMap.get(u.id) ?? 0,
            professionalId: linkedProf?.id ?? null,
            professionalName: linkedProf?.name ?? null,
            professionalSpecialty: linkedProf?.specialty ?? null,
            createdAt: u.createdAt.toISOString(),
          };
        }),
        unassignedQueueCount,
      });
    }
  );

  // Create individual user account (linked optionally to a Professional) with secure invite link
  app.post(
    '/api/team/members',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Equipe & Permissões'],
        summary: 'Cria conta individual de acesso para profissional/atendente com convite seguro',
      },
    },
    async (request, reply) => {
      const parsed = createMemberSchema.safeParse(request.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message || 'Dados inválidos para criação de conta.';
        return reply.status(400).send({ error: firstIssue, details: parsed.error.flatten() });
      }

      const {
        name,
        email,
        role,
        professionalId,
        isAvailableForQueue,
        permissions,
        sendInvite,
        initialPassword,
      } = parsed.data;

      // Only TENANT_ADMIN or SUPER_ADMIN can create another TENANT_ADMIN
      if (role === 'TENANT_ADMIN' && request.user!.role === 'MANAGER') {
        return reply.status(403).send({
          error: 'Apenas administradores podem criar outra conta de Administrador.',
        });
      }

      const [existingEmail, tenant, activeUsersCount] = await Promise.all([
        prisma.user.findUnique({ where: { email } }),
        prisma.tenant.findUnique({ where: { id: request.tenantId } }),
        prisma.user.count({ where: { tenantId: request.tenantId, isActive: true } }),
      ]);

      if (existingEmail) {
        return reply.status(409).send({ error: 'Este e-mail já possui conta cadastrada.' });
      }
      if (!tenant) {
        return reply.status(404).send({ error: 'Empresa não encontrada.' });
      }
      if (activeUsersCount >= tenant.usersLimit) {
        return reply.status(403).send({
          error: `Limite de ${tenant.usersLimit} usuários do plano atual atingido. Faça upgrade para adicionar mais contas.`,
        });
      }

      if (professionalId) {
        const prof = await prisma.professional.findFirst({
          where: { id: professionalId, tenantId: request.tenantId },
        });
        if (!prof) {
          return reply.status(404).send({ error: 'Profissional informado não pertence a esta empresa.' });
        }
      }

      const rawInviteToken = sendInvite ? generateInviteToken() : null;
      const randomPlaceholderPass = initialPassword || crypto.randomBytes(18).toString('hex');
      const passwordHash = await bcrypt.hash(randomPlaceholderPass, 10);

      const created = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            tenantId: request.tenantId,
            name,
            email,
            passwordHash,
            role,
            isActive: true,
            emailVerified: true,
            isAvailableForQueue,
            isOnVacation: false,
            permissions,
            inviteTokenHash: rawInviteToken ? hashSecretToken(rawInviteToken) : null,
            inviteExpiresAt: rawInviteToken
              ? new Date(Date.now() + 72 * 60 * 60 * 1000)
              : null,
          },
        });

        if (professionalId) {
          await tx.professional.updateMany({
            where: { tenantId: request.tenantId, userId: user.id },
            data: { userId: null },
          });
          await tx.professional.update({
            where: { id: professionalId },
            data: { userId: user.id, email: user.email },
          });
        }

        return user;
      });

      const baseFrontend = env.FRONTEND_URL.replace(/\/+$/, '');
      const inviteUrl = rawInviteToken
        ? `${baseFrontend}/?invite=${rawInviteToken}`
        : null;

      let inviteDelivery: { sent: boolean; deliveryMode: string; message: string } | null = null;
      if (inviteUrl) {
        inviteDelivery = await sendTeamInviteEmail({
          to: created.email,
          name: created.name,
          companyName: tenant.name,
          inviteUrl,
          roleLabel: ROLE_LABELS[created.role] || created.role,
        });
      }

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user!.sub,
        action: 'TEAM_MEMBER_CREATED',
        entity: 'users',
        entityId: created.id,
        metadata: {
          memberName: created.name,
          memberEmail: created.email,
          role: created.role,
          professionalId: professionalId ?? null,
          inviteGenerated: Boolean(inviteUrl),
        },
        ipAddress: request.ip,
      });

      return reply.status(201).send({
        member: {
          id: created.id,
          name: created.name,
          email: created.email,
          role: created.role,
          isActive: created.isActive,
          isAvailableForQueue: created.isAvailableForQueue,
          isOnVacation: created.isOnVacation,
          vacationNote: created.vacationNote,
          permissions: (created.permissions ?? {}) as Record<string, boolean>,
          professionalId: professionalId ?? null,
          invitePending: Boolean(inviteUrl),
        },
        inviteUrl,
        inviteDelivery,
      });
    }
  );

  // Update team member (role, active/inactive, queue availability, vacation/absence, permissions, professional link)
  app.put(
    '/api/team/members/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Equipe & Permissões'],
        summary: 'Atualiza conta, função, disponibilidade na fila, férias/ausência ou vínculo com profissional',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = updateMemberSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados inválidos.', details: parsed.error.flatten() });
      }

      const existing = await prisma.user.findFirst({
        where: { id, tenantId: request.tenantId },
      });
      if (!existing) {
        return reply.status(404).send({ error: 'Colaborador não encontrado nesta empresa.' });
      }

      if (existing.id === request.user!.sub && parsed.data.isActive === false) {
        return reply.status(400).send({
          error: 'Você não pode desativar sua própria conta ativa.',
        });
      }

      if (
        parsed.data.role === 'TENANT_ADMIN' &&
        request.user!.role === 'MANAGER'
      ) {
        return reply.status(403).send({
          error: 'Apenas administradores podem promover para Administrador.',
        });
      }

      const { professionalId, ...userData } = parsed.data;

      // If marked on vacation, automatically pause queue participation unless explicitly overridden
      const nextAvailable =
        userData.isOnVacation === true && userData.isAvailableForQueue === undefined
          ? false
          : userData.isAvailableForQueue;

      const updated = await prisma.$transaction(async (tx) => {
        const u = await tx.user.update({
          where: { id: existing.id },
          data: {
            ...userData,
            ...(nextAvailable !== undefined ? { isAvailableForQueue: nextAvailable } : {}),
          },
        });

        if (professionalId !== undefined) {
          await tx.professional.updateMany({
            where: { tenantId: request.tenantId, userId: existing.id },
            data: { userId: null },
          });
          if (professionalId) {
            const targetProf = await tx.professional.findFirst({
              where: { id: professionalId, tenantId: request.tenantId },
            });
            if (targetProf) {
              await tx.professional.update({
                where: { id: targetProf.id },
                data: { userId: existing.id },
              });
            }
          }
        }
        return u;
      });

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user!.sub,
        action: 'TEAM_MEMBER_UPDATED',
        entity: 'users',
        entityId: updated.id,
        metadata: {
          memberName: updated.name,
          changes: parsed.data,
        },
        ipAddress: request.ip,
      });

      return reply.send({
        member: {
          id: updated.id,
          name: updated.name,
          email: updated.email,
          role: updated.role,
          isActive: updated.isActive,
          isAvailableForQueue: updated.isAvailableForQueue,
          isOnVacation: updated.isOnVacation,
          vacationNote: updated.vacationNote,
          permissions: (updated.permissions ?? {}) as Record<string, boolean>,
        },
      });
    }
  );

  // Regenerate secure invite link for a team member
  app.post(
    '/api/team/members/:id/invite',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Equipe & Permissões'],
        summary: 'Gera novo link de convite seguro (72h) para definição de senha do colaborador',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const [member, tenant] = await Promise.all([
        prisma.user.findFirst({ where: { id, tenantId: request.tenantId } }),
        prisma.tenant.findUnique({ where: { id: request.tenantId } }),
      ]);
      if (!member || !tenant) {
        return reply.status(404).send({ error: 'Colaborador não encontrado nesta empresa.' });
      }

      const rawToken = generateInviteToken();
      await prisma.user.update({
        where: { id: member.id },
        data: {
          inviteTokenHash: hashSecretToken(rawToken),
          inviteExpiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
        },
      });

      const baseFrontend = env.FRONTEND_URL.replace(/\/+$/, '');
      const inviteUrl = `${baseFrontend}/?invite=${rawToken}`;
      const inviteDelivery = await sendTeamInviteEmail({
        to: member.email,
        name: member.name,
        companyName: tenant.name,
        inviteUrl,
        roleLabel: ROLE_LABELS[member.role] || member.role,
      });

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user!.sub,
        action: 'TEAM_INVITE_SENT',
        entity: 'users',
        entityId: member.id,
        metadata: { email: member.email },
        ipAddress: request.ip,
      });

      return reply.send({ ok: true, inviteUrl, inviteDelivery });
    }
  );

  // Self-service toggle for Admin/Manager/Agent to join or leave active Round Robin queue
  app.patch(
    '/api/team/me/availability',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Equipe & Permissões'],
        summary: 'Ativa ou desativa a participação do próprio usuário (inclusive Admin) na fila de atendimento',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        isAvailableForQueue: z.boolean(),
        isOnVacation: z.boolean().optional(),
        vacationNote: z.string().max(240).optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Informe isAvailableForQueue (booleano).' });
      }

      const updated = await prisma.user.update({
        where: { id: request.user!.sub },
        data: {
          isAvailableForQueue: parsed.data.isAvailableForQueue,
          ...(parsed.data.isOnVacation !== undefined
            ? { isOnVacation: parsed.data.isOnVacation }
            : {}),
          ...(parsed.data.vacationNote !== undefined
            ? { vacationNote: parsed.data.vacationNote }
            : {}),
        },
        select: {
          id: true,
          name: true,
          isAvailableForQueue: true,
          isOnVacation: true,
          vacationNote: true,
        },
      });

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user!.sub,
        action: 'ATTENDANT_AVAILABILITY_CHANGED',
        entity: 'users',
        entityId: updated.id,
        metadata: parsed.data,
        ipAddress: request.ip,
      });

      return reply.send({ ok: true, availability: updated });
    }
  );

  // Reassign pending conversations/protocols from a member (individual or batch, e.g. vacation)
  app.post(
    '/api/team/members/:id/reassign',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Equipe & Permissões'],
        summary: 'Remaneja atendimentos pendentes de um atendente (individual ou em lote) preservando histórico e protocolos',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = reassignSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Parâmetros de remanejamento inválidos.' });
      }

      const sourceUser = await prisma.user.findFirst({
        where: { id, tenantId: request.tenantId },
        select: { id: true, name: true },
      });
      if (!sourceUser) {
        return reply.status(404).send({ error: 'Atendente de origem não encontrado nesta empresa.' });
      }

      try {
        const result = await reassignConversations({
          tenantId: request.tenantId,
          fromUserId: sourceUser.id,
          conversationIds: parsed.data.conversationIds,
          targetUserId: parsed.data.targetUserId ?? null,
          reason: parsed.data.reason || `Remanejamento de ${sourceUser.name}`,
          actorUserId: request.user!.sub,
          actorName: request.user!.name,
          ipAddress: request.ip,
        });
        return reply.send({ ok: true, ...result });
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Erro ao remanejar atendimentos.' });
      }
    }
  );
}
