import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { whatsAppManager } from '../providers/whatsapp/WhatsAppManager';
import {
  cancelAppointment,
  createAppointment,
  updateAppointment,
} from './schedule.service';

function normalizePhoneDigits(phone?: string | null): string {
  return (phone ?? '').replace(/\D/g, '');
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function formatDateTimeBR(date: Date, timezone = 'America/Sao_Paulo') {
  const dateStr = date.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: timezone,
  });
  const timeStr = date.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  });
  return { dateStr, timeStr };
}

const WAITLIST_OFFER_TTL_MINUTES = 60;
const WAITLIST_QUIET_START_MINUTES = 22 * 60; // 22:00
const WAITLIST_QUIET_END_MINUTES = 7 * 60; // 07:00

function getCurrentTimeMinutesInTimezone(timezone = 'America/Sao_Paulo'): number {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

export function normalizeNotifyUntilTime(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = normalizeText(raw);
  if (
    !trimmed ||
    /\b(qualquer|sem limite|tanto faz|nao importa|livre|sempre|todos|toda hora)\b/.test(trimmed)
  ) {
    return null;
  }

  // Matches "17:30", "17h30", "17h", "17 horas", "ate 17", "17"
  const match =
    trimmed.match(/\b(\d{1,2})\s*[:h]\s*(\d{2})\b/) ||
    trimmed.match(/\b(\d{1,2})\s*(?:h|hs|hrs|hora|horas)\b/) ||
    trimmed.match(/(?:ate(?:\s+as)?\s+)(\d{1,2})(?:\b|$)/) ||
    trimmed.match(/^(\d{1,2})$/);

  if (!match) return null;
  const hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  if (Number.isNaN(hour) || Number.isNaN(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function parseTimeHHMMToMinutes(hhmm?: string | null): number | null {
  const normalized = normalizeNotifyUntilTime(hhmm);
  if (!normalized) return null;
  const [h, m] = normalized.split(':').map(Number);
  return h * 60 + m;
}

function isWithinWaitlistQuietHours(timezone = 'America/Sao_Paulo'): boolean {
  const nowMin = getCurrentTimeMinutesInTimezone(timezone);
  return nowMin >= WAITLIST_QUIET_START_MINUTES || nowMin < WAITLIST_QUIET_END_MINUTES;
}

export async function listWaitlistEntries(tenantId: string, status?: string) {
  return prisma.waitlistEntry.findMany({
    where: {
      tenantId,
      ...(status ? { status } : {}),
    },
    include: {
      offers: {
        orderBy: { createdAt: 'desc' },
        take: 3,
      },
    },
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
  });
}

export async function addToWaitlist(params: {
  tenantId: string;
  contactId?: string | null;
  clientName: string;
  clientPhone: string;
  serviceId?: string | null;
  serviceName: string;
  professionalId?: string | null;
  unitId?: string | null;
  preferredDate?: string | null;
  preferredPeriod?: string | null;
  preferredTime?: string | null;
  notifyUntilTime?: string | null;
  priority?: number;
  notes?: string | null;
}) {
  const normalizedNotifyUntil = normalizeNotifyUntilTime(params.notifyUntilTime);

  const existing = await prisma.waitlistEntry.findFirst({
    where: {
      tenantId: params.tenantId,
      clientPhone: params.clientPhone,
      serviceName: params.serviceName,
      status: { in: ['WAITING', 'OFFERED'] },
    },
  });

  if (existing) {
    if (params.notifyUntilTime !== undefined && existing.notifyUntilTime !== normalizedNotifyUntil) {
      return prisma.waitlistEntry.update({
        where: { id: existing.id },
        data: { notifyUntilTime: normalizedNotifyUntil },
      });
    }
    return existing;
  }

  const entry = await prisma.waitlistEntry.create({
    data: {
      tenantId: params.tenantId,
      contactId: params.contactId ?? null,
      clientName: params.clientName.trim(),
      clientPhone: params.clientPhone.trim(),
      serviceId: params.serviceId ?? null,
      serviceName: params.serviceName.trim(),
      professionalId: params.professionalId ?? null,
      unitId: params.unitId ?? null,
      preferredDate: params.preferredDate ?? null,
      preferredPeriod: params.preferredPeriod ?? 'QUALQUER',
      preferredTime: params.preferredTime ?? null,
      notifyUntilTime: normalizedNotifyUntil,
      priority: params.priority ?? 0,
      notes: params.notes ?? '',
      status: 'WAITING',
    },
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    action: 'WAITLIST_ADDED',
    entity: 'waitlist_entries',
    entityId: entry.id,
    metadata: {
      clientName: entry.clientName,
      serviceName: entry.serviceName,
      priority: entry.priority,
    },
  });

  emitToTenant(params.tenantId, 'waitlist:updated', {
    tenantId: params.tenantId,
    action: 'CREATED',
    entryId: entry.id,
  });

  return entry;
}

export async function cancelWaitlistEntry(tenantId: string, entryId: string) {
  const existing = await prisma.waitlistEntry.findFirst({
    where: { id: entryId, tenantId },
  });
  if (!existing) return null;

  const updated = await prisma.waitlistEntry.update({
    where: { id: existing.id },
    data: { status: 'CANCELLED' },
  });

  emitToTenant(tenantId, 'waitlist:updated', {
    tenantId,
    action: 'CANCELLED',
    entryId: updated.id,
  });

  return updated;
}

/**
 * Triggered automatically whenever an appointment is cancelled (or declined via reminder).
 * Finds eligible waiting clients in the same tenant, prioritizes by priority & FIFO,
 * and dispatches a structured WhatsApp slot-recovery offer with expiration.
 */
export async function offerCancelledSlotToWaitlist(params: {
  tenantId: string;
  sourceAppointmentId?: string | null;
  slotStartAt: Date;
  slotEndAt: Date;
  serviceId?: string | null;
  serviceName?: string | null;
  professionalId?: string | null;
  unitId?: string | null;
  excludeEntryIds?: string[];
}): Promise<{ offered: boolean; offerId?: string; entryId?: string; clientName?: string }> {
  if (params.slotStartAt.getTime() <= Date.now() + 15 * 60 * 1000) {
    return { offered: false };
  }

  const scheduleConfig = await prisma.scheduleConfig.findUnique({
    where: { tenantId: params.tenantId },
    select: { timezone: true },
  });
  const timezone = scheduleConfig?.timezone || 'America/Sao_Paulo';

  // Bloqueio noturno: não disparar ofertas de encaixe após 22:00 nem antes de 07:00
  if (isWithinWaitlistQuietHours(timezone)) {
    return { offered: false };
  }

  const nowMinutes = getCurrentTimeMinutesInTimezone(timezone);

  // Expire any stale PENDING offers first
  await prisma.waitlistOffer.updateMany({
    where: {
      tenantId: params.tenantId,
      status: 'PENDING',
      expiresAt: { lt: new Date() },
    },
    data: { status: 'EXPIRED' },
  });

  const candidates = await prisma.waitlistEntry.findMany({
    where: {
      tenantId: params.tenantId,
      status: 'WAITING',
      ...(params.excludeEntryIds && params.excludeEntryIds.length > 0
        ? { id: { notIn: params.excludeEntryIds } }
        : {}),
      ...(params.serviceId
        ? { OR: [{ serviceId: params.serviceId }, { serviceId: null }] }
        : {}),
      ...(params.professionalId
        ? { OR: [{ professionalId: params.professionalId }, { professionalId: null }] }
        : {}),
    },
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
    take: 25,
  });

  if (candidates.length === 0) {
    return { offered: false };
  }

  for (const candidate of candidates) {
    // Camada 2: respeita horário limite de notificação do paciente (ex.: "até 17:00")
    const notifyLimitMinutes = parseTimeHHMMToMinutes(candidate.notifyUntilTime);
    if (notifyLimitMinutes !== null && nowMinutes > notifyLimitMinutes) {
      continue;
    }

    if (candidate.contactId) {
      const contact = await prisma.contact.findUnique({ where: { id: candidate.contactId } });
      if (
        contact &&
        (contact.lgpdConsent === false ||
          contact.lgpdStatus === 'opt_out' ||
          contact.lgpdStatus === 'anonimizado')
      ) {
        continue;
      }
    }

    const alreadyOffered = await prisma.waitlistOffer.findFirst({
      where: {
        tenantId: params.tenantId,
        waitlistEntryId: candidate.id,
        offeredStartAt: params.slotStartAt,
      },
    });
    if (alreadyOffered) continue;

    const tenant = await prisma.tenant.findUnique({ where: { id: params.tenantId } });
    const tenantName = tenant?.name ?? 'FOCLIENT';
    const { dateStr, timeStr } = formatDateTimeBR(params.slotStartAt, timezone);
    const serviceLabel = params.serviceName || candidate.serviceName;

    const expiresAt = new Date(Date.now() + WAITLIST_OFFER_TTL_MINUTES * 60 * 1000);
    const { timeStr: expiresTimeStr } = formatDateTimeBR(expiresAt, timezone);
    const offer = await prisma.waitlistOffer.create({
      data: {
        tenantId: params.tenantId,
        waitlistEntryId: candidate.id,
        sourceAppointmentId: params.sourceAppointmentId ?? null,
        offeredStartAt: params.slotStartAt,
        offeredEndAt: params.slotEndAt,
        professionalId: params.professionalId ?? candidate.professionalId ?? null,
        unitId: params.unitId ?? candidate.unitId ?? null,
        status: 'PENDING',
        expiresAt,
      },
    });

    await prisma.waitlistEntry.update({
      where: { id: candidate.id },
      data: { status: 'OFFERED' },
    });

    const msg =
      `⚡ *Vaga de Encaixe Liberada — ${tenantName}*\n` +
      `Olá, ${candidate.clientName}! Acabou de surgir um horário disponível para *${serviceLabel}*:\n` +
      `📅 Data: *${dateStr}* às *${timeStr}*\n\n` +
      `Você gostaria de ficar com este horário? *(Responda até às ${expiresTimeStr} — validade de 1 hora)*\n` +
      `1. Sim, quero esse encaixe\n` +
      `2. Não, manter na fila de espera`;

    try {
      const provider = await whatsAppManager.getProviderForTenant(params.tenantId);
      await provider.sendText(params.tenantId, candidate.clientPhone, msg);
    } catch {
      // Persisted in DB even if WhatsApp socket is offline
    }

    await recordAuditLog({
      tenantId: params.tenantId,
      action: 'WAITLIST_OFFER_SENT',
      entity: 'waitlist_offers',
      entityId: offer.id,
      metadata: {
        waitlistEntryId: candidate.id,
        clientName: candidate.clientName,
        offeredStartAt: params.slotStartAt.toISOString(),
      },
    });

    emitToTenant(params.tenantId, 'waitlist:updated', {
      tenantId: params.tenantId,
      action: 'OFFER_SENT',
      offerId: offer.id,
      entryId: candidate.id,
    });

    return {
      offered: true,
      offerId: offer.id,
      entryId: candidate.id,
      clientName: candidate.clientName,
    };
  }

  return { offered: false };
}

/**
 * Handles an incoming customer reply to an active WaitlistOffer.
 */
export async function handleWaitlistOfferReply(params: {
  tenantId: string;
  contactId?: string | null;
  contactPhone?: string | null;
  userMessage: string;
}): Promise<{ handled: boolean; replyText?: string; appointmentId?: string }> {
  const digits = normalizePhoneDigits(params.contactPhone);
  if (!params.contactId && !digits) return { handled: false };

  const activeOffers = await prisma.waitlistOffer.findMany({
    where: {
      tenantId: params.tenantId,
      status: 'PENDING',
      expiresAt: { gt: new Date() },
    },
    include: {
      waitlistEntry: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 15,
  });

  const matchingOffer = activeOffers.find((o) => {
    if (params.contactId && o.waitlistEntry.contactId === params.contactId) return true;
    const entryDigits = normalizePhoneDigits(o.waitlistEntry.clientPhone);
    return (
      digits.length >= 8 &&
      entryDigits.length >= 8 &&
      entryDigits.slice(-8) === digits.slice(-8)
    );
  });

  if (!matchingOffer) return { handled: false };

  const norm = normalizeText(params.userMessage);
  const accepts =
    norm === '1' ||
    /\b(sim|aceito|quero|pode confirmar|confirmo|fechado|encaixe)\b/.test(norm);
  const declines =
    norm === '2' || /\b(nao|recuso|nao posso|depois|manter na fila)\b/.test(norm);

  if (!accepts && !declines) {
    return { handled: false };
  }

  if (accepts) {
    try {
      const durationMinutes = Math.max(
        15,
        Math.round(
          (matchingOffer.offeredEndAt.getTime() - matchingOffer.offeredStartAt.getTime()) / 60000
        )
      );

      const appt = await createAppointment({
        tenantId: params.tenantId,
        contactId: matchingOffer.waitlistEntry.contactId ?? params.contactId ?? null,
        clientName: matchingOffer.waitlistEntry.clientName,
        clientPhone: matchingOffer.waitlistEntry.clientPhone,
        serviceId: matchingOffer.waitlistEntry.serviceId ?? null,
        serviceName: matchingOffer.waitlistEntry.serviceName,
        professionalId:
          matchingOffer.professionalId ?? matchingOffer.waitlistEntry.professionalId ?? null,
        unitId: matchingOffer.unitId ?? matchingOffer.waitlistEntry.unitId ?? null,
        startAt: matchingOffer.offeredStartAt,
        durationMinutes,
        origin: 'AI',
        notes: 'Encaixe recuperado automaticamente pela Lista de Espera.',
        actor: { type: 'AI', name: 'Clara IA (Lista de Espera)' },
      });

      await prisma.$transaction([
        prisma.waitlistOffer.update({
          where: { id: matchingOffer.id },
          data: { status: 'ACCEPTED', respondedAt: new Date() },
        }),
        prisma.waitlistEntry.update({
          where: { id: matchingOffer.waitlistEntryId },
          data: { status: 'BOOKED' },
        }),
      ]);

      const { dateStr, timeStr } = formatDateTimeBR(matchingOffer.offeredStartAt);
      emitToTenant(params.tenantId, 'waitlist:updated', {
        tenantId: params.tenantId,
        action: 'RECOVERED',
        offerId: matchingOffer.id,
        appointmentId: appt.id,
      });

      return {
        handled: true,
        appointmentId: appt.id,
        replyText:
          `Perfeito! Seu encaixe foi confirmado na nossa agenda! ✅\n` +
          `📌 Serviço: *${appt.serviceName}*\n` +
          `📅 Data: *${dateStr}* às *${timeStr}*\n` +
          (appt.professionalName ? `👩‍⚕️ Profissional: ${appt.professionalName}\n` : '') +
          (appt.unitName ? `📍 Unidade: ${appt.unitName}` : ''),
      };
    } catch (err: any) {
      await prisma.waitlistOffer.update({
        where: { id: matchingOffer.id },
        data: { status: 'EXPIRED', respondedAt: new Date() },
      });
      await prisma.waitlistEntry.update({
        where: { id: matchingOffer.waitlistEntryId },
        data: { status: 'WAITING' },
      });
      return {
        handled: true,
        replyText: `Poxa, esse horário de encaixe acabou de ser preenchido (${err?.message || 'indisponível'}). Mantive você com prioridade na nossa lista de espera para a próxima vaga!`,
      };
    }
  }

  // Declined -> return entry to WAITING and cascade offer to next client
  await prisma.$transaction([
    prisma.waitlistOffer.update({
      where: { id: matchingOffer.id },
      data: { status: 'DECLINED', respondedAt: new Date() },
    }),
    prisma.waitlistEntry.update({
      where: { id: matchingOffer.waitlistEntryId },
      data: { status: 'WAITING' },
    }),
  ]);

  await offerCancelledSlotToWaitlist({
    tenantId: params.tenantId,
    sourceAppointmentId: matchingOffer.sourceAppointmentId,
    slotStartAt: matchingOffer.offeredStartAt,
    slotEndAt: matchingOffer.offeredEndAt,
    serviceId: matchingOffer.waitlistEntry.serviceId,
    serviceName: matchingOffer.waitlistEntry.serviceName,
    professionalId: matchingOffer.professionalId,
    unitId: matchingOffer.unitId,
    excludeEntryIds: [matchingOffer.waitlistEntryId],
  });

  return {
    handled: true,
    replyText:
      'Sem problemas! Mantive você na nossa lista de espera e já liberei essa vaga para o próximo cliente. Assim que surgir outro horário compatível, eu te aviso por aqui!',
  };
}

export type ReminderAction = 'CONFIRMED' | 'CANCELLED' | 'RESCHEDULE_REQUESTED';

export interface ReminderDisambiguationOption {
  index: number;
  appointmentId?: string;
  appointmentIds?: string[];
  action: ReminderAction | 'CONFIRM_ALL';
  label: string;
}

function isShortNoticeReminderRecord(r: {
  messagePreview: string;
  reminderOffsetMinutes: number | null;
  reminderOffsetHours: number | null;
}): boolean {
  return (
    r.messagePreview.includes('1. Não poderei comparecer') ||
    (r.reminderOffsetMinutes != null && r.reminderOffsetMinutes <= 360) ||
    (r.reminderOffsetMinutes == null &&
      r.reminderOffsetHours != null &&
      r.reminderOffsetHours <= 6)
  );
}

function actionLabelPT(action: ReminderAction): string {
  if (action === 'CONFIRMED') return 'Confirmar presença';
  if (action === 'CANCELLED') return 'Cancelar';
  return 'Solicitar reagendamento';
}

export async function executeReminderAction(params: {
  tenantId: string;
  appointmentId: string;
  action: ReminderAction;
}): Promise<{
  handled: boolean;
  replyText?: string;
  action?: ReminderAction;
  appointmentId?: string;
}> {
  const appt = await prisma.appointment.findFirst({
    where: {
      id: params.appointmentId,
      tenantId: params.tenantId,
      deletedAt: null,
    },
  });
  if (!appt) {
    return {
      handled: true,
      replyText: 'Não encontrei esse agendamento ativo na agenda. Se precisar, posso consultar seus próximos horários!',
    };
  }

  const { dateStr, timeStr } = formatDateTimeBR(appt.startAt);

  if (params.action === 'CONFIRMED') {
    const confirmedNow = formatDateTimeBR(new Date());
    const confirmationStamp = `✅ Confirmou presença via WhatsApp em ${confirmedNow.dateStr.slice(0, 5)} às ${confirmedNow.timeStr}`;
    const existingInternalNotes = (appt.internalNotes || '').trim();
    const nextInternalNotes = existingInternalNotes.includes('Confirmou presença via WhatsApp')
      ? existingInternalNotes
      : existingInternalNotes
        ? `${existingInternalNotes}\n${confirmationStamp}`
        : confirmationStamp;

    await updateAppointment({
      tenantId: params.tenantId,
      appointmentId: appt.id,
      status: 'CONFIRMED',
      internalNotes: nextInternalNotes,
      actor: { type: 'AI', name: 'Confirmação via Lembrete WhatsApp' },
    });
    return {
      handled: true,
      action: 'CONFIRMED',
      appointmentId: appt.id,
      replyText: `Presença confirmada! ✅ Te aguardamos para *${appt.serviceName}* no dia *${dateStr}* às *${timeStr}*. Até lá!`,
    };
  }

  if (params.action === 'CANCELLED') {
    await cancelAppointment({
      tenantId: params.tenantId,
      appointmentId: appt.id,
      reason: 'Cliente informou via lembrete WhatsApp que não poderá comparecer.',
      actor: { type: 'AI', name: 'Confirmação via Lembrete WhatsApp' },
    });
    return {
      handled: true,
      action: 'CANCELLED',
      appointmentId: appt.id,
      replyText: `Obrigado por avisar! Cancelei seu horário de *${appt.serviceName}* (${dateStr} às ${timeStr}) na nossa agenda para liberar a vaga. Quando quiser agendar uma nova data, é só me chamar aqui!`,
    };
  }

  return {
    handled: true,
    action: 'RESCHEDULE_REQUESTED',
    appointmentId: appt.id,
    replyText: `Claro! Vamos reagendar seu horário de *${appt.serviceName}* (${dateStr} às ${timeStr}). Para qual data ou dia da semana você gostaria de mudar?`,
  };
}

export async function executeReminderConfirmAll(params: {
  tenantId: string;
  appointmentIds: string[];
}): Promise<{ handled: boolean; replyText: string; action: 'CONFIRMED' }> {
  const confirmedLines: string[] = [];
  for (const appointmentId of params.appointmentIds) {
    const appt = await prisma.appointment.findFirst({
      where: {
        id: appointmentId,
        tenantId: params.tenantId,
        deletedAt: null,
        status: { in: ['SCHEDULED', 'CONFIRMED'] },
      },
    });
    if (!appt) continue;
    await executeReminderAction({
      tenantId: params.tenantId,
      appointmentId: appt.id,
      action: 'CONFIRMED',
    });
    const { dateStr, timeStr } = formatDateTimeBR(appt.startAt);
    confirmedLines.push(`• *${appt.serviceName}* — ${dateStr} às ${timeStr}`);
  }

  if (confirmedLines.length === 0) {
    return {
      handled: true,
      action: 'CONFIRMED',
      replyText: 'Não encontrei agendamentos pendentes para confirmar no momento.',
    };
  }

  return {
    handled: true,
    action: 'CONFIRMED',
    replyText: `Presença confirmada em todos os agendamentos! ✅\n\n${confirmedLines.join('\n')}\n\nTe aguardamos!`,
  };
}

/**
 * Handles customer reply to an automated REMINDER notification.
 * Supports:
 * 1. Exact WhatsApp quote-reply (`quotedMessageId` -> `externalMessageId`)
 * 2. Inline date/time/service hint (e.g. "1 11:30" or "cancelar o das 13h")
 * 3. Automatic disambiguation when 2+ active reminders exist (no silent wrong pick!)
 */
export async function handleReminderConfirmationReply(params: {
  tenantId: string;
  contactId?: string | null;
  contactPhone?: string | null;
  userMessage: string;
  quotedMessageId?: string | null;
  onlySentAfter?: Date | null;
}): Promise<{
  handled: boolean;
  replyText?: string;
  action?: ReminderAction;
  appointmentId?: string;
  needsDisambiguation?: boolean;
  disambiguationOptions?: ReminderDisambiguationOption[];
}> {
  const norm = normalizeText(params.userMessage);
  const cleanNorm = norm.replace(/[!?.,]+/g, '').trim();

  const isNum1 =
    /^(?:(?:opcao|numero)\s+)?1$/.test(cleanNorm) ||
    /^(?:(?:opcao|numero)\s+)?1\s+(?:as\s+|dia\s+)?(?:\d{1,2}[:h]\d{0,2}|\d{1,2}\/\d{1,2})/.test(
      cleanNorm
    );
  const isNum2 =
    /^(?:(?:opcao|numero)\s+)?2$/.test(cleanNorm) ||
    /^(?:(?:opcao|numero)\s+)?2\s+(?:as\s+|dia\s+)?(?:\d{1,2}[:h]\d{0,2}|\d{1,2}\/\d{1,2})/.test(
      cleanNorm
    );
  const isNum3 =
    /^(?:(?:opcao|numero)\s+)?3$/.test(cleanNorm) ||
    /^(?:(?:opcao|numero)\s+)?3\s+(?:as\s+|dia\s+)?(?:\d{1,2}[:h]\d{0,2}|\d{1,2}\/\d{1,2})/.test(
      cleanNorm
    );

  const isExplicitCancel =
    /\b(nao poderei comparecer|nao vou poder ir|nao consigo ir|nao vou conseguir|nao vou poder comparecer|cancelar consulta|desmarcar consulta|nao confirmo)\b/.test(
      cleanNorm
    ) ||
    (Boolean(params.quotedMessageId) && /\b(cancelar|desmarcar)\b/.test(cleanNorm));
  const isExplicitReschedule =
    /\b(solicitar reagendamento|quero reagendar|preciso reagendar|preciso remarcar|quero remarcar)\b/.test(
      cleanNorm
    ) ||
    (Boolean(params.quotedMessageId) && /\b(reagendar|remarcar)\b/.test(cleanNorm));
  const isExplicitConfirm =
    !isExplicitCancel &&
    !isExplicitReschedule &&
    (/^(sim|confirmo|confirmado|ok|pode confirmar|vou sim|estarei la|estarei presente)$/.test(
      cleanNorm
    ) ||
      /\b(confirmar presenca|confirmo presenca|presenca confirmada|estarei la|estarei presente|vou comparecer|pode confirmar|sim confirmo|ok confirmo|vou sim)\b/.test(
        cleanNorm
      ));

  if (!isNum1 && !isNum2 && !isNum3 && !isExplicitConfirm && !isExplicitCancel && !isExplicitReschedule) {
    return { handled: false };
  }

  const digits = normalizePhoneDigits(params.contactPhone);
  if (!params.contactId && !digits && !params.quotedMessageId) return { handled: false };

  const resolveActionForReminder = (r: {
    messagePreview: string;
    reminderOffsetMinutes: number | null;
    reminderOffsetHours: number | null;
  }): ReminderAction | null => {
    const isShort = isShortNoticeReminderRecord(r);
    if (isShort) {
      if (isExplicitCancel || isNum1) return 'CANCELLED';
      if (isExplicitReschedule || isNum2 || isNum3) return 'RESCHEDULE_REQUESTED';
      if (isExplicitConfirm) return 'CONFIRMED';
      return null;
    }
    if (isExplicitCancel || isNum2) return 'CANCELLED';
    if (isExplicitReschedule || isNum3) return 'RESCHEDULE_REQUESTED';
    if (isExplicitConfirm || isNum1) return 'CONFIRMED';
    return null;
  };

  // 1. EXACT MATCH via WhatsApp quote-reply (`quotedMessageId` -> `externalMessageId`)
  if (params.quotedMessageId) {
    const quotedReminder = await prisma.appointmentNotification.findFirst({
      where: {
        tenantId: params.tenantId,
        type: 'REMINDER',
        externalMessageId: params.quotedMessageId,
        appointment: {
          deletedAt: null,
          status: { in: ['SCHEDULED', 'CONFIRMED'] },
        },
      },
      include: {
        appointment: {
          include: { professional: true, unit: true },
        },
      },
    });

    if (quotedReminder) {
      const actionToTake = resolveActionForReminder(quotedReminder);
      if (actionToTake) {
        return executeReminderAction({
          tenantId: params.tenantId,
          appointmentId: quotedReminder.appointment.id,
          action: actionToTake,
        });
      }
    }
  }

  const since = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const reminders = await prisma.appointmentNotification.findMany({
    where: {
      tenantId: params.tenantId,
      type: 'REMINDER',
      status: 'SENT',
      OR: [{ sentAt: { gte: since } }, { sentAt: null, createdAt: { gte: since } }],
      appointment: {
        deletedAt: null,
        status: { in: ['SCHEDULED', 'CONFIRMED'] },
        startAt: { gte: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      },
    },
    include: {
      appointment: {
        include: { professional: true, unit: true },
      },
    },
    orderBy: [{ sentAt: 'desc' }, { createdAt: 'desc' }],
    take: 30,
  });

  const contactReminders = reminders.filter((r) => {
    if (params.contactId && r.appointment.contactId === params.contactId) return true;
    const apptDigits = normalizePhoneDigits(r.recipientPhone || r.appointment.clientPhone);
    return (
      digits.length >= 8 &&
      apptDigits.length >= 8 &&
      apptDigits.slice(-8) === digits.slice(-8)
    );
  });

  if (contactReminders.length === 0) return { handled: false };

  // When checking ahead of an active menu (`onlySentAfter`), require at least one reminder
  // sent AFTER the last AI interaction so we never hijack an active menu unexpectedly.
  if (params.onlySentAfter) {
    const hasNewer = contactReminders.some((r) => {
      const ts = r.sentAt ?? r.createdAt;
      return ts.getTime() > params.onlySentAfter!.getTime();
    });
    if (!hasNewer) return { handled: false };
  }

  // Deduplicate by appointmentId (keep the most recently sent reminder per appointment)
  const dedupedByAppt = new Map<string, (typeof contactReminders)[number]>();
  for (const r of contactReminders) {
    if (!dedupedByAppt.has(r.appointmentId)) {
      dedupedByAppt.set(r.appointmentId, r);
    }
  }

  const candidates = Array.from(dedupedByAppt.values())
    .map((r) => ({
      reminder: r,
      action: resolveActionForReminder(r),
      isShort: isShortNoticeReminderRecord(r),
    }))
    .filter((c): c is { reminder: (typeof contactReminders)[number]; action: ReminderAction; isShort: boolean } =>
      Boolean(c.action)
    );

  if (candidates.length === 0) return { handled: false };

  // If user gave an inline time/date/service hint (e.g. "1 11:30", "cancelar 13h", "dia 18"), try to narrow down
  const timeMatch = cleanNorm.match(/\b(\d{1,2})(?::(\d{2})|h(\d{2})?)\b/);
  const dayMatch = cleanNorm.match(/\b(?:dia\s+)?(\d{1,2})(?:\/(\d{1,2}))?\b/);
  const hintedTime = timeMatch
    ? `${timeMatch[1].padStart(2, '0')}:${(timeMatch[2] || timeMatch[3] || '00').padStart(2, '0')}`
    : null;
  const hintedDay =
    dayMatch && (cleanNorm.includes('dia ') || Boolean(dayMatch[2]))
      ? dayMatch[1].padStart(2, '0')
      : null;

  if (candidates.length > 1 && (hintedTime || hintedDay)) {
    const narrowed = candidates.filter((c) => {
      const { dateStr, timeStr } = formatDateTimeBR(c.reminder.appointment.startAt);
      const timeOk = !hintedTime || timeStr === hintedTime;
      const dayOk = !hintedDay || dateStr.startsWith(`${hintedDay}/`);
      return timeOk && dayOk;
    });
    if (narrowed.length === 1) {
      return executeReminderAction({
        tenantId: params.tenantId,
        appointmentId: narrowed[0].reminder.appointment.id,
        action: narrowed[0].action,
      });
    }
  }

  // If confirming explicitly ("sim", "confirmo"), filter out appointments already CONFIRMED when unconfirmed ones exist
  let effectiveCandidates = candidates;
  if (isExplicitConfirm && !isNum1) {
    const unconfirmed = candidates.filter((c) => c.reminder.appointment.status === 'SCHEDULED');
    if (unconfirmed.length > 0) effectiveCandidates = unconfirmed;
  }

  // Single unambiguous reminder -> execute immediately!
  if (effectiveCandidates.length === 1) {
    return executeReminderAction({
      tenantId: params.tenantId,
      appointmentId: effectiveCandidates[0].reminder.appointment.id,
      action: effectiveCandidates[0].action,
    });
  }

  // Multiple active reminders -> NEVER guess silently! Ask the user cleanly with numbered options.
  const disambiguationOptions: ReminderDisambiguationOption[] = effectiveCandidates.map(
    (c, idx) => {
      const appt = c.reminder.appointment;
      const { dateStr, timeStr } = formatDateTimeBR(appt.startAt);
      return {
        index: idx + 1,
        appointmentId: appt.id,
        action: c.action,
        label: `*${appt.serviceName}* (${dateStr} às ${timeStr}) — ${actionLabelPT(c.action)}`,
      };
    }
  );

  const confirmableApptIds = effectiveCandidates
    .filter((c) => c.action === 'CONFIRMED' && c.reminder.appointment.status === 'SCHEDULED')
    .map((c) => c.reminder.appointment.id);

  if (confirmableApptIds.length >= 2) {
    disambiguationOptions.push({
      index: disambiguationOptions.length + 1,
      appointmentIds: confirmableApptIds,
      action: 'CONFIRM_ALL',
      label: `*Confirmar presença em todos* (${confirmableApptIds.length} agendamentos)`,
    });
  }

  const lines = disambiguationOptions.map((opt) => `${opt.index}. ${opt.label}`).join('\n');

  return {
    handled: true,
    needsDisambiguation: true,
    disambiguationOptions,
    replyText:
      `Vi que você tem *${effectiveCandidates.length} lembretes ativos* no momento. Para evitar qualquer engano, qual opção você deseja executar?\n\n` +
      `${lines}\n\n` +
      `Responda com o *número* da opção _(da próxima vez, se preferir, basta responder citando a mensagem do lembrete específico!)_.`,
  };
}

/**
 * Cron (60s): expira ofertas de encaixe sem resposta após 1h e passa automaticamente
 * para o próximo cliente elegível da fila (respeitando bloqueio das 22h e horário limite).
 */
export async function processExpiredWaitlistOffers(): Promise<{ expired: number; cascaded: number }> {
  const now = new Date();
  const staleOffers = await prisma.waitlistOffer.findMany({
    where: {
      status: 'PENDING',
      expiresAt: { lt: now },
    },
    include: {
      waitlistEntry: true,
    },
    orderBy: { expiresAt: 'asc' },
    take: 30,
  });

  let cascaded = 0;

  for (const offer of staleOffers) {
    await prisma.$transaction([
      prisma.waitlistOffer.update({
        where: { id: offer.id },
        data: { status: 'EXPIRED' },
      }),
      prisma.waitlistEntry.updateMany({
        where: { id: offer.waitlistEntryId, status: 'OFFERED' },
        data: { status: 'WAITING' },
      }),
    ]);

    // Só repassa se o horário ainda estiver no futuro (> 15 min) e ainda livre
    if (offer.offeredStartAt.getTime() <= Date.now() + 15 * 60 * 1000) {
      continue;
    }

    const slotConflict = await prisma.appointment.findFirst({
      where: {
        tenantId: offer.tenantId,
        deletedAt: null,
        status: { in: ['SCHEDULED', 'CONFIRMED', 'IN_PROGRESS'] },
        ...(offer.professionalId ? { professionalId: offer.professionalId } : {}),
        startAt: { lt: offer.offeredEndAt },
        endAt: { gt: offer.offeredStartAt },
      },
      select: { id: true },
    });

    if (slotConflict) continue;

    const nextOffer = await offerCancelledSlotToWaitlist({
      tenantId: offer.tenantId,
      sourceAppointmentId: offer.sourceAppointmentId,
      slotStartAt: offer.offeredStartAt,
      slotEndAt: offer.offeredEndAt,
      serviceId: offer.waitlistEntry.serviceId,
      serviceName: offer.waitlistEntry.serviceName,
      professionalId: offer.professionalId,
      unitId: offer.unitId,
      excludeEntryIds: [offer.waitlistEntryId],
    });

    if (nextOffer.offered) {
      cascaded += 1;
    }
  }

  return { expired: staleOffers.length, cascaded };
}

export async function getWaitlistMetrics(tenantId: string) {
  const [waitingCount, offers] = await Promise.all([
    prisma.waitlistEntry.count({
      where: { tenantId, status: { in: ['WAITING', 'OFFERED'] } },
    }),
    prisma.waitlistOffer.findMany({
      where: { tenantId },
      select: { status: true },
    }),
  ]);

  const totalOffersSent = offers.length;
  const recoveredSlots = offers.filter((o) => o.status === 'ACCEPTED').length;
  const declinedOffers = offers.filter((o) => o.status === 'DECLINED').length;
  const expiredOffers = offers.filter((o) => o.status === 'EXPIRED').length;
  const pendingOffers = offers.filter((o) => o.status === 'PENDING').length;
  const recoveryRatePercent =
    totalOffersSent > 0 ? Math.round((recoveredSlots / totalOffersSent) * 100) : 0;

  return {
    waitingCount,
    totalOffersSent,
    recoveredSlots,
    declinedOffers,
    expiredOffers,
    pendingOffers,
    recoveryRatePercent,
  };
}
