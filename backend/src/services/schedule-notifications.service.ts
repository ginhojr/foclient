import {
  Appointment,
  AppointmentNotificationStatus,
  AppointmentNotificationType,
  Contact,
  Professional,
  ScheduleConfig,
  Unit,
} from '@prisma/client';
import { prisma } from '../lib/prisma';
import { whatsAppManager } from '../providers/whatsapp/WhatsAppManager';
import { processExpiredWaitlistOffers } from './waitlist.service';

type AppointmentWithRelations = Appointment & {
  contact?: Contact | null;
  professional?: Professional | null;
  unit?: Unit | null;
};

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

function hasWhatsappConsent(contact?: Contact | null): boolean {
  if (!contact) return true;
  if (contact.lgpdStatus === 'opt_out' || contact.lgpdStatus === 'anonimizado') return false;
  if (contact.lgpdConsent === false) return false;
  return true;
}

function formatReminderOffsetLabel(params: {
  reminderOffsetMinutes?: number | null;
  reminderOffsetHours?: number | null;
}): string {
  const mins =
    params.reminderOffsetMinutes ??
    (params.reminderOffsetHours != null ? params.reminderOffsetHours * 60 : 120);
  if (mins >= 1440) {
    const days = Math.round(mins / 1440);
    return days === 1 ? '1 dia' : `${days} dias`;
  }
  if (mins >= 60) {
    const hours = Math.round(mins / 60);
    return hours === 1 ? '1 hora' : `${hours} horas`;
  }
  return mins === 1 ? '1 minuto' : `${mins} minutos`;
}

function buildNotificationText(params: {
  tenantName: string;
  type: AppointmentNotificationType;
  appointment: AppointmentWithRelations;
  timezone: string;
  reminderOffsetHours?: number | null;
  reminderOffsetMinutes?: number | null;
  proactiveCancelReengage?: boolean;
}): string {
  const {
    tenantName,
    type,
    appointment,
    timezone,
    reminderOffsetHours,
    reminderOffsetMinutes,
    proactiveCancelReengage,
  } = params;
  const { dateStr, timeStr } = formatDateTimeBR(appointment.startAt, timezone);
  const profLine = appointment.professional ? `\n👩‍⚕️ Profissional: ${appointment.professional.name}` : '';
  const unitLine = appointment.unit ? `\n📍 Unidade: ${appointment.unit.name}` : '';

  switch (type) {
    case 'CONFIRMATION':
      return (
        `✅ *Agendamento Confirmado — ${tenantName}*\n` +
        `Olá, ${appointment.clientName}! Seu horário foi registrado:\n` +
        `📌 Serviço: *${appointment.serviceName}*\n` +
        `📅 Data: *${dateStr}* às *${timeStr}*` +
        `${profLine}${unitLine}\n\n` +
        `Caso precise reagendar ou cancelar, basta responder por aqui.`
      );
    case 'RESCHEDULE':
      return (
        `🔄 *Agendamento Reagendado — ${tenantName}*\n` +
        `Olá, ${appointment.clientName}! Seu horário foi atualizado:\n` +
        `📌 Serviço: *${appointment.serviceName}*\n` +
        `📅 Nova data: *${dateStr}* às *${timeStr}*` +
        `${profLine}${unitLine}`
      );
    case 'CANCELLATION':
      return (
        `❌ *Agendamento Cancelado — ${tenantName}*\n` +
        `Olá, ${appointment.clientName}. Confirmamos o cancelamento do seu compromisso:\n` +
        `📌 Serviço: *${appointment.serviceName}*\n` +
        `📅 Horário cancelado: *${dateStr}* às *${timeStr}*.\n` +
        (proactiveCancelReengage
          ? `\nSe quiser, já posso consultar outro dia e horário mais tranquilo para você ou te incluir na nossa lista de encaixe! É só me responder por aqui.`
          : `Quando quiser agendar um novo horário, é só nos chamar aqui!`)
      );
    case 'FEEDBACK':
      return (
        `⭐ *Como foi seu atendimento? — ${tenantName}*\n` +
        `Olá, ${appointment.clientName}! Muito obrigado pela sua visita para *${appointment.serviceName}*${appointment.professional ? ` com ${appointment.professional.name}` : ''}.\n\n` +
        `Sua opinião é muito importante para continuarmos cuidando bem de você! De *1 a 5*, como você avalia a sua experiência hoje? (Se quiser deixar algum comentário ou sugestão, fique à vontade!)`
      );
    case 'NO_SHOW_RECOVERY':
      return (
        `💛 *Sentimos sua falta — ${tenantName}*\n` +
        `Olá, ${appointment.clientName}! Notamos que você acabou não conseguindo comparecer ao seu horário de *${appointment.serviceName}* em *${dateStr}* às *${timeStr}*.\n\n` +
        `Imprevistos acontecem! Se quiser, já posso verificar novos horários livres para reagendarmos em um dia mais tranquilo para você. É só responder por aqui!`
      );
    case 'REMINDER': {
      const offsetLabel = formatReminderOffsetLabel({
        reminderOffsetMinutes,
        reminderOffsetHours,
      });
      const totalMins =
        reminderOffsetMinutes ??
        (reminderOffsetHours != null ? reminderOffsetHours * 60 : 120);
      const isShortNoticeReminder = totalMins <= 360; // <= 6h (ex.: 2h antes) -> aviso informativo com 2 opções

      if (isShortNoticeReminder) {
        return (
          `⏰ *Aviso de Agendamento — ${tenantName}*\n` +
          `Olá, ${appointment.clientName}! Passando para lembrar que seu atendimento será em aproximadamente *${offsetLabel}*:\n` +
          `📌 Serviço: *${appointment.serviceName}*\n` +
          `📅 Data: *${dateStr}* às *${timeStr}*` +
          `${profLine}${unitLine}\n\n` +
          `Caso ocorra algum imprevisto, responda com o número da opção:\n` +
          `1. Não poderei comparecer (cancelar)\n` +
          `2. Solicitar reagendamento\n\n` +
          `_(Se tiver mais de um agendamento, basta responder *citando esta mensagem*.)_`
        );
      }

      return (
        `⏰ *Lembrete de Agendamento — ${tenantName}*\n` +
        `Olá, ${appointment.clientName}! Lembramos que seu atendimento será em aproximadamente *${offsetLabel}*:\n` +
        `📌 Serviço: *${appointment.serviceName}*\n` +
        `📅 Data: *${dateStr}* às *${timeStr}*` +
        `${profLine}${unitLine}\n\n` +
        `Por favor, confirme respondendo com o número da opção:\n` +
        `1. Confirmar presença\n` +
        `2. Não poderei comparecer\n` +
        `3. Solicitar reagendamento\n\n` +
        `_(Se tiver mais de um agendamento, basta responder *citando esta mensagem*.)_`
      );
    }
    case 'UPDATE':
    default:
      return (
        `ℹ️ *Atualização de Agendamento — ${tenantName}*\n` +
        `Olá, ${appointment.clientName}! Houve uma atualização no seu compromisso de *${appointment.serviceName}* em *${dateStr}* às *${timeStr}*` +
        `${profLine}${unitLine}.`
      );
  }
}

