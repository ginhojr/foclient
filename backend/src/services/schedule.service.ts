import {
  Appointment,
  AppointmentAuditAction,
  AppointmentOrigin,
  AppointmentStatus,
  Prisma,
  Professional,
  ProfessionalUnitSchedule,
  ScheduleActorType,
  ScheduleConfig,
  ScheduleService,
  Unit,
} from '@prisma/client';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { formatPhoneDisplay, normalizePhoneDigits } from './serializer.service';
import { whatsAppManager } from '../providers/whatsapp/WhatsAppManager';
import { createOrReuseProtocolForAppointment } from './protocol.service';
import { emitAutomationEvent } from './automation-engine.service';
import {
  scheduleAppointmentReminders,
  triggerImmediateAppointmentNotification,
  triggerProactivePostStatusNotification,
} from './schedule-notifications.service';

export interface DayHoursConfig {
  enabled: boolean;
  open: string; // "08:00"
  close: string; // "18:00"
  breakStart?: string; // "12:00"
  breakEnd?: string; // "13:00"
}

export interface UnitHoliday {
  id?: string;
  date: string; // YYYY-MM-DD
  name: string;
  isOpen: boolean;
  open?: string;
  close?: string;
  breakStart?: string;
  breakEnd?: string;
}

export type BusinessHoursMap = Record<string, DayHoursConfig>;

export const DEFAULT_BUSINESS_HOURS: BusinessHoursMap = {
  '0': { enabled: false, open: '09:00', close: '13:00' }, // Domingo
  '1': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '2': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '3': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '4': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '5': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '6': { enabled: true, open: '08:00', close: '13:00' }, // Sábado
};

export interface ScheduleActor {
  type: ScheduleActorType;
  userId?: string | null;
  name: string;
  ipAddress?: string | null;
}

export class ScheduleConflictError extends Error {
  public readonly statusCode = 409;
  public readonly alternatives: { startAt: string; endAt: string; label: string }[];
  constructor(
    message: string,
    alternatives: { startAt: string; endAt: string; label: string }[] = []
  ) {
    super(message);
    this.name = 'ScheduleConflictError';
    this.alternatives = alternatives;
  }
}

export class ScheduleValidationError extends Error {
  public readonly statusCode = 400;
  public readonly alternatives: { startAt: string; endAt: string; label: string }[];
  constructor(
    message: string,
    alternatives: { startAt: string; endAt: string; label: string }[] = []
  ) {
    super(message);
    this.name = 'ScheduleValidationError';
    this.alternatives = alternatives;
  }
}

const APPOINTMENT_INCLUDE = {
  contact: true,
  professional: true,
  service: true,
  unit: true,
  serviceProtocols: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
  },
} as const;

export type FullAppointment = Prisma.AppointmentGetPayload<{
  include: typeof APPOINTMENT_INCLUDE;
}>;

// ============================================================================
// TIMEZONE HELPERS (America/Sao_Paulo = UTC-3)
// ============================================================================

function parseHHMMToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getBrazilDateParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dayOfWeek: number;
  dateStr: string;
  timeStr: string;
} {
  // Convert to America/Sao_Paulo local clock via Intl
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'short',
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  const wkMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const dayOfWeek = wkMap[get('weekday')] ?? date.getUTCDay();
  const dateStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { year, month, day, hour, minute, dayOfWeek, dateStr, timeStr };
}

export function buildBrazilDateTime(dateStr: string, hhmm: string): Date {
  // America/Sao_Paulo is UTC-03:00 (no DST in Brazil since 2019)
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(y, (mo || 1) - 1, d || 1, (h || 0) + 3, mi || 0, 0, 0));
}

export type ProfessionalWithUnitSchedules = Professional & {
  unitSchedules?: (ProfessionalUnitSchedule & { unit?: Unit | null })[];
};

export function resolveUnitHolidayForDate(
  unit: Unit | null | undefined,
  dateStr?: string
): UnitHoliday | null {
  if (!unit || !dateStr) return null;
  const raw = (unit as any).holidays;
  if (!Array.isArray(raw)) return null;
  const found = raw.find(
    (h: any) => h && typeof h === 'object' && String(h.date || '').trim() === dateStr
  );
  if (!found) return null;
  return {
    id: found.id,
    date: String(found.date),
    name: String(found.name || 'Feriado'),
    isOpen: Boolean(found.isOpen),
    open: found.open || undefined,
    close: found.close || undefined,
    breakStart: found.breakStart || undefined,
    breakEnd: found.breakEnd || undefined,
  };
}

function getEffectiveDayHours(
  config: ScheduleConfig,
  professional: ProfessionalWithUnitSchedules | null,
  dayOfWeek: number,
  service?: ScheduleService | null,
  unit?: Unit | null,
  dateStr?: string
): DayHoursConfig & { holidayName?: string } {
  // 0. Unit-specific holiday rules take absolute precedence on that calendar date!
  const holiday = resolveUnitHolidayForDate(unit, dateStr);
  if (holiday) {
    if (!holiday.isOpen) {
      return {
        enabled: false,
        open: '00:00',
        close: '00:00',
        holidayName: holiday.name,
      };
    }
    return {
      enabled: true,
      open: holiday.open || '08:00',
      close: holiday.close || '18:00',
      ...(holiday.breakStart && holiday.breakEnd
        ? { breakStart: holiday.breakStart, breakEnd: holiday.breakEnd }
        : {}),
      holidayName: holiday.name,
    };
  }

  const key = String(dayOfWeek);
  // 1. Service-specific availability rules override store hours
  const svcHours = service?.availabilityRules as BusinessHoursMap | null | undefined;
  if (svcHours && Object.keys(svcHours).length > 0) {
    return svcHours[key] ?? { enabled: false, open: '09:00', close: '17:00' };
  }
  // 2. Professional × Unit specific schedule (supports multi-unit professionals)
  if (professional?.unitSchedules && professional.unitSchedules.length > 0) {
    const matchedUnitSchedule = unit?.id
      ? professional.unitSchedules.find((us) => us.isActive && us.unitId === unit.id)
      : undefined;
    if (matchedUnitSchedule) {
      const uHours = matchedUnitSchedule.workingHours as BusinessHoursMap | null | undefined;
      if (uHours && uHours[key]) {
        return uHours[key];
      }
      return { enabled: false, open: '08:00', close: '18:00' };
    }
    if (unit?.id) {
      // Professional has explicit unit schedules and does NOT work at the requested unit
      return { enabled: false, open: '08:00', close: '18:00' };
    }
  }
  // 3. Professional consolidated working hours
  const profHours = professional?.workingHours as BusinessHoursMap | null | undefined;
  if (profHours && profHours[key]) {
    return profHours[key];
  }
  // 4. Unit-specific business hours
  const unitHours = unit?.businessHours as BusinessHoursMap | null | undefined;
  if (unitHours && Object.keys(unitHours).length > 0 && unitHours[key]) {
    return unitHours[key];
  }
  // 5. Tenant global business hours
  const bizHours = (config.businessHours as unknown as BusinessHoursMap) || DEFAULT_BUSINESS_HOURS;
  return bizHours[key] ?? DEFAULT_BUSINESS_HOURS[key];
}

// ============================================================================
// ENSURE DEFAULTS PER TENANT (Idempotent bootstrap for existing/new tenants)
// ============================================================================

