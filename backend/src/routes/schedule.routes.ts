import { AppointmentOrigin, AppointmentStatus, Prisma, ScheduleActorType } from '@prisma/client';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { authenticate, requireRoles } from '../middlewares/auth';
import { composeUnitAddress, formatCep } from '../services/cep.service';
import {
  addToWaitlist,
  cancelWaitlistEntry,
  getWaitlistMetrics,
  listWaitlistEntries,
} from '../services/waitlist.service';
import {
  cancelAppointment,
  createAppointment,
  ensureTenantScheduleDefaults,
  getAvailableSlots,
  listAppointments,
  notifyAffectedAppointmentsByBlock,
  previewBlockImpact,
  ScheduleActor,
  ScheduleConflictError,
  ScheduleValidationError,
  softDeleteAppointment,
  updateAppointment,
} from '../services/schedule.service';
import {
  processDueReminders,
  sendManualAppointmentReminder,
} from '../services/schedule-notifications.service';

const appointmentStatusEnum = z.enum([
  'SCHEDULED',
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
]);

const appointmentOriginEnum = z.enum(['MANUAL', 'AI', 'WHATSAPP', 'WEBSITE']);

const createAppointmentSchema = z.object({
  contactId: z.string().uuid().nullable().optional(),
  clientName: z.string().min(1).optional(),
  clientPhone: z.string().optional().default(''),
  serviceId: z.string().uuid().nullable().optional(),
  serviceName: z.string().optional(),
  professionalId: z.string().uuid().nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  startAt: z.string().datetime({ offset: true }),
  durationMinutes: z.coerce.number().int().min(5).max(480).optional(),
  origin: appointmentOriginEnum.optional().default('MANUAL'),
  status: appointmentStatusEnum.optional().default('SCHEDULED'),
  notes: z.string().optional(),
  internalNotes: z.string().optional(),
});

const updateAppointmentSchema = z.object({
  contactId: z.string().uuid().nullable().optional(),
  clientName: z.string().min(1).optional(),
  clientPhone: z.string().optional(),
  serviceId: z.string().uuid().nullable().optional(),
  serviceName: z.string().optional(),
  professionalId: z.string().uuid().nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  startAt: z.string().datetime({ offset: true }).optional(),
  durationMinutes: z.coerce.number().int().min(5).max(480).optional(),
  status: appointmentStatusEnum.optional(),
  notes: z.string().optional(),
  internalNotes: z.string().optional(),
});

const rescheduleSchema = z.object({
  startAt: z.string().datetime({ offset: true }),
  professionalId: z.string().uuid().nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  durationMinutes: z.coerce.number().int().min(5).max(480).optional(),
});

const statusSchema = z.object({
  status: appointmentStatusEnum,
});

const cancelSchema = z.object({
  reason: z.string().optional(),
});

const configUpdateSchema = z.object({
  timezone: z.string().optional(),
  businessHours: z.record(
    z.string(),
    z.object({
      enabled: z.boolean(),
      open: z.string(),
      close: z.string(),
      breakStart: z.string().optional(),
      breakEnd: z.string().optional(),
    })
  ).optional(),
  minAdvanceMinutes: z.coerce.number().int().min(0).max(10080).optional(),
  slotIntervalMinutes: z.coerce.number().int().min(10).max(120).optional(),
  bufferMinutes: z.coerce.number().int().min(0).max(120).optional(),
  maxConcurrentPerSlot: z.coerce.number().int().min(1).max(50).optional(),
  allowAiBooking: z.boolean().optional(),
  allowAiReschedule: z.boolean().optional(),
  allowAiCancel: z.boolean().optional(),
  requireCancelAdvanceMinutes: z.coerce.number().int().min(0).max(10080).optional(),
  reminderHoursBefore: z.array(z.coerce.number().int().min(1).max(168)).optional(),
  reminderMinutesBefore: z.array(z.coerce.number().int().min(1).max(10080)).optional(),
  sendConfirmationWhatsapp: z.boolean().optional(),
  sendRescheduleWhatsapp: z.boolean().optional(),
  sendCancelWhatsapp: z.boolean().optional(),
  aiProactiveFeedback: z.boolean().optional(),
  aiProactiveFeedbackDelayMin: z.coerce.number().int().min(0).max(1440).optional(),
  aiProactiveNoShowRecovery: z.boolean().optional(),
  aiProactiveCancelReengage: z.boolean().optional(),
  aiProactiveWaitlistOffer: z.boolean().optional(),
  aiProactiveReturnReminder: z.boolean().optional(),
});

