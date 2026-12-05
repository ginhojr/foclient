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
  priority?: number;
  notes?: string | null;
}) {
  const existing = await prisma.waitlistEntry.findFirst({
    where: {
      tenantId: params.tenantId,
      clientPhone: params.clientPhone,
      serviceName: params.serviceName,
      status: { in: ['WAITING', 'OFFERED'] },
    },
  });

  if (existing) {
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
    take: 10,
  });

  if (candidates.length === 0) {
    return { offered: false };
  }

  for (const candidate of candidates) {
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
    const { dateStr, timeStr } = formatDateTimeBR(params.slotStartAt);
    const serviceLabel = params.serviceName || candidate.serviceName;

    const expiresAt = new Date(Date.now() + 20 * 60 * 1000);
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
      `Você gostaria de ficar com este horário? (Reserva garantida por 20 minutos)\n` +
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

/**
 * Handles customer reply to an automated REMINDER notification.
 */
export async function handleReminderConfirmationReply(params: {
  tenantId: string;
  contactId?: string | null;
  contactPhone?: string | null;
  userMessage: string;
}): Promise<{
  handled: boolean;
  replyText?: string;
  action?: 'CONFIRMED' | 'CANCELLED' | 'RESCHEDULE_REQUESTED';
  appointmentId?: string;
}> {
  const norm = normalizeText(params.userMessage);
  const cleanNorm = norm.replace(/[!?.,]+/g, '').trim();

  const isOpt2 =
    /^(?:(?:opcao|numero)\s+)?2$/.test(cleanNorm) ||
    /\b(nao poderei comparecer|nao vou poder ir|nao consigo ir|nao vou conseguir|nao vou poder comparecer|cancelar consulta|desmarcar consulta|nao confirmo)\b/.test(
      cleanNorm
    );
  const isOpt3 =
    /^(?:(?:opcao|numero)\s+)?3$/.test(cleanNorm) ||
    /\b(solicitar reagendamento|quero reagendar|preciso reagendar|preciso remarcar|quero remarcar)\b/.test(
      cleanNorm
    );
  const isOpt1 =
    !isOpt2 &&
    !isOpt3 &&
    (/^(?:(?:opcao|numero)\s+)?1$/.test(cleanNorm) ||
      /^(sim|confirmo|confirmado|ok|pode confirmar|vou sim|estarei la|estarei presente)$/.test(
        cleanNorm
      ) ||
      /\b(confirmar presenca|confirmo presenca|presenca confirmada|estarei la|estarei presente|vou comparecer|pode confirmar|sim confirmo|ok confirmo|vou sim)\b/.test(
        cleanNorm
      ));

  if (!isOpt1 && !isOpt2 && !isOpt3) return { handled: false };

  const digits = normalizePhoneDigits(params.contactPhone);
  if (!params.contactId && !digits) return { handled: false };

  const since = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const reminders = await prisma.appointmentNotification.findMany({
    where: {
      tenantId: params.tenantId,
      type: 'REMINDER',
      status: 'SENT',
      createdAt: { gte: since },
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
    orderBy: { createdAt: 'desc' },
    take: 15,
  });

  const matchedReminder = reminders.find((r) => {
    if (params.contactId && r.appointment.contactId === params.contactId) return true;
    const apptDigits = normalizePhoneDigits(r.recipientPhone || r.appointment.clientPhone);
    return (
      digits.length >= 8 &&
      apptDigits.length >= 8 &&
      apptDigits.slice(-8) === digits.slice(-8)
    );
  });

  if (!matchedReminder) return { handled: false };

  const appt = matchedReminder.appointment;
  const { dateStr, timeStr } = formatDateTimeBR(appt.startAt);

  if (isOpt1) {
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

  if (isOpt2) {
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
