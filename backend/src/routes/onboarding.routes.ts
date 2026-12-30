import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { validateCNPJ, validateCPF, validateRG } from '../lib/document-validators';
import { authenticate, requireRoles } from '../middlewares/auth';
import { lookupBrazilianCep } from '../services/cep.service';
import {
  BusinessNiche,
  completeTenantOnboarding,
  getTenantOnboardingState,
  MVP_NICHE_CATALOG,
  saveOnboardingDraft,
} from '../services/onboarding.service';

const businessNicheEnum = z.enum([
  'ODONTOLOGIA',
  'ESTETICA',
  'OTICA',
  'MECANICA',
  'IMOBILIARIA',
  'OUTROS',
]);

const dayHoursSchema = z.object({
  enabled: z.boolean(),
  open: z.string().regex(/^\d{2}:\d{2}$/),
  close: z.string().regex(/^\d{2}:\d{2}$/),
  breakStart: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  breakEnd: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
});

const businessHoursSchema = z.record(z.string(), dayHoursSchema);

const unitHolidaySchema = z.object({
  id: z.string().min(1).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data do feriado deve estar no formato YYYY-MM-DD.'),
  name: z.string().trim().min(2, 'Informe o nome do feriado.'),
  isOpen: z.boolean().default(false),
  open: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  close: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  breakStart: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  breakEnd: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
});

const draftSchema = z.object({
  step: z.coerce.number().int().min(1).max(5),
  businessNiche: businessNicheEnum.optional(),
  draft: z.record(z.string(), z.unknown()),
});

const optionalCpfField = z
  .string()
  .optional()
  .default('')
  .transform((v) => v.trim())
  .superRefine((val, ctx) => {
    if (!val) return;
    const res = validateCPF(val);
    if (!res.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error || 'CPF inválido.' });
    }
  })
  .transform((val) => (val ? validateCPF(val).formatted || val : ''));

const optionalCnpjField = z
  .string()
  .optional()
  .default('')
  .transform((v) => v.trim())
  .superRefine((val, ctx) => {
    if (!val) return;
    const res = validateCNPJ(val);
    if (!res.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error || 'CNPJ inválido.' });
    }
  })
  .transform((val) => (val ? validateCNPJ(val).formatted || val : ''));

const optionalRgField = z
  .string()
  .optional()
  .default('')
  .transform((v) => v.trim())
  .superRefine((val, ctx) => {
    if (!val) return;
    const res = validateRG(val);
    if (!res.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error || 'RG inválido.' });
    }
  })
  .transform((val) => (val ? validateRG(val).formatted || val : ''));

const completeSchema = z.object({
  businessNiche: businessNicheEnum,
  companyName: z.string().min(2, 'Informe o nome da empresa.'),
  legalName: z.string().optional().default(''),
  cpf: optionalCpfField,
  cnpj: optionalCnpjField,
  rg: optionalRgField,
  whatsappNumber: z.string().optional().default(''),
  agentName: z.string().min(2).max(50).optional().default('Clara IA'),
  agentTone: z.enum(['Consultivo', 'Amigável', 'Direto']).optional().default('Consultivo'),
  nicheAnswers: z.record(z.string(), z.unknown()).optional().default({}),
  slotIntervalMinutes: z.coerce.number().int().min(10).max(120).optional().default(30),
  units: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        tempKey: z.string().min(1),
        name: z.string().min(2, 'Informe o nome da unidade.'),
        address: z.string().optional().default(''),
        cep: z.string().optional().default(''),
        street: z.string().optional().default(''),
        number: z.string().optional().default(''),
        complement: z.string().optional().default(''),
        neighborhood: z.string().optional().default(''),
        city: z.string().optional().default(''),
        state: z.string().optional().default(''),
        phone: z.string().optional().default(''),
        businessHours: businessHoursSchema,
        holidays: z.array(unitHolidaySchema).optional().default([]),
      })
    )
    .min(1, 'Cadastre ao menos uma unidade de atendimento.'),
  services: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        tempKey: z.string().min(1),
        name: z.string().min(2, 'Informe o nome do serviço.'),
        category: z.string().optional().default('Geral'),
        description: z.string().optional().default(''),
        durationMinutes: z.coerce.number().int().min(5).max(480),
        bufferMinutes: z.coerce.number().int().min(0).max(120).optional().default(10),
        price: z.coerce.number().min(0).optional().default(0),
        requiresInPersonQuote: z.boolean().optional().default(false),
        color: z.string().optional().default('#4f46e5'),
      })
    )
    .min(1, 'Cadastre ao menos um serviço.'),
  professionals: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        name: z.string().min(2, 'Informe o nome do profissional.'),
        specialty: z.string().min(2, 'Informe a especialidade do profissional.'),
        email: z.string().optional().default(''),
        phone: z.string().optional().default(''),
        color: z.string().optional().default('#4f46e5'),
        serviceKeys: z.array(z.string().min(1)).min(1, 'Vincule ao menos um serviço ao profissional.'),
        unitSchedules: z
          .array(
            z.object({
              unitKey: z.string().min(1),
              workingHours: businessHoursSchema,
            })
          )
          .min(1, 'Vincule o profissional a pelo menos uma unidade.'),
      })
    )
    .min(1, 'Cadastre ao menos um profissional.'),
});

