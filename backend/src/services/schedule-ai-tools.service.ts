import {
  ConversationAIContext,
  PresentedOption,
} from './conversation-context.service';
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
    | 'AWAITING_BOOKING_CONFIRMATION'
    | 'AWAITING_DATE_DISAMBIGUATION'
    | 'APPOINTMENT_CREATED'
    | 'APPOINTMENT_RESCHEDULED'
    | 'APPOINTMENT_CANCELLED'
    | 'APPOINTMENTS_LISTED'
    | 'CONFLICT_ALTERNATIVES'
    | 'AWAITING_TIME_CHOICE';
  appointmentId?: string;
  triggeredHandoff?: boolean;
}

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function getTodayBrazilParts(): { year: number; month: number; day: number; dateStr: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = Number(parts.find((p) => p.type === 'year')?.value ?? '2026');
  const m = Number(parts.find((p) => p.type === 'month')?.value ?? '12');
  const d = Number(parts.find((p) => p.type === 'day')?.value ?? '1');
  return {
    year: y,
    month: m,
    day: d,
    dateStr: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
  };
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

export function formatDateBrFromISO(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

export function formatWeekdayAndDateBr(dateStr: string): string {
  const dt = buildBrazilDateTime(dateStr, '12:00');
  const label = dt.toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'America/Sao_Paulo',
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const MONTH_MAP: Record<string, number> = {
  janeiro: 1,
  jan: 1,
  fevereiro: 2,
  fev: 2,
  marco: 3,
  mar: 3,
  abril: 4,
  abr: 4,
  maio: 5,
  mai: 5,
  junho: 6,
  jun: 6,
  julho: 7,
  jul: 7,
  agosto: 8,
  ago: 8,
  setembro: 9,
  set: 9,
  outubro: 10,
  out: 10,
  novembro: 11,
  nov: 11,
  dezembro: 12,
  dez: 12,
};

/**
 * Intelligent Portuguese date extractor:
 * Supports YYYY-MM-DD, DD/MM(/YYYY), "5 de dezembro (de 2026)", "dia 03", "dia 10",
 * "hoje", "amanhã", "depois de amanhã", and weekdays ("segunda".."sábado").
 */
export function extractDateFromMessage(normMsg: string): string | null {
  const today = getTodayBrazilParts();

  // 1. Explicit YYYY-MM-DD
  const isoMatch = normMsg.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  // 2. Explicit DD/MM(/YYYY)
  const brMatch = normMsg.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (brMatch) {
    const day = Number(brMatch[1]);
    const month = Number(brMatch[2]);
    let year = brMatch[3]
      ? brMatch[3].length === 2
        ? Number(`20${brMatch[3]}`)
        : Number(brMatch[3])
      : today.year;
    if (!brMatch[3] && (month < today.month || (month === today.month && day < today.day))) {
      year += 1;
    }
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 3. Natural Portuguese "5 de dezembro (de 2026)" or "dia 5 de dezembro"
  const monthRegex = new RegExp(
    `\\b(?:dia\\s+)?(\\d{1,2})\\s+de\\s+(${Object.keys(MONTH_MAP).join('|')})(?:\\s+de\\s+(20\\d{2}))?\\b`
  );
  const natMonthMatch = normMsg.match(monthRegex);
  if (natMonthMatch) {
    const day = Number(natMonthMatch[1]);
    const month = MONTH_MAP[natMonthMatch[2]];
    let year = natMonthMatch[3] ? Number(natMonthMatch[3]) : today.year;
    if (!natMonthMatch[3] && (month < today.month || (month === today.month && day < today.day))) {
      year += 1;
    }
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 4. Relative "dia 03", "dia 10", "para o dia 5" (WITHOUT month!) -> resolves to current/next month!
  const bareDayMatch = normMsg.match(/\bdia\s+(\d{1,2})\b/);
  if (bareDayMatch) {
    const day = Number(bareDayMatch[1]);
    if (day >= 1 && day <= 31) {
      let month = today.month;
      let year = today.year;
      if (day < today.day) {
        month += 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
      }
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  if (normMsg.includes('depois de amanha')) return getTodayBrazilDateStr(2);
  if (normMsg.includes('amanha')) return getTodayBrazilDateStr(1);
  if (normMsg.includes('hoje')) return getTodayBrazilDateStr(0);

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

export function extractTimeFromMessage(normMsg: string): string | null {
  const spokenMap: Record<string, number> = {
    sete: 7,
    oito: 8,
    nove: 9,
    dez: 10,
    onze: 11,
    doze: 12,
    treze: 13,
    quatorze: 14,
    catorze: 14,
    quinze: 15,
    dezesseis: 16,
    dezessete: 17,
    dezoito: 18,
  };
  for (const [word, h] of Object.entries(spokenMap)) {
    if (normMsg.includes(`${word} e meia`)) {
      return `${String(h).padStart(2, '0')}:30`;
    }
    if (new RegExp(`\\b(?:as\\s+)?${word}\\s*(?:horas?)?\\b`).test(normMsg)) {
      return `${String(h).padStart(2, '0')}:00`;
    }
  }

  const m1 = normMsg.match(/\b(\d{1,2})\s*(?::|h)\s*(\d{2})?\b/);
  if (m1) {
    const h = Number(m1[1]);
    const min = m1[2] ? Number(m1[2]) : 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
  }

  const m2 = normMsg.match(/\b(?:as|para|horario)\s+(\d{1,2})\s*(?:horas?)?\b/);
  if (m2) {
    const h = Number(m2[1]);
    if (h >= 6 && h <= 22) {
      return `${String(h).padStart(2, '0')}:00`;
    }
  }
  return null;
}

export function isAffirmativeResponse(normMsg: string): boolean {
  const clean = normMsg.replace(/[!?.,]+/g, '').trim();
  return (
    /^(sim|s|claro|com certeza|eu gostaria|gostaria|quero|quero sim|pode|pode sim|pode ver|pode verificar|pode confirmar|pode agendar|pode marcar|confirmar|confirmo|confirmado|sim confirmado|sim confirmo|esta confirmado|esta correto|tudo certo|tudo ok|combinado|fechado|por favor|ok|beleza|otimo|perfeito|bora|vamos)$/.test(
      clean
    ) || /^(sim|ok|perfeito|beleza)\s+(confirm\w*|pode\w*|certo|correto|fechado|combinado|agendar|marcar)\b/.test(clean)
  );
}

export function isReserveIntent(normMsg: string): boolean {
  return /\b(reservar|quero reservar|pode marcar|pode agendar|marcar esse|confirma|confirmar|confirmo|confirmado|fechar esse|vou querer)\b/.test(
    normMsg
  );
}

export function isServicesCatalogQuestion(userMessage: string): boolean {
  const norm = normalizeText(userMessage);
  return (
    /\b(quais|qual|que|lista|listar|ver|tem|fazem|outros|outro|mais)\b.*\b(servic\w*|servi\s*os|tratamento\w*|procedimento\w*|exame\w*|lente\w*|produto\w*|opcoes)\b/.test(
      norm
    ) ||
    /\b(saber|conhecer|detalhes?|detalhamento|informac\w*|falar|explicar?|mostr\w*|passa\w*|enviar?|manda\w*|sobre)\b.*\b(servic\w*|servi\s*os|tratamentos|procedimentos|opcoes de servicos?)\b/.test(
      norm
    ) ||
    /\b(o que voces fazem|servicos disponiveis|servico disponivel|servicos disponivel|quais servicos|quais sao os servicos|quais sao o servicos|outros servicos)\b/.test(
      norm
    )
  );
}

export function isBusinessHoursOrLocationQuestion(userMessage: string): boolean {
  const norm = normalizeText(userMessage);
  return (
    /\b(horario|horarios)\s+(de\s+)?(atendimento|funcionamento|abertura|fechamento)\b/.test(norm) ||
    /\b(que horas\s+(?:que\s+)?abre|que horas\s+(?:que\s+)?fecha|quais dias.*(abert|atua|funcion)|dias de funcionamento|dias e horarios de funcionamento|funciona sabado|abre sabado|abre domingo|onde fica|qual o endereco|quais unidades|endereco da clinica)\b/.test(
      norm
    )
  );
}

export function isListMyAppointmentsIntent(normMsg: string): boolean {
  return (
    /\b(meus?\s+agendamentos?|minhas?\s+consultas?|meus?\s+horarios?|consulta\s+marcada|agendamento\s+marcado)\b/.test(
      normMsg
    ) ||
    /\b(eu\s+)?(tenho|possuo)\s+(alguma?|algum|um|uma)?\s*(consulta|agendamento|horario|compromisso)\b/.test(
      normMsg
    ) ||
    /\b(tem|existe)\s+(alguma?|algum)?\s*(consulta|agendamento|horario)\s+(marcada?|agendada?|meu|minha|pra\s+mim|para\s+mim)\b/.test(
      normMsg
    ) ||
    /\b(qual|quais|que)\b.*\b(dia|data|horario|hora)\b.*\b(minha|meu|da|do)\s+(consulta|agendamento|atendimento|compromisso)\b/.test(
      normMsg
    )
  );
}

export function isVagueOrGeneralTriageRequest(normMsg: string): boolean {
  return /\b(nao\s+sei|nao\s+tenho\s+certeza|qualquer\s+um|tanto\s+faz|estou\s+com\s+dor|to\s+com\s+dor|com\s+dor|dor\s+no\s+dente|dor\s+de\s+dente|sentindo\s+dor|doendo|inchado|incomodo|incomodando|sangrando|sensibilidade|triagem|servico\s+geral|consulta\s+geral|avaliacao\s+geral|avaliacao\s+inicial|consulta\s+inicial|clinica\s+geral|algo\s+geral|nao\s+sei\s+qual|primeira\s+avaliacao|rotina)\b/.test(
    normMsg
  );
}

export function extractMentionedDoctorName(normMsg: string): string | null {
  const m = normMsg.match(/\b(?:dr|dra|doutor|doutora)\.?\s+([a-z]{3,20})\b/);
  return m ? m[1] : null;
}

export function isCancelAppointmentIntent(normMsg: string): boolean {
  return (
    /\b(cancelar|desmarcar)\b/.test(normMsg) &&
    !/\b(nao cancelar|nao quero cancelar|nao desmarcar)\b/.test(normMsg)
  );
}
export function isScheduleIntentMessage(
  userMessage: string,
  ctx?: ConversationAIContext
): boolean {
  // NEVER hijack a general services catalog question OR business hours/location question!
  if (isServicesCatalogQuestion(userMessage) || isBusinessHoursOrLocationQuestion(userMessage)) {
    return false;
  }

  const norm = normalizeText(userMessage);

  if (
    ctx &&
    (ctx.awaiting === 'select_date_or_slot' ||
      ctx.awaiting === 'confirm_check_availability' ||
      ctx.awaiting === 'confirm_booking')
  ) {
    if (
      isAffirmativeResponse(norm) ||
      isReserveIntent(norm) ||
      extractDateFromMessage(norm) !== null ||
      extractTimeFromMessage(norm) !== null ||
      /^(?:(?:quero\s+a\s+|a\s+)?(?:opcao|numero|item)\s+)?\d{1,2}\.?$/.test(norm)
    ) {
      return true;
    }
  }

  const keywords = [
    'agendar',
    'agendamento',
    'marcar',
    'reservar',
    'reserva',
    'horario',
    'horarios',
    'disponibilidade',
    'dia livre',
    'vaga',
    'encaixe',
    'reagendar',
    'remarcar',
    'mudar horario',
    'mudar de horario',
    'trocar horario',
    'trocar de horario',
    'alterar horario',
    'alterar de horario',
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
  return (
    keywords.some((kw) => norm.includes(kw)) ||
    isListMyAppointmentsIntent(norm) ||
    isCancelAppointmentIntent(norm) ||
    (isVagueOrGeneralTriageRequest(norm) &&
      /\b(quero|queria|gostaria|preciso|posso|passar|fazer|consulta|avaliacao|triagem|atendimento|dor)\b/.test(
        norm
      )) ||
    (extractDateFromMessage(norm) !== null &&
      (norm.includes('dispon') || norm.includes('tem') || norm.includes('livre') || norm.includes('dia')))
  );
}

async function fetchNextThreeAvailableDates(params: {
  tenantId: string;
  startFromDateStr?: string;
  serviceId?: string | null;
  professionalId?: string | null;
  unitId?: string | null;
}) {
  const results: { dateStr: string; slots: { startAt: string; endAt: string; label: string }[] }[] =
    [];
  const baseDate = params.startFromDateStr
    ? buildBrazilDateTime(params.startFromDateStr, '12:00')
    : buildBrazilDateTime(getTodayBrazilDateStr(0), '12:00');

  for (let offset = 0; offset < 14 && results.length < 3; offset++) {
    const probe = new Date(baseDate.getTime() + offset * 86400000);
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(probe);
    const dStr = `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;

    const avail = await getAvailableSlots({
      tenantId: params.tenantId,
      date: dStr,
      serviceId: params.serviceId,
      professionalId: params.professionalId,
      unitId: params.unitId,
    });

    if (avail.isOpen && avail.slots.length > 0) {
      results.push({ dateStr: dStr, slots: avail.slots.slice(0, 4) });
    }
  }
  return results;
}

export interface PresentedSlotResolution {
  chosenOption?: PresentedOption;
  ambiguous?: {
    num: number;
    optionByDay: PresentedOption;
    optionByIndex: PresentedOption;
  };
}

/**
 * Resolves a numeric reply against presented slot options, detecting when a bare
 * number (e.g. "3") collides between an option index (e.g. 3 -> 05/12) and a
 * day of the month (e.g. dia 03 -> 03/12) in a date-selection prompt.
 */
export function resolvePresentedSlotOption(
  normMsg: string,
  ctx: ConversationAIContext
): PresentedSlotResolution {
  if (ctx.presentedOptions.length === 0) return {};

  const explicitOptMatch = normMsg.match(
    /^(?:(?:quero\s+a\s+|a\s+)?(?:opcao|numero|item)\s+)(\d{1,2})\.?$/
  );
  if (explicitOptMatch) {
    const idx = Number(explicitOptMatch[1]);
    return { chosenOption: ctx.presentedOptions.find((o) => o.index === idx) };
  }

  const bareNumMatch = normMsg.match(/^(\d{1,2})\.?$/);
  if (!bareNumMatch) return {};

  const num = Number(bareNumMatch[1]);
  const optionByIndex = ctx.presentedOptions.find((o) => o.index === num);

  const distinctDates = new Set(
    ctx.presentedOptions.filter((o) => o.type === 'slot' && o.date).map((o) => o.date!)
  );
  const isDateSelectionPrompt =
    ctx.awaiting === 'select_date_or_slot' &&
    Boolean(ctx.pendingTime) &&
    distinctDates.size > 1 &&
    distinctDates.size === ctx.presentedOptions.length &&
    ctx.presentedOptions.every((o) => o.type === 'slot' && Boolean(o.date) && o.time === ctx.pendingTime);

  if (isDateSelectionPrompt && num >= 1 && num <= 31) {
    const optionByDay = ctx.presentedOptions.find(
      (o) => o.date && Number(o.date.split('-')[2]) === num
    );
    if (optionByIndex && optionByDay && optionByIndex.date !== optionByDay.date) {
      return { ambiguous: { num, optionByDay, optionByIndex } };
    }
    if (!optionByIndex && optionByDay) {
      return { chosenOption: optionByDay };
    }
  }

  return { chosenOption: optionByIndex };
}

export async function handleAIScheduleTool(params: {
  tenantId: string;
  tenantName: string;
  agentName: string;
  userMessage: string;
  ctx: ConversationAIContext;
  contactId?: string | null;
  contactName?: string;
  contactPhone?: string;
}): Promise<AIScheduleActionResult> {
  const { ctx } = params;
  if (!isScheduleIntentMessage(params.userMessage, ctx)) {
    return { handled: false };
  }

  const norm = normalizeText(params.userMessage);
  const { units, professionals, services } = await ensureTenantScheduleDefaults(params.tenantId);

  const actor = {
    type: 'AI' as const,
    name: params.agentName,
  };

  // Stopwords that must NEVER trigger an explicit service match on their own
  const SERVICE_MATCH_STOPWORDS = new Set([
    'consulta',
    'avaliacao',
    'clinica',
    'geral',
    'dentaria',
    'dentario',
    'completa',
    'completo',
    'para',
    'com',
    'sobre',
  ]);

  // Match service by best score — ONLY when customer actually mentioned a service!
  const wantsGeneralOrInitial =
    isVagueOrGeneralTriageRequest(norm) &&
    !/\b(3d|digital|lente|lentes|clareamento|implante|aparelho|invisalign|siso|extracao|limpeza|profilaxia|restauracao|protese)\b/.test(
      norm
    );

  let explicitService: (typeof services)[number] | undefined;
  let bestSvcScore = 0;

  for (const s of services) {
    const sNorm = normalizeText(s.name);
    let score = 0;
    if (norm.includes(sNorm)) score += 20;
    if (wantsGeneralOrInitial && (sNorm.includes('geral') || sNorm.includes('triagem'))) {
      score += 15;
    }
    const tokens = sNorm
      .split(/[\s/]+/)
      .filter((t) => t.length > 3 && !SERVICE_MATCH_STOPWORDS.has(t));
    for (const t of tokens) {
      if (norm.includes(t)) score += 5;
    }
    if (score > bestSvcScore) {
      bestSvcScore = score;
      explicitService = s;
    }
  }

  const pendingService = ctx.pendingServiceId
    ? services.find((s) => s.id === ctx.pendingServiceId)
    : undefined;
  const generalFallback =
    services.find((s) => {
      const n = normalizeText(s.name);
      return n.includes('geral') || n.includes('triagem');
    }) ?? services[0];

  // Check if customer explicitly mentioned a professional name (existing OR non-existent!)
  const findProfByName = (list: typeof professionals) =>
    list.find((p) => {
      const pNorm = normalizeText(p.name);
      const tokens = pNorm
        .replace(/\b(dr|dra|doutor|doutora)\.?\b/g, '')
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 2);
      return tokens.some((t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(norm));
    });

  const explicitProfInAll = findProfByName(professionals);
  const mentionedDoctorWord = extractMentionedDoctorName(norm);
  const mentionedUnknownDoctor =
    Boolean(mentionedDoctorWord) && !explicitProfInAll ? mentionedDoctorWord : null;

  // Detect intents BEFORE requiring service (list / cancel / reschedule do NOT need a new service!)
  const rawIsCancel = isCancelAppointmentIntent(norm);
  const hasNewScheduleTargetInSameMsg =
    /\b(marcar|agendar|trocar|mudar|reagendar|remarcar)\b/.test(norm) ||
    (extractDateFromMessage(norm) !== null && extractTimeFromMessage(norm) !== null);
  const isCancel = rawIsCancel && !hasNewScheduleTargetInSameMsg;

  const isReschedule =
    (rawIsCancel && hasNewScheduleTargetInSameMsg) ||
    norm.includes('reagendar') ||
    norm.includes('remarcar') ||
    norm.includes('mudar horario') ||
    norm.includes('mudar de horario') ||
    norm.includes('trocar horario') ||
    norm.includes('trocar de horario') ||
    norm.includes('alterar horario') ||
    norm.includes('alterar de horario');

  const isListMyAppts = isListMyAppointmentsIntent(norm);

  // If customer asked for a doctor/professional who does NOT exist in this tenant, tell them clearly!
  if (mentionedUnknownDoctor && !isCancel && !isListMyAppts) {
    const capName =
      mentionedUnknownDoctor.charAt(0).toUpperCase() + mentionedUnknownDoctor.slice(1);
    const profList = professionals
      .map((p) => `• *${p.name}* (${p.specialty})`)
      .join('\n');
    ctx.awaiting = 'none';
    return {
      handled: true,
      actionType: 'AVAILABILITY_CHECKED',
      replyText:
        `Não encontrei *Dr(a). ${capName}* na nossa equipe cadastrada aqui da ${params.tenantName}.\n\n` +
        `Nossos profissionais disponíveis são:\n${profList}\n\n` +
        `Com qual deles você prefere agendar — e qual procedimento gostaria de fazer?`,
    };
  }

  // Track if we auto-routed to general triage due to vague/pain request (so we explain transparently!)
  let triageFallbackNotice = '';
  let matchedService: (typeof services)[number] | null = explicitService ?? pendingService ?? null;

  if (!matchedService && !isCancel && !isReschedule && !isListMyAppts) {
    if (wantsGeneralOrInitial && generalFallback) {
      matchedService = generalFallback;
      triageFallbackNotice =
        `Como você não direcionou para um serviço específico, vou te direcionar para o nosso serviço geral (*${generalFallback.name}* — consulta de triagem inicial).\n\n`;
    } else if (services.length > 0) {
      // NEVER silently assume a service when the customer hasn't told us yet!
      // Preserve any date/time/professional they already mentioned so they don't repeat it.
      const preDate = extractDateFromMessage(norm);
      const preTime = extractTimeFromMessage(norm);
      if (preDate) ctx.pendingDate = preDate;
      if (preTime) ctx.pendingTime = preTime;
      if (explicitProfInAll) {
        ctx.pendingProfessionalId = explicitProfInAll.id;
        if (explicitProfInAll.unitId) ctx.pendingUnitId = explicitProfInAll.unitId;
      }

      const eligibleServices = explicitProfInAll && explicitProfInAll.serviceIds?.length
        ? services.filter((s) => explicitProfInAll.serviceIds.includes(s.id))
        : services;
      const listToShow = eligibleServices.length > 0 ? eligibleServices : services;

      const opts: PresentedOption[] = listToShow.map((s, idx) => ({
        index: idx + 1,
        type: 'service',
        label: s.name,
        serviceId: s.id,
        serviceName: s.name,
      }));
      if (generalFallback) {
        opts.push({
          index: listToShow.length + 1,
          type: 'service',
          label: 'Não sei / Estou com dor (Consulta Geral de Triagem)',
          serviceId: generalFallback.id,
          serviceName: generalFallback.name,
          value: '__triage__',
        });
      }

      ctx.presentedOptions = opts;
      ctx.awaiting = 'select_service';

      const svcLines = listToShow
        .map((s, idx) => {
          const priceStr = s.requiresInPersonQuote
            ? 'Orçamento presencial'
            : s.price > 0
              ? `R$ ${s.price.toFixed(2).replace('.', ',')}`
              : 'Consulte';
          return `${idx + 1}. *${s.name}* (${s.durationMinutes} min · ${priceStr})`;
        })
        .join('\n');
      const triageLine = generalFallback
        ? `\n${listToShow.length + 1}. *Não sei / Estou com dor* (direcionar para *${generalFallback.name}*)`
        : '';
      const keptContextHint =
        preDate || preTime || explicitProfInAll
          ? `Anotei ${[
              explicitProfInAll ? `sua preferência por *${explicitProfInAll.name}*` : '',
              preDate ? `o dia *${formatDateBrFromISO(preDate)}*` : '',
              preTime ? `às *${preTime}*` : '',
            ]
              .filter(Boolean)
              .join(' ')}. `
          : '';

      return {
        handled: true,
        actionType: 'AWAITING_TIME_CHOICE',
        replyText:
          `${keptContextHint}Antes de consultar os horários na agenda, qual serviço ou procedimento você gostaria de agendar?\n\n` +
          `${svcLines}${triageLine}\n\n` +
          `Pode responder com o *número* ou o *nome do serviço* (se não souber ou estiver com dor, é só me dizer que eu te encaminho para a consulta geral de triagem!).`,
      };
    }
  }

  // Match compatible professional (respecting professional.serviceIds compatibility!)
  const compatibleProfessionals = matchedService
    ? professionals.filter(
        (p) => !p.serviceIds || p.serviceIds.length === 0 || p.serviceIds.includes(matchedService!.id)
      )
    : professionals;
  const eligibleProfs = compatibleProfessionals.length > 0 ? compatibleProfessionals : professionals;

  const pendingProfInAll = ctx.pendingProfessionalId
    ? professionals.find((p) => p.id === ctx.pendingProfessionalId)
    : undefined;
  const requestedProf = explicitProfInAll ?? pendingProfInAll;
  const allowsSwitchingProf =
    !explicitProfInAll &&
    /\b(manter|outro profissional|outro medico|outro dentista|qualquer profissional|qualquer um|pode ser outro|com o outro|com a outra)\b/.test(
      norm
    );

  // If customer explicitly asked for (or previously selected) a real professional who does NOT perform matchedService,
  // NEVER silently override them with another doctor! Explain clearly and let them choose.
  if (
    requestedProf &&
    matchedService &&
    !eligibleProfs.some((p) => p.id === requestedProf.id) &&
    !allowsSwitchingProf &&
    !isCancel &&
    !isListMyAppts
  ) {
    const profServices = services.filter(
      (s) => !requestedProf.serviceIds?.length || requestedProf.serviceIds.includes(s.id)
    );
    const compatibleDoc = eligibleProfs[0];
    const profOpts: PresentedOption[] = profServices.map((s, idx) => ({
      index: idx + 1,
      type: 'service',
      label: s.name,
      serviceId: s.id,
      serviceName: s.name,
    }));
    if (compatibleDoc) {
      profOpts.push({
        index: profServices.length + 1,
        type: 'service',
        label: `Manter ${matchedService.name} com ${compatibleDoc.name}`,
        serviceId: matchedService.id,
        serviceName: matchedService.name,
        value: `__switch_prof__:${compatibleDoc.id}`,
      });
    }
    const preDate = extractDateFromMessage(norm);
    const preTime = extractTimeFromMessage(norm);
    if (preDate) ctx.pendingDate = preDate;
    if (preTime) ctx.pendingTime = preTime;
    ctx.pendingProfessionalId = requestedProf.id;
    if (requestedProf.unitId) ctx.pendingUnitId = requestedProf.unitId;
    ctx.presentedOptions = profOpts;
    ctx.awaiting = 'select_service';

    const svcList = profServices.map((s, idx) => `${idx + 1}. *${s.name}*`).join('\n');
    const switchOptionLine = compatibleDoc
      ? `\n${profServices.length + 1}. Manter *${matchedService.name}* com *${compatibleDoc.name}*`
      : '';
    return {
      handled: true,
      actionType: 'AWAITING_TIME_CHOICE',
      replyText:
        `O(a) *${requestedProf.name}* não realiza o procedimento *${matchedService.name}*` +
        (compatibleDoc ? ` (esse procedimento é feito por *${compatibleDoc.name}*)` : '') +
        `.\n\nEscolha uma opção pelo número:\n${svcList}${switchOptionLine}`,
    };
  }

  if (allowsSwitchingProf && requestedProf && !eligibleProfs.some((p) => p.id === requestedProf.id)) {
    ctx.pendingProfessionalId = null;
  }

  const wantsOtherUnit =
    units.length > 1 &&
    /\b(outra unidade|outro consultorio|outra clinica|outra filial|na outra|em outra unidade|outra loja)\b/.test(
      norm
    );

  const explicitUnitByName = units.find((u) => {
    const uNorm = normalizeText(u.name);
    const tokens = uNorm
      .replace(/\b(unidade|escritorio)\b/g, '')
      .trim()
      .split(/\s+/)
      .filter((t) => t.length > 2);
    return tokens.some((t) => norm.includes(t));
  });

  const pendingUnit = ctx.pendingUnitId ? units.find((u) => u.id === ctx.pendingUnitId) : undefined;
  const switchedOtherUnit = wantsOtherUnit
    ? units.find((u) => u.id !== pendingUnit?.id) ?? units[0]
    : undefined;
  const explicitUnit = explicitUnitByName ?? switchedOtherUnit;

  const explicitProf = findProfByName(eligibleProfs);

  // Se o cliente escolheu explicitamente uma unidade (ou pediu "outra unidade"),
  // filtramos profissionais dessa unidade para não misturar profissional de Moema com Unidade Jardins!
  const unitScopedProfs = explicitUnit
    ? eligibleProfs.filter((p) => p.unitId === explicitUnit.id)
    : eligibleProfs;

  if (explicitUnit && !explicitProf && matchedService && unitScopedProfs.length === 0 && eligibleProfs.length > 0) {
    const altUnit = units.find((u) => u.id === eligibleProfs[0].unitId);
    const requestedDateForNotice = extractDateFromMessage(norm) ?? ctx.pendingDate;
    const requestedTimeForNotice = extractTimeFromMessage(norm) ?? ctx.pendingTime;
    const whenLabel =
      requestedDateForNotice && requestedTimeForNotice
        ? ` para *${formatDateBrFromISO(requestedDateForNotice)}* às *${requestedTimeForNotice}*`
        : requestedDateForNotice
          ? ` para *${formatDateBrFromISO(requestedDateForNotice)}*`
          : '';
    return {
      handled: true,
      actionType: 'AVAILABILITY_CHECKED',
      replyText:
        `Verifiquei na *${explicitUnit.name}*${whenLabel}, mas o procedimento *${matchedService.name}* não é realizado nessa unidade` +
        (altUnit
          ? ` — ele é atendido por *${eligibleProfs[0].name}* na *${altUnit.name}*`
          : '') +
        `.\n\nVocê prefere ver outros horários na *${altUnit?.name ?? 'unidade disponível'}*, escolher outro serviço ou entrar na *fila de encaixe*?`,
    };
  }

  const effectiveEligibleProfs = unitScopedProfs.length > 0 ? unitScopedProfs : eligibleProfs;
  const pendingProf = ctx.pendingProfessionalId
    ? effectiveEligibleProfs.find((p) => p.id === ctx.pendingProfessionalId)
    : undefined;
  const matchedProfessional = explicitProf ?? pendingProf ?? effectiveEligibleProfs[0] ?? null;

  const matchedUnit =
    explicitUnit ??
    units.find((u) => u.id === matchedProfessional?.unitId) ??
    pendingUnit ??
    units[0] ??
    null;

  // Persist resolved service/professional/unit into conversation context immediately
  // so follow-up messages ("dia 5 às 9:30") NEVER revert to an older service!
  if (matchedService) {
    ctx.pendingServiceId = matchedService.id;
    ctx.pendingServiceName = matchedService.name;
    ctx.topic = matchedService.name;
  }
  if (matchedProfessional) {
    ctx.pendingProfessionalId = matchedProfessional.id;
  }
  if (matchedUnit) {
    ctx.pendingUnitId = matchedUnit.id;
  }

  // Check if customer picked a numbered option ("10", "opção 3", "3.") or bare day ("3")
  const slotResolution = resolvePresentedSlotOption(norm, ctx);
  if (slotResolution.ambiguous) {
    const { num, optionByDay, optionByIndex } = slotResolution.ambiguous;
    const dayStr = String(num).padStart(2, '0');
    const indexDayStr = String(Number(optionByIndex.date!.split('-')[2])).padStart(2, '0');
    const timeLabel = ctx.pendingTime ?? optionByDay.time ?? '';
    ctx.awaiting = 'select_date_or_slot';
    ctx.presentedOptions = [
      {
        index: 1,
        type: 'slot',
        label: `${formatDateBrFromISO(optionByDay.date!)} às ${timeLabel}`,
        date: optionByDay.date,
        time: timeLabel,
      },
      {
        index: 2,
        type: 'slot',
        label: `${formatDateBrFromISO(optionByIndex.date!)} às ${timeLabel}`,
        date: optionByIndex.date,
        time: timeLabel,
      },
    ];
    return {
      handled: true,
      actionType: 'AWAITING_DATE_DISAMBIGUATION',
      replyText:
        `Só para confirmar: quando você respondeu *${num}*, você prefere o *dia ${dayStr}* (${formatWeekdayAndDateBr(optionByDay.date!)}) ou a *opção ${num}* (${formatWeekdayAndDateBr(optionByIndex.date!)}) às *${timeLabel}*?\n\n` +
        `1. Dia *${formatDateBrFromISO(optionByDay.date!)}* às *${timeLabel}*\n` +
        `2. Dia *${formatDateBrFromISO(optionByIndex.date!)}* às *${timeLabel}*\n\n` +
        `Para não haver confusão, responda com a data (ex.: *"dia ${dayStr}"* ou *"dia ${indexDayStr}"*) ou com *"opção 1"* / *"opção 2"*.`,
    };
  }
  const chosenOption = slotResolution.chosenOption;

  let dateStr = chosenOption?.date ?? extractDateFromMessage(norm);
  let timeStr = chosenOption?.time ?? extractTimeFromMessage(norm);

  // Ao trocar de unidade ("outra unidade" ou unidade explícita), preserva a data e o horário que o cliente estava buscando!
  if ((wantsOtherUnit || explicitUnitByName) && !chosenOption) {
    if (!dateStr && ctx.pendingDate) {
      dateStr = ctx.pendingDate;
    }
    if (!timeStr && ctx.pendingTime) {
      timeStr = ctx.pendingTime;
    }
  }

  // Check if there are MULTIPLE distinct dates in presentedOptions
  const distinctPresentedDates = Array.from(
    new Set(ctx.presentedOptions.filter((o) => o.type === 'slot' && o.date).map((o) => o.date!))
  );

  // Safe disambiguation: if client gave ONLY a time (e.g. "08:30") when multiple dates were shown,
  // check REAL availability per date so we ONLY present dates where that exact time is actually free!
  if (!dateStr && timeStr && !chosenOption) {
    if (distinctPresentedDates.length > 1) {
      const datesWithTime: string[] = [];
      for (const candidateDate of distinctPresentedDates) {
        const avail = await getAvailableSlots({
          tenantId: params.tenantId,
          date: candidateDate,
          serviceId: matchedService?.id ?? null,
          professionalId: matchedProfessional?.id ?? null,
          unitId: matchedUnit?.id ?? null,
        });
        if (avail.isOpen && avail.slots.some((s) => s.label === timeStr)) {
          datesWithTime.push(candidateDate);
        }
      }

      if (datesWithTime.length === 0) {
        ctx.pendingDate = null;
        ctx.pendingTime = null;
        ctx.awaiting = 'select_date_or_slot';
        return {
          handled: true,
          actionType: 'CONFLICT_ALTERNATIVES',
          replyText: `O horário das *${timeStr}* não está livre em nenhuma das datas listadas (${distinctPresentedDates.map(formatDateBrFromISO).join(', ')}). Qual outro horário ou data você prefere?`,
        };
      }

      if (datesWithTime.length === 1) {
        dateStr = datesWithTime[0];
      } else {
        ctx.pendingTime = timeStr;
        ctx.awaiting = 'select_date_or_slot';
        const datesList = datesWithTime
          .map((d, i) => `${i + 1}. ${formatWeekdayAndDateBr(d)} (${formatDateBrFromISO(d)})`)
          .join('\n');
        const exampleDay = String(Number(datesWithTime[0].split('-')[2])).padStart(2, '0');
        ctx.presentedOptions = datesWithTime.map((d, i) => ({
          index: i + 1,
          type: 'slot',
          label: `${formatDateBrFromISO(d)} às ${timeStr}`,
          date: d,
          time: timeStr!,
        }));
        return {
          handled: true,
          actionType: 'AWAITING_DATE_DISAMBIGUATION',
          replyText: `Anotei o horário das *${timeStr}*! Para qual dessas datas com esse horário livre você prefere?\n\n${datesList}\n\nPode responder com a data (ex.: *"dia ${exampleDay}"*) ou com *"opção 1"* / *"opção 2"*.`,
        };
      }
    } else if (ctx.pendingDate) {
      dateStr = ctx.pendingDate;
    }
  }

  // If client previously gave time ("08:30") and now gave the date ("dia 03"), combine them!
  if (dateStr && !timeStr && ctx.pendingTime && ctx.awaiting === 'select_date_or_slot') {
    timeStr = ctx.pendingTime;
  }

  // 0. HANDLE EXPLICIT BOOKING CONFIRMATION STEP (Resumo Prévio -> Confirmar no Neon!)
  if (ctx.awaiting === 'confirm_booking' && ctx.pendingDate && ctx.pendingTime) {
    const wantsChange = /\b(nao|alterar|mudar|trocar|errado|cancelar|corrigir|opcao\s*2|opcao\s*dois)\b/.test(
      norm
    ) || /^2\.?$/.test(norm);
    const wantsConfirm =
      !wantsChange &&
      (isAffirmativeResponse(norm) ||
        /^1\.?$/.test(norm) ||
        /\b(sim|confirmo|confirmado|confirmar|opcao\s*1|opcao\s*um|pode\s*marcar|pode\s*confirmar|esta\s*correto|tudo\s*certo)\b/.test(
          norm
        ));
    if (wantsConfirm) {
      const startAt = buildBrazilDateTime(ctx.pendingDate, ctx.pendingTime);
      try {
        // Check if this is a reschedule of an existing active appointment
        const isRescheduleFlow = ctx.topic === '__reschedule__';
        if (isRescheduleFlow) {
          const appts = await listAppointments({
            tenantId: params.tenantId,
            contactId: params.contactId ?? undefined,
            clientPhone: !params.contactId ? params.contactPhone : undefined,
            includeCancelled: false,
          });
          const active = appts.find((a) => new Date(a.startAt).getTime() >= Date.now() - 3600000);
          if (active) {
            const updated = await updateAppointment({
              tenantId: params.tenantId,
              appointmentId: active.id,
              startAt,
              actor,
            });
            ctx.awaiting = 'none';
            ctx.pendingDate = null;
            ctx.pendingTime = null;
            ctx.presentedOptions = [];
            ctx.topic = updated.serviceName;
            return {
              handled: true,
              actionType: 'APPOINTMENT_RESCHEDULED',
              appointmentId: updated.id,
              replyText: `Reagendamento confirmado na agenda oficial! ✅\n📌 Serviço: *${updated.serviceName}*\n📅 Nova data: *${formatWeekdayAndDateBr(updated.date)}* às *${updated.startTime}*`,
            };
          }
        }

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
          notes: `Agendado e confirmado pelo cliente via Clara IA`,
          actor,
        });

        ctx.awaiting = 'none';
        ctx.pendingDate = null;
        ctx.pendingTime = null;
        ctx.presentedOptions = [];

        return {
          handled: true,
          actionType: 'APPOINTMENT_CREATED',
          appointmentId: created.id,
          replyText:
            `Agendamento confirmado na nossa agenda! ✅\n` +
            `📌 Serviço: *${created.serviceName}* (${created.durationMinutes} min)\n` +
            `📅 Data: *${formatWeekdayAndDateBr(created.date)}* às *${created.startTime}*\n` +
            (created.professionalName ? `👩‍⚕️ Profissional: ${created.professionalName}\n` : '') +
            (created.unitName ? `📍 Unidade: ${created.unitName}` : ''),
        };
      } catch (err: any) {
        if (err instanceof ScheduleConflictError || err instanceof ScheduleValidationError) {
          ctx.awaiting = 'select_date_or_slot';
          ctx.pendingTime = null;
          const altsText =
            err.alternatives.length > 0
              ? ` Horários alternativos livres: *${err.alternatives.map((a) => a.label).join(', ')}*.`
              : '';
          return {
            handled: true,
            actionType: 'CONFLICT_ALTERNATIVES',
            replyText: `Não consegui concluir a reserva porque o horário acabou de ficar indisponível (${err.message}).${altsText} Qual outro horário você prefere?`,
          };
        }
        return {
          handled: true,
          replyText: 'Desculpe, houve uma falha técnica ao gravar seu agendamento no momento. Pode tentar novamente em instantes ou prefere falar com um atendente?',
        };
      }
    }

    if (/^(2\.?|nao|alterar|mudar|corrigir)$/.test(norm.replace(/[!?.,]+/g, ''))) {
      ctx.awaiting = 'select_date_or_slot';
      ctx.pendingTime = null;
      return {
        handled: true,
        actionType: 'AWAITING_TIME_CHOICE',
        replyText: 'Sem problema! Qual data, horário, serviço ou unidade você gostaria de alterar?',
      };
    }
  }

  // Intents isCancel, isReschedule and isListMyAppts were already computed above.

  // 1. LIST CLIENT APPOINTMENTS
  if (isListMyAppts && !isCancel && !isReschedule) {
    const appts = await listAppointments({
      tenantId: params.tenantId,
      contactId: params.contactId ?? undefined,
      clientPhone: !params.contactId ? params.contactPhone : undefined,
      includeCancelled: false,
    });
    const upcoming = appts.filter((a) => new Date(a.startAt).getTime() >= Date.now() - 3600000);
    const matchingDate = dateStr ? upcoming.filter((a) => a.date === dateStr) : upcoming;

    if (upcoming.length === 0) {
      ctx.awaiting = 'confirm_check_availability';
      return {
        handled: true,
        actionType: 'APPOINTMENTS_LISTED',
        replyText: `Consultei nossa agenda da ${params.tenantName} e não encontrei nenhum agendamento ativo no momento. Quer que eu veja os próximos horários disponíveis?`,
      };
    }

    if (dateStr && matchingDate.length === 0) {
      const otherLines = upcoming
        .slice(0, 5)
        .map(
          (a) =>
            `• *${a.serviceName}* em *${formatDateBrFromISO(a.date)}* às *${a.startTime}*` +
            (a.professionalName ? ` com ${a.professionalName}` : '') +
            (a.unitName ? ` (${a.unitName})` : '')
        )
        .join('\n');
      ctx.awaiting = 'none';
      return {
        handled: true,
        actionType: 'APPOINTMENTS_LISTED',
        replyText: `Para o dia *${formatDateBrFromISO(dateStr)}*, não encontrei nenhum agendamento ativo seu. Porém, você tem estes agendamentos futuros:\n${otherLines}\n\nSe quiser reagendar ou cancelar algum, é só me avisar!`,
      };
    }

    const lines = (dateStr ? matchingDate : upcoming)
      .slice(0, 5)
      .map(
        (a) =>
          `• *${a.serviceName}* em *${formatDateBrFromISO(a.date)}* às *${a.startTime}*` +
          (a.professionalName ? ` com ${a.professionalName}` : '') +
          (a.unitName ? ` (${a.unitName})` : '')
      )
      .join('\n');

    ctx.awaiting = 'none';
    return {
      handled: true,
      actionType: 'APPOINTMENTS_LISTED',
      replyText: `Encontrei seu(s) agendamento(s) ativo(s):\n${lines}\n\nSe quiser reagendar ou cancelar, é só me avisar!`,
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
    const upcoming = appts.filter((a) => new Date(a.startAt).getTime() >= Date.now() - 3600000);
    const active =
      upcoming.find((a) => {
        const svcOk =
          !explicitService ||
          a.serviceId === explicitService.id ||
          normalizeText(a.serviceName).includes(normalizeText(explicitService.name));
        const dateOk = !dateStr || a.date === dateStr;
        const timeOk = !timeStr || a.startTime === timeStr;
        return svcOk && dateOk && timeOk;
      }) ??
      (explicitService
        ? upcoming.find(
            (a) =>
              a.serviceId === explicitService.id ||
              normalizeText(a.serviceName).includes(normalizeText(explicitService.name))
          )
        : undefined) ??
      upcoming[0];

    if (!active) {
      ctx.awaiting = 'none';
      return {
        handled: true,
        actionType: 'APPOINTMENTS_LISTED',
        replyText: `Consultei nossa agenda oficial e não localizei nenhum agendamento ativo para cancelar. Se quiser marcar um novo horário, estou por aqui!`,
      };
    }

    try {
      await cancelAppointment({
        tenantId: params.tenantId,
        appointmentId: active.id,
        reason: 'Cancelamento solicitado pelo cliente via WhatsApp/IA',
        actor,
      });

      ctx.awaiting = 'none';
      ctx.pendingDate = null;
      ctx.pendingTime = null;
      ctx.presentedOptions = [];
      return {
        handled: true,
        actionType: 'APPOINTMENT_CANCELLED',
        appointmentId: active.id,
        replyText: `Pronto! Seu agendamento de *${active.serviceName}* do dia *${formatDateBrFromISO(active.date)}* às *${active.startTime}* foi cancelado e o horário já foi liberado na nossa agenda.`,
      };
    } catch (err: any) {
      return {
        handled: true,
        triggeredHandoff: true,
        replyText:
          err?.message ||
          'Não consegui cancelar automaticamente. Vou transferir para nossa equipe te ajudar agora.',
      };
    }
  }

  // 3. RESCHEDULE APPOINTMENT (respects specifically requested date like "remarcar para o dia 03"!)
  if (isReschedule) {
    const appts = await listAppointments({
      tenantId: params.tenantId,
      contactId: params.contactId ?? undefined,
      clientPhone: !params.contactId ? params.contactPhone : undefined,
      includeCancelled: false,
    });
    const active = appts.find((a) => new Date(a.startAt).getTime() >= Date.now() - 3600000);

    if (!active) {
      ctx.awaiting = 'confirm_check_availability';
      return {
        handled: true,
        actionType: 'APPOINTMENTS_LISTED',
        replyText: `Não encontrei um agendamento ativo para reagendar. Quer que eu consulte os próximos horários livres para fazermos um novo agendamento?`,
      };
    }

    ctx.topic = '__reschedule__';
    ctx.pendingServiceId = active.serviceId;
    ctx.pendingServiceName = active.serviceName;
    ctx.pendingProfessionalId = active.professionalId;
    ctx.pendingUnitId = active.unitId;

    if (dateStr && !timeStr) {
      // Client asked to reschedule to a SPECIFIC date (e.g. "remarcar para o dia 03") -> show ONLY that date's slots!
      const avail = await getAvailableSlots({
        tenantId: params.tenantId,
        date: dateStr,
        serviceId: active.serviceId,
        professionalId: active.professionalId,
        unitId: active.unitId,
        excludeAppointmentId: active.id,
      });

      if (!avail.isOpen || avail.slots.length === 0) {
        return {
          handled: true,
          actionType: 'AVAILABILITY_CHECKED',
          replyText: `Para *${formatDateBrFromISO(dateStr)}* não encontrei horários disponíveis para reagendar *${active.serviceName}*. Qual outra data gostaria que eu verificasse?`,
        };
      }

      const topSlots = avail.slots.slice(0, 6);
      const options: PresentedOption[] = topSlots.map((s, i) => ({
        index: i + 1,
        type: 'slot',
        label: `${formatDateBrFromISO(dateStr!)} às ${s.label}`,
        date: dateStr!,
        time: s.label,
      }));
      ctx.pendingDate = dateStr;
      ctx.presentedOptions = options;
      ctx.awaiting = 'select_date_or_slot';

      const slotLines = options.map((o) => `${o.index}. ${o.time}`).join('\n');
      return {
        handled: true,
        actionType: 'AVAILABILITY_CHECKED',
        replyText: `Localizei seu agendamento de *${active.serviceName}* (${formatDateBrFromISO(active.date)} às ${active.startTime}).\nPara *${formatWeekdayAndDateBr(dateStr)}*, tenho estes horários livres:\n\n${slotLines}\n\nQual número ou horário você prefere?`,
      };
    }

    if (dateStr && timeStr) {
      // Go to summary confirmation before applying reschedule
      ctx.pendingDate = dateStr;
      ctx.pendingTime = timeStr;
      ctx.awaiting = 'confirm_booking';
      return {
        handled: true,
        actionType: 'AWAITING_BOOKING_CONFIRMATION',
        replyText:
          `Perfeito! Antes de confirmar o reagendamento, confira os dados:\n\n` +
          `📌 Serviço: *${active.serviceName}*\n` +
          `📅 Nova data: *${formatWeekdayAndDateBr(dateStr)}*\n` +
          `⏰ Horário: *${timeStr}*\n` +
          (active.professionalName ? `👩‍⚕️ Profissional: ${active.professionalName}\n` : '') +
          (active.unitName ? `📍 Unidade: ${active.unitName}\n` : '') +
          `\nEstá tudo correto?\n1. Sim, confirmar\n2. Alterar dados`,
      };
    }

    // General reschedule without date -> show up to 3 upcoming dates
    const nextDates = await fetchNextThreeAvailableDates({
      tenantId: params.tenantId,
      serviceId: active.serviceId,
      professionalId: active.professionalId,
      unitId: active.unitId,
    });
    const options: PresentedOption[] = [];
    let optIdx = 1;
    const blocks = nextDates.map((d) => {
      const slotLines = d.slots
        .map((s) => {
          options.push({
            index: optIdx,
            type: 'slot',
            label: `${formatDateBrFromISO(d.dateStr)} às ${s.label}`,
            date: d.dateStr,
            time: s.label,
          });
          return `  ${optIdx++}. ${s.label}`;
        })
        .join('\n');
      return `📅 *${formatWeekdayAndDateBr(d.dateStr)}*:\n${slotLines}`;
    });
    ctx.pendingDate = null;
    ctx.presentedOptions = options;
    ctx.awaiting = 'select_date_or_slot';
    return {
      handled: true,
      actionType: 'AVAILABILITY_CHECKED',
      replyText: `Localizei seu agendamento de *${active.serviceName}* (${formatDateBrFromISO(active.date)} às ${active.startTime}). Temos estas opções livres para reagendar:\n\n${blocks.join('\n\n')}\n\nQual número você prefere?`,
    };
  }

  // 4. DATE + TIME CHOSEN OR EXPLICITLY CHECKED -> VALIDATE REAL AVAILABILITY FIRST!
  // Sempre que o cliente informar data + horário (mesmo perguntando "tem às 17h?" ou "ver na outra unidade às 17h"),
  // validamos o horário exato para dar feedback transparente se estiver ocupado ou confirmar se estiver livre.
  const hasDateAndTimeForBooking = Boolean(dateStr) && Boolean(timeStr);

  if (hasDateAndTimeForBooking && dateStr && timeStr) {
    // Pre-validate real availability BEFORE presenting summary so we never summarize an unavailable slot!
    const avail = await getAvailableSlots({
      tenantId: params.tenantId,
      date: dateStr,
      serviceId: matchedService?.id ?? null,
      professionalId: matchedProfessional?.id ?? null,
      unitId: matchedUnit?.id ?? null,
    });
    const isSlotFree = avail.slots.some((s) => s.label === timeStr);

    if (!avail.isOpen || !isSlotFree) {
      const altSlots = avail.slots.slice(0, 4);
      const alts = altSlots.map((s) => s.label).join(', ');
      const dateBr = formatDateBrFromISO(dateStr);
      ctx.pendingDate = dateStr;
      ctx.pendingTime = timeStr;
      if (matchedService) {
        ctx.pendingServiceId = matchedService.id;
        ctx.pendingServiceName = matchedService.name;
      }
      if (matchedProfessional) {
        ctx.pendingProfessionalId = matchedProfessional.id;
      }
      if (matchedUnit) {
        ctx.pendingUnitId = matchedUnit.id;
      }
      ctx.awaiting = 'confirm_waitlist';
      const waitlistOpts: PresentedOption[] = [
        {
          index: 1,
          type: 'action',
          label: `Entrar na fila de encaixe (${dateBr} às ${timeStr})`,
          date: dateStr,
          time: timeStr,
          value: 'join_waitlist',
        },
      ];
      if (altSlots.length > 0) {
        waitlistOpts.push(
          {
            index: 2,
            type: 'action',
            label: `Escolher outro horário em ${dateBr} (${alts})`,
            date: dateStr,
            value: 'pick_same_day_slot',
          },
          {
            index: 3,
            type: 'action',
            label: 'Consultar outra data',
            value: 'other_date',
          }
        );
      } else {
        waitlistOpts.push({
          index: 2,
          type: 'action',
          label: 'Consultar outra data',
          value: 'other_date',
        });
      }
      ctx.presentedOptions = waitlistOpts;

      const optionsText =
        altSlots.length > 0
          ? `1. Entrar na *fila de encaixe* para *${dateBr} às ${timeStr}*\n` +
            `2. Ver/escolher outro horário livre em *${dateBr}* (${alts})\n` +
            `3. Consultar outra data`
          : `1. Entrar na *fila de encaixe* para *${dateBr} às ${timeStr}*\n` +
            `2. Consultar outra data`;

      const otherUnitHint =
        !wantsOtherUnit && units.length > 1
          ? ` Se preferir, também posso verificar na *outra unidade*.`
          : '';
      const unitContextLabel = matchedUnit ? ` na *${matchedUnit.name}*` : '';
      const unavailableLead = wantsOtherUnit
        ? `Verifiquei também${unitContextLabel} para *${dateBr}* às *${timeStr}*, mas infelizmente também não temos vaga livre nesse horário${matchedProfessional ? ` com *${matchedProfessional.name}*` : ''}.`
        : `Infelizmente o horário das *${timeStr}* em *${dateBr}* não está disponível${unitContextLabel}${matchedProfessional ? ` com *${matchedProfessional.name}*` : ''}.`;

      return {
        handled: true,
        actionType: 'CONFLICT_ALTERNATIVES',
        replyText:
          `${unavailableLead}` +
          (alts
            ? `\n\nPara esse mesmo dia${unitContextLabel}, tenho livre: *${alts}*.`
            : `\n\nNão encontrei outros horários livres nesse dia${unitContextLabel}.`) +
          `${otherUnitHint}\n\nSe esse for o único horário bom para você, posso colocar seu nome na *fila de encaixe*: caso haja desistência, eu te aviso por aqui (respeitando seu horário limite de aviso) com *1 hora* para você confirmar.` +
          `\n\nO que você prefere?\n${optionsText}\n\n` +
          `Responda com o *número* da opção${alts ? ' (ou informe direto um dos horários livres acima)' : ''}.`,
      };
    }

    ctx.pendingServiceId = matchedService?.id ?? null;
    ctx.pendingServiceName = matchedService?.name ?? 'Atendimento';
    ctx.pendingProfessionalId = matchedProfessional?.id ?? null;
    ctx.pendingUnitId = matchedUnit?.id ?? null;
    ctx.pendingDate = dateStr;
    ctx.pendingTime = timeStr;
    ctx.awaiting = 'confirm_booking';

    return {
      handled: true,
      actionType: 'AWAITING_BOOKING_CONFIRMATION',
      replyText:
        `${triageFallbackNotice}Perfeito! Antes de finalizar, confira os dados do seu agendamento:\n\n` +
        `👤 Cliente: *${params.contactName || 'Você'}*\n` +
        `📌 Serviço: *${matchedService?.name ?? 'Atendimento'}* (${matchedService?.durationMinutes ?? 45} min)\n` +
        `📅 Data: *${formatWeekdayAndDateBr(dateStr)}*\n` +
        `⏰ Horário: *${timeStr}*\n` +
        (matchedProfessional ? `👩‍⚕️ Profissional: *${matchedProfessional.name}*\n` : '') +
        (matchedUnit
          ? `📍 Unidade: *${matchedUnit.name}*${matchedUnit.address ? ` — ${matchedUnit.address}` : ''}\n`
          : '') +
        `\nEstá tudo correto?\n1. Sim, confirmar agendamento\n2. Alterar algum dado`,
    };
  }

  // 5. Client said "Eu quero reservar" without specifying time yet
  if (isReserveIntent(norm) && !timeStr && ctx.awaiting === 'select_date_or_slot') {
    const slotList = ctx.presentedOptions
      .filter((o) => o.type === 'slot')
      .slice(0, 6)
      .map((o) => `${o.index}. ${o.label}`)
      .join('\n');

    return {
      handled: true,
      actionType: 'AWAITING_TIME_CHOICE',
      replyText:
        `Perfeito! Qual opção ou horário você prefere reservar?\n` +
        (slotList ? `${slotList}\n\nPode responder com o número ou o horário.` : 'Me informe o dia e horário desejados.'),
    };
  }

  // 6. SPECIFIC DATE REQUESTED (e.g. "Dia 10 tem disponibilidade?", "Você teria para o dia 10/12?")
  if (dateStr) {
    const avail = await getAvailableSlots({
      tenantId: params.tenantId,
      date: dateStr,
      serviceId: matchedService?.id ?? null,
      professionalId: matchedProfessional?.id ?? null,
      unitId: matchedUnit?.id ?? null,
    });

    ctx.pendingServiceId = matchedService?.id ?? null;
    ctx.pendingServiceName = matchedService?.name ?? null;
    ctx.pendingProfessionalId = matchedProfessional?.id ?? null;
    ctx.pendingUnitId = matchedUnit?.id ?? null;
    ctx.pendingTime = null;

    if (!avail.isOpen || avail.slots.length === 0) {
      const nextDates = await fetchNextThreeAvailableDates({
        tenantId: params.tenantId,
        startFromDateStr: dateStr,
        serviceId: matchedService?.id ?? null,
        professionalId: matchedProfessional?.id ?? null,
        unitId: matchedUnit?.id ?? null,
      });

      const options: PresentedOption[] = [];
      let optIdx = 1;
      const blocks = nextDates.map((d) => {
        const lines = d.slots
          .map((s) => {
            options.push({
              index: optIdx,
              type: 'slot',
              label: `${formatDateBrFromISO(d.dateStr)} às ${s.label}`,
              date: d.dateStr,
              time: s.label,
            });
            return `  ${optIdx++}. ${s.label}`;
          })
          .join('\n');
        return `📅 *${formatWeekdayAndDateBr(d.dateStr)}*:\n${lines}`;
      });

      ctx.pendingDate = null;
      ctx.presentedOptions = options;
      ctx.awaiting = blocks.length > 0 ? 'select_date_or_slot' : 'none';

      return {
        handled: true,
        actionType: 'AVAILABILITY_CHECKED',
        replyText:
          `Para o dia *${formatDateBrFromISO(dateStr)}*, não encontrei horários disponíveis${matchedProfessional ? ` com ${matchedProfessional.name}` : ''}${avail.reason ? ` (${avail.reason})` : ''}.\n` +
          (blocks.length > 0
            ? `Mas encontrei disponibilidade nestas datas próximas:\n\n${blocks.join('\n\n')}\n\nQual número funciona melhor para você?`
            : `Gostaria que eu verificasse outra data ou prefere entrar na nossa fila de encaixe?`),
      };
    }

    const topSlots = avail.slots.slice(0, 6);
    const options: PresentedOption[] = topSlots.map((s, i) => ({
      index: i + 1,
      type: 'slot',
      label: `${formatDateBrFromISO(dateStr!)} às ${s.label}`,
      date: dateStr!,
      time: s.label,
    }));

    ctx.pendingDate = dateStr;
    ctx.presentedOptions = options;
    ctx.awaiting = 'select_date_or_slot';

    const slotLines = options.map((o) => `${o.index}. ${o.time}`).join('\n');
    return {
      handled: true,
      actionType: 'AVAILABILITY_CHECKED',
      replyText:
        `${triageFallbackNotice}Sim! Para *${matchedService?.name ?? 'Atendimento'}* (${avail.durationMinutes} min)` +
        (matchedProfessional ? ` com *${matchedProfessional.name}*` : '') +
        (matchedUnit ? ` (${matchedUnit.name})` : '') +
        ` em *${formatWeekdayAndDateBr(dateStr)}*, temos estes horários livres:\n\n${slotLines}\n\nQual número ou horário você prefere?`,
    };
  }

  // 7. GENERAL AVAILABILITY CHECK (up to 3 upcoming dates — do NOT set single pendingDate to avoid ambiguity!)
  const nextDates = await fetchNextThreeAvailableDates({
    tenantId: params.tenantId,
    serviceId: matchedService?.id ?? null,
    professionalId: matchedProfessional?.id ?? null,
    unitId: matchedUnit?.id ?? null,
  });

  ctx.pendingServiceId = matchedService?.id ?? null;
  ctx.pendingServiceName = matchedService?.name ?? null;
  ctx.pendingProfessionalId = matchedProfessional?.id ?? null;
  ctx.pendingUnitId = matchedUnit?.id ?? null;
  ctx.pendingDate = null;
  ctx.pendingTime = null;

  if (nextDates.length === 0) {
    ctx.awaiting = 'none';
    return {
      handled: true,
      actionType: 'AVAILABILITY_CHECKED',
      replyText:
        'Consultei nossa agenda nos próximos 14 dias e não encontrei horários livres no momento. Deseja que eu registre seu interesse na fila de encaixe ou verifique outra data?',
    };
  }

  const options: PresentedOption[] = [];
  let optIdx = 1;
  const blocks = nextDates.map((d) => {
    const lines = d.slots
      .map((s) => {
        options.push({
          index: optIdx,
          type: 'slot',
          label: `${formatDateBrFromISO(d.dateStr)} às ${s.label}`,
          date: d.dateStr,
          time: s.label,
        });
        return `  ${optIdx++}. ${s.label}`;
      })
      .join('\n');
    return `📅 *${formatWeekdayAndDateBr(d.dateStr)}*:\n${lines}`;
  });

  ctx.presentedOptions = options;
  ctx.awaiting = 'select_date_or_slot';

  return {
    handled: true,
    actionType: 'AVAILABILITY_CHECKED',
    replyText:
      `${triageFallbackNotice}Encontrei estas opções livres para *${matchedService?.name ?? 'Atendimento'}*` +
      (matchedProfessional ? ` com *${matchedProfessional.name}*` : '') +
      (matchedUnit ? ` (${matchedUnit.name})` : '') +
      `:\n\n${blocks.join('\n\n')}\n\nQual número funciona melhor para você? (Ou pode me dizer outra data específica, como "dia 10"!)`,
  };
}