const unitSchema = z.object({
  name: z.string().min(2),
  address: z.string().optional().default(''),
  cep: z.string().optional().default(''),
  street: z.string().optional().default(''),
  number: z.string().optional().default(''),
  complement: z.string().optional().default(''),
  neighborhood: z.string().optional().default(''),
  city: z.string().optional().default(''),
  state: z.string().optional().default(''),
  phone: z.string().optional().default(''),
  businessHours: z.record(z.string(), z.any()).nullable().optional(),
  holidays: z
    .array(
      z.object({
        id: z.string().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        name: z.string().min(2),
        isOpen: z.boolean().default(false),
        open: z.string().optional(),
        close: z.string().optional(),
        breakStart: z.string().optional(),
        breakEnd: z.string().optional(),
      })
    )
    .optional(),
  isActive: z.boolean().optional().default(true),
});

const professionalUnitScheduleSchema = z.object({
  unitId: z.string().uuid(),
  workingHours: z.record(z.string(), z.any()),
});

const professionalSchema = z.object({
  name: z.string().min(2),
  specialty: z.string().optional().default('Atendimento Geral'),
  unitId: z.string().uuid().nullable().optional(),
  email: z.string().optional().default(''),
  phone: z.string().optional().default(''),
  color: z.string().optional().default('#4f46e5'),
  maxConcurrent: z.coerce.number().int().min(1).max(20).optional().default(1),
  workingHours: z.record(z.string(), z.any()).nullable().optional(),
  serviceIds: z.array(z.string().uuid()).optional(),
  unitSchedules: z.array(professionalUnitScheduleSchema).optional(),
  isActive: z.boolean().optional().default(true),
});

const serviceSchema = z.object({
  name: z.string().min(2),
  category: z.string().optional().default('Geral'),
  description: z.string().optional().default(''),
  durationMinutes: z.coerce.number().int().min(5).max(480).default(45),
  bufferMinutes: z.coerce.number().int().min(0).max(120).default(10),
  price: z.coerce.number().min(0).default(0),
  requiresInPersonQuote: z.boolean().optional().default(false),
  deliveryTime: z.string().optional().default(''),
  requirements: z.string().optional().default(''),
  availabilityRules: z.record(z.string(), z.any()).nullable().optional(),
  color: z.string().optional().default('#0ea5e9'),
  isActive: z.boolean().optional().default(true),
});

const blockSchema = z.object({
  title: z.string().min(2),
  reason: z.string().optional().default('Indisponibilidade'),
  professionalId: z.string().uuid().nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  startAt: z.string().datetime({ offset: true }),
  endAt: z.string().datetime({ offset: true }),
  isAllDay: z.boolean().optional().default(false),
});

function buildActorFromRequest(request: any): ScheduleActor {
  const role = request.user?.role;
  const type: ScheduleActorType =
    role === 'SUPER_ADMIN' || role === 'TENANT_ADMIN' ? 'OWNER' : 'STAFF';
  return {
    type,
    userId: request.user?.sub ?? null,
    name: request.user?.name ?? 'Usuário',
    ipAddress: request.ip,
  };
}

function handleScheduleError(err: any, reply: any) {
  if (err instanceof ScheduleConflictError || err instanceof ScheduleValidationError) {
    return reply.status(err.statusCode).send({
      error: err.message,
      alternatives: err.alternatives,
    });
  }
  throw err;
}