async function dispatchSingleNotification(notificationId: string): Promise<void> {
  const notif = await prisma.appointmentNotification.findUnique({
    where: { id: notificationId },
    include: {
      appointment: {
        include: { contact: true },
      },
    },
  });

  if (!notif || notif.status !== 'PENDING') return;

  // Do not send reminders for cancelled/deleted/completed appointments
  if (
    notif.type === 'REMINDER' &&
    (notif.appointment.deletedAt ||
      notif.appointment.status === 'CANCELLED' ||
      notif.appointment.status === 'COMPLETED' ||
      notif.appointment.status === 'NO_SHOW')
  ) {
    await prisma.appointmentNotification.update({
      where: { id: notif.id },
      data: {
        status: 'FAILED',
        errorMessage: 'Compromisso não está mais ativo.',
      },
    });
    return;
  }

  // Respect LGPD consent
  if (!hasWhatsappConsent(notif.appointment.contact)) {
    await prisma.appointmentNotification.update({
      where: { id: notif.id },
      data: {
        status: 'SKIPPED_NO_CONSENT',
        errorMessage: 'Contato em opt-out ou anonimizado (LGPD).',
      },
    });
    return;
  }

  try {
    const provider = await whatsAppManager.getProviderForTenant(notif.tenantId);
    const result = await provider.sendText(
      notif.tenantId,
      notif.recipientPhone,
      notif.messagePreview
    );

    const isActuallyDelivered = !result.deliveredVia.includes('desconectado');
    await prisma.appointmentNotification.update({
      where: { id: notif.id },
      data: {
        status: isActuallyDelivered ? 'SENT' : 'FAILED',
        sentAt: isActuallyDelivered ? new Date() : null,
        externalMessageId: isActuallyDelivered && result.externalId ? result.externalId : null,
        errorMessage: isActuallyDelivered
          ? null
          : 'WhatsApp desconectado no momento do disparo (registrado para auditoria).',
      },
    });
  } catch (err: any) {
    await prisma.appointmentNotification.update({
      where: { id: notif.id },
      data: {
        status: 'FAILED',
        errorMessage: err?.message || 'Erro ao enviar mensagem via WhatsApp.',
      },
    });
  }
}

