import {
  buildBrazilDateTime,
  cancelAppointment,
  createAppointment,
  ensureTenantScheduleDefaults,
  getAvailableSlots,
  listAppointments,
  ScheduleConflictError,
  ScheduleValidationError,
  updateAppointment,
} from './schedule.service';

export interface AIScheduleActionResult {
  handled: boolean;
  replyText?: string;
  actionType?:
    | 'AVAILABILITY_CHECKED'
    | 'APPOINTMENT_CREATED'
    | 'APPOINTMENT_RESCHEDULED'
    | 'APPOINTMENT_CANCELLED'
    | 'APPOINTMENTS_LISTED'
    | 'CONFLICT_ALTERNATIVES';
  appointmentId?: string;
  triggeredHandoff?: boolean;
}

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function getTodayBrazilDateStr(offsetDays = 0): string {
  const target = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

function formatDateBrFromISO(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

function extractDateFromMessage(normMsg: string): string | null {
  // Explicit YYYY-MM-DD
  const isoMatch = normMsg.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  // Explicit DD/MM(/YYYY)
  const brMatch = normMsg.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (brMatch) {
    const day = brMatch[1].padStart(2, '0');
    const month = brMatch[2].padStart(2, '0');
    const currentYear = Number(getTodayBrazilDateStr(0).slice(0, 4));
    const year = brMatch[3]
      ? brMatch[3].length === 2
        ? `20${brMatch[3]}`
        : brMatch[3]
      : String(currentYear);
    return `${year}-${month}-${day}`;
  }

  if (normMsg.includes('depois de amanha')) return getTodayBrazilDateStr(2);
  if (normMsg.includes('amanha')) return getTodayBrazilDateStr(1);
  if (normMsg.includes('hoje')) return getTodayBrazilDateStr(0);

  // Weekday names
  const weekdays: { kw: string; targetDay: number }[] = [
    { kw: 'domingo', targetDay: 0 },
    { kw: 'segunda', targetDay: 1 },
    { kw: 'terca', targetDay: 2 },
    { kw: 'quarta', targetDay: 3 },
    { kw: 'quinta', targetDay: 4 },
    { kw: 'sexta', targetDay: 5 },
    { kw: 'sabado', targetDay: 6 },
  ];

  for (const w of weekdays) {
    if (normMsg.includes(w.kw)) {
      const nowToday = buildBrazilDateTime(getTodayBrazilDateStr(0), '12:00');
      const currentDow = nowToday.getUTCDay();
      let diff = w.targetDay - currentDow;
      if (diff <= 0) diff += 7;
      return getTodayBrazilDateStr(diff);
    }
  }

  return null;
}

function extractTimeFromMessage(normMsg: string): string | null {
  // Matches 14:30, 14h30, 14h, 9h, as 15, 09:00
  const m1 = normMsg.match(/\b(\d{1,2})\s*(?::|h)\s*(\d{2})?\b/);
  if (m1) {
    const h = Number(m1[1]);
    const min = m1[2] ? Number(m1[2]) : 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
  }
  const m2 = normMsg.match(/\b(?:as|para)\s+(\d{1,2})\s*(?:horas?)?\b/);
  if (m2) {
    const h = Number(m2[1]);
    if (h >= 6 && h <= 22) {
      return `${String(h).padStart(2, '0')}:00`;
    }
  }
  return null;
}

export function isScheduleIntentMessage(userMessage: string): boolean {
  const norm = normalizeText(userMessage);
  const keywords = [
    'agendar',
    'agendamento',
    'marcar',
    'horario',
    'horarios',
    'disponibilidade',
    'disponivel',
    'vaga',
    'reagendar',
    'remarcar',
    'mudar horario',
    'trocar horario',
    'alterar horario',
    'cancelar agendamento',
    'cancelar consulta',
    'cancelar horario',
    'cancelar meu',
    'cancelar compromisso',
    'meu agendamento',
    'meus agendamentos',
    'minha consulta',
    'meu horario',
    'consulta marcada',
  ];
  return keywords.some((kw) => norm.includes(kw));
}

export async function handleAIScheduleTool(params: {
  tenantId: string;
  tenantName: string;
  agentName: string;
  userMessage: string;
  contactId?: string | null;
  contactName?: string;
  contactPhone?: string;
}): Promise<AIScheduleActionResult> {
  if (!isScheduleIntentMessage(params.userMessage)) {
    return { handled: false };
  }

  const norm = normalizeText(params.userMessage);
  const { units, professionals, services } = await ensureTenantScheduleDefaults(params.tenantId);

  const actor = {
    type: 'AI' as const,
    name: params.agentName,
  };

  // Match service, professional and unit from real DB records
  const matchedService =
    services.find((s) => {
      const sNorm = normalizeText(s.name);
      const tokens = sNorm.split(/\s+/).filter((t) => t.length > 3);
      return norm.includes(sNorm) || tokens.some((t) => norm.includes(t));
    }) ?? services[0] ?? null;

  const matchedProfessional =
    professionals.find((p) => {
      const pNorm = normalizeText(p.name);
      const tokens = pNorm
        .replace(/\b(dr|dra)\.?\b/g, '')
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 2);
      return tokens.some((t) => norm.includes(t));
    }) ?? professionals[0] ?? null;

  const matchedUnit =
    units.find((u) => {
      const uNorm = normalizeText(u.name);
      const tokens = uNorm
        .replace(/\b(unidade|escritorio)\b/g, '')
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 2);
      return tokens.some((t) => norm.includes(t));
    }) ??
    units.find((u) => u.id === matchedProfessional?.unitId) ??
    units[0] ??
    null;

  const dateStr = extractDateFromMessage(norm);
  const timeStr = extractTimeFromMessage(norm);

  const isCancel =
    norm.includes('cancelar agendamento') ||
    norm.includes('cancelar consulta') ||
    norm.includes('cancelar horario') ||
    norm.includes('cancelar meu') ||
    norm.includes('cancelar compromisso') ||
    (norm.includes('cancelar') && (norm.includes('agend') || norm.includes('horar') || norm.includes('consult')));

  const isReschedule =
    norm.includes('reagendar') ||
    norm.includes('remarcar') ||
    norm.includes('mudar horario') ||
    norm.includes('trocar horario') ||
    norm.includes('alterar horario');

  const isListMyAppts =
    norm.includes('meu agendamento') ||
    norm.includes('meus agendamentos') ||
    norm.includes('minha consulta') ||
    norm.includes('meu horario') ||
    norm.includes('consulta marcada');

  const isBookRequest =
    !isCancel &&
    !isReschedule &&
    (norm.includes('agendar') || norm.includes('marcar')) &&
    Boolean(dateStr) &&
    Boolean(timeStr);

  // 1. LIST CLIENT APPOINTMENTS
  if (isListMyAppts && !isCancel && !isReschedule) {
    const appts = await listAppointments({
      tenantId: params.tenantId,
      contactId: params.contactId ?? undefined,
      clientPhone: !params.contactId ? params.contactPhone : undefined,
      includeCancelled: false,
    });
    const upcoming = appts.filter((a) => new Date(a.startAt).getTime() >= Date.now() - 3600000);

    if (upcoming.length === 0) {
      return {
        handled: true,
        actionType: 'APPOINTMENTS_LISTED',
        replyText: `Consultei nossa agenda da ${params.tenantName} e não encontrei nenhum agendamento ativo no momento. Gostaria de ver os horários disponíveis para agendar?`,
      };
    }

    const lines = upcoming
      .slice(0, 3)
      .map(
        (a) =>
          `• ${a.serviceName} em ${formatDateBrFromISO(a.date)} às ${a.startTime}` +
          (a.professionalName ? ` com ${a.professionalName}` : '') +
          (a.unitName ? ` (${a.unitName})` : '')
      )
      .join('\n');

    return {
      handled: true,
      actionType: 'APPOINTMENTS_LISTED',
      replyText: `Encontrei seu(s) agendamento(s) ativo(s) na ${params.tenantName}:\n${lines}\n\nSe desejar reagendar ou cancelar, basta me informar!`,
    };
  }

  // 2. CANCEL APPOINTMENT
  if (isCancel) {
    const appts = await listAppointments({
      tenantId: params.tenantId,
      contactId: params.contactId ?? undefined,
      clientPhone: !params.contactId ? params.contactPhone : undefined,
      includeCancelled: false,
    });
    const active = appts.find((a) => new Date(a.startAt).getTime() >= Date.now() - 3600000);

    if (!active) {
      return {
        handled: true,
        actionType: 'APPOINTMENTS_LISTED',
        replyText: `Consultei nossa agenda oficial e não localizei nenhum agendamento ativo para cancelar. Caso queira marcar um novo horário, estou à disposição!`,
      };
    }

    try {
      await cancelAppointment({
        tenantId: params.tenantId,
        appointmentId: active.id,
        reason: 'Cancelamento solicitado pelo cliente via WhatsApp/IA',
        actor,
      });

      return {
        handled: true,
        actionType: 'APPOINTMENT_CANCELLED',
        appointmentId: active.id,
        replyText: `Pronto! Seu agendamento de *${active.serviceName}* do dia *${formatDateBrFromISO(active.date)}* às *${active.startTime}* foi cancelado e o horário já foi liberado em nossa agenda. Quando quiser remarcar, é só me chamar!`,
      };
    } catch (err: any) {
      return {
        handled: true,
        triggeredHandoff: true,
        replyText: err?.message || 'Não foi possível cancelar automaticamente. Vou transferir para nossa equipe ajudar você.',
      };
    }
  }

  // 3. RESCHEDULE APPOINTMENT
  if (isReschedule) {
    const appts = await listAppointments({
      tenantId: params.tenantId,
      contactId: params.contactId ?? undefined,
      clientPhone: !params.contactId ? params.contactPhone : undefined,
      includeCancelled: false,
    });
    const active = appts.find((a) => new Date(a.startAt).getTime() >= Date.now() - 3600000);

    if (!active) {
      return {
        handled: true,
        actionType: 'APPOINTMENTS_LISTED',
        replyText: `Não encontrei um agendamento ativo para reagendar. Se quiser fazer um novo agendamento, me informe o dia e horário desejados!`,
      };
    }

    if (!dateStr || !timeStr) {
      const targetDate = dateStr ?? getTodayBrazilDateStr(1);
      const avail = await getAvailableSlots({
        tenantId: params.tenantId,
        date: targetDate,
        serviceId: active.serviceId,
        professionalId: active.professionalId,
        unitId: active.unitId,
        excludeAppointmentId: active.id,
      });
      const preview = avail.slots.slice(0, 6).map((s) => s.label).join(', ');
      return {
        handled: true,
        actionType: 'AVAILABILITY_CHECKED',
        replyText:
          `Localizei seu agendamento atual de *${active.serviceName}* (${formatDateBrFromISO(active.date)} às ${active.startTime}). ` +
          (preview
            ? `Para *${formatDateBrFromISO(targetDate)}*, temos horários livres em: *${preview}*. Qual novo horário você prefere?`
            : `Para *${formatDateBrFromISO(targetDate)}* não temos horários livres. Qual outra data gostaria de verificar?`),
      };
    }

    const newStartAt = buildBrazilDateTime(dateStr, timeStr);
    try {
      const updated = await updateAppointment({
        tenantId: params.tenantId,
        appointmentId: active.id,
        startAt: newStartAt,
        actor,
      });

      return {
        handled: true,
        actionType: 'APPOINTMENT_RESCHEDULED',
        appointmentId: updated.id,
        replyText: `Perfeito! Reagendei seu atendimento de *${updated.serviceName}* para *${formatDateBrFromISO(updated.date)}* às *${updated.startTime}*${updated.professionalName ? ` com ${updated.professionalName}` : ''}. Nossa agenda já foi atualizada!`,
      };
    } catch (err: any) {
      if (err instanceof ScheduleConflictError || err instanceof ScheduleValidationError) {
        const altsText =
          err.alternatives.length > 0
            ? ` Horários alternativos disponíveis: ${err.alternatives
                .map((a) => `${formatDateBrFromISO(a.startAt.slice(0, 10))} às ${a.label}`)
                .join(' | ')}.`
            : '';
        return {
          handled: true,
          actionType: 'CONFLICT_ALTERNATIVES',
          replyText: `Não consegui reagendar para ${formatDateBrFromISO(dateStr)} às ${timeStr}: ${err.message}${altsText} Qual dessas opções fica melhor?`,
        };
      }
      throw err;
    }
  }

  // 4. CREATE APPOINTMENT (with real DB conflict check)
  if (isBookRequest && dateStr && timeStr) {
    const startAt = buildBrazilDateTime(dateStr, timeStr);
    try {
      const created = await createAppointment({
        tenantId: params.tenantId,
        contactId: params.contactId ?? null,
        clientName: params.contactName || 'Cliente WhatsApp',
        clientPhone: params.contactPhone || '',
        serviceId: matchedService?.id ?? null,
        serviceName: matchedService?.name ?? 'Atendimento',
        professionalId: matchedProfessional?.id ?? null,
        unitId: matchedUnit?.id ?? null,
        startAt,
        origin: 'AI',
        notes: `Agendado via IA (${params.userMessage.slice(0, 140)})`,
        actor,
      });

      return {
        handled: true,
        actionType: 'APPOINTMENT_CREATED',
        appointmentId: created.id,
        replyText:
          `Agendamento confirmado na agenda oficial da ${params.tenantName}! ✅\n` +
          `📌 Serviço: *${created.serviceName}* (${created.durationMinutes} min)\n` +
          `📅 Data: *${formatDateBrFromISO(created.date)}* às *${created.startTime}*\n` +
          (created.professionalName ? `👩‍⚕️ Profissional: ${created.professionalName}\n` : '') +
          (created.unitName ? `📍 Unidade: ${created.unitName}` : ''),
      };
    } catch (err: any) {
      if (err instanceof ScheduleConflictError || err instanceof ScheduleValidationError) {
        const altsText =
          err.alternatives.length > 0
            ? ` Tenho estes horários livres disponíveis: *${err.alternatives
                .map((a) => `${a.label}`)
                .join(', ')}*.`
            : '';
        return {
          handled: true,
          actionType: 'CONFLICT_ALTERNATIVES',
          replyText: `O horário de ${formatDateBrFromISO(dateStr)} às ${timeStr} não está disponível (${err.message}).${altsText} Deseja que eu reserve algum desses horários alternativos?`,
        };
      }
      throw err;
    }
  }

  // 5. CHECK REAL AVAILABILITY FOR A DATE (default: tomorrow or today)
  const targetDate = dateStr ?? getTodayBrazilDateStr(1);
  const avail = await getAvailableSlots({
    tenantId: params.tenantId,
    date: targetDate,
    serviceId: matchedService?.id ?? null,
    professionalId: matchedProfessional?.id ?? null,
    unitId: matchedUnit?.id ?? null,
  });

  if (!avail.isOpen || avail.slots.length === 0) {
    const nextDate = getTodayBrazilDateStr(dateStr ? 2 : 2);
    const nextAvail = await getAvailableSlots({
      tenantId: params.tenantId,
      date: nextDate,
      serviceId: matchedService?.id ?? null,
      professionalId: matchedProfessional?.id ?? null,
      unitId: matchedUnit?.id ?? null,
    });
    const altPreview = nextAvail.slots.slice(0, 5).map((s) => s.label).join(', ');
    return {
      handled: true,
      actionType: 'AVAILABILITY_CHECKED',
      replyText:
        `Consultei nossa agenda em tempo real e não há horários disponíveis em *${formatDateBrFromISO(targetDate)}*` +
        (avail.reason ? ` (${avail.reason})` : '') +
        `.` +
        (altPreview
          ? ` Para *${formatDateBrFromISO(nextDate)}*, temos horários livres às *${altPreview}*. Deseja agendar algum deles?`
          : ` Qual outra data você prefere que eu verifique?`),
    };
  }

  const slotsPreview = avail.slots.slice(0, 6).map((s) => s.label).join(', ');
  return {
    handled: true,
    actionType: 'AVAILABILITY_CHECKED',
    replyText:
      `Consultei nossa agenda em tempo real para *${matchedService?.name ?? 'Atendimento'}* (${avail.durationMinutes} min)` +
      (matchedProfessional ? ` com *${matchedProfessional.name}*` : '') +
      (matchedUnit ? ` na *${matchedUnit.name}*` : '') +
      `:\n📅 Em *${formatDateBrFromISO(targetDate)}*, temos horários disponíveis às: *${slotsPreview}*.\n` +
      `Qual horário você prefere para eu confirmar sua reserva?`,
  };
}