export async function scheduleRoutes(app: FastifyInstance): Promise<void> {
  // 1. BOOTSTRAP: Config + Units + Professionals + Services + Blocks + Appointments
  app.get(
    '/api/schedule/bootstrap',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Carrega configuração completa da agenda, recursos e compromissos do tenant',
      },
    },
    async (request, reply) => {
      const { startDate, endDate } = request.query as {
        startDate?: string;
        endDate?: string;
      };

      const defaults = await ensureTenantScheduleDefaults(request.tenantId);
      const isAgent = request.user!.role === 'AGENT';
      const myProf = isAgent
        ? await prisma.professional.findFirst({
            where: { tenantId: request.tenantId, userId: request.user!.sub },
            select: { id: true },
          })
        : null;

      const [blocks, rawAppointments] = await Promise.all([
        prisma.scheduleBlock.findMany({
          where: { tenantId: request.tenantId },
          orderBy: { startAt: 'asc' },
        }),
        listAppointments({
          tenantId: request.tenantId,
          startDate,
          endDate,
          ...(isAgent && myProf ? { professionalId: myProf.id } : {}),
        }),
      ]);

      const appointments =
        isAgent && !myProf
          ? rawAppointments.filter((a) => a.createdByType !== 'AI' && !a.professionalId)
          : rawAppointments;

      return reply.send({
        config: defaults.config,
        units: defaults.units,
        professionals: defaults.professionals,
        services: defaults.services,
        blocks,
        appointments,
      });
    }
  );

  // 2. AVAILABILITY SLOTS
  app.get(
    '/api/schedule/availability',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Calcula horários livres reais respeitando expediente, duração, bloqueios e conflitos',
      },
    },
    async (request, reply) => {
      const q = request.query as {
        date?: string;
        serviceId?: string;
        durationMinutes?: string;
        professionalId?: string;
        unitId?: string;
        excludeAppointmentId?: string;
        ignoreMinAdvance?: string;
      };

      if (!q.date || !/^\d{4}-\d{2}-\d{2}$/.test(q.date)) {
        return reply.status(400).send({ error: 'Informe a data no formato YYYY-MM-DD.' });
      }

      const result = await getAvailableSlots({
        tenantId: request.tenantId,
        date: q.date,
        serviceId: q.serviceId || null,
        durationMinutes: q.durationMinutes ? Number(q.durationMinutes) : undefined,
        professionalId: q.professionalId || null,
        unitId: q.unitId || null,
        excludeAppointmentId: q.excludeAppointmentId || null,
        ignoreMinAdvance: q.ignoreMinAdvance === 'true',
      });

      return reply.send(result);
    }
  );

  // 3. APPOINTMENTS CRUD
  app.get(
    '/api/schedule/appointments',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Lista compromissos da agenda com filtros por data, profissional, unidade e status',
      },
    },
    async (request, reply) => {
      const q = request.query as {
        startDate?: string;
        endDate?: string;
        professionalId?: string;
        unitId?: string;
        status?: AppointmentStatus;
        origin?: AppointmentOrigin;
        contactId?: string;
      };

      const isAgent = request.user!.role === 'AGENT';
      const myProf = isAgent
        ? await prisma.professional.findFirst({
            where: { tenantId: request.tenantId, userId: request.user!.sub },
            select: { id: true },
          })
        : null;

      const appointments = await listAppointments({
        tenantId: request.tenantId,
        ...q,
        ...(isAgent && myProf ? { professionalId: myProf.id } : {}),
      });

      return reply.send({ appointments });
    }
  );

  app.post(
    '/api/schedule/appointments',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Cria novo compromisso validando conflitos com transação e lock PostgreSQL',
      },
    },
    async (request, reply) => {
      const parsed = createAppointmentSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: 'Dados do compromisso inválidos.', details: parsed.error.flatten() });
      }

      try {
        const appointment = await createAppointment({
          tenantId: request.tenantId,
          ...parsed.data,
          startAt: new Date(parsed.data.startAt),
          actor: buildActorFromRequest(request),
        });
        return reply.status(201).send({ appointment });
      } catch (err) {
        return handleScheduleError(err, reply);
      }
    }
  );

  app.put(
    '/api/schedule/appointments/:id',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Edita compromisso existente validando conflitos e registrando auditoria',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = updateAppointmentSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: 'Payload de atualização inválido.', details: parsed.error.flatten() });
      }

      try {
        const appointment = await updateAppointment({
          tenantId: request.tenantId,
          appointmentId: id,
          ...parsed.data,
          startAt: parsed.data.startAt ? new Date(parsed.data.startAt) : undefined,
          actor: buildActorFromRequest(request),
        });
        return reply.send({ appointment });
      } catch (err) {
        return handleScheduleError(err, reply);
      }
    }
  );

  app.patch(
    '/api/schedule/appointments/:id/reschedule',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Reagenda data/hora do compromisso com aviso WhatsApp e sincronização real',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = rescheduleSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Informe startAt válido em formato ISO.' });
      }

      try {
        const appointment = await updateAppointment({
          tenantId: request.tenantId,
          appointmentId: id,
          startAt: new Date(parsed.data.startAt),
          professionalId: parsed.data.professionalId,
          unitId: parsed.data.unitId,
          durationMinutes: parsed.data.durationMinutes,
          actor: buildActorFromRequest(request),
        });
        return reply.send({ appointment });
      } catch (err) {
        return handleScheduleError(err, reply);
      }
    }
  );

  app.patch(
    '/api/schedule/appointments/:id/status',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Atualiza o status de um compromisso (Confirmado, Em atendimento, Concluído, etc.)',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = statusSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Status inválido.' });
      }

      try {
        const appointment = await updateAppointment({
          tenantId: request.tenantId,
          appointmentId: id,
          status: parsed.data.status,
          actor: buildActorFromRequest(request),
        });
        return reply.send({ appointment });
      } catch (err) {
        return handleScheduleError(err, reply);
      }
    }
  );

  app.post(
    '/api/schedule/appointments/:id/cancel',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Cancela compromisso, libera horário para IA/painel e notifica cliente',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = cancelSchema.safeParse(request.body ?? {});

      try {
        const appointment = await cancelAppointment({
          tenantId: request.tenantId,
          appointmentId: id,
          reason: parsed.success ? parsed.data.reason : undefined,
          actor: buildActorFromRequest(request),
        });
        return reply.send({ appointment });
      } catch (err) {
        return handleScheduleError(err, reply);
      }
    }
  );

  app.delete(
    '/api/schedule/appointments/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Exclui compromisso com soft-delete auditado (restrito a Proprietário/Gestor)',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { reason } = (request.query as { reason?: string }) || {};

      try {
        const result = await softDeleteAppointment({
          tenantId: request.tenantId,
          appointmentId: id,
          reason,
          actor: buildActorFromRequest(request),
        });
        return reply.send(result);
      } catch (err) {
        return handleScheduleError(err, reply);
      }
    }
  );

  // 4. AUDIT & NOTIFICATIONS LOGS
  app.get(
    '/api/schedule/audit',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Lista histórico de auditoria das operações na agenda da empresa',
      },
    },
    async (request, reply) => {
      const { appointmentId } = request.query as { appointmentId?: string };
      const audits = await prisma.appointmentAudit.findMany({
        where: {
          tenantId: request.tenantId,
          ...(appointmentId ? { appointmentId } : {}),
        },
        include: {
          appointment: {
            select: { clientName: true, serviceName: true, startAt: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return reply.send({ audits });
    }
  );

  app.get(
    '/api/schedule/notifications',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Lista log de confirmações, lembretes e avisos enviados via WhatsApp',
      },
    },
    async (request, reply) => {
      const notifications = await prisma.appointmentNotification.findMany({
        where: { tenantId: request.tenantId },
        include: {
          appointment: {
            select: { clientName: true, serviceName: true, startAt: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return reply.send({ notifications });
    }
  );

  app.post(
    '/api/schedule/notifications/process',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Aciona manualmente o processamento de lembretes pendentes vencidos',
      },
    },
    async (request, reply) => {
      const result = await processDueReminders(request.tenantId);
      return reply.send(result);
    }
  );

  // 5. SCHEDULE CONFIG (Owner / Manager only)
  app.get(
    '/api/schedule/config',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Obtém configurações de disponibilidade, lembretes e regras da IA da empresa',
      },
    },
    async (request, reply) => {
      const { config } = await ensureTenantScheduleDefaults(request.tenantId);
      return reply.send({ config });
    }
  );

  app.put(
    '/api/schedule/config',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Atualiza configurações de funcionamento, antecedência, lembretes e regras da IA',
      },
    },
    async (request, reply) => {
      const parsed = configUpdateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: 'Configurações inválidas.', details: parsed.error.flatten() });
      }

      await ensureTenantScheduleDefaults(request.tenantId);
      const reminderMinutesBefore =
        parsed.data.reminderMinutesBefore ??
        (parsed.data.reminderHoursBefore
          ? parsed.data.reminderHoursBefore.map((h) => h * 60)
          : undefined);
      const updated = await prisma.scheduleConfig.update({
        where: { tenantId: request.tenantId },
        data: {
          ...parsed.data,
          ...(reminderMinutesBefore ? { reminderMinutesBefore } : {}),
          businessHours: parsed.data.businessHours
            ? (parsed.data.businessHours as unknown as Prisma.InputJsonValue)
            : undefined,
        },
      });

      await recordAuditLog({
        tenantId: request.tenantId,
        userId: request.user?.sub,
        action: 'SCHEDULE_CONFIG_UPDATED',
        entity: 'schedule_configs',
        entityId: updated.id,
        ipAddress: request.ip,
      });

      emitToTenant(request.tenantId, 'schedule:config_updated', {
        tenantId: request.tenantId,
        config: updated,
      });

      return reply.send({ config: updated });
    }
  );

  // 6. UNITS CRUD
  app.post(
    '/api/schedule/units',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Cadastra unidade de atendimento' },
    },
    async (request, reply) => {
      const parsed = unitSchema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Dados da unidade inválidos.' });

      const composedAddress = composeUnitAddress(parsed.data);
      const unit = await prisma.unit.create({
        data: {
          tenantId: request.tenantId,
          name: parsed.data.name,
          address: composedAddress,
          cep: formatCep(parsed.data.cep || ''),
          street: parsed.data.street || '',
          number: parsed.data.number || '',
          complement: parsed.data.complement || '',
          neighborhood: parsed.data.neighborhood || '',
          city: parsed.data.city || '',
          state: (parsed.data.state || '').toUpperCase(),
          phone: parsed.data.phone,
          isActive: parsed.data.isActive,
          businessHours: parsed.data.businessHours
            ? (parsed.data.businessHours as unknown as Prisma.InputJsonValue)
            : undefined,
          holidays: parsed.data.holidays
            ? (parsed.data.holidays as unknown as Prisma.InputJsonValue)
            : undefined,
        },
      });
      return reply.status(201).send({ unit });
    }
  );

  app.put(
    '/api/schedule/units/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Atualiza unidade, endereço, horários e feriados' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = unitSchema.partial().safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Dados da unidade inválidos.' });

      const existing = await prisma.unit.findFirst({ where: { id, tenantId: request.tenantId } });
      if (!existing) return reply.status(404).send({ error: 'Unidade não encontrada.' });

      const hasStructuredAddress =
        parsed.data.street !== undefined ||
        parsed.data.cep !== undefined ||
        parsed.data.city !== undefined;
      const computedAddress = hasStructuredAddress
        ? composeUnitAddress({
            address: parsed.data.address ?? existing.address,
            cep: parsed.data.cep ?? existing.cep,
            street: parsed.data.street ?? existing.street,
            number: parsed.data.number ?? existing.number,
            complement: parsed.data.complement ?? existing.complement,
            neighborhood: parsed.data.neighborhood ?? existing.neighborhood,
            city: parsed.data.city ?? existing.city,
            state: parsed.data.state ?? existing.state,
          })
        : parsed.data.address;

      const unit = await prisma.unit.update({
        where: { id: existing.id },
        data: {
          ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
          ...(computedAddress !== undefined ? { address: computedAddress } : {}),
          ...(parsed.data.cep !== undefined ? { cep: formatCep(parsed.data.cep) } : {}),
          ...(parsed.data.street !== undefined ? { street: parsed.data.street } : {}),
          ...(parsed.data.number !== undefined ? { number: parsed.data.number } : {}),
          ...(parsed.data.complement !== undefined ? { complement: parsed.data.complement } : {}),
          ...(parsed.data.neighborhood !== undefined ? { neighborhood: parsed.data.neighborhood } : {}),
          ...(parsed.data.city !== undefined ? { city: parsed.data.city } : {}),
          ...(parsed.data.state !== undefined ? { state: parsed.data.state.toUpperCase() } : {}),
          ...(parsed.data.phone !== undefined ? { phone: parsed.data.phone } : {}),
          ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
          ...(parsed.data.businessHours !== undefined
            ? {
                businessHours: parsed.data.businessHours
                  ? (parsed.data.businessHours as unknown as Prisma.InputJsonValue)
                  : Prisma.JsonNull,
              }
            : {}),
          ...(parsed.data.holidays !== undefined
            ? {
                holidays: parsed.data.holidays as unknown as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
      return reply.send({ unit });
    }
  );

  app.delete(
    '/api/schedule/units/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Remove unidade de atendimento' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      await prisma.unit.deleteMany({ where: { id, tenantId: request.tenantId } });
      return reply.send({ ok: true });
    }
  );

  // 7. PROFESSIONALS CRUD
  app.post(
    '/api/schedule/professionals',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Cadastra profissional na agenda (com suporte a múltiplas unidades)' },
    },
    async (request, reply) => {
      const parsed = professionalSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados do profissional inválidos.' });
      }

      const { unitSchedules, serviceIds, workingHours, ...rest } = parsed.data;
      const primaryUnitId = rest.unitId ?? unitSchedules?.[0]?.unitId ?? null;

      const professional = await prisma.professional.create({
        data: {
          tenantId: request.tenantId,
          ...rest,
          unitId: primaryUnitId,
          ...(serviceIds ? { serviceIds } : {}),
          workingHours: workingHours
            ? (workingHours as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          ...(unitSchedules && unitSchedules.length > 0
            ? {
                unitSchedules: {
                  create: unitSchedules.map((us) => ({
                    tenantId: request.tenantId,
                    unitId: us.unitId,
                    workingHours: us.workingHours as unknown as Prisma.InputJsonValue,
                    isActive: true,
                  })),
                },
              }
            : {}),
        },
        include: { unitSchedules: { where: { isActive: true }, include: { unit: true } } },
      });
      return reply.status(201).send({ professional });
    }
  );

  app.put(
    '/api/schedule/professionals/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Atualiza profissional, serviços e horários por unidade' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = professionalSchema.partial().safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados do profissional inválidos.' });
      }

      const existing = await prisma.professional.findFirst({ where: { id, tenantId: request.tenantId } });
      if (!existing) return reply.status(404).send({ error: 'Profissional não encontrado.' });

      const { unitSchedules, serviceIds, workingHours, ...rest } = parsed.data;

      await prisma.$transaction(async (tx) => {
        await tx.professional.update({
          where: { id: existing.id },
          data: {
            ...rest,
            ...(unitSchedules && unitSchedules.length > 0 && rest.unitId === undefined
              ? { unitId: unitSchedules[0].unitId }
              : {}),
            ...(serviceIds !== undefined ? { serviceIds } : {}),
            ...(workingHours !== undefined
              ? {
                  workingHours: workingHours
                    ? (workingHours as unknown as Prisma.InputJsonValue)
                    : Prisma.JsonNull,
                }
              : {}),
          },
        });

        if (unitSchedules) {
          await tx.professionalUnitSchedule.deleteMany({
            where: { tenantId: request.tenantId, professionalId: existing.id },
          });
          for (const us of unitSchedules) {
            await tx.professionalUnitSchedule.create({
              data: {
                tenantId: request.tenantId,
                professionalId: existing.id,
                unitId: us.unitId,
                workingHours: us.workingHours as unknown as Prisma.InputJsonValue,
                isActive: true,
              },
            });
          }
        }
      });

      const professional = await prisma.professional.findFirst({
        where: { id: existing.id, tenantId: request.tenantId },
        include: { unitSchedules: { where: { isActive: true }, include: { unit: true } } },
      });
      return reply.send({ professional });
    }
  );

  app.delete(
    '/api/schedule/professionals/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Remove profissional da agenda' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      await prisma.professional.deleteMany({ where: { id, tenantId: request.tenantId } });
      return reply.send({ ok: true });
    }
  );

  // 8. SERVICES CRUD
  app.post(
    '/api/schedule/services',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Cadastra serviço com duração e buffer' },
    },
    async (request, reply) => {
      const parsed = serviceSchema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Dados do serviço inválidos.' });

      const service = await prisma.scheduleService.create({
        data: {
          tenantId: request.tenantId,
          ...parsed.data,
          availabilityRules: parsed.data.availabilityRules
            ? (parsed.data.availabilityRules as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        },
      });
      return reply.status(201).send({ service });
    }
  );

  app.put(
    '/api/schedule/services/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Atualiza serviço da agenda' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = serviceSchema.partial().safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Dados do serviço inválidos.' });

      const existing = await prisma.scheduleService.findFirst({ where: { id, tenantId: request.tenantId } });
      if (!existing) return reply.status(404).send({ error: 'Serviço não encontrado.' });

      const { availabilityRules, ...rest } = parsed.data;
      const service = await prisma.scheduleService.update({
        where: { id: existing.id },
        data: {
          ...rest,
          ...(availabilityRules !== undefined
            ? {
                availabilityRules: availabilityRules
                  ? (availabilityRules as unknown as Prisma.InputJsonValue)
                  : Prisma.JsonNull,
              }
            : {}),
        },
      });
      return reply.send({ service });
    }
  );

  app.delete(
    '/api/schedule/services/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Remove serviço da agenda' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      await prisma.scheduleService.deleteMany({ where: { id, tenantId: request.tenantId } });
      return reply.send({ ok: true });
    }
  );

  // 9. BLOCKS / HOLIDAYS CRUD + IMPACT PREVIEW + NOTIFY AFFECTED
  app.post(
    '/api/schedule/blocks/preview',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Verifica quantos agendamentos/clientes serão afetados antes de confirmar um bloqueio',
      },
    },
    async (request, reply) => {
      const schema = z.object({
        startAt: z.string().datetime({ offset: true }),
        endAt: z.string().datetime({ offset: true }),
        professionalId: z.string().uuid().nullable().optional(),
        unitId: z.string().uuid().nullable().optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Período de bloqueio inválido.' });

      const impact = await previewBlockImpact({
        tenantId: request.tenantId,
        startAt: new Date(parsed.data.startAt),
        endAt: new Date(parsed.data.endAt),
        professionalId: parsed.data.professionalId ?? null,
        unitId: parsed.data.unitId ?? null,
      });
      return reply.send(impact);
    }
  );

  app.post(
    '/api/schedule/blocks/:id/notify-affected',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Envia aviso via WhatsApp com opções de reagendamento aos clientes afetados pelo bloqueio',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const schema = z.object({
        appointmentIds: z.array(z.string().uuid()).min(1),
        customMessage: z.string().optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Selecione ao menos um agendamento afetado.' });
      }
      try {
        const res = await notifyAffectedAppointmentsByBlock({
          tenantId: request.tenantId,
          blockId: id,
          appointmentIds: parsed.data.appointmentIds,
          customMessage: parsed.data.customMessage,
        });
        return reply.send(res);
      } catch (err) {
        return handleScheduleError(err, reply);
      }
    }
  );

  app.post(
    '/api/schedule/blocks',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Cria bloqueio, folga ou feriado na agenda' },
    },
    async (request, reply) => {
      const parsed = blockSchema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Dados do bloqueio inválidos.' });

      const block = await prisma.scheduleBlock.create({
        data: {
          tenantId: request.tenantId,
          title: parsed.data.title,
          reason: parsed.data.reason,
          professionalId: parsed.data.professionalId ?? null,
          unitId: parsed.data.unitId ?? null,
          startAt: new Date(parsed.data.startAt),
          endAt: new Date(parsed.data.endAt),
          isAllDay: parsed.data.isAllDay,
        },
      });
      return reply.status(201).send({ block });
    }
  );

  app.delete(
    '/api/schedule/blocks/:id',
    {
      preHandler: [authenticate, requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'MANAGER')],
      schema: { tags: ['Agenda Inteligente'], summary: 'Remove bloqueio/feriado da agenda' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      await prisma.scheduleBlock.deleteMany({ where: { id, tenantId: request.tenantId } });
      return reply.send({ ok: true });
    }
  );

  app.post(
    '/api/schedule/appointments/:id/send-reminder',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Agenda Inteligente'],
        summary: 'Dispara imediatamente lembrete de confirmação de presença via WhatsApp (1/2/3)',
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        const result = await sendManualAppointmentReminder(request.tenantId, id);
        return reply.send(result);
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Erro ao enviar lembrete.' });
      }
    }
  );

  // 10. WAITLIST & SLOT RECOVERY
  app.get(
    '/api/schedule/waitlist',
    {
      preHandler: [authenticate],
      schema: { tags: ['Agenda Inteligente'], summary: 'Lista fila de espera e encaixes da empresa' },
    },
    async (request, reply) => {
      const { status } = request.query as { status?: any };
      const [entries, metrics] = await Promise.all([
        listWaitlistEntries(request.tenantId, status),
        getWaitlistMetrics(request.tenantId),
      ]);
      return reply.send({ entries, metrics });
    }
  );

  app.get(
    '/api/schedule/waitlist/metrics',
    {
      preHandler: [authenticate],
      schema: { tags: ['Agenda Inteligente'], summary: 'Métricas de recuperação de horários da fila de espera' },
    },
    async (request, reply) => {
      const metrics = await getWaitlistMetrics(request.tenantId);
      return reply.send({ metrics });
    }
  );

  app.post(
    '/api/schedule/waitlist',
    {
      preHandler: [authenticate],
      schema: { tags: ['Agenda Inteligente'], summary: 'Adiciona cliente à fila de espera inteligente' },
    },
    async (request, reply) => {
      const schema = z.object({
        contactId: z.string().uuid().nullable().optional(),
        clientName: z.string().min(2),
        clientPhone: z.string().min(6),
        serviceId: z.string().uuid().nullable().optional(),
        serviceName: z.string().min(2),
        professionalId: z.string().uuid().nullable().optional(),
        unitId: z.string().uuid().nullable().optional(),
        preferredDate: z.string().nullable().optional(),
        preferredPeriod: z.string().nullable().optional(),
        preferredTime: z.string().nullable().optional(),
        notifyUntilTime: z.string().nullable().optional(),
        priority: z.number().int().min(0).max(10).optional(),
        notes: z.string().nullable().optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados inválidos para fila de espera.' });
      }
      const entry = await addToWaitlist({
        tenantId: request.tenantId,
        ...parsed.data,
      });
      return reply.status(201).send({ entry });
    }
  );

  app.delete(
    '/api/schedule/waitlist/:id',
    {
      preHandler: [authenticate],
      schema: { tags: ['Agenda Inteligente'], summary: 'Cancela entrada na fila de espera' },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const entry = await cancelWaitlistEntry(request.tenantId, id);
      if (!entry) return reply.status(404).send({ error: 'Registro não encontrado.' });
      return reply.send({ ok: true, entry });
    }
  );
}