export async function triggerImmediateAppointmentNotification(params: {
  tenantId: string;
  appointment: AppointmentWithRelations;
  type: 'CONFIRMATION' | 'RESCHEDULE' | 'CANCELLATION' | 'UPDATE';
  config: ScheduleConfig;
}): Promise<void> {
  const { tenantId, appointment, type, config } = params;

  if (type === 'CONFIRMATION' && !config.sendConfirmationWhatsapp) return;
  if (type === 'RESCHEDULE' && !config.sendRescheduleWhatsapp) return;
  if (type === 'CANCELLATION' && !config.sendCancelWhatsapp) return;
  if (!appointment.clientPhone?.trim()) return;

  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  const tenantName = tenant?.name ?? 'FOCLIENT';
  const messagePreview = buildNotificationText({
    tenantName,
    type,
    appointment,
    timezone: config.timezone || 'America/Sao_Paulo',
    proactiveCancelReengage: Boolean(config.aiProactiveCancelReengage),
  });

  // Dedupe key prevents duplicate bursts for the same appointment state
  const dedupeKey = `${appointment.id}:${type}:${appointment.startAt.toISOString()}`;

  const existing = await prisma.appointmentNotification.findUnique({
    where: { dedupeKey },
  });
  if (existing) return;

  const consentOk = hasWhatsappConsent(appointment.contact);
  const initialStatus: AppointmentNotificationStatus = consentOk
    ? 'PENDING'
    : 'SKIPPED_NO_CONSENT';

  const notif = await prisma.appointmentNotification.create({
    data: {
      tenantId,
      appointmentId: appointment.id,
      type,
      scheduledFor: new Date(),
      status: initialStatus,
      recipientPhone: appointment.clientPhone,
      messagePreview,
      errorMessage: consentOk ? null : 'Contato sem consentimento LGPD ativo.',
      dedupeKey,
    },
  });

  if (consentOk) {
    await dispatchSingleNotification(notif.id);
  }
}

export async function triggerProactivePostStatusNotification(params: {
  tenantId: string;
  appointment: AppointmentWithRelations;
  newStatus: 'COMPLETED' | 'NO_SHOW';
  config: ScheduleConfig;
}): Promise<void> {
  const { tenantId, appointment, newStatus, config } = params;
  if (!appointment.clientPhone?.trim()) return;

  if (newStatus === 'COMPLETED' && !config.aiProactiveFeedback) return;
  if (newStatus === 'NO_SHOW' && !config.aiProactiveNoShowRecovery) return;

  const type: AppointmentNotificationType =
    newStatus === 'COMPLETED' ? 'FEEDBACK' : 'NO_SHOW_RECOVERY';
  const dedupeKey = `${appointment.id}:${type}`;

  const existing = await prisma.appointmentNotification.findUnique({
    where: { dedupeKey },
  });
  if (existing) return;

  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  const tenantName = tenant?.name ?? 'FOCLIENT';
  const messagePreview = buildNotificationText({
    tenantName,
    type,
    appointment,
    timezone: config.timezone || 'America/Sao_Paulo',
  });

  const delayMinutes =
    newStatus === 'COMPLETED' ? Math.max(0, config.aiProactiveFeedbackDelayMin ?? 60) : 0;
  const scheduledFor = new Date(Date.now() + delayMinutes * 60 * 1000);
  const consentOk = hasWhatsappConsent(appointment.contact);

  const notif = await prisma.appointmentNotification.create({
    data: {
      tenantId,
      appointmentId: appointment.id,
      type,
      scheduledFor,
      status: consentOk ? 'PENDING' : 'SKIPPED_NO_CONSENT',
      recipientPhone: appointment.clientPhone,
      messagePreview,
      errorMessage: consentOk ? null : 'Contato sem consentimento LGPD ativo.',
      dedupeKey,
    },
  });

  if (consentOk && delayMinutes === 0) {
    await dispatchSingleNotification(notif.id);
  } else if (consentOk) {
    nudgeReminderScheduler(scheduledFor);
  }
}

