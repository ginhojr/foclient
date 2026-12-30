import bcrypt from 'bcryptjs';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAuditLog } from '../lib/audit';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../lib/jwt';
import { prisma } from '../lib/prisma';
import { authenticate, requireRoles } from '../middlewares/auth';
import {
  generateVerificationCode,
  hashSecretToken,
  sendEmailVerificationCode,
} from '../services/email.service';
import { getNicheMeta, resolveBusinessNiche } from '../services/onboarding.service';
import { formatDateBR, serializeFullTenant } from '../services/serializer.service';

const PLAN_SPECS = {
  STARTER: { price: 197, usersLimit: 3, whatsappLimit: 1, aiInteractionsLimit: 1500 },
  GROWTH: { price: 397, usersLimit: 10, whatsappLimit: 2, aiInteractionsLimit: 5000 },
  SCALE: { price: 897, usersLimit: 30, whatsappLimit: 6, aiInteractionsLimit: 20000 },
} as const;

const cleanEmailSchema = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .refine((v) => !/\s/.test(v), 'O e-mail não pode conter espaços.')
  .refine(
    (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v),
    'Informe um endereço de e-mail válido (pessoal ou corporativo).'
  );

const strongPasswordSchema = z
  .string()
  .min(8, 'A senha deve ter pelo menos 8 caracteres.')
  .refine((v) => /[A-Z]/.test(v), 'A senha deve conter pelo menos uma letra maiúscula.')
  .refine((v) => /[a-z]/.test(v), 'A senha deve conter pelo menos uma letra minúscula.')
  .refine((v) => /\d/.test(v), 'A senha deve conter pelo menos um número.')
  .refine(
    (v) => /[^A-Za-z0-9\s]/.test(v),
    'A senha deve conter pelo menos um caractere especial (ex.: @, #, !, $).'
  );

const loginSchema = z.object({
  email: cleanEmailSchema,
  password: z.string().min(4, 'Informe sua senha.'),
});

const registerSchema = z.object({
  companyName: z.string().trim().min(2, 'Informe o nome da empresa.'),
  businessNiche: z
    .enum(['ODONTOLOGIA', 'ESTETICA', 'OTICA', 'MECANICA', 'IMOBILIARIA', 'OUTROS'])
    .optional(),
  segment: z.string().optional(),
  name: z.string().trim().min(2, 'Informe o nome do responsável.'),
  whatsappNumber: z.string().trim().optional().default(''),
  email: cleanEmailSchema,
  password: strongPasswordSchema,
  selectedPlan: z.enum(['STARTER', 'GROWTH', 'SCALE']).optional().default('GROWTH'),
  cardToken: z.string().trim().max(120).optional(),
  cardBrand: z.string().trim().max(40).optional(),
  cardLast4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, 'Informe apenas os 4 últimos dígitos do cartão.')
    .optional(),
  billingConsent: z.boolean().optional().default(false),
});

const verifyEmailSchema = z.object({
  email: cleanEmailSchema,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Informe o código numérico de 6 dígitos.'),
});

const resendVerificationSchema = z.object({
  email: cleanEmailSchema,
});

const acceptInviteSchema = z.object({
  token: z.string().trim().min(16, 'Token de convite inválido.'),
  password: strongPasswordSchema,
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
});

const switchTenantSchema = z.object({
  tenantId: z.string().uuid(),
});