export async function ensureTenantScheduleDefaults(tenantId: string): Promise<{
  config: ScheduleConfig;
  units: Unit[];
  professionals: ProfessionalWithUnitSchedules[];
  services: ScheduleService[];
}> {
  // Fast path: 1 single parallel read roundtrip with ZERO write locks for already-bootstrapped tenants
  const [existingConfig, tenant, existingUnits, existingProfessionals, existingServices] =
    await Promise.all([
      prisma.scheduleConfig.findUnique({ where: { tenantId } }),
      prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { segment: true, whatsappNumber: true, onboardingCompleted: true },
      }),
      prisma.unit.findMany({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } }),
      prisma.professional.findMany({
        where: { tenantId, isActive: true },
        include: { unitSchedules: { where: { isActive: true }, include: { unit: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.scheduleService.findMany({
        where: { tenantId, isActive: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

  if (
    existingConfig &&
    (tenant?.onboardingCompleted === false ||
      (existingUnits.length > 0 && existingProfessionals.length > 0 && existingServices.length > 0))
  ) {
    return {
      config: existingConfig,
      units: existingUnits,
      professionals: existingProfessionals,
      services: existingServices,
    };
  }

  let config: ScheduleConfig;
  if (existingConfig) {
    config = existingConfig;
  } else {
    try {
      config = await prisma.scheduleConfig.upsert({
        where: { tenantId },
        update: {},
        create: {
          tenantId,
          timezone: 'America/Sao_Paulo',
          businessHours: DEFAULT_BUSINESS_HOURS as unknown as Prisma.InputJsonValue,
          minAdvanceMinutes: 30,
          slotIntervalMinutes: 30,
          bufferMinutes: 10,
          maxConcurrentPerSlot: 1,
          allowAiBooking: true,
          allowAiReschedule: true,
          allowAiCancel: true,
          requireCancelAdvanceMinutes: 60,
          reminderHoursBefore: [24, 2],
          reminderMinutesBefore: [1440, 120],
          sendConfirmationWhatsapp: true,
          sendRescheduleWhatsapp: true,
          sendCancelWhatsapp: true,
        },
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        config = await prisma.scheduleConfig.findUniqueOrThrow({ where: { tenantId } });
      } else {
        throw err;
      }
    }
  }

  // While a brand-new tenant has not completed onboarding yet, never pollute its DB with demo defaults
  if (tenant && tenant.onboardingCompleted === false) {
    return {
      config,
      units: existingUnits,
      professionals: existingProfessionals,
      services: existingServices,
    };
  }

  let units = existingUnits;

  if (units.length === 0) {
    const isOdonto = (tenant?.segment || '').toLowerCase().includes('odonto');
    const isImob = (tenant?.segment || '').toLowerCase().includes('imob');

    if (isOdonto) {
      await prisma.unit.createMany({
        data: [
          {
            tenantId,
            name: 'Unidade Jardins',
            address: 'Av. Paulista, 1840 — Jardins, SP',
            phone: '+55 (11) 94002-8922',
          },
          {
            tenantId,
            name: 'Unidade Moema',
            address: 'Al. dos Nhambiquaras, 620 — Moema, SP',
            phone: '+55 (11) 94002-8923',
          },
        ],
      });
    } else if (isImob) {
      await prisma.unit.createMany({
        data: [
          {
            tenantId,
            name: 'Escritório Ipanema',
            address: 'Rua Visconde de Pirajá, 414 — Rio de Janeiro, RJ',
            phone: '+55 (21) 99812-4400',
          },
          {
            tenantId,
            name: 'Escritório Barra da Tijuca',
            address: 'Av. das Américas, 3500 — Rio de Janeiro, RJ',
            phone: '+55 (21) 99812-4401',
          },
        ],
      });
    } else {
      await prisma.unit.create({
        data: {
          tenantId,
          name: 'Unidade Matriz',
          address: 'Sede Principal',
          phone: tenant?.whatsappNumber || '',
        },
      });
    }
    units = await prisma.unit.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
  }

  let professionals: ProfessionalWithUnitSchedules[] = await prisma.professional.findMany({
    where: { tenantId, isActive: true },
    include: { unitSchedules: { where: { isActive: true }, include: { unit: true } } },
    orderBy: { createdAt: 'asc' },
  });

  if (professionals.length === 0) {
    const isOdonto = (tenant?.segment || '').toLowerCase().includes('odonto');
    const isImob = (tenant?.segment || '').toLowerCase().includes('imob');
    const primaryUnit = units[0]?.id ?? null;
    const secondUnit = units[1]?.id ?? primaryUnit;

    if (isOdonto) {
      await prisma.professional.createMany({
        data: [
          {
            tenantId,
            unitId: primaryUnit,
            name: 'Dra. Renata Almeida',
            specialty: 'Odontologia Estética & Lentes',
            color: '#4f46e5',
          },
          {
            tenantId,
            unitId: secondUnit,
            name: 'Dr. Bruno Cavalcanti',
            specialty: 'Implantodontia & Ortodontia',
            color: '#0ea5e9',
          },
        ],
      });
    } else if (isImob) {
      await prisma.professional.createMany({
        data: [
          {
            tenantId,
            unitId: primaryUnit,
            name: 'Roberto Campos',
            specialty: 'Corretor Alto Padrão',
            color: '#4f46e5',
          },
          {
            tenantId,
            unitId: secondUnit,
            name: 'Patrícia Vieira',
            specialty: 'Consultora de Investimentos',
            color: '#10b981',
          },
        ],
      });
    } else {
      await prisma.professional.create({
        data: {
          tenantId,
          unitId: primaryUnit,
          name: 'Equipe Principal',
          specialty: 'Atendimento Especializado',
          color: '#4f46e5',
        },
      });
    }
    professionals = await prisma.professional.findMany({
      where: { tenantId, isActive: true },
      include: { unitSchedules: { where: { isActive: true }, include: { unit: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  let services = await prisma.scheduleService.findMany({
    where: { tenantId, isActive: true },
    orderBy: { createdAt: 'asc' },
  });

  if (services.length === 0) {
    const isOdonto = (tenant?.segment || '').toLowerCase().includes('odonto');
    const isImob = (tenant?.segment || '').toLowerCase().includes('imob');

    if (isOdonto) {
      await prisma.scheduleService.createMany({
        data: [
          {
            tenantId,
            name: 'Avaliação Digital 3D',
            description: 'Escaneamento intraoral 3D e plano de tratamento completo.',
            durationMinutes: 30,
            bufferMinutes: 10,
            price: 250,
            color: '#4f46e5',
          },
          {
            tenantId,
            name: 'Clareamento a Laser',
            description: 'Sessão de clareamento dental a laser de alta performance.',
            durationMinutes: 60,
            bufferMinutes: 15,
            price: 1290,
            color: '#0ea5e9',
          },
          {
            tenantId,
            name: 'Consulta Lentes de Porcelana',
            description: 'Planejamento estético digital do sorriso.',
            durationMinutes: 45,
            bufferMinutes: 15,
            price: 350,
            color: '#8b5cf6',
          },
        ],
      });
    } else if (isImob) {
      await prisma.scheduleService.createMany({
        data: [
          {
            tenantId,
            name: 'Visita Guiada ao Imóvel',
            description: 'Visita presencial exclusiva com corretor especialista.',
            durationMinutes: 60,
            bufferMinutes: 30,
            price: 0,
            color: '#4f46e5',
          },
          {
            tenantId,
            name: 'Reunião de Proposta',
            description: 'Apresentação de condições comerciais e documentação.',
            durationMinutes: 45,
            bufferMinutes: 15,
            price: 0,
            color: '#10b981',
          },
        ],
      });
    } else {
      await prisma.scheduleService.createMany({
        data: [
          {
            tenantId,
            name: 'Consulta Diagnóstica',
            description: 'Atendimento inicial de avaliação e alinhamento.',
            durationMinutes: 45,
            bufferMinutes: 15,
            price: 300,
            color: '#4f46e5',
          },
          {
            tenantId,
            name: 'Reunião de Acompanhamento',
            description: 'Revisão de metas e próximos passos.',
            durationMinutes: 30,
            bufferMinutes: 10,
            price: 0,
            color: '#0ea5e9',
          },
        ],
      });
    }
    services = await prisma.scheduleService.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
    });
  }

  return { config, units, professionals, services };
}

// ============================================================================
// AVAILABILITY ENGINE (Deterministic — Zero AI Hallucination)
// ============================================================================

export interface AvailabilitySlot {
  startAt: string;
  endAt: string;
  label: string;
}

export async function getAvailableSlots(params: {
  tenantId: string;
  date: string; // YYYY-MM-DD (America/Sao_Paulo)
  serviceId?: string | null;
  durationMinutes?: number;
  professionalId?: string | null;
  unitId?: string | null;
  excludeAppointmentId?: string | null;
  ignoreMinAdvance?: boolean;
}): Promise<{
  date: string;
  isOpen: boolean;
  reason?: string;
  durationMinutes: number;
  bufferMinutes: number;
  slots: AvailabilitySlot[];
}> {
  const [existingConfig, service, professional, unit] = await Promise.all([
    prisma.scheduleConfig.findUnique({ where: { tenantId: params.tenantId } }),
    params.serviceId
      ? prisma.scheduleService.findFirst({
          where: { id: params.serviceId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
    params.professionalId
      ? prisma.professional.findFirst({
          where: { id: params.professionalId, tenantId: params.tenantId },
          include: { unitSchedules: { where: { isActive: true }, include: { unit: true } } },
        })
      : Promise.resolve(null),
    params.unitId
      ? prisma.unit.findFirst({
          where: { id: params.unitId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
  ]);
  const config = existingConfig ?? (await ensureTenantScheduleDefaults(params.tenantId)).config;

  const durationMinutes = params.durationMinutes ?? service?.durationMinutes ?? 45;
  const bufferMinutes = service?.bufferMinutes ?? config.bufferMinutes ?? 10;
  const totalOccupiedMinutes = durationMinutes + bufferMinutes;
  const slotStep = Math.max(10, config.slotIntervalMinutes || 30);

  const dayStart = buildBrazilDateTime(params.date, '00:00');
  const dayEnd = buildBrazilDateTime(params.date, '23:59');
  const { dayOfWeek } = getBrazilDateParts(dayStart);

  const effectiveUnit =
    unit ??
    (professional?.unitId
      ? await prisma.unit.findFirst({ where: { id: professional.unitId, tenantId: params.tenantId } })
      : await prisma.unit.findFirst({
          where: { tenantId: params.tenantId, isActive: true },
          orderBy: { createdAt: 'asc' },
        }));

  const dayHours = getEffectiveDayHours(
    config,
    professional,
    dayOfWeek,
    service,
    effectiveUnit,
    params.date
  );
  if (!dayHours.enabled) {
    return {
      date: params.date,
      isOpen: false,
      reason: dayHours.holidayName
        ? `Feriado (${dayHours.holidayName}) — unidade fechada nesta data.`
        : 'Estabelecimento ou profissional não funciona neste dia.',
      durationMinutes,
      bufferMinutes,
      slots: [],
    };
  }

  const openMin = parseHHMMToMinutes(dayHours.open);
  const closeMin = parseHHMMToMinutes(dayHours.close);
  const breakStartMin = dayHours.breakStart ? parseHHMMToMinutes(dayHours.breakStart) : null;
  const breakEndMin = dayHours.breakEnd ? parseHHMMToMinutes(dayHours.breakEnd) : null;

  const [blocks, appointments] = await Promise.all([
    prisma.scheduleBlock.findMany({
      where: {
        tenantId: params.tenantId,
        startAt: { lte: dayEnd },
        endAt: { gte: dayStart },
        AND: [
          params.professionalId
            ? { OR: [{ professionalId: null }, { professionalId: params.professionalId }] }
            : { professionalId: null },
          params.unitId
            ? { OR: [{ unitId: null }, { unitId: params.unitId }] }
            : { unitId: null },
        ],
      },
    }),
    prisma.appointment.findMany({
      where: {
        tenantId: params.tenantId,
        deletedAt: null,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        startAt: { lt: dayEnd },
        endAt: { gt: dayStart },
        ...(params.excludeAppointmentId ? { id: { not: params.excludeAppointmentId } } : {}),
        ...(params.professionalId ? { professionalId: params.professionalId } : {}),
        ...(params.unitId && !params.professionalId ? { unitId: params.unitId } : {}),
      },
      include: { service: true },
    }),
  ]);

  const maxConcurrent = professional
    ? Math.max(1, professional.maxConcurrent)
    : Math.max(1, config.maxConcurrentPerSlot);

  const nowMs = Date.now();
  const minAdvanceMs = params.ignoreMinAdvance
    ? 0
    : Math.max(0, config.minAdvanceMinutes) * 60 * 1000;

  const slots: AvailabilitySlot[] = [];

  for (let m = openMin; m + durationMinutes <= closeMin; m += slotStep) {
    const slotEndMin = m + durationMinutes;

    // Check lunch/break overlap
    if (breakStartMin !== null && breakEndMin !== null) {
      if (m < breakEndMin && slotEndMin > breakStartMin) {
        continue;
      }
    }

    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    const startAt = buildBrazilDateTime(params.date, `${hh}:${mm}`);
    const endAt = new Date(startAt.getTime() + durationMinutes * 60 * 1000);
    const endWithBuffer = new Date(startAt.getTime() + totalOccupiedMinutes * 60 * 1000);

    // Check minimum advance time
    if (startAt.getTime() < nowMs + minAdvanceMs) {
      continue;
    }

    // Check blocks/holidays
    const blocked = blocks.some(
      (b) => startAt.getTime() < b.endAt.getTime() && endAt.getTime() > b.startAt.getTime()
    );
    if (blocked) continue;

    // Check overlapping appointments (including their service buffer)
    const overlappingCount = appointments.filter((appt) => {
      const apptBuffer = appt.service?.bufferMinutes ?? config.bufferMinutes ?? 0;
      const apptEndWithBuffer = appt.endAt.getTime() + apptBuffer * 60 * 1000;
      return startAt.getTime() < apptEndWithBuffer && endWithBuffer.getTime() > appt.startAt.getTime();
    }).length;

    if (overlappingCount < maxConcurrent) {
      slots.push({
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        label: `${hh}:${mm}`,
      });
    }
  }

  return {
    date: params.date,
    isOpen: true,
    durationMinutes,
    bufferMinutes,
    slots,
  };
}

/**
 * High-performance batched multi-day availability lookup.
 * Fetches config/resources in 1 roundtrip and ALL blocks+appointments across the entire window
 * in 1 roundtrip (2 DB roundtrips total instead of up to 80 sequential roundtrips!).
 */
export async function findNextAvailableDates(params: {
  tenantId: string;
  startFromDateStr?: string;
  serviceId?: string | null;
  durationMinutes?: number;
  professionalId?: string | null;
  unitId?: string | null;
  maxDates?: number;
  maxSlotsPerDay?: number;
  maxHorizonDays?: number;
  ignoreMinAdvance?: boolean;
  periodFilter?: 'morning' | 'afternoon' | 'evening' | null;
}): Promise<{ dateStr: string; slots: AvailabilitySlot[] }[]> {
  const maxDates = params.maxDates ?? 3;
  const maxSlotsPerDay = params.maxSlotsPerDay ?? 4;
  const maxHorizonDays = params.maxHorizonDays ?? 14;

  const [existingConfig, service, professional, unit] = await Promise.all([
    prisma.scheduleConfig.findUnique({ where: { tenantId: params.tenantId } }),
    params.serviceId
      ? prisma.scheduleService.findFirst({
          where: { id: params.serviceId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
    params.professionalId
      ? prisma.professional.findFirst({
          where: { id: params.professionalId, tenantId: params.tenantId },
          include: { unitSchedules: { where: { isActive: true }, include: { unit: true } } },
        })
      : Promise.resolve(null),
    params.unitId
      ? prisma.unit.findFirst({
          where: { id: params.unitId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
  ]);
  const config = existingConfig ?? (await ensureTenantScheduleDefaults(params.tenantId)).config;

  const effectiveUnit =
    unit ??
    (professional?.unitSchedules?.[0]?.unit ?? null) ??
    (professional?.unitId
      ? await prisma.unit.findFirst({ where: { id: professional.unitId, tenantId: params.tenantId } })
      : await prisma.unit.findFirst({
          where: { tenantId: params.tenantId, isActive: true },
          orderBy: { createdAt: 'asc' },
        }));

  const durationMinutes = params.durationMinutes ?? service?.durationMinutes ?? 45;
  const bufferMinutes = service?.bufferMinutes ?? config.bufferMinutes ?? 10;
  const totalOccupiedMinutes = durationMinutes + bufferMinutes;
  const slotStep = Math.max(10, config.slotIntervalMinutes || 30);
  const maxConcurrent = professional
    ? Math.max(1, professional.maxConcurrent)
    : Math.max(1, config.maxConcurrentPerSlot);

  const todayParts = getBrazilDateParts(new Date());
  const startDateStr = params.startFromDateStr || todayParts.dateStr;
  const baseMidday = buildBrazilDateTime(startDateStr, '12:00');

  const candidateDates: string[] = [];
  for (let offset = 0; offset < maxHorizonDays; offset++) {
    const probe = new Date(baseMidday.getTime() + offset * 86400000);
    candidateDates.push(getBrazilDateParts(probe).dateStr);
  }

  const windowStart = buildBrazilDateTime(candidateDates[0], '00:00');
  const windowEnd = buildBrazilDateTime(candidateDates[candidateDates.length - 1], '23:59');

  const [blocks, appointments] = await Promise.all([
    prisma.scheduleBlock.findMany({
      where: {
        tenantId: params.tenantId,
        startAt: { lte: windowEnd },
        endAt: { gte: windowStart },
        AND: [
          params.professionalId
            ? { OR: [{ professionalId: null }, { professionalId: params.professionalId }] }
            : { professionalId: null },
          params.unitId
            ? { OR: [{ unitId: null }, { unitId: params.unitId }] }
            : { unitId: null },
        ],
      },
    }),
    prisma.appointment.findMany({
      where: {
        tenantId: params.tenantId,
        deletedAt: null,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        startAt: { lt: windowEnd },
        endAt: { gt: windowStart },
        ...(params.professionalId ? { professionalId: params.professionalId } : {}),
        ...(params.unitId && !params.professionalId ? { unitId: params.unitId } : {}),
      },
      include: { service: true },
    }),
  ]);

  const nowMs = Date.now();
  const minAdvanceMs = params.ignoreMinAdvance
    ? 0
    : Math.max(0, config.minAdvanceMinutes) * 60 * 1000;

  const results: { dateStr: string; slots: AvailabilitySlot[] }[] = [];

  for (const dateStr of candidateDates) {
    if (results.length >= maxDates) break;

    const dayStart = buildBrazilDateTime(dateStr, '00:00');
    const dayEnd = buildBrazilDateTime(dateStr, '23:59');
    const { dayOfWeek } = getBrazilDateParts(dayStart);

    const dayHours = getEffectiveDayHours(
      config,
      professional,
      dayOfWeek,
      service,
      effectiveUnit,
      dateStr
    );
    if (!dayHours.enabled) continue;

    const openMin = parseHHMMToMinutes(dayHours.open);
    const closeMin = parseHHMMToMinutes(dayHours.close);
    const breakStartMin = dayHours.breakStart ? parseHHMMToMinutes(dayHours.breakStart) : null;
    const breakEndMin = dayHours.breakEnd ? parseHHMMToMinutes(dayHours.breakEnd) : null;

    const dayBlocks = blocks.filter(
      (b) => b.startAt.getTime() <= dayEnd.getTime() && b.endAt.getTime() >= dayStart.getTime()
    );
    const dayAppts = appointments.filter(
      (a) => a.startAt.getTime() < dayEnd.getTime() && a.endAt.getTime() > dayStart.getTime()
    );

    const daySlots: AvailabilitySlot[] = [];
    for (let m = openMin; m + durationMinutes <= closeMin; m += slotStep) {
      const slotEndMin = m + durationMinutes;
      if (breakStartMin !== null && breakEndMin !== null) {
        if (m < breakEndMin && slotEndMin > breakStartMin) continue;
      }

      if (params.periodFilter === 'morning' && m >= 12 * 60) continue;
      if (params.periodFilter === 'afternoon' && (m < 12 * 60 || m >= 18 * 60)) continue;
      if (params.periodFilter === 'evening' && m < 17 * 60) continue;

      const hh = String(Math.floor(m / 60)).padStart(2, '0');
      const mm = String(m % 60).padStart(2, '0');
      const startAt = buildBrazilDateTime(dateStr, `${hh}:${mm}`);
      if (startAt.getTime() < nowMs + minAdvanceMs) continue;

      const endAt = new Date(startAt.getTime() + durationMinutes * 60 * 1000);
      const endWithBuffer = new Date(startAt.getTime() + totalOccupiedMinutes * 60 * 1000);

      if (dayBlocks.some((b) => startAt.getTime() < b.endAt.getTime() && endAt.getTime() > b.startAt.getTime())) {
        continue;
      }

      const overlappingCount = dayAppts.filter((appt) => {
        const apptBuffer = appt.service?.bufferMinutes ?? config.bufferMinutes ?? 0;
        const apptEndWithBuffer = appt.endAt.getTime() + apptBuffer * 60 * 1000;
        return startAt.getTime() < apptEndWithBuffer && endWithBuffer.getTime() > appt.startAt.getTime();
      }).length;

      if (overlappingCount < maxConcurrent) {
        daySlots.push({
          startAt: startAt.toISOString(),
          endAt: endAt.toISOString(),
          label: `${hh}:${mm}`,
        });
        if (daySlots.length >= maxSlotsPerDay) break;
      }
    }

    if (daySlots.length > 0) {
      results.push({ dateStr, slots: daySlots });
    }
  }

  return results;
}

export async function findAlternativeSlots(params: {
  tenantId: string;
  aroundDate: Date;
  serviceId?: string | null;
  durationMinutes?: number;
  professionalId?: string | null;
  unitId?: string | null;
  limit?: number;
}): Promise<AvailabilitySlot[]> {
  const limit = params.limit ?? 4;
  const { dateStr } = getBrazilDateParts(params.aroundDate);
  const dates = await findNextAvailableDates({
    tenantId: params.tenantId,
    startFromDateStr: dateStr,
    serviceId: params.serviceId,
    durationMinutes: params.durationMinutes,
    professionalId: params.professionalId,
    unitId: params.unitId,
    maxDates: 5,
    maxSlotsPerDay: limit,
    maxHorizonDays: 6,
  });
  const collected: AvailabilitySlot[] = [];
  for (const d of dates) {
    for (const s of d.slots) {
      collected.push(s);
      if (collected.length >= limit) return collected;
    }
  }
  return collected;
}

// ============================================================================
// CORE TRANSACTIONAL VALIDATION & MUTATIONS (Concurrency-safe via Advisory Lock)
// ============================================================================

async function validateSlotInsideTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    config: ScheduleConfig;
    startAt: Date;
    endAt: Date;
    durationMinutes: number;
    bufferMinutes: number;
    service?: ScheduleService | null;
    professional: Professional | null;
    unitId: string | null;
    excludeAppointmentId?: string;
    ignoreMinAdvance?: boolean;
  }
): Promise<void> {
  const {
    tenantId,
    config,
    startAt,
    endAt,
    durationMinutes,
    bufferMinutes,
    professional,
    unitId,
    excludeAppointmentId,
    ignoreMinAdvance,
  } = params;

  const startParts = getBrazilDateParts(startAt);
  const endParts = getBrazilDateParts(endAt);

  if (endAt.getTime() <= startAt.getTime()) {
    throw new ScheduleValidationError('O horário de término deve ser posterior ao início.');
  }

  if (!ignoreMinAdvance) {
    const minMs = Math.max(0, config.minAdvanceMinutes) * 60 * 1000;
    if (startAt.getTime() < Date.now() + minMs) {
      throw new ScheduleValidationError(
        `O agendamento exige antecedência mínima de ${config.minAdvanceMinutes} minutos.`
      );
    }
  }

  const resolvedUnit = unitId
    ? await tx.unit.findFirst({ where: { id: unitId, tenantId } })
    : await tx.unit.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });

  const dayHours = getEffectiveDayHours(
    config,
    professional,
    startParts.dayOfWeek,
    params.service,
    resolvedUnit,
    startParts.dateStr
  );
  if (!dayHours.enabled) {
    throw new ScheduleValidationError(
      dayHours.holidayName
        ? `Unidade fechada devido ao feriado "${dayHours.holidayName}" nesta data.`
        : 'Não há funcionamento configurado para este dia da semana.'
    );
  }

  const startMin = startParts.hour * 60 + startParts.minute;
  const endMin = endParts.hour * 60 + endParts.minute;
  const openMin = parseHHMMToMinutes(dayHours.open);
  const closeMin = parseHHMMToMinutes(dayHours.close);

  if (startMin < openMin || endMin > closeMin || startParts.dateStr !== endParts.dateStr) {
    throw new ScheduleValidationError(
      `Horário fora do expediente (${dayHours.open} às ${dayHours.close}).`
    );
  }

  if (dayHours.breakStart && dayHours.breakEnd) {
    const bStart = parseHHMMToMinutes(dayHours.breakStart);
    const bEnd = parseHHMMToMinutes(dayHours.breakEnd);
    if (startMin < bEnd && endMin > bStart) {
      throw new ScheduleConflictError(
        `Horário coincide com o intervalo/almoço (${dayHours.breakStart} às ${dayHours.breakEnd}).`
      );
    }
  }

  // Acquire PostgreSQL transactional advisory lock scoped to tenant + resource + date
  // Serializes simultaneous booking attempts to guarantee zero double-booking!
  const lockKey = `foclient:sched:${tenantId}:${professional?.id ?? unitId ?? 'global'}:${startParts.dateStr}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

  // Check holidays/blocks and overlapping active appointments in parallel inside tx
  const dayStart = buildBrazilDateTime(startParts.dateStr, '00:00');
  const dayEnd = buildBrazilDateTime(startParts.dateStr, '23:59');
  const [blockConflict, existingAppts] = await Promise.all([
    tx.scheduleBlock.findFirst({
      where: {
        tenantId,
        startAt: { lt: endAt },
        endAt: { gt: startAt },
        AND: [
          professional
            ? { OR: [{ professionalId: null }, { professionalId: professional.id }] }
            : { professionalId: null },
          unitId ? { OR: [{ unitId: null }, { unitId }] } : { unitId: null },
        ],
      },
    }),
    tx.appointment.findMany({
      where: {
        tenantId,
        deletedAt: null,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        startAt: { lt: dayEnd },
        endAt: { gt: dayStart },
        ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
        ...(professional ? { professionalId: professional.id } : {}),
        ...(!professional && unitId ? { unitId } : {}),
      },
      include: { service: true },
    }),
  ]);

  if (blockConflict) {
    throw new ScheduleConflictError(
      `Horário indisponível devido ao bloqueio "${blockConflict.title}".`
    );
  }

  const endWithBufferMs = endAt.getTime() + bufferMinutes * 60 * 1000;
  const conflicts = existingAppts.filter((appt) => {
    const apptBuffer = appt.service?.bufferMinutes ?? config.bufferMinutes ?? 0;
    const apptEndWithBuffer = appt.endAt.getTime() + apptBuffer * 60 * 1000;
    return startAt.getTime() < apptEndWithBuffer && endWithBufferMs > appt.startAt.getTime();
  });

  const maxConcurrent = professional
    ? Math.max(1, professional.maxConcurrent)
    : Math.max(1, config.maxConcurrentPerSlot);

  if (conflicts.length >= maxConcurrent) {
    throw new ScheduleConflictError(
      'Este horário já está ocupado para o profissional/unidade selecionado.'
    );
  }
}

function serializeAppointment(appt: FullAppointment) {
  const startParts = getBrazilDateParts(appt.startAt);
  const endParts = getBrazilDateParts(appt.endAt);
  const proto = appt.serviceProtocols?.[0] ?? null;
  return {
    id: appt.id,
    tenantId: appt.tenantId,
    contactId: appt.contactId,
    clientName: appt.clientName,
    clientPhone: appt.clientPhone,
    serviceId: appt.serviceId,
    serviceName: appt.serviceName,
    requiresInPersonQuote: Boolean(appt.service?.requiresInPersonQuote),
    servicePrice: appt.service?.price ?? 0,
    professionalId: appt.professionalId,
    professionalName: appt.professional?.name ?? null,
    professionalColor: appt.professional?.color ?? '#4f46e5',
    unitId: appt.unitId,
    unitName: appt.unit?.name ?? null,
    startAt: appt.startAt.toISOString(),
    endAt: appt.endAt.toISOString(),
    date: startParts.dateStr,
    startTime: startParts.timeStr,
    endTime: endParts.timeStr,
    durationMinutes: appt.durationMinutes,
    status: appt.status,
    origin: appt.origin,
    notes: appt.notes ?? '',
    internalNotes: appt.internalNotes ?? '',
    createdByType: appt.createdByType,
    protocolId: proto?.id ?? null,
    protocolCode: proto?.code ?? null,
    protocolQuoteStatus: proto?.quoteStatus ?? null,
    protocolNegotiatedAmount: proto?.negotiatedAmount ?? 0,
    protocolAmountReceived: proto?.amountReceived ?? 0,
    createdAt: appt.createdAt.toISOString(),
    updatedAt: appt.updatedAt.toISOString(),
  };
}

export async function listAppointments(params: {
  tenantId: string;
  startDate?: string;
  endDate?: string;
  professionalId?: string;
  unitId?: string;
  status?: AppointmentStatus;
  origin?: AppointmentOrigin;
  contactId?: string;
  clientPhone?: string;
  includeCancelled?: boolean;
}) {
  const normPhone = params.clientPhone ? normalizePhoneDigits(params.clientPhone) : undefined;
  const last8 = normPhone && normPhone.length >= 8 ? normPhone.slice(-8) : undefined;

  const appointments = await prisma.appointment.findMany({
    where: {
      tenantId: params.tenantId,
      deletedAt: null,
      ...(params.startDate ? { endAt: { gte: buildBrazilDateTime(params.startDate, '00:00') } } : {}),
      ...(params.endDate ? { startAt: { lte: buildBrazilDateTime(params.endDate, '23:59') } } : {}),
      ...(params.professionalId ? { professionalId: params.professionalId } : {}),
      ...(params.unitId ? { unitId: params.unitId } : {}),
      ...(params.status ? { status: params.status } : {}),
      ...(params.origin ? { origin: params.origin } : {}),
      ...(params.contactId ? { contactId: params.contactId } : {}),
      ...(last8 ? { clientPhone: { contains: last8.slice(-4) } } : {}),
      ...(params.includeCancelled === false ? { status: { notIn: ['CANCELLED', 'NO_SHOW'] } } : {}),
    },
    include: APPOINTMENT_INCLUDE,
    orderBy: { startAt: 'asc' },
  });

  // Refine exact phone match if clientPhone filter was provided
  const filtered = last8
    ? appointments.filter((a) => normalizePhoneDigits(a.clientPhone).endsWith(last8))
    : appointments;

  return filtered.map(serializeAppointment);
}

export async function createAppointment(params: {
  tenantId: string;
  contactId?: string | null;
  clientName?: string;
  clientPhone?: string;
  serviceId?: string | null;
  serviceName?: string;
  professionalId?: string | null;
  unitId?: string | null;
  startAt: Date;
  durationMinutes?: number;
  origin?: AppointmentOrigin;
  status?: AppointmentStatus;
  notes?: string;
  internalNotes?: string;
  actor: ScheduleActor;
  ignoreMinAdvance?: boolean;
}) {
  const { config } = await ensureTenantScheduleDefaults(params.tenantId);

  if (params.actor.type === 'AI' && !config.allowAiBooking) {
    throw new ScheduleValidationError(
      'O agendamento automático pela IA está desativado nas configurações desta empresa.'
    );
  }

  const [service, professional, unit, contact] = await Promise.all([
    params.serviceId
      ? prisma.scheduleService.findFirst({
          where: { id: params.serviceId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
    params.professionalId
      ? prisma.professional.findFirst({
          where: { id: params.professionalId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
    params.unitId
      ? prisma.unit.findFirst({
          where: { id: params.unitId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
    params.contactId
      ? prisma.contact.findFirst({
          where: { id: params.contactId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
  ]);

  if (params.professionalId && !professional) {
    throw new ScheduleValidationError('Profissional não encontrado nesta empresa.');
  }
  if (params.unitId && !unit) {
    throw new ScheduleValidationError('Unidade não encontrada nesta empresa.');
  }
  if (params.serviceId && !service) {
    throw new ScheduleValidationError('Serviço não encontrado nesta empresa.');
  }

  const resolvedUnitId = unit?.id ?? professional?.unitId ?? null;
  const durationMinutes = params.durationMinutes ?? service?.durationMinutes ?? 45;
  const bufferMinutes = service?.bufferMinutes ?? config.bufferMinutes ?? 10;
  const endAt = new Date(params.startAt.getTime() + durationMinutes * 60 * 1000);

  const clientName = params.clientName?.trim() || contact?.name || 'Cliente';
  const rawPhone = params.clientPhone?.trim() || contact?.phone || '';
  const clientPhone = rawPhone ? formatPhoneDisplay(rawPhone) : '';
  const serviceName = params.serviceName?.trim() || service?.name || 'Atendimento';

  // Auto-link or create contact by phone so every appointment can carry a unique ServiceProtocol
  let linkedContactId = contact?.id ?? null;
  if (!linkedContactId && rawPhone) {
    const norm = normalizePhoneDigits(rawPhone);
    if (norm) {
      const found = await prisma.contact.findFirst({
        where: { tenantId: params.tenantId, phoneNormalized: norm },
      });
      if (found) {
        linkedContactId = found.id;
      } else {
        const autoContact = await prisma.contact.create({
          data: {
            tenantId: params.tenantId,
            name: clientName,
            phone: clientPhone || rawPhone,
            phoneNormalized: norm,
            origin: params.actor.type === 'AI' ? 'WhatsApp Direto' : 'Agenda',
            stage: 'qualificado_ia',
            lgpdConsent: true,
            lgpdConsentAt: new Date(),
            lgpdStatus: 'ativo',
          },
        });
        linkedContactId = autoContact.id;
      }
    }
  }

  let created: FullAppointment;
  try {
    created = await prisma.$transaction(async (tx) => {
      await validateSlotInsideTx(tx, {
        tenantId: params.tenantId,
        config,
        startAt: params.startAt,
        endAt,
        durationMinutes,
        bufferMinutes,
        service,
        professional,
        unitId: resolvedUnitId,
        ignoreMinAdvance: params.ignoreMinAdvance ?? params.actor.type !== 'AI',
      });

      const appt = await tx.appointment.create({
        data: {
          tenantId: params.tenantId,
          contactId: linkedContactId,
          clientName,
          clientPhone,
          serviceId: service?.id ?? null,
          serviceName,
          professionalId: professional?.id ?? null,
          unitId: resolvedUnitId,
          startAt: params.startAt,
          endAt,
          durationMinutes,
          status: params.status ?? 'SCHEDULED',
          origin: params.origin ?? (params.actor.type === 'AI' ? 'AI' : 'MANUAL'),
          notes: params.notes ?? null,
          internalNotes: params.internalNotes ?? null,
          createdByType: params.actor.type,
          createdByUserId: params.actor.userId ?? null,
        },
        include: APPOINTMENT_INCLUDE,
      });

      await tx.appointmentAudit.create({
        data: {
          tenantId: params.tenantId,
          appointmentId: appt.id,
          actorType: params.actor.type,
          actorUserId: params.actor.userId ?? null,
          actorName: params.actor.name,
          action: 'CREATED',
          newData: serializeAppointment(appt) as unknown as Prisma.InputJsonValue,
        },
      });

      return appt;
    }, { maxWait: 10000, timeout: 20000 });
  } catch (err) {
    if (
      (err instanceof ScheduleConflictError || err instanceof ScheduleValidationError) &&
      err.alternatives.length === 0
    ) {
      const alternatives = await findAlternativeSlots({
        tenantId: params.tenantId,
        aroundDate: params.startAt,
        serviceId: service?.id ?? null,
        durationMinutes,
        professionalId: professional?.id ?? null,
        unitId: resolvedUnitId,
        limit: 4,
      }).catch(() => []);
      if (err instanceof ScheduleConflictError) {
        throw new ScheduleConflictError(err.message, alternatives);
      }
      throw new ScheduleValidationError(err.message, alternatives);
    }
    throw err;
  }

  // Run post-commit side effects in parallel (audit, protocol, confirmation notification & reminders)
  const [, protoResult] = await Promise.allSettled([
    recordAuditLog({
      tenantId: params.tenantId,
      userId: params.actor.userId ?? null,
      action: 'APPOINTMENT_CREATED',
      entity: 'appointments',
      entityId: created.id,
      metadata: {
        actorType: params.actor.type,
        clientName: created.clientName,
        serviceName: created.serviceName,
        startAt: created.startAt.toISOString(),
        origin: created.origin,
      },
      ipAddress: params.actor.ipAddress ?? null,
    }),
    linkedContactId
      ? createOrReuseProtocolForAppointment({
          tenantId: params.tenantId,
          contactId: linkedContactId,
          appointmentId: created.id,
          serviceId: service?.id ?? null,
          serviceName: created.serviceName,
          professionalId: professional?.id ?? null,
          assignedUserId: professional?.userId ?? params.actor.userId ?? null,
          isInPersonQuote: Boolean(service?.requiresInPersonQuote),
          quotedAmount: service?.requiresInPersonQuote ? 0 : service?.price ?? 0,
          notes: params.notes ?? '',
          actorUserId: params.actor.userId ?? null,
        }).catch((err) => {
          console.warn('[Schedule] Protocol auto-create warning:', err);
          return null;
        })
      : Promise.resolve(null),
    triggerImmediateAppointmentNotification({
      tenantId: params.tenantId,
      appointment: created,
      type: 'CONFIRMATION',
      config,
    }),
    scheduleAppointmentReminders({
      tenantId: params.tenantId,
      appointment: created,
      config,
    }),
  ]);
  const createdProtocol = protoResult.status === 'fulfilled' ? protoResult.value : null;

  const dto = {
    ...serializeAppointment(created),
    ...(createdProtocol
      ? {
          protocolId: createdProtocol.id,
          protocolCode: createdProtocol.code,
          protocolQuoteStatus: createdProtocol.quoteStatus,
          protocolNegotiatedAmount: createdProtocol.negotiatedAmount,
          protocolAmountReceived: createdProtocol.amountReceived,
        }
      : {}),
  };
  emitToTenant(params.tenantId, 'schedule:updated', {
    tenantId: params.tenantId,
    action: 'CREATED',
    appointment: dto,
  });

  if (linkedContactId) {
    void emitAutomationEvent({
      tenantId: params.tenantId,
      triggerType: 'APPOINTMENT_CREATED',
      contactId: linkedContactId,
      eventId: `appt-created:${created.id}`,
      payload: {
        appointmentId: created.id,
        serviceName: created.serviceName,
        startAt: created.startAt.toISOString(),
      },
    });
  }

  return dto;
}

export async function updateAppointment(params: {
  tenantId: string;
  appointmentId: string;
  contactId?: string | null;
  clientName?: string;
  clientPhone?: string;
  serviceId?: string | null;
  serviceName?: string;
  professionalId?: string | null;
  unitId?: string | null;
  startAt?: Date;
  durationMinutes?: number;
  status?: AppointmentStatus;
  notes?: string;
  internalNotes?: string;
  actor: ScheduleActor;
  ignoreMinAdvance?: boolean;
}) {
  const { config } = await ensureTenantScheduleDefaults(params.tenantId);

  const existing = await prisma.appointment.findFirst({
    where: { id: params.appointmentId, tenantId: params.tenantId, deletedAt: null },
    include: APPOINTMENT_INCLUDE,
  });

  if (!existing) {
    throw new ScheduleValidationError('Compromisso não encontrado nesta empresa.');
  }

  const isTimeChanged =
    params.startAt !== undefined && params.startAt.getTime() !== existing.startAt.getTime();
  const isResourceChanged =
    (params.professionalId !== undefined && params.professionalId !== existing.professionalId) ||
    (params.unitId !== undefined && params.unitId !== existing.unitId) ||
    (params.serviceId !== undefined && params.serviceId !== existing.serviceId) ||
    (params.durationMinutes !== undefined && params.durationMinutes !== existing.durationMinutes);

  if (params.actor.type === 'AI' && isTimeChanged && !config.allowAiReschedule) {
    throw new ScheduleValidationError(
      'O reagendamento automático pela IA está desativado nas configurações desta empresa.'
    );
  }

  const targetServiceId =
    params.serviceId !== undefined ? params.serviceId : existing.serviceId;
  const targetProfId =
    params.professionalId !== undefined ? params.professionalId : existing.professionalId;
  const targetUnitId = params.unitId !== undefined ? params.unitId : existing.unitId;

  const [service, professional, unit] = await Promise.all([
    targetServiceId
      ? prisma.scheduleService.findFirst({
          where: { id: targetServiceId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
    targetProfId
      ? prisma.professional.findFirst({
          where: { id: targetProfId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
    targetUnitId
      ? prisma.unit.findFirst({
          where: { id: targetUnitId, tenantId: params.tenantId },
        })
      : Promise.resolve(null),
  ]);

  const nextStartAt = params.startAt ?? existing.startAt;
  const nextDuration =
    params.durationMinutes ??
    (params.serviceId && service ? service.durationMinutes : existing.durationMinutes);
  const nextEndAt = new Date(nextStartAt.getTime() + nextDuration * 60 * 1000);
  const bufferMinutes = service?.bufferMinutes ?? config.bufferMinutes ?? 10;

  const previousDto = serializeAppointment(existing);
  const auditAction: AppointmentAuditAction = isTimeChanged
    ? 'RESCHEDULED'
    : params.status && params.status !== existing.status && !isResourceChanged
      ? 'STATUS_CHANGED'
      : 'UPDATED';

  let updated: FullAppointment;
  try {
    updated = await prisma.$transaction(async (tx) => {
      if (
        (isTimeChanged || isResourceChanged) &&
        (params.status ?? existing.status) !== 'CANCELLED' &&
        (params.status ?? existing.status) !== 'NO_SHOW'
      ) {
        await validateSlotInsideTx(tx, {
          tenantId: params.tenantId,
          config,
          startAt: nextStartAt,
          endAt: nextEndAt,
          durationMinutes: nextDuration,
          bufferMinutes,
          service,
          professional,
          unitId: unit?.id ?? professional?.unitId ?? null,
          excludeAppointmentId: existing.id,
          ignoreMinAdvance: params.ignoreMinAdvance ?? params.actor.type !== 'AI',
        });
      }

      const appt = await tx.appointment.update({
        where: { id: existing.id },
        data: {
          contactId: params.contactId !== undefined ? params.contactId : existing.contactId,
          clientName: params.clientName?.trim() || existing.clientName,
          clientPhone: params.clientPhone
            ? formatPhoneDisplay(params.clientPhone)
            : existing.clientPhone,
          serviceId: service?.id ?? null,
          serviceName:
            params.serviceName?.trim() ||
            (params.serviceId && service ? service.name : existing.serviceName),
          professionalId: professional?.id ?? null,
          unitId: unit?.id ?? professional?.unitId ?? null,
          startAt: nextStartAt,
          endAt: nextEndAt,
          durationMinutes: nextDuration,
          status: params.status ?? existing.status,
          notes: params.notes !== undefined ? params.notes : existing.notes,
          internalNotes:
            params.internalNotes !== undefined ? params.internalNotes : existing.internalNotes,
        },
        include: APPOINTMENT_INCLUDE,
      });

      await tx.appointmentAudit.create({
        data: {
          tenantId: params.tenantId,
          appointmentId: appt.id,
          actorType: params.actor.type,
          actorUserId: params.actor.userId ?? null,
          actorName: params.actor.name,
          action: auditAction,
          previousData: previousDto as unknown as Prisma.InputJsonValue,
          newData: serializeAppointment(appt) as unknown as Prisma.InputJsonValue,
        },
      });

      return appt;
    }, { maxWait: 10000, timeout: 20000 });
  } catch (err) {
    if (
      (err instanceof ScheduleConflictError || err instanceof ScheduleValidationError) &&
      err.alternatives.length === 0
    ) {
      const alternatives = await findAlternativeSlots({
        tenantId: params.tenantId,
        aroundDate: nextStartAt,
        serviceId: service?.id ?? null,
        durationMinutes: nextDuration,
        professionalId: professional?.id ?? null,
        unitId: unit?.id ?? professional?.unitId ?? null,
        limit: 4,
      }).catch(() => []);
      if (err instanceof ScheduleConflictError) {
        throw new ScheduleConflictError(err.message, alternatives);
      }
      throw new ScheduleValidationError(err.message, alternatives);
    }
    throw err;
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actor.userId ?? null,
    action: `APPOINTMENT_${auditAction}`,
    entity: 'appointments',
    entityId: updated.id,
    metadata: {
      actorType: params.actor.type,
      previousStartAt: existing.startAt.toISOString(),
      newStartAt: updated.startAt.toISOString(),
      status: updated.status,
    },
    ipAddress: params.actor.ipAddress ?? null,
  });

  if (isTimeChanged) {
    await Promise.allSettled([
      triggerImmediateAppointmentNotification({
        tenantId: params.tenantId,
        appointment: updated,
        type: 'RESCHEDULE',
        config,
      }),
      scheduleAppointmentReminders({
        tenantId: params.tenantId,
        appointment: updated,
        config,
      }),
    ]);
  }

  if (
    params.status &&
    params.status !== existing.status &&
    (params.status === 'COMPLETED' || params.status === 'NO_SHOW')
  ) {
    await triggerProactivePostStatusNotification({
      tenantId: params.tenantId,
      appointment: updated,
      newStatus: params.status,
      config,
    }).catch(() => {});
  }

  const dto = serializeAppointment(updated);
  emitToTenant(params.tenantId, 'schedule:updated', {
    tenantId: params.tenantId,
    action: auditAction,
    appointment: dto,
  });

  return dto;
}

export async function cancelAppointment(params: {
  tenantId: string;
  appointmentId: string;
  reason?: string;
  actor: ScheduleActor;
}) {
  const { config } = await ensureTenantScheduleDefaults(params.tenantId);

  if (params.actor.type === 'AI' && !config.allowAiCancel) {
    throw new ScheduleValidationError(
      'O cancelamento automático pela IA está desativado nas configurações desta empresa.'
    );
  }

  const existing = await prisma.appointment.findFirst({
    where: { id: params.appointmentId, tenantId: params.tenantId, deletedAt: null },
    include: APPOINTMENT_INCLUDE,
  });

  if (!existing) {
    throw new ScheduleValidationError('Compromisso não encontrado nesta empresa.');
  }

  if (params.actor.type === 'AI' && config.requireCancelAdvanceMinutes > 0) {
    const diffMin = (existing.startAt.getTime() - Date.now()) / 60000;
    if (diffMin < config.requireCancelAdvanceMinutes && diffMin > 0) {
      throw new ScheduleValidationError(
        `Cancelamentos automáticos exigem no mínimo ${config.requireCancelAdvanceMinutes} minutos de antecedência. Vou transferir para nossa equipe ajudar você.`
      );
    }
  }

  const previousDto = serializeAppointment(existing);
  const nextInternalNotes = params.reason
    ? `${existing.internalNotes ? existing.internalNotes + '\n' : ''}[Cancelado] ${params.reason}`
    : existing.internalNotes;

  const updated = await prisma.$transaction(async (tx) => {
    const appt = await tx.appointment.update({
      where: { id: existing.id },
      data: {
        status: 'CANCELLED',
        internalNotes: nextInternalNotes,
      },
      include: APPOINTMENT_INCLUDE,
    });

    await tx.appointmentAudit.create({
      data: {
        tenantId: params.tenantId,
        appointmentId: appt.id,
        actorType: params.actor.type,
        actorUserId: params.actor.userId ?? null,
        actorName: params.actor.name,
        action: 'CANCELLED',
        previousData: previousDto as unknown as Prisma.InputJsonValue,
        newData: serializeAppointment(appt) as unknown as Prisma.InputJsonValue,
      },
    });

    return appt;
  });

  await Promise.allSettled([
    recordAuditLog({
      tenantId: params.tenantId,
      userId: params.actor.userId ?? null,
      action: 'APPOINTMENT_CANCELLED',
      entity: 'appointments',
      entityId: updated.id,
      metadata: { actorType: params.actor.type, reason: params.reason ?? null },
      ipAddress: params.actor.ipAddress ?? null,
    }),
    triggerImmediateAppointmentNotification({
      tenantId: params.tenantId,
      appointment: updated,
      type: 'CANCELLATION',
      config,
    }),
    scheduleAppointmentReminders({
      tenantId: params.tenantId,
      appointment: updated,
      config,
    }),
    config.aiProactiveWaitlistOffer !== false
      ? import('./waitlist.service').then(({ offerCancelledSlotToWaitlist }) =>
          offerCancelledSlotToWaitlist({
            tenantId: params.tenantId,
            sourceAppointmentId: updated.id,
            slotStartAt: updated.startAt,
            slotEndAt: updated.endAt,
            serviceId: updated.serviceId,
            serviceName: updated.serviceName,
            professionalId: updated.professionalId,
            unitId: updated.unitId,
          })
        )
      : Promise.resolve(),
  ]);

  const dto = serializeAppointment(updated);
  emitToTenant(params.tenantId, 'schedule:updated', {
    tenantId: params.tenantId,
    action: 'CANCELLED',
    appointment: dto,
  });

  return dto;
}

export async function softDeleteAppointment(params: {
  tenantId: string;
  appointmentId: string;
  reason?: string;
  actor: ScheduleActor;
}) {
  const existing = await prisma.appointment.findFirst({
    where: { id: params.appointmentId, tenantId: params.tenantId, deletedAt: null },
    include: APPOINTMENT_INCLUDE,
  });

  if (!existing) {
    throw new ScheduleValidationError('Compromisso não encontrado nesta empresa.');
  }

  const previousDto = serializeAppointment(existing);

  await prisma.$transaction(async (tx) => {
    await tx.appointment.update({
      where: { id: existing.id },
      data: {
        deletedAt: new Date(),
        status: 'CANCELLED',
      },
    });

    await tx.appointmentNotification.deleteMany({
      where: {
        tenantId: params.tenantId,
        appointmentId: existing.id,
        status: 'PENDING',
      },
    });

    await tx.appointmentAudit.create({
      data: {
        tenantId: params.tenantId,
        appointmentId: existing.id,
        actorType: params.actor.type,
        actorUserId: params.actor.userId ?? null,
        actorName: params.actor.name,
        action: 'DELETED',
        previousData: previousDto as unknown as Prisma.InputJsonValue,
        newData: { deletedAt: new Date().toISOString(), reason: params.reason ?? 'Exclusão manual' },
      },
    });
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    userId: params.actor.userId ?? null,
    action: 'APPOINTMENT_DELETED',
    entity: 'appointments',
    entityId: existing.id,
    metadata: {
      actorType: params.actor.type,
      clientName: existing.clientName,
      startAt: existing.startAt.toISOString(),
      reason: params.reason ?? 'Exclusão manual pelo painel',
    },
    ipAddress: params.actor.ipAddress ?? null,
  });

  emitToTenant(params.tenantId, 'schedule:updated', {
    tenantId: params.tenantId,
    action: 'DELETED',
    appointmentId: existing.id,
  });

  return { ok: true, id: existing.id };
}

// ============================================================================
// BLOCK IMPACT PREVIEW & AFFECTED CLIENTS RESCHEDULE NOTIFICATION
// ============================================================================

export async function previewBlockImpact(params: {
  tenantId: string;
  startAt: Date;
  endAt: Date;
  professionalId?: string | null;
  unitId?: string | null;
}) {
  const affected = await prisma.appointment.findMany({
    where: {
      tenantId: params.tenantId,
      deletedAt: null,
      status: { notIn: ['CANCELLED', 'NO_SHOW', 'COMPLETED'] },
      startAt: { lt: params.endAt },
      endAt: { gt: params.startAt },
      ...(params.professionalId ? { professionalId: params.professionalId } : {}),
      ...(params.unitId ? { unitId: params.unitId } : {}),
    },
    include: APPOINTMENT_INCLUDE,
    orderBy: { startAt: 'asc' },
  });

  return {
    affectedCount: affected.length,
    affectedAppointments: affected.map(serializeAppointment),
  };
}

export async function notifyAffectedAppointmentsByBlock(params: {
  tenantId: string;
  blockId: string;
  appointmentIds: string[];
  customMessage?: string;
}) {
  const [tenant, block] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: params.tenantId } }),
    prisma.scheduleBlock.findFirst({
      where: { id: params.blockId, tenantId: params.tenantId },
    }),
  ]);

  if (!block) {
    throw new ScheduleValidationError('Bloqueio não encontrado nesta empresa.');
  }

  const appointments = await prisma.appointment.findMany({
    where: {
      tenantId: params.tenantId,
      id: { in: params.appointmentIds },
      deletedAt: null,
    },
    include: APPOINTMENT_INCLUDE,
  });

  const provider = await whatsAppManager.getProviderForTenant(params.tenantId);
  const results: { appointmentId: string; clientName: string; status: string }[] = [];

  for (const appt of appointments) {
    if (!appt.clientPhone) continue;
    if (appt.contact && (appt.contact.lgpdStatus !== 'ativo' || !appt.contact.lgpdConsent)) {
      results.push({ appointmentId: appt.id, clientName: appt.clientName, status: 'SKIPPED_NO_CONSENT' });
      continue;
    }

    const alts = await findAlternativeSlots({
      tenantId: params.tenantId,
      aroundDate: new Date(block.endAt.getTime() + 60 * 60 * 1000),
      serviceId: appt.serviceId,
      professionalId: appt.professionalId,
      unitId: appt.unitId,
      limit: 3,
    });

    const altsLines =
      alts.length > 0
        ? `\n\nHorários alternativos disponíveis:\n${alts
            .map((a, idx) => {
              const p = getBrazilDateParts(new Date(a.startAt));
              const brDate = `${String(p.day).padStart(2, '0')}/${String(p.month).padStart(2, '0')}`;
              return `${idx + 1}. ${brDate} às ${a.label}`;
            })
            .join('\n')}\n\nResponda com o número ou horário que preferir para reagendarmos!`
        : '\n\nResponda por aqui qual nova data e horário ficam melhores para você!';

    const msgText =
      params.customMessage?.trim() ||
      `Olá, ${appt.clientName}! Houve uma alteração na agenda da ${tenant?.name ?? 'empresa'} (${block.title}) que impactou seu atendimento de *${appt.serviceName}*.${altsLines}`;

    let status: 'SENT' | 'FAILED' = 'FAILED';
    let errMsg: string | null = null;
    try {
      const sent = await provider.sendText(params.tenantId, appt.clientPhone, msgText);
      const delivered = !sent.deliveredVia.includes('desconectado');
      status = delivered ? 'SENT' : 'FAILED';
      errMsg = delivered ? null : 'WhatsApp desconectado no momento do disparo.';
    } catch (e: any) {
      status = 'FAILED';
      errMsg = e?.message || 'Erro no envio WhatsApp';
    }

    const dedupeKey = `${appt.id}:BLOCK_RESCHEDULE:${block.id}`;
    await prisma.appointmentNotification.upsert({
      where: { dedupeKey },
      update: { status, sentAt: status === 'SENT' ? new Date() : null, errorMessage: errMsg },
      create: {
        tenantId: params.tenantId,
        appointmentId: appt.id,
        type: 'UPDATE',
        scheduledFor: new Date(),
        sentAt: status === 'SENT' ? new Date() : null,
        status,
        recipientPhone: appt.clientPhone,
        messagePreview: msgText,
        errorMessage: errMsg,
        dedupeKey,
      },
    });

    results.push({ appointmentId: appt.id, clientName: appt.clientName, status });
  }

  return { notifiedCount: results.length, results };
}