function sanitizeHours(raw: Record<string, any>) {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw)) {
    clean[k] = {
      enabled: Boolean(v.enabled),
      open: v.open,
      close: v.close,
      ...(v.breakStart && v.breakEnd ? { breakStart: v.breakStart, breakEnd: v.breakEnd } : {}),
    };
  }
  return clean;
}

export async function onboardingRoutes(app: FastifyInstance): Promise<void> {
  // CEP lookup utility (ViaCEP + BrasilAPI fallback with clean PT-BR error messages)
  app.get(
    '/api/utils/cep/:cep',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Onboarding'],
        summary: 'Consulta endereço brasileiro por CEP (ViaCEP com fallback BrasilAPI)',
      },
    },
    async (request, reply) => {
      const { cep } = request.params as { cep: string };
      try {
        const address = await lookupBrazilianCep(cep);
        return reply.send({ address });
      } catch (err: any) {
        const statusCode = err?.statusCode || 400;
        return reply.status(statusCode).send({
          error: err?.message || 'Não foi possível consultar o CEP.',
        });
      }
    }
  );

  // Public catalog of the 4 MVP niches + adaptive templates
  app.get(
    '/api/onboarding/catalog',
    {
      schema: {
        tags: ['Onboarding'],
        summary: 'Lista os 4 nichos fechados do MVP, perguntas adaptativas e serviços sugeridos',
      },
    },
    async (_request, reply) => {
      return reply.send({ niches: MVP_NICHE_CATALOG });
    }
  );

  // Load current tenant onboarding state + existing resources
  app.get(
    '/api/onboarding/state',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Onboarding'],
        summary: 'Retorna estado do onboarding, rascunho salvo e recursos atuais do tenant',
      },
    },
    async (request, reply) => {
      try {
        const state = await getTenantOnboardingState(request.tenantId);
        return reply.send({
          ...state,
          niches: MVP_NICHE_CATALOG,
        });
      } catch (err: any) {
        return reply.status(404).send({ error: err?.message || 'Erro ao carregar onboarding.' });
      }
    }
  );

  // Save draft progress per step
  app.put(
    '/api/onboarding/draft',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Onboarding'],
        summary: 'Salva rascunho de progresso do wizard de onboarding do tenant',
      },
    },
    async (request, reply) => {
      const parsed = draftSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Dados de rascunho inválidos.',
          details: parsed.error.flatten(),
        });
      }

      const updated = await saveOnboardingDraft({
        tenantId: request.tenantId,
        step: parsed.data.step,
        businessNiche: parsed.data.businessNiche as BusinessNiche | undefined,
        draft: parsed.data.draft,
      });

      return reply.send({ ok: true, state: updated });
    }
  );

  // Validate and persist full onboarding (Units + Services + Professionals x Units x Hours + AI businessProfile)
  app.post(
    '/api/onboarding/complete',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Onboarding'],
        summary: 'Conclui o onboarding e configura automaticamente Agenda, Unidades, Profissionais e IA',
      },
    },
    async (request, reply) => {
      const parsed = completeSchema.safeParse(request.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message || 'Verifique os campos obrigatórios do onboarding.';
        return reply.status(400).send({
          error: firstIssue,
          details: parsed.error.flatten(),
        });
      }

      try {
        const sanitizedData = {
          ...parsed.data,
          units: parsed.data.units.map((u) => ({
            ...u,
            businessHours: sanitizeHours(u.businessHours),
          })),
          professionals: parsed.data.professionals.map((p) => ({
            ...p,
            unitSchedules: p.unitSchedules.map((us) => ({
              unitKey: us.unitKey,
              workingHours: sanitizeHours(us.workingHours),
            })),
          })),
        };

        const result = await completeTenantOnboarding({
          tenantId: request.tenantId,
          userId: request.user?.sub,
          ipAddress: request.ip,
          data: sanitizedData,
        });

        return reply.status(200).send({
          ok: true,
          onboardingCompleted: true,
          businessNiche: result.tenant.businessNiche,
          segment: result.tenant.segment,
          unitsCount: result.unitsCount,
          servicesCount: result.servicesCount,
          professionalsCount: result.professionalsCount,
          businessProfile: result.businessProfile,
        });
      } catch (err: any) {
        return reply.status(400).send({
          error: err?.message || 'Não foi possível concluir o onboarding.',
        });
      }
    }
  );
}