export async function scheduleAppointmentReminders(params: {
  tenantId: string;
  appointment: AppointmentWithRelations;
  config: ScheduleConfig;
}): Promise<void> {
  const { tenantId, appointment, config } = params;

  // Cancel any previous pending reminders for this appointment (e.g. after reschedule)
  await prisma.appointmentNotification.deleteMany({
    where: {
      tenantId,
      appointmentId: appointment.id,
      type: 'REMINDER',
      status: 'PENDING',
    },
  });

  if (
    appointment.deletedAt ||
    appointment.status === 'CANCELLED' ||
    appointment.status === 'COMPLETED' ||
    appointment.status === 'NO_SHOW' ||
    !appointment.clientPhone?.trim()
  ) {
    return;
  }

  const offsetsMinutes = (
    config.reminderMinutesBefore && config.reminderMinutesBefore.length > 0
      ? config.reminderMinutesBefore
      : (config.reminderHoursBefore ?? [24, 2]).map((h) => h * 60)
  ).filter((m) => m > 0);
  if (offsetsMinutes.length === 0) return;

  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  const tenantName = tenant?.name ?? 'FOCLIENT';
  const now = Date.now();

  for (const minutesBefore of offsetsMinutes) {
    const scheduledMs = appointment.startAt.getTime() - minutesBefore * 60 * 1000;
    if (scheduledMs <= now - 5 * 60 * 1000) {
      // Reminder window already in the past; skip to avoid late spam
      continue;
    }

    const hoursApprox = minutesBefore >= 60 ? Math.round(minutesBefore / 60) : 0;
    const dedupeKey = `${appointment.id}:REMINDER:${minutesBefore}m:${appointment.startAt.toISOString()}`;
    const messagePreview = buildNotificationText({
      tenantName,
      type: 'REMINDER',
      appointment,
      timezone: config.timezone || 'America/Sao_Paulo',
      reminderOffsetHours: hoursApprox,
      reminderOffsetMinutes: minutesBefore,
    });

    await prisma.appointmentNotification.upsert({
      where: { dedupeKey },
      update: {},
      create: {
        tenantId,
        appointmentId: appointment.id,
        type: 'REMINDER',
        reminderOffsetHours: hoursApprox,
        reminderOffsetMinutes: minutesBefore,
        scheduledFor: new Date(Math.max(scheduledMs, now)),
        status: hasWhatsappConsent(appointment.contact) ? 'PENDING' : 'SKIPPED_NO_CONSENT',
        recipientPhone: appointment.clientPhone,
        messagePreview,
        dedupeKey,
      },
    });
    if (hasWhatsappConsent(appointment.contact)) {
      nudgeReminderScheduler(new Date(Math.max(scheduledMs, now)));
    }
  }
}

export async function processDueReminders(tenantId?: string): Promise<{ processed: number }> {
  const due = await prisma.appointmentNotification.findMany({
    where: {
      ...(tenantId ? { tenantId } : {}),
      type: { in: ['REMINDER', 'FEEDBACK', 'NO_SHOW_RECOVERY'] },
      status: 'PENDING',
      scheduledFor: { lte: new Date() },
    },
    take: 50,
    orderBy: { scheduledFor: 'asc' },
  });

  for (const item of due) {
    await dispatchSingleNotification(item.id);
  }

  return { processed: due.length };
}

export async function sendManualAppointmentReminder(
  tenantId: string,
  appointmentId: string
): Promise<{ sent: boolean; status: string; messagePreview: string; errorMessage?: string | null }> {
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, tenantId, deletedAt: null },
    include: { contact: true, professional: true, unit: true },
  });

  if (!appointment) {
    throw new Error('Compromisso não encontrado nesta empresa.');
  }
  if (!appointment.clientPhone?.trim()) {
    throw new Error('Este compromisso não possui telefone/WhatsApp cadastrado.');
  }

  const [tenant, config] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId } }),
    prisma.scheduleConfig.findUnique({ where: { tenantId } }),
  ]);

  const minutesLeft = Math.max(
    1,
    Math.round((appointment.startAt.getTime() - Date.now()) / (60 * 1000))
  );
  const hoursLeft = minutesLeft >= 60 ? Math.round(minutesLeft / 60) : 0;

  const messagePreview = buildNotificationText({
    tenantName: tenant?.name ?? 'FOCLIENT',
    type: 'REMINDER',
    appointment,
    timezone: config?.timezone || 'America/Sao_Paulo',
    reminderOffsetHours: hoursLeft,
    reminderOffsetMinutes: minutesLeft,
  });

  const notif = await prisma.appointmentNotification.create({
    data: {
      tenantId,
      appointmentId: appointment.id,
      type: 'REMINDER',
      reminderOffsetHours: hoursLeft,
      reminderOffsetMinutes: minutesLeft,
      scheduledFor: new Date(),
      status: hasWhatsappConsent(appointment.contact) ? 'PENDING' : 'SKIPPED_NO_CONSENT',
      recipientPhone: appointment.clientPhone,
      messagePreview,
      dedupeKey: `${appointment.id}:REMINDER:MANUAL:${Date.now()}`,
    },
  });

  if (notif.status === 'PENDING') {
    await dispatchSingleNotification(notif.id);
  }

  const finalNotif = await prisma.appointmentNotification.findUnique({
    where: { id: notif.id },
  });

  return {
    sent: finalNotif?.status === 'SENT',
    status: finalNotif?.status ?? 'FAILED',
    messagePreview,
    errorMessage: finalNotif?.errorMessage ?? null,
  };
}