function buildFullTenantInclude(agentFilterUserId?: string) {
  return {
    contacts: { orderBy: { createdAt: 'desc' as const } },
    conversations: {
      where: agentFilterUserId ? { assignedUserId: agentFilterUserId } : undefined,
      orderBy: { lastMessageAt: 'desc' as const },
      include: {
        assignedUser: { select: { id: true, name: true, role: true } },
        messages: {
          include: { pixCharge: true },
          orderBy: { createdAt: 'asc' as const },
        },
      },
    },
    deals: {
      include: { contact: true },
      orderBy: { updatedAt: 'desc' as const },
    },
    aiAgent: true,
    billingInvoices: { orderBy: { issuedAt: 'desc' as const } },
    users: { select: { id: true } },
    whatsappInstances: true,
  };
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/auth/login',
    {
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Autenticação multi-tenant (JWT + Refresh Token)',
      },
    },
    async (request, reply) => {
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message || 'Credenciais inválidas.';
        return reply.status(400).send({ error: firstIssue, details: parsed.error.flatten() });
      }

      const { email, password } = parsed.data;
      const user = await prisma.user.findUnique({
        where: { email },
        include: { tenant: true },
      });

      if (!user || !user.isActive) {
        return reply.status(401).send({ error: 'E-mail ou senha incorretos.' });
      }

      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) {
        return reply.status(401).send({ error: 'E-mail ou senha incorretos.' });
      }

      if (!user.emailVerified) {
        return reply.status(403).send({
          error: 'Confirme a propriedade do seu e-mail antes de acessar a plataforma.',
          code: 'EMAIL_NOT_VERIFIED',
          email: user.email,
        });
      }

      const accessToken = signAccessToken({
        sub: user.id,
        tenantId: user.tenantId,
        role: user.role,
        email: user.email,
        name: user.name,
      });

      const refreshToken = signRefreshToken({
        sub: user.id,
        tenantId: user.tenantId,
        role: user.role,
      });

      const refreshTokenHash = await bcrypt.hash(refreshToken, 8);
      await prisma.user.update({
        where: { id: user.id },
        data: { refreshTokenHash },
      });

      await recordAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        action: 'AUTH_LOGIN',
        entity: 'users',
        entityId: user.id,
        metadata: { email: user.email, role: user.role },
        ipAddress: request.ip,
      });

      return reply.send({
        accessToken,
        refreshToken,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          tenantId: user.tenantId,
          tenantName: user.tenant.name,
          isAvailableForQueue: user.isAvailableForQueue,
          isOnVacation: user.isOnVacation,
          permissions: (user.permissions ?? {}) as Record<string, boolean>,
        },
      });
    }
  );

  app.post(
    '/api/auth/register',
    {
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Cadastro de nova empresa (Tenant) + Administrador + Confirmação de E-mail + Teste Grátis 30 dias',
      },
    },
    async (request, reply) => {
      const parsed = registerSchema.safeParse(request.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message || 'Dados inválidos no cadastro.';
        return reply.status(400).send({ error: firstIssue, details: parsed.error.flatten() });
      }

      const {
        companyName,
        businessNiche,
        segment,
        name,
        whatsappNumber,
        email,
        password,
        selectedPlan,
        cardToken,
        cardBrand,
        cardLast4,
        billingConsent,
      } = parsed.data;

      const resolvedNiche = businessNiche ?? resolveBusinessNiche(segment) ?? null;
      if (!resolvedNiche) {
        return reply.status(400).send({
          error:
            'Selecione um segmento válido: Clínica Odontológica, Clínica de Estética, Ótica ou Oficina Mecânica.',
        });
      }

      const nicheMeta = getNicheMeta(resolvedNiche);
      const finalSegment = nicheMeta.label;
      const planSpec = PLAN_SPECS[selectedPlan];

      const existingUser = await prisma.user.findUnique({ where: { email } });
      if (existingUser) {
        return reply.status(409).send({ error: 'Este e-mail já está cadastrado na plataforma.' });
      }

      const baseSlug = companyName
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');
      const slug = `${baseSlug || 'empresa'}-${Date.now().toString().slice(-4)}`;
      const passwordHash = await bcrypt.hash(password, 10);

      const trialEndsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      const verificationCode = generateVerificationCode();
      const verificationHash = hashSecretToken(verificationCode);
      const verificationExpiresAt = new Date(Date.now() + 15 * 60 * 1000);

      const tenant = await prisma.tenant.create({
        data: {
          slug,
          name: companyName.trim(),
          segment: finalSegment,
          businessNiche: resolvedNiche,
          whatsappNumber: whatsappNumber || '+55 (11) 99999-0000',
          onboardingCompleted: false,
          onboardingStep: 1,
          onboardingDraft: {
            businessNiche: resolvedNiche,
            companyName: companyName.trim(),
            whatsappNumber,
          },
          plan: selectedPlan,
          status: 'TRIAL',
          subscriptionStatus: 'TRIALING',
          trialEndsAt,
          renewalDate: formatDateBR(trialEndsAt),
          cardToken: cardToken || null,
          cardBrand: cardBrand || null,
          cardLast4: cardLast4 || null,
          billingConsentAt: billingConsent ? new Date() : null,
          mrr: planSpec.price,
          usersLimit: planSpec.usersLimit,
          whatsappLimit: planSpec.whatsappLimit,
          aiInteractionsLimit: planSpec.aiInteractionsLimit,
          aiAgent: {
            create: {
              name: 'Clara IA',
              roleTitle: `${nicheMeta.agentRoleDefault} — ${companyName.trim()}`,
              tone: 'Consultivo',
              systemPrompt: `Você é o agente comercial inteligente da ${companyName.trim()} (${finalSegment}). Qualifique leads, responda dúvidas com clareza e consulte sempre os serviços, profissionais e horários reais cadastrados.`,
              businessProfile: {
                businessNiche: resolvedNiche,
                nicheLabel: finalSegment,
                companyName: companyName.trim(),
              },
            },
          },
          whatsappInstances: {
            create: {
              name: 'Canal Principal',
              provider: 'BAILEYS',
              status: 'DISCONNECTED',
            },
          },
        },
      });

      const user = await prisma.user.create({
        data: {
          tenantId: tenant.id,
          name,
          email,
          passwordHash,
          role: 'TENANT_ADMIN',
          emailVerified: false,
          emailVerificationCodeHash: verificationHash,
          emailVerificationExpiresAt: verificationExpiresAt,
          isAvailableForQueue: true,
        },
      });

      const mailRes = await sendEmailVerificationCode({
        to: user.email,
        name: user.name,
        companyName: tenant.name,
        code: verificationCode,
      });

      await recordAuditLog({
        tenantId: tenant.id,
        userId: user.id,
        action: 'TENANT_REGISTER',
        entity: 'tenants',
        entityId: tenant.id,
        metadata: {
          companyName,
          email: user.email,
          selectedPlan,
          trialEndsAt: trialEndsAt.toISOString(),
          hasTokenizedCard: Boolean(cardToken && cardLast4),
          billingConsent,
          emailDeliveryMode: mailRes.deliveryMode,
        },
        ipAddress: request.ip,
      });

      return reply.status(201).send({
        verificationRequired: true,
        email: user.email,
        companyName: tenant.name,
        trialEndsAt: trialEndsAt.toISOString(),
        firstChargeDate: formatDateBR(trialEndsAt),
        firstChargeAmount: planSpec.price,
        deliveryMode: mailRes.deliveryMode,
        message: mailRes.message,
        ...(mailRes.deliveryMode === 'sandbox' ? { devVerificationCode: verificationCode } : {}),
      });
    }
  );

  app.post(
    '/api/auth/verify-email',
    {
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Confirma propriedade do e-mail com código de 6 dígitos e libera acesso',
      },
    },
    async (request, reply) => {
      const parsed = verifyEmailSchema.safeParse(request.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message || 'Código inválido.';
        return reply.status(400).send({ error: firstIssue });
      }

      const { email, code } = parsed.data;
      const user = await prisma.user.findUnique({
        where: { email },
        include: { tenant: true },
      });

      if (!user) {
        return reply.status(404).send({ error: 'Conta não encontrada para este e-mail.' });
      }

      if (!user.emailVerified) {
        if (!user.emailVerificationCodeHash || !user.emailVerificationExpiresAt) {
          return reply.status(400).send({
            error: 'Nenhum código pendente. Solicite o reenvio de um novo código.',
          });
        }
        if (user.emailVerificationExpiresAt.getTime() < Date.now()) {
          return reply.status(400).send({
            error: 'Código expirado. Clique em reenviar código para gerar um novo.',
          });
        }
        if (hashSecretToken(code) !== user.emailVerificationCodeHash) {
          return reply.status(400).send({ error: 'Código de confirmação incorreto.' });
        }
      }

      const accessToken = signAccessToken({
        sub: user.id,
        tenantId: user.tenantId,
        role: user.role,
        email: user.email,
        name: user.name,
      });

      const refreshToken = signRefreshToken({
        sub: user.id,
        tenantId: user.tenantId,
        role: user.role,
      });
      const refreshTokenHash = await bcrypt.hash(refreshToken, 8);

      await prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerified: true,
          emailVerificationCodeHash: null,
          emailVerificationExpiresAt: null,
          refreshTokenHash,
        },
      });

      await recordAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        action: 'AUTH_EMAIL_VERIFIED',
        entity: 'users',
        entityId: user.id,
        metadata: { email: user.email },
        ipAddress: request.ip,
      });

      return reply.send({
        accessToken,
        refreshToken,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          tenantId: user.tenantId,
          tenantName: user.tenant.name,
          isAvailableForQueue: user.isAvailableForQueue,
          isOnVacation: user.isOnVacation,
          permissions: (user.permissions ?? {}) as Record<string, boolean>,
        },
      });
    }
  );

  app.post(
    '/api/auth/resend-verification',
    {
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Reenvia código de confirmação de propriedade de e-mail',
      },
    },
    async (request, reply) => {
      const parsed = resendVerificationSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Informe um e-mail válido.' });
      }

      const user = await prisma.user.findUnique({
        where: { email: parsed.data.email },
        include: { tenant: true },
      });
      if (!user) {
        return reply.status(404).send({ error: 'Conta não localizada para este e-mail.' });
      }
      if (user.emailVerified) {
        return reply.send({ ok: true, alreadyVerified: true, message: 'Este e-mail já está confirmado.' });
      }

      const code = generateVerificationCode();
      await prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerificationCodeHash: hashSecretToken(code),
          emailVerificationExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
        },
      });

      const mailRes = await sendEmailVerificationCode({
        to: user.email,
        name: user.name,
        companyName: user.tenant.name,
        code,
      });

      return reply.send({
        ok: true,
        deliveryMode: mailRes.deliveryMode,
        message: mailRes.message,
        ...(mailRes.deliveryMode === 'sandbox' ? { devVerificationCode: code } : {}),
      });
    }
  );

  app.post(
    '/api/auth/accept-invite',
    {
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Aceita convite seguro de profissional/atendente e define senha individual',
      },
    },
    async (request, reply) => {
      const parsed = acceptInviteSchema.safeParse(request.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message || 'Dados inválidos.';
        return reply.status(400).send({ error: firstIssue });
      }

      const tokenHash = hashSecretToken(parsed.data.token);
      const user = await prisma.user.findFirst({
        where: { inviteTokenHash: tokenHash },
        include: { tenant: true },
      });

      if (!user) {
        return reply.status(404).send({ error: 'Convite inválido ou já utilizado.' });
      }
      if (user.inviteExpiresAt && user.inviteExpiresAt.getTime() < Date.now()) {
        return reply.status(400).send({ error: 'Este convite expirou. Solicite um novo link ao administrador.' });
      }

      const passwordHash = await bcrypt.hash(parsed.data.password, 10);
      const accessToken = signAccessToken({
        sub: user.id,
        tenantId: user.tenantId,
        role: user.role,
        email: user.email,
        name: user.name,
      });
      const refreshToken = signRefreshToken({
        sub: user.id,
        tenantId: user.tenantId,
        role: user.role,
      });

      await prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          emailVerified: true,
          isActive: true,
          inviteTokenHash: null,
          inviteExpiresAt: null,
          refreshTokenHash: await bcrypt.hash(refreshToken, 8),
        },
      });

      await recordAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        action: 'TEAM_INVITE_ACCEPTED',
        entity: 'users',
        entityId: user.id,
        metadata: { email: user.email, role: user.role },
        ipAddress: request.ip,
      });

      return reply.send({
        accessToken,
        refreshToken,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          tenantId: user.tenantId,
          tenantName: user.tenant.name,
          isAvailableForQueue: user.isAvailableForQueue,
          isOnVacation: user.isOnVacation,
          permissions: (user.permissions ?? {}) as Record<string, boolean>,
        },
      });
    }
  );

  app.post(
    '/api/auth/refresh',
    {
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Renova Access Token via Refresh Token',
      },
    },
    async (request, reply) => {
      const parsed = refreshSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Refresh token obrigatório.' });
      }

      try {
        const decoded = verifyRefreshToken(parsed.data.refreshToken);
        const user = await prisma.user.findUnique({
          where: { id: decoded.sub },
          include: { tenant: true },
        });
        if (!user || !user.isActive) {
          return reply.status(401).send({ error: 'Usuário inválido.' });
        }

        const accessToken = signAccessToken({
          sub: user.id,
          tenantId: decoded.tenantId,
          role: user.role,
          email: user.email,
          name: user.name,
        });

        return reply.send({ accessToken });
      } catch {
        return reply.status(401).send({ error: 'Refresh token expirado ou inválido.' });
      }
    }
  );

  app.get(
    '/api/auth/me',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Retorna usuário logado e contexto multi-tenant atual',
      },
    },
    async (request, reply) => {
      const user = await prisma.user.findUnique({
        where: { id: request.user!.sub },
        include: { tenant: true },
      });
      if (!user) {
        return reply.status(404).send({ error: 'Usuário não encontrado.' });
      }

      return reply.send({
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          tenantId: request.tenantId,
          homeTenantId: user.tenantId,
          tenantName: user.tenant.name,
          isAvailableForQueue: user.isAvailableForQueue,
          isOnVacation: user.isOnVacation,
          permissions: (user.permissions ?? {}) as Record<string, boolean>,
        },
      });
    }
  );

  app.get(
    '/api/tenants',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Lista empresas (todas para SUPER_ADMIN; apenas a própria para demais perfis com isolamento de fila para AGENT)',
      },
    },
    async (request, reply) => {
      const isSuperAdmin = request.user!.role === 'SUPER_ADMIN';
      const isAgent = request.user!.role === 'AGENT';

      const tenants = await prisma.tenant.findMany({
        where: isSuperAdmin ? undefined : { id: request.user!.tenantId },
        include: buildFullTenantInclude(isAgent ? request.user!.sub : undefined),
        orderBy: { createdAt: 'asc' },
      });

      // For AGENT role, also scope contacts and deals to clients assigned to their conversations/appointments
      const serialized = await Promise.all(
        tenants.map(async (t) => {
          if (!isAgent) return serializeFullTenant(t);
          const myProf = await prisma.professional.findFirst({
            where: { tenantId: t.id, userId: request.user!.sub },
            select: { id: true },
          });
          const myAppts = await prisma.appointment.findMany({
            where: {
              tenantId: t.id,
              deletedAt: null,
              OR: [
                ...(myProf ? [{ professionalId: myProf.id }] : []),
                { createdByUserId: request.user!.sub },
              ],
            },
            select: { contactId: true },
          });
          const allowedContactIds = new Set<string>([
            ...t.conversations.map((c) => c.contactId),
            ...myAppts.map((a) => a.contactId).filter((id): id is string => Boolean(id)),
          ]);
          const scopedTenant = {
            ...t,
            contacts: t.contacts.filter((c) => allowedContactIds.has(c.id)),
            deals: t.deals.filter((d) => allowedContactIds.has(d.contactId)),
          };
          return serializeFullTenant(scopedTenant);
        })
      );

      return reply.send({
        tenants: serialized,
        activeTenantId: request.tenantId,
      });
    }
  );

  app.post(
    '/api/tenants/switch',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN')],
      schema: {
        tags: ['Auth & Tenants'],
        summary: 'Alterna empresa ativa (Impersonation exclusivo para SUPER_ADMIN)',
      },
    },
    async (request, reply) => {
      const parsed = switchTenantSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'tenantId inválido.' });
      }

      const target = await prisma.tenant.findUnique({
        where: { id: parsed.data.tenantId },
        include: buildFullTenantInclude(),
      });

      if (!target) {
        return reply.status(404).send({ error: 'Empresa não encontrada.' });
      }

      const accessToken = signAccessToken({
        sub: request.user!.sub,
        tenantId: target.id,
        role: request.user!.role,
        email: request.user!.email,
        name: request.user!.name,
      });

      await recordAuditLog({
        tenantId: target.id,
        userId: request.user!.sub,
        action: 'SUPER_ADMIN_TENANT_SWITCH',
        entity: 'tenants',
        entityId: target.id,
        metadata: { targetTenantName: target.name },
        ipAddress: request.ip,
      });

      return reply.send({
        accessToken,
        tenant: serializeFullTenant(target),
      });
    }
  );
}