const DEFAULT_REMINDER_IDLE_POLL_MS =
  process.env.REMINDER_IDLE_POLL_MS !== undefined
    ? Math.max(60_000, Number(process.env.REMINDER_IDLE_POLL_MS) || 15 * 60_000)
    : process.env.NODE_ENV === 'production'
      ? 15 * 60_000 // 15 min idle in prod so Neon PostgreSQL can auto-suspend after 5 min!
      : 60_000;
const REMINDER_ERROR_BACKOFF_MS = 15 * 60_000;

let reminderTimer: ReturnType<typeof setTimeout> | null = null;
let reminderNextWakeAt = 0;

function isDbConnectionOrQuotaError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? err ?? '');
  return (
    (err as any)?.name === 'PrismaClientInitializationError' ||
    /Can't reach database server|exceeded the quota|402 Payment Required|ECONNREFUSED|ETIMEDOUT/i.test(
      msg
    )
  );
}

function scheduleNextReminderTick(delayMs: number): void {
  const maxDelay = Math.max(DEFAULT_REMINDER_IDLE_POLL_MS, REMINDER_ERROR_BACKOFF_MS);
  const safeDelay = Math.max(30_000, Math.min(delayMs, maxDelay));
  const targetAt = Date.now() + safeDelay;
  if (reminderTimer) clearTimeout(reminderTimer);
  reminderNextWakeAt = targetAt;
  reminderTimer = setTimeout(() => {
    reminderTimer = null;
    void runReminderSchedulerTick();
  }, safeDelay);
  reminderTimer.unref?.();
}

/**
 * Nudges the adaptive scheduler when a new reminder is scheduled sooner than the current idle sleep.
 */
export function nudgeReminderScheduler(scheduledFor?: Date): void {
  if (!reminderTimer) return;
  const targetMs = scheduledFor ? Math.max(30_000, scheduledFor.getTime() - Date.now() + 5_000) : 30_000;
  const desiredWakeAt = Date.now() + targetMs;
  if (desiredWakeAt < reminderNextWakeAt - 10_000) {
    scheduleNextReminderTick(targetMs);
  }
}

async function runReminderSchedulerTick(): Promise<void> {
  try {
    await processDueReminders();
    await processExpiredWaitlistOffers().catch((err) =>
      console.error('[WaitlistScheduler] Erro ao expirar/repassar ofertas de encaixe:', err)
    );
    const nextPending = await prisma.appointmentNotification.findFirst({
      where: {
        type: { in: ['REMINDER', 'FEEDBACK', 'NO_SHOW_RECOVERY'] },
        status: 'PENDING',
      },
      orderBy: { scheduledFor: 'asc' },
      select: { scheduledFor: true },
    });
    if (nextPending?.scheduledFor) {
      const diff = nextPending.scheduledFor.getTime() - Date.now() + 5_000;
      if (diff <= DEFAULT_REMINDER_IDLE_POLL_MS) {
        scheduleNextReminderTick(Math.max(60_000, diff));
        return;
      }
    }
    scheduleNextReminderTick(DEFAULT_REMINDER_IDLE_POLL_MS);
  } catch (err) {
    if (isDbConnectionOrQuotaError(err)) {
      console.warn(
        `[ReminderScheduler] Banco indisponível/suspenso — aguardando ${Math.round(REMINDER_ERROR_BACKOFF_MS / 60_000)} min antes de tentar novamente.`
      );
      scheduleNextReminderTick(REMINDER_ERROR_BACKOFF_MS);
    } else {
      console.error('[ReminderScheduler] Erro ao processar lembretes:', err);
      scheduleNextReminderTick(DEFAULT_REMINDER_IDLE_POLL_MS);
    }
  }
}

export function startReminderScheduler(): void {
  if (reminderTimer) return;
  // Delay initial tick slightly so boot stays fast and avoids hammering DB during cold start
  scheduleNextReminderTick(process.env.NODE_ENV === 'production' ? 2 * 60_000 : 60_000);
}
