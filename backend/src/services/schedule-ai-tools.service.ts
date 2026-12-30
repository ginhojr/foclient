import { prisma } from '../lib/prisma';
import {
  classifyClientName,
  ConversationAIContext,
  extractClientNameFromProfileReply,
  extractProblemDescriptionFromMessage,
  extractVehicleInfoFromMessage,
  PresentedOption,
} from './conversation-context.service';
import {
  buildBrazilDateTime,
  cancelAppointment,
  createAppointment,
  ensureTenantScheduleDefaults,
  findNextAvailableDates,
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
 * Splits a multi-line batched WhatsApp message or a self-correction sentence
 * ("Quero dia 29\nNa verdade prefiro dia 30") into ordered segments from LAST to FIRST
 * so the customer's latest intent always overrides an earlier cancelled thought.
 */
function splitSelfCorrectionSegmentsLatestFirst(normMsg: string): string[] {
  const rawLines = normMsg
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const clauses: string[] = [];
  for (const line of rawLines) {
    const parts = line
      .split(/\b(?:na\s+verdade|mudei\s+de\s+ideia|quis\s+dizer|esquece|ops|opa|desculpa,\s*(?:quero|prefiro|melhor)|melhor\s+(?:dia|as|no|na|a|o)|prefiro\s+(?:dia|as|no|na|a|o))\b/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 1) {
      clauses.push(...parts);
    } else {
      clauses.push(line);
    }
  }
  const uniqueReversed = clauses.reverse();
  if (!uniqueReversed.includes(normMsg)) {
    uniqueReversed.push(normMsg);
  }
  return uniqueReversed;
}

function extractSingleDateFromSegment(seg: string): string | null {
  const today = getTodayBrazilParts();

  // 1. Explicit YYYY-MM-DD
  const isoMatches = Array.from(seg.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g));
  if (isoMatches.length > 0) {
    const last = isoMatches[isoMatches.length - 1];
    return `${last[1]}-${last[2]}-${last[3]}`;
  }

  // 2. Explicit DD/MM(/YYYY) — pick LAST occurrence if multiple
  const brMatches = Array.from(seg.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g));
  if (brMatches.length > 0) {
    const brMatch = brMatches[brMatches.length - 1];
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

  // 3. Natural Portuguese "5 de dezembro (de 2026)" or "dia 5 de dezembro" — pick LAST occurrence
  const monthRegex = new RegExp(
    `\\b(?:dia\\s+)?(\\d{1,2})\\s+de\\s+(${Object.keys(MONTH_MAP).join('|')})(?:\\s+de\\s+(20\\d{2}))?\\b`,
    'g'
  );
  const natMatches = Array.from(seg.matchAll(monthRegex));
  if (natMatches.length > 0) {
    const natMonthMatch = natMatches[natMatches.length - 1];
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

  // 4. Relative "dia 03", "dia 10", "para o dia 5" (WITHOUT month!) — pick LAST occurrence
  const bareDayMatches = Array.from(seg.matchAll(/\bdia\s+(\d{1,2})\b/g));
  if (bareDayMatches.length > 0) {
    const bareDayMatch = bareDayMatches[bareDayMatches.length - 1];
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

  if (seg.includes('depois de amanha')) return getTodayBrazilDateStr(2);
  if (seg.includes('amanha')) return getTodayBrazilDateStr(1);
  if (seg.includes('hoje')) return getTodayBrazilDateStr(0);

  const weekdays: { kw: string; targetDay: number }[] = [
    { kw: 'domingo', targetDay: 0 },
    { kw: 'segunda', targetDay: 1 },
    { kw: 'terca', targetDay: 2 },
    { kw: 'quarta', targetDay: 3 },
    { kw: 'quinta', targetDay: 4 },
    { kw: 'sexta', targetDay: 5 },
    { kw: 'sabado', targetDay: 6 },
  ];

  // Avoid confusing "primeira/segunda semana" with weekday "segunda" or "quarta semana" with "quarta"!
  const cleanedForWeekday = seg.replace(
    /\b(primeira|segunda|terceira|quarta|quinta|ultima)\s+semana\b/g,
    ''
  );
  let lastWeekdayIdx = -1;
  let lastWeekdayTarget: number | null = null;
  for (const w of weekdays) {
    const idx = cleanedForWeekday.lastIndexOf(w.kw);
    if (idx > lastWeekdayIdx) {
      lastWeekdayIdx = idx;
      lastWeekdayTarget = w.targetDay;
    }
  }
  if (lastWeekdayTarget !== null) {
    const nowToday = buildBrazilDateTime(getTodayBrazilDateStr(0), '12:00');
    const currentDow = nowToday.getUTCDay();
    let diff = lastWeekdayTarget - currentDow;
    if (diff <= 0) diff += 7;
    return getTodayBrazilDateStr(diff);
  }

  return null;
}

/**
 * Intelligent Portuguese date extractor (multi-message & self-correction aware):
 * Always honors the customer's LATEST mentioned date.
 */
export function extractDateFromMessage(normMsg: string): string | null {
  for (const seg of splitSelfCorrectionSegmentsLatestFirst(normMsg)) {
    const found = extractSingleDateFromSegment(seg);
    if (found) return found;
  }
  return null;
}

/**
 * Parses natural PT-BR date ranges/periods such as:
 * "primeira semana de janeiro", "segunda semana de fevereiro", "início/meio/final de janeiro",
 * "semana que vem", "próxima semana", "mês que vem", "em janeiro", "mais pra frente".
 */
export function extractDateRangeStartFromMessage(
  normMsg: string,
  ctx?: ConversationAIContext
): { startFromDateStr: string; label: string } | null {
  const today = getTodayBrazilParts();
  const monthKeys = Object.keys(MONTH_MAP).join('|');

  for (const seg of splitSelfCorrectionSegmentsLatestFirst(normMsg)) {
    // 1. "<ordinal> semana de <mês>" / "início|meio|final de <mês>"
    const weekOfMonthMatch = seg.match(
      new RegExp(
        `\\b(primeira|1a|1ª|segunda|2a|2ª|terceira|3a|3ª|quarta|4a|4ª|ultima|inicio|comeco|meio|meados|final|fim)\\s+(?:semana\\s+)?(?:de\\s+)?(${monthKeys})(?:\\s+de\\s+(20\\d{2}))?\\b`
      )
    );
    if (weekOfMonthMatch) {
      const qual = weekOfMonthMatch[1];
      const monthWord = weekOfMonthMatch[2];
      const month = MONTH_MAP[monthWord];
      let year = weekOfMonthMatch[3] ? Number(weekOfMonthMatch[3]) : today.year;
      if (!weekOfMonthMatch[3] && (month < today.month || seg.includes('ano que vem'))) {
        year += 1;
      }
      let startDay = 1;
      let qualLabel = `a primeira semana de ${monthWord}`;
      if (['segunda', '2a', '2ª'].includes(qual)) {
        startDay = 8;
        qualLabel = `a segunda semana de ${monthWord}`;
      } else if (['terceira', '3a', '3ª'].includes(qual)) {
        startDay = 15;
        qualLabel = `a terceira semana de ${monthWord}`;
      } else if (['meio', 'meados'].includes(qual)) {
        startDay = 14;
        qualLabel = `o meio de ${monthWord}`;
      } else if (['quarta', '4a', '4ª', 'ultima', 'final', 'fim'].includes(qual)) {
        startDay = 22;
        qualLabel = `o final de ${monthWord}`;
      } else if (['inicio', 'comeco'].includes(qual)) {
        startDay = 1;
        qualLabel = `o início de ${monthWord}`;
      }
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(startDay).padStart(2, '0')}`;
      return { startFromDateStr: iso, label: `${qualLabel} de ${year}` };
    }

    // 2. "em janeiro" / "para janeiro" / "pra janeiro" / "no mes de janeiro" (without explicit day!)
    const bareMonthMatch = seg.match(
      new RegExp(`\\b(?:em|para|pra|no\\s+mes\\s+de|mes\\s+de)\\s+(${monthKeys})(?:\\s+de\\s+(20\\d{2}))?\\b`)
    );
    if (bareMonthMatch && !extractSingleDateFromSegment(seg)) {
      const monthWord = bareMonthMatch[1];
      const month = MONTH_MAP[monthWord];
      let year = bareMonthMatch[2] ? Number(bareMonthMatch[2]) : today.year;
      if (!bareMonthMatch[2] && (month < today.month || seg.includes('ano que vem'))) {
        year += 1;
      }
      const startDay = year === today.year && month === today.month ? today.day : 1;
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(startDay).padStart(2, '0')}`;
      return { startFromDateStr: iso, label: `${monthWord} de ${year}` };
    }

    // 3. "daqui a duas semanas" / "daqui a 2 semanas"
    if (/\b(daqui\s+a\s+(?:duas|2)\s+semanas|daqui\s+duas\s+semanas)\b/.test(seg)) {
      const nowToday = buildBrazilDateTime(today.dateStr, '12:00');
      const dow = nowToday.getUTCDay();
      const daysToNextMon = ((8 - dow) % 7) || 7;
      return {
        startFromDateStr: getTodayBrazilDateStr(daysToNextMon + 7),
        label: 'daqui a duas semanas',
      };
    }

    // 4. "semana que vem" / "próxima semana"
    if (/\b(semana\s+que\s+vem|proxima\s+semana|na\s+outra\s+semana)\b/.test(seg)) {
      const nowToday = buildBrazilDateTime(today.dateStr, '12:00');
      const dow = nowToday.getUTCDay();
      const daysToNextMon = ((8 - dow) % 7) || 7;
      const extra = seg.includes('na outra semana') ? 7 : 0;
      return {
        startFromDateStr: getTodayBrazilDateStr(daysToNextMon + extra),
        label: extra > 0 ? 'a outra semana' : 'a próxima semana',
      };
    }

    // 5. "mês que vem" / "próximo mês"
    if (/\b(mes\s+que\s+vem|proximo\s+mes)\b/.test(seg)) {
      let month = today.month + 1;
      let year = today.year;
      if (month > 12) {
        month = 1;
        year += 1;
      }
      return {
        startFromDateStr: `${year}-${String(month).padStart(2, '0')}-01`,
        label: 'o próximo mês',
      };
    }

    // 6. "ano que vem"
    if (/\bano\s+que\s+vem\b/.test(seg)) {
      return {
        startFromDateStr: `${today.year + 1}-01-01`,
        label: `o início de ${today.year + 1}`,
      };
    }

    // 7. "mais pra frente" / "outras datas" / "outra semana" / "próximas datas" / "depois disso"
    if (
      /\b(mais\s+pra\s+frente|mais\s+para\s+frente|outras?\s+datas?|proximas?\s+datas?|outra\s+semana|depois\s+disso|semana\s+seguinte)\b/.test(
        seg
      )
    ) {
      const existingDates = (ctx?.presentedOptions ?? [])
        .filter((o) => o.type === 'slot' && o.date)
        .map((o) => o.date!)
        .sort();
      if (existingDates.length > 0) {
        const lastDate = buildBrazilDateTime(existingDates[existingDates.length - 1], '12:00');
        const nextDay = new Date(lastDate.getTime() + 86400000);
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Sao_Paulo',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).formatToParts(nextDay);
        const iso = `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;
        return { startFromDateStr: iso, label: 'datas mais adiante' };
      }
      return { startFromDateStr: getTodayBrazilDateStr(7), label: 'a próxima semana' };
    }
  }

  return null;
}

export function extractPreferredPeriod(
  normMsg: string
): 'morning' | 'afternoon' | 'evening' | null {
  for (const seg of splitSelfCorrectionSegmentsLatestFirst(normMsg)) {
    if (/\b(de\s+tarde|a\s+tarde|pela\s+tarde|periodo\s+da\s+tarde|horario\s+da\s+tarde|tarde)\b/.test(seg) && !/\bboa\s+tarde\b/.test(seg)) {
      return 'afternoon';
    }
    if (/\b(de\s+manha|pela\s+manha|periodo\s+da\s+manha|horario\s+da\s+manha|manha)\b/.test(seg)) {
      return 'morning';
    }
    if (/\b(a\s+noite|de\s+noite|final\s+do\s+dia|fim\s+do\s+dia|fim\s+da\s+tarde)\b/.test(seg) && !/\bboa\s+noite\b/.test(seg)) {
      return 'evening';
    }
  }
  return null;
}

function extractSingleTimeFromSegment(seg: string): string | null {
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
    if (seg.includes(`${word} e meia`)) {
      return `${String(h).padStart(2, '0')}:30`;
    }
    // Require an explicit time marker ("às dez", "dez horas", "para as oito") so "oito lentes" or "dez por cento" NEVER match!
    if (
      new RegExp(`\\b(?:as|para\\s+as|das|horario\\s+das?)\\s+${word}(?:\\s+horas?)?\\b`).test(
        seg
      ) ||
      new RegExp(`\\b${word}\\s+horas?\\b`).test(seg)
    ) {
      return `${String(h).padStart(2, '0')}:00`;
    }
  }

  const m1All = Array.from(seg.matchAll(/\b(\d{1,2})\s*(?::|h)\s*(\d{2})?\b/g));
  if (m1All.length > 0) {
    const m1 = m1All[m1All.length - 1];
    const h = Number(m1[1]);
    const min = m1[2] ? Number(m1[2]) : 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
  }

  const m2All = Array.from(
    seg.matchAll(/\b(?:as|para\s+as|horario\s+das?)\s+(\d{1,2})\s*(?:horas?)?\b/g)
  );
  if (m2All.length > 0) {
    const m2 = m2All[m2All.length - 1];
    const h = Number(m2[1]);
    if (h >= 6 && h <= 22) {
      return `${String(h).padStart(2, '0')}:00`;
    }
  }
  return null;
}

export function extractTimeFromMessage(normMsg: string): string | null {
  for (const seg of splitSelfCorrectionSegmentsLatestFirst(normMsg)) {
    const found = extractSingleTimeFromSegment(seg);
    if (found) return found;
  }
  return null;
}

const SPOKEN_OPTION_NUMBERS: Record<string, number> = {
  um: 1,
  uma: 1,
  primeiro: 1,
  primeira: 1,
  dois: 2,
  duas: 2,
  segundo: 2,
  segunda: 2,
  tres: 3,
  terceiro: 3,
  terceira: 3,
  quatro: 4,
  quarto: 4,
  quarta: 4,
  cinco: 5,
  quinto: 5,
  quinta: 5,
  seis: 6,
  sexto: 6,
  sexta: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
};

/**
 * Extracts a menu option index from numeric or spoken PT-BR replies
 * (e.g. "3", "opção 3", "É, número três.", "quero a opção dois").
 */
export function extractMenuOptionIndex(normMsg: string): number | null {
  const clean = normMsg
    .replace(/[!?.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const digitMatch = clean.match(
    /^(?:(?:e|eh|ah|olha|oi|sim|quero|pode ser|vou querer|escolho)\s+)*(?:(?:a|o)\s+)?(?:(?:opcao|numero|item)\s+)?(\d{1,2})$/
  );
  if (digitMatch) return Number(digitMatch[1]);

  const spokenWords = Object.keys(SPOKEN_OPTION_NUMBERS).join('|');
  const spokenMatch = clean.match(
    new RegExp(
      `^(?:(?:e|eh|ah|olha|oi|sim|quero|pode ser|vou querer|escolho)\\s+)*(?:(?:a|o)\\s+)?(?:(?:opcao|numero|item)\\s+)?(${spokenWords})(?:\\s+(?:opcao|item))?$`
    )
  );
  if (spokenMatch) {
    return SPOKEN_OPTION_NUMBERS[spokenMatch[1]] ?? null;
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
  const clean = norm.replace(/[!?.,;:]+/g, ' ').replace(/\s+/g, ' ').trim();

  // Bare "serviços" / "serviço" / "procedimentos" / "tratamentos"
  if (/^(ver\s+)?(os\s+)?(servicos?|procedimentos|tratamentos|catalogo|tabela de servicos)$/.test(clean)) {
    return true;
  }

  // NEVER hijack questions about a SPECIFIC procedure/specialty, doctor, or clinical indecision!
  const mentionsSpecificTopicOrDoctor =
    /\b(lente|lentes|porcelana|clareamento|limpeza|profilaxia|implante|implantes|siso|extracao|aparelho|invisalign|autoligado|protese|protocolo|restauracao|resina|canal|endodont|botox|toxina|harmoniz|drenagem|peeling|preenchimento|odontopediatr|crianca|radiografia|tomografia|sedacao|oleo|filtro|revisao|alinhamento|balanceamento|pneu|pneus|freio|freios|suspensao|scanner|guincho|bateria|embreagem|ar.?condicionado|oculos|armacao|multifocal|optometr|exame\s+de\s+vista|receita|apartamento|cobertura|casa|aluguel|locacao|financiamento|fgts|fiador|caucao|tributario|empresarial|trabalhista|contrato|processo|dr|dra|doutor|doutora|renata|bruno|camila)\b/.test(
      clean
    );
  const isClinicalIndecision = /\b(nao\s+sei\s+qual|nao\s+sei\s+o\s+que)\b/.test(clean);
  const isPolicyOrWarrantyAsk =
    /\b(garantia|prazo|politica|pagamento|parcel\w*|desconto|nota\s+fiscal|cancelamento|multa)\b/.test(clean);
  if (mentionsSpecificTopicOrDoctor || isClinicalIndecision || isPolicyOrWarrantyAsk) {
    return false;
  }

  return (
    /\b(quais|qual|que|lista|listar|ver|tem|fazem|oferecem|outros|outro|mais)\b.*\b(servic\w*|servi\s*os|tratamentos|procedimentos|especialidades|opcoes)\b/.test(
      clean
    ) ||
    /\b(saber|conhecer|detalhes?|detalhamento|informac\w*|falar|explicar?|mostr\w*|passa\w*|enviar?|manda\w*|sobre)\b.*\b(servic\w*|servi\s*os|tratamentos|procedimentos|opcoes de servicos?)\b/.test(
      clean
    ) ||
    /\b(o que voces fazem|o que voces oferecem|servicos disponiveis|servico disponivel|servicos disponivel|quais servicos|quais sao os servicos|quais sao o servicos|outros servicos)\b/.test(
      clean
    )
  );
}

export function isBusinessHoursOrLocationQuestion(userMessage: string): boolean {
  const norm = normalizeText(userMessage);
  // If asking about a specific doctor's hours/location, or asking a compound question with price/service/insurance,
  // do NOT hijack with the generic clinic-wide template!
  const mentionsDoctor = /\b(dr|dra|doutor|doutora|renata|bruno|camila)\b/.test(norm);
  const alsoAsksPriceOrServiceOrInsurance =
    /\b(quanto custa|qual o valor|qual o preco|quanto fica|limpeza|clareamento|implante|lentes?|siso|invisalign|aparelho|restauracao|protese|convenio|bradesco|sulamerica|amil|unimed|odontoprev|pix|parcel)\b/.test(
      norm
    );
  if (mentionsDoctor || alsoAsksPriceOrServiceOrInsurance) {
    return false;
  }

  return (
    /\b(horario|horarios)\s+(de\s+)?(atendimento|funcionamento|abertura|fechamento)\b/.test(norm) ||
    /\b(que horas\s+(?:que\s+)?abre|que horas\s+(?:que\s+)?fecha|ate que horas|quais dias.*(abert|atua|funcion)|dias de funcionamento|dias e horarios de funcionamento|funciona sabado|abre\w*\s+(?:aos?\s+)?sabados?|abre\w*\s+(?:aos?\s+)?domingos?|fecha\w*\s+(?:para\s+|pro\s+)?almoco|intervalo\s+de\s+almoco|onde fica|qual o endereco|qual endereco|quais unidades|endereco da clinica|endereco de voces|qual o telefone|telefone das? unidades?)\b/.test(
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
  return /\b(nao\s+sei|nao\s+tenho\s+certeza|qualquer\s+um|tanto\s+faz|estou\s+com\s+(?:muita\s+)?dor|to\s+com\s+(?:muita\s+)?dor|com\s+(?:muita\s+)?dor|dor\s+no\s+dente|dor\s+de\s+dente|sentindo\s+dor|doendo|inchado|incomodo|incomodando|sangrando|sensibilidade|triagem|servico\s+geral|consulta\s+geral|avaliacao\s+geral|avaliacao\s+inicial|consulta\s+inicial|clinica\s+geral|algo\s+geral|nao\s+sei\s+qual|primeira\s+avaliacao|rotina)\b/.test(
    normMsg
  );
}

export function extractMentionedDoctorName(normMsg: string): string | null {
  const m = normMsg.match(/\b(?:dr|dra|doutor|doutora)\.?\s+([a-z]{3,20})\b/);
  return m ? m[1] : null;
}

export function isCancelAppointmentIntent(normMsg: string): boolean {
  // Never trigger actual cancellation when asking about cancellation policy/fee!
  if (
    /\b(politica\s+de\s+cancelamento|regra\s+de\s+cancelamento|taxa\s+de\s+cancelamento|multa|se\s+cancelar|caso\s+cancele|posso\s+cancelar|como\s+cancelar|antecedencia)\b/.test(
      normMsg
    )
  ) {
    return false;
  }
  return (
    /\b(cancelar|desmarcar)\b/.test(normMsg) &&
    !/\b(nao cancelar|nao quero cancelar|nao desmarcar|nao quero desmarcar)\b/.test(normMsg)
  );
}

export function isConfirmExistingAttendanceIntent(normMsg: string): boolean {
  return (
    /\b(chegou\s+(?:um\s+)?lembrete|lembrete\s+de\s+(?:consulta|agendamento)|confirmar\s+(?:presenca|que\s+eu\s+vou|que\s+vou|meu\s+comparecimento)|confirmo\s+(?:presenca|que\s+eu\s+vou|que\s+vou))\b/.test(
      normMsg
    )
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

  // NEVER hijack informative policy, pricing, comparison, clinical/medication, doctor-hours info, or capability questions!
  const isDoctorHoursInfoOnly =
    /\b(horario|horarios)\s+(?:de\s+)?(atendimento|funcionamento)\b/.test(norm) &&
    !/\b(agendar|marcar|reservar|vaga|livre|disponibilidade)\b/.test(norm);

  const isInformativeNonActionQuestion =
    isDoctorHoursInfoOnly ||
    /\b(qual\s+a\s+diferenca|diferenca\s+entre|politica\s+de\s+cancelamento|tem\s+multa|precisa\s+pagar\s+(?:algum\s+)?sinal|posso\s+tomar|ibuprofeno|dipirona|paracetamol|amoxicilina|antibiotico|remedio|medicacao|gravida|gestante|rosto\s+inchado.*febre|febre.*inchado|posso\s+reagendar\s+pelo\s+whatsapp|da\s+pra\s+reagendar\s+pelo\s+whatsapp|voces\s+reagendam)\b/.test(
      norm
    ) ||
    (/\b(quanto\s+custa|qual\s+o\s+valor|qual\s+o\s+preco|quanto\s+fica)\b/.test(norm) &&
      !/\b(agendar|marcar|horario|horarios|vaga|disponibilidade)\b/.test(norm)) ||
    (/\bsensibilidade\b/.test(norm) && /\bposso\s+fazer\b/.test(norm));

  if (isInformativeNonActionQuestion && (!ctx || ctx.awaiting === 'none')) {
    return false;
  }

  if (ctx?.awaiting === 'collect_client_profile') {
    return true;
  }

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
      extractDateRangeStartFromMessage(norm, ctx) !== null ||
      extractPreferredPeriod(norm) !== null ||
      extractTimeFromMessage(norm) !== null ||
      extractMenuOptionIndex(norm) !== null ||
      /\b(outro\s+dia|outra\s+data|outra\s+semana|mais\s+pra\s+frente|mudei\s+de\s+ideia|na\s+verdade|trocar|mudar|alterar|prefiro|lista\s+de\s+cima|mensagem\s+de\s+cima|primeira\s+lista|de\s+baixo|item\s+\d{1,2}|opcao\s+\d{1,2})\b/.test(
        norm
      )
    ) {
      return true;
    }
  }

  const keywordRegex =
    /\b(agendar|agendamento|marcar|reservar|reserva|horarios?|disponibilidade|dia\s+livre|vaga|vagas|encaixe|reagendar|remarcar|mudar\s+(?:de\s+)?horario|trocar\s+(?:de\s+)?horario|alterar\s+(?:de\s+)?horario|cancelar\s+(?:agendamento|consulta|horario|meu|compromisso)|meus?\s+agendamentos?|minhas?\s+consultas?|meus?\s+horarios?|consulta\s+marcada)\b/;

  const naturalVisitAskRegex =
    /\b(quando\s+(?:eu\s+)?(?:posso|consigo|da\s+pra|da\s+para)\s+(?:levar|ir|passar|deixar|trazer|fazer|agendar|marcar|consultar)|que\s+dia\s+(?:eu\s+)?(?:posso|consigo|voces\s+tem|tem|da\s+pra|da\s+para)|qual\s+dia\s+(?:eu\s+)?(?:posso|consigo|voces\s+tem|tem)|quais\s+(?:os\s+)?dias?\s+(?:voces\s+tem|disponiv|livres)|posso\s+(?:levar|trazer|deixar|passar)\s+(?:o\s+carro|meu\s+carro|o\s+veiculo|meu\s+veiculo|ai|hoje|amanha)|levar\s+(?:o\s+|meu\s+)?(?:carro|veiculo)\s+ai|quando\s+voces\s+(?:podem|conseguem)\s+(?:ver|olhar|avaliar|atender))\b/;

  const hasDateAndAvailabilityAsk =
    (extractDateFromMessage(norm) !== null || extractDateRangeStartFromMessage(norm, ctx) !== null) &&
    /\b(dispon\w*|livre|livres|vaga|vagas|horario|horarios|atendem|passar|consigo|tem\s+algum|pode\s+ser)\b/.test(
      norm
    );

  return (
    keywordRegex.test(norm) ||
    naturalVisitAskRegex.test(norm) ||
    isListMyAppointmentsIntent(norm) ||
    isCancelAppointmentIntent(norm) ||
    isConfirmExistingAttendanceIntent(norm) ||
    (isVagueOrGeneralTriageRequest(norm) &&
      /\b(quero|queria|gostaria|preciso|passar|triagem|consulta\s+inicial|hoje|amanha|agendar|marcar)\b/.test(
        norm
      )) ||
    hasDateAndAvailabilityAsk
  );
}

async function fetchNextThreeAvailableDates(params: {
  tenantId: string;
  startFromDateStr?: string;
  serviceId?: string | null;
  professionalId?: string | null;
  unitId?: string | null;
  periodFilter?: 'morning' | 'afternoon' | 'evening' | null;
}) {
  return findNextAvailableDates({
    tenantId: params.tenantId,
    startFromDateStr: params.startFromDateStr,
    serviceId: params.serviceId,
    professionalId: params.professionalId,
    unitId: params.unitId,
    maxDates: 3,
    maxSlotsPerDay: 4,
    maxHorizonDays: 14,
    periodFilter: params.periodFilter ?? null,
  });
}

function replacePresentedSlotOptions(
  ctx: ConversationAIContext,
  nextOptions: PresentedOption[],
  label?: string | null
) {
  if (ctx.presentedOptions.some((o) => o.type === 'slot')) {
    ctx.previousPresentedOptions = [...ctx.presentedOptions];
    ctx.previousPresentedOptionsLabel = ctx.presentedOptionsLabel ?? null;
  }
  ctx.presentedOptions = nextOptions;
  ctx.presentedOptionsLabel = label ?? null;
}

export interface PresentedSlotResolution {
  chosenOption?: PresentedOption;
  resolvedFromPreviousList?: boolean;
  ambiguous?: {
    num: number;
    optionByDay: PresentedOption;
    optionByIndex: PresentedOption;
  };
}

/**
 * Resolves a numeric/option reply against presented slot options (multi-line & self-correction aware).
 * - By default ALWAYS resolves against the LATEST presented list (`ctx.presentedOptions`).
 * - If the customer explicitly references the upper/previous list ("da lista de cima", "da primeira lista"),
 *   resolves cleanly against `ctx.previousPresentedOptions`!
 * - Detects bare-number collisions between option index and day of month in date-selection prompts.
 */
export function resolvePresentedSlotOption(
  normMsg: string,
  ctx: ConversationAIContext
): PresentedSlotResolution {
  const wantsPreviousList =
    /\b(lista\s+de\s+cima|mensagem\s+de\s+cima|primeira\s+lista|lista\s+anterior|opcoes\s+anteriores|de\s+cima|a\s+primeira\s+opcao\s+de\s+datas|opcoes\s+de\s+cima)\b/.test(
      normMsg
    ) &&
    Array.isArray(ctx.previousPresentedOptions) &&
    ctx.previousPresentedOptions.length > 0;

  const pool = wantsPreviousList ? ctx.previousPresentedOptions! : ctx.presentedOptions;
  if (pool.length === 0) return {};

  // Check segments from LAST to FIRST so self-corrections ("quero 3\nmelhor 8") pick 8!
  const segments = splitSelfCorrectionSegmentsLatestFirst(normMsg);
  for (const seg of segments) {
    const cleanSeg = seg.replace(/[!?.,;:]+/g, ' ').replace(/\s+/g, ' ').trim();

    // Explicit reference inside sentence: "quero o item 8", "pode ser o 8", "opção 8", "o 8 de baixo", "número 8"
    const embeddedOptMatch = cleanSeg.match(
      /\b(?:opcao|numero|item)\s+(\d{1,2})\b|\b(?:quero|pode\s+ser|escolho|fico\s+com|vou\s+querer|prefiro|marca|agendar?)\s+(?:a\s+|o\s+)?(?:opcao\s+|item\s+|numero\s+)?(\d{1,2})\b(?:\s+(?:de\s+baixo|de\s+cima|da\s+segunda|da\s+primeira))?/
    );
    if (embeddedOptMatch) {
      const idx = Number(embeddedOptMatch[1] || embeddedOptMatch[2]);
      const opt = pool.find((o) => o.index === idx);
      if (opt) return { chosenOption: opt, resolvedFromPreviousList: wantsPreviousList };
    }

    const bareNumMatch = cleanSeg.match(/^(\d{1,2})$/);
    if (bareNumMatch) {
      const num = Number(bareNumMatch[1]);
      const optionByIndex = pool.find((o) => o.index === num);

      const distinctDates = new Set(
        pool.filter((o) => o.type === 'slot' && o.date).map((o) => o.date!)
      );
      const isDateSelectionPrompt =
        !wantsPreviousList &&
        ctx.awaiting === 'select_date_or_slot' &&
        Boolean(ctx.pendingTime) &&
        distinctDates.size > 1 &&
        distinctDates.size === pool.length &&
        pool.every((o) => o.type === 'slot' && Boolean(o.date) && o.time === ctx.pendingTime);

      if (isDateSelectionPrompt && num >= 1 && num <= 31) {
        const optionByDay = pool.find((o) => o.date && Number(o.date.split('-')[2]) === num);
        if (optionByIndex && optionByDay && optionByIndex.date !== optionByDay.date) {
          return { ambiguous: { num, optionByDay, optionByIndex } };
        }
        if (!optionByIndex && optionByDay) {
          return { chosenOption: optionByDay };
        }
      }

      if (optionByIndex) {
        return { chosenOption: optionByIndex, resolvedFromPreviousList: wantsPreviousList };
      }
    }

    const spokenIdx = extractMenuOptionIndex(cleanSeg);
    if (spokenIdx !== null) {
      const opt = pool.find((o) => o.index === spokenIdx);
      if (opt) return { chosenOption: opt, resolvedFromPreviousList: wantsPreviousList };
    }
  }

  return {};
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
  segmentProfile?: 'clinic' | 'optics' | 'auto' | 'beauty' | 'realestate' | 'general';
}): Promise<AIScheduleActionResult> {
  const { ctx } = params;
  const segmentProfile = params.segmentProfile ?? 'clinic';
  const profIcon =
    segmentProfile === 'auto'
      ? '👨‍🔧'
      : segmentProfile === 'optics'
        ? '👓'
        : segmentProfile === 'realestate'
          ? '🏠'
          : segmentProfile === 'general'
            ? '⚖️'
            : '👩‍⚕️';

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

  const scoreServicesInText = (hay: string) => {
    let localBest: (typeof services)[number] | undefined;
    let localBestScore = 0;
    for (const s of services) {
      const sNorm = normalizeText(s.name);
      let score = 0;
      if (hay.includes(sNorm)) score += 20;
      if (wantsGeneralOrInitial && (sNorm.includes('geral') || sNorm.includes('triagem'))) {
        score += 15;
      }
      const tokens = sNorm
        .split(/[\s/]+/)
        .filter((t) => ((t.length > 3 || /\d/.test(t) || t === 'dsd') && !SERVICE_MATCH_STOPWORDS.has(t)));
      for (const t of tokens) {
        if (new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(hay) || (t.length >= 5 && hay.includes(t))) {
          score += t === '3d' ? 12 : 5;
        }
      }
      // Common multi-niche synonyms / typos (Odonto, Mecânica, Ótica, Estética, Imobiliária)
      if (sNorm.includes('siso') && /\b(siso|arrancar\s+(?:o\s+)?dente|extrair)\b/.test(hay)) score += 10;
      if (sNorm.includes('limpeza') && !sNorm.includes('pele') && /\b(limp\w*|linpeza|profilax\w*|tartaro)\b/.test(hay)) score += 10;
      if (sNorm.includes('limpeza de pele') && /\b(limpeza\s+de\s+pele|cravo|espinha|facial)\b/.test(hay)) score += 12;
      if (sNorm.includes('clareamento') && /\b(claream\w*|clarement\w*|clariament\w*|branquear)\b/.test(hay)) score += 10;
      if (sNorm.includes('restauracao') && /\b(restaur\w*|obturac\w*|resina)\b/.test(hay)) score += 10;
      if (sNorm.includes('aparelho') && /\b(aparelho\w*|invisalign|alinhador\w*|autoligado|ortodont\w*)\b/.test(hay)) score += 10;
      if (sNorm.includes('implante') && /\b(implant\w*)\b/.test(hay)) score += 10;
      if (sNorm.includes('protese') && /\b(protese\w*|protocolo|dentadura)\b/.test(hay)) score += 10;
      if (sNorm.includes('lentes') && /\b(lentes?|porcelana|faceta\w*)\b/.test(hay)) score += 10;
      if (sNorm.includes('oleo') && /\b(oleo|filtro\w*|troca\s+de\s+oleo)\b/.test(hay)) score += 12;
      if (sNorm.includes('revisao') && /\b(revisao|preventiva|freio\w*|suspensao|barulho|scanner|diagnostico)\b/.test(hay)) score += 10;
      if (sNorm.includes('alinhamento') && /\b(alinhamento|balanceamento|geometria|cambagem)\b/.test(hay)) score += 12;
      if (sNorm.includes('pneu') && /\b(pneu|pneus|rodizio)\b/.test(hay)) score += 12;
      if (sNorm.includes('exame de vista') && /\b(exame\s+de\s+vista|optometr\w*|medir\s+grau|fazer\s+exame)\b/.test(hay)) score += 12;
      if (sNorm.includes('armacao') && /\b(armacao|armacoes|oculos|multifocal|antirreflexo|orcamento\s+de\s+lente)\b/.test(hay)) score += 10;
      if (sNorm.includes('toxina') && /\b(botox|toxina|botulinica|rugas)\b/.test(hay)) score += 12;
      if (sNorm.includes('drenagem') && /\b(drenagem|linfatica)\b/.test(hay)) score += 12;
      if (sNorm.includes('visita') && /\b(visita|visitar|conhecer\s+o\s+imovel|ver\s+o\s+apartamento|ver\s+a\s+cobertura)\b/.test(hay)) score += 12;
      if (sNorm.includes('proposta') && /\b(proposta|financiamento|fechar\s+negocio)\b/.test(hay)) score += 12;

      if (score > localBestScore) {
        localBestScore = score;
        localBest = s;
      }
    }
    return { svc: localBest, score: localBestScore };
  };

  // Evaluate segments from LAST to FIRST so "Quero limpeza\nNa verdade prefiro clareamento" selects Clareamento!
  for (const seg of splitSelfCorrectionSegmentsLatestFirst(norm)) {
    const res = scoreServicesInText(seg);
    if (res.svc && res.score > 0) {
      explicitService = res.svc;
      bestSvcScore = res.score;
      break;
    }
  }
  void bestSvcScore;

  const pendingService = ctx.pendingServiceId
    ? services.find((s) => s.id === ctx.pendingServiceId)
    : undefined;
  const hasAutoSymptom =
    segmentProfile === 'auto' &&
    /\b(barulho|barulhos|ruido|estalo|chiado|rangido|trepid\w*|vibr\w*|falhando|engasg\w*|vazando|vazamento|luz\s+(?:da\s+|de\s+)?(?:injecao|oleo|bateria|painel|abs)|nao\s+(?:liga|pega|funciona)|esquentando|fervendo|superaquec\w*|puxando|fuma[cç]a|cheiro\s+de\s+queimado|problema\s+no\s+carro)\b/.test(
      norm
    );

  const generalFallback =
    services.find((s) => {
      const n = normalizeText(s.name);
      if (segmentProfile === 'auto') {
        if (hasAutoSymptom) {
          return n.includes('diagnostico') || n.includes('avaliacao');
        }
        return n.includes('revisao') || n.includes('diagnostico') || n.includes('geral');
      }
      if (segmentProfile === 'optics') {
        return n.includes('consultoria') || n.includes('exame') || n.includes('geral');
      }
      if (segmentProfile === 'beauty') {
        return n.includes('avaliacao') || n.includes('geral');
      }
      if (segmentProfile === 'realestate') {
        return n.includes('visita') || n.includes('atendimento');
      }
      return n.includes('geral') || n.includes('triagem') || n.includes('diagnostico');
    }) ??
    (segmentProfile === 'auto'
      ? services.find((s) => normalizeText(s.name).includes('revisao')) ?? services[0]
      : services[0]);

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
  const isConfirmAttendance = isConfirmExistingAttendanceIntent(norm);

  // 0-pre. CONFIRM EXISTING APPOINTMENT ATTENDANCE IN NATURAL LANGUAGE ("chegou um lembrete, quero confirmar que vou")
  if (isConfirmAttendance && !isCancel && !isReschedule && ctx.awaiting !== 'confirm_booking') {
    const appts = await listAppointments({
      tenantId: params.tenantId,
      contactId: params.contactId ?? undefined,
      clientPhone: !params.contactId ? params.contactPhone : undefined,
      includeCancelled: false,
    });
    const upcoming = appts.filter((a) => new Date(a.startAt).getTime() >= Date.now() - 3600000);
    if (upcoming.length > 0) {
      const target = upcoming[0];
      if (target.status !== 'CONFIRMED') {
        await updateAppointment({
          tenantId: params.tenantId,
          appointmentId: target.id,
          status: 'CONFIRMED',
          actor,
        });
      }
      ctx.awaiting = 'none';
      return {
        handled: true,
        actionType: 'APPOINTMENTS_LISTED',
        appointmentId: target.id,
        replyText:
          `Presença confirmada! ✅ Te aguardamos para *${target.serviceName}* em *${formatWeekdayAndDateBr(target.date)}* às *${target.startTime}*` +
          (target.professionalName ? ` com *${target.professionalName}*` : '') +
          (target.unitName ? ` (${target.unitName})` : '') +
          `. Até lá!`,
      };
    }
    return {
      handled: true,
      actionType: 'APPOINTMENTS_LISTED',
      replyText:
        `Consultei nossa agenda da ${params.tenantName} e não encontrei nenhum agendamento ativo vinculado a este número no momento. Se você agendou por outro telefone, me informe o nome completo ou a data para eu acionar nossa equipe!`,
    };
  }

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
    if ((wantsGeneralOrInitial || hasAutoSymptom) && generalFallback) {
      matchedService = generalFallback;
      triageFallbackNotice = hasAutoSymptom
        ? `Entendi! Já anotei o relato sobre o veículo. Para identificarmos a causa com segurança na oficina, direcionei para *${generalFallback.name}*.\n\n`
        : segmentProfile === 'auto'
          ? `Como você não especificou um serviço exato, vou te direcionar para *${generalFallback.name}* (avaliação técnica inicial).\n\n`
          : `Como você não direcionou para um serviço específico, vou te direcionar para o nosso serviço geral (*${generalFallback.name}* — consulta de triagem inicial).\n\n`;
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
      const triageOptionTitle =
        segmentProfile === 'auto'
          ? 'Não sei qual serviço / Preciso de avaliação técnica'
          : segmentProfile === 'optics'
            ? 'Não sei qual opção / Quero consultoria'
            : segmentProfile === 'beauty'
              ? 'Não sei qual procedimento / Avaliação inicial'
              : segmentProfile === 'realestate'
                ? 'Quero conversar com um corretor'
                : segmentProfile === 'general'
                  ? 'Não sei qual serviço / Diagnóstico inicial'
                  : 'Não sei / Estou com dor';
      const triageFooterHint =
        segmentProfile === 'auto'
          ? '(se não souber qual serviço escolher, pode me contar o sintoma do carro que eu encaminho para avaliação técnica!)'
          : segmentProfile === 'clinic'
            ? '(se não souber ou estiver com dor, é só me dizer que eu te encaminho para a consulta geral de triagem!)'
            : '(se não souber qual escolher, é só me explicar o que precisa que eu te direciono!)';

      if (generalFallback) {
        opts.push({
          index: listToShow.length + 1,
          type: 'service',
          label: `${triageOptionTitle} (${generalFallback.name})`,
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
        ? `\n${listToShow.length + 1}. *${triageOptionTitle}* (direcionar para *${generalFallback.name}*)`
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
          `${keptContextHint}Antes de consultar os horários na agenda, qual serviço você gostaria de agendar?\n\n` +
          `${svcLines}${triageLine}\n\n` +
          `Pode responder com o *número* ou o *nome do serviço* ${triageFooterHint}`,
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

  // Helper: verify which units a professional actually works at
  const getProfUnitIds = (p: (typeof professionals)[number]): string[] => {
    const activeScheds = (p.unitSchedules ?? []).filter((us) => us.isActive);
    if (activeScheds.length > 0) return activeScheds.map((us) => us.unitId);
    return p.unitId ? [p.unitId] : [];
  };

  const pendingUnitRaw = ctx.pendingUnitId ? units.find((u) => u.id === ctx.pendingUnitId) : undefined;
  const switchedOtherUnit = wantsOtherUnit
    ? units.find((u) => u.id !== pendingUnitRaw?.id) ?? units[0]
    : undefined;
  const explicitUnit = explicitUnitByName ?? switchedOtherUnit;

  const explicitProf = findProfByName(eligibleProfs);

  // If customer explicitly requested BOTH a professional AND a unit where that professional does NOT work,
  // NEVER silently book them at the wrong unit! Explain clearly and offer valid choices.
  if (explicitProf && explicitUnit && !isCancel && !isListMyAppts) {
    const profUnitIds = getProfUnitIds(explicitProf);
    if (profUnitIds.length > 0 && !profUnitIds.includes(explicitUnit.id)) {
      const profUnits = units.filter((u) => profUnitIds.includes(u.id));
      const profUnitLabel = profUnits
        .map((u) => `*${u.name}*${u.address ? ` (${u.address})` : ''}`)
        .join(' ou ');
      const otherProfsAtUnit = eligibleProfs.filter((p) =>
        getProfUnitIds(p).includes(explicitUnit.id)
      );
      const altAtUnitText =
        otherProfsAtUnit.length > 0
          ? ` Já na *${explicitUnit.name}*, esse atendimento pode ser feito com *${otherProfsAtUnit.map((p) => p.name).join(' ou ')}*.`
          : '';
      const preDate = extractDateFromMessage(norm);
      const preTime = extractTimeFromMessage(norm);
      if (preDate) ctx.pendingDate = preDate;
      if (preTime) ctx.pendingTime = preTime;
      if (matchedService) {
        ctx.pendingServiceId = matchedService.id;
        ctx.pendingServiceName = matchedService.name;
      }
      ctx.awaiting = 'select_date_or_slot';
      return {
        handled: true,
        actionType: 'AWAITING_TIME_CHOICE',
        replyText:
          `O(a) *${explicitProf.name}* atende na ${profUnitLabel}, e não na *${explicitUnit.name}*.${altAtUnitText}\n\n` +
          `Você prefere agendar com *${explicitProf.name}* na ${profUnits[0]?.name ?? 'unidade dele(a)'}` +
          (otherProfsAtUnit.length > 0
            ? ` ou prefere na *${explicitUnit.name}* com *${otherProfsAtUnit[0].name}*?`
            : `?`),
      };
    }
  }

  // Se o cliente escolheu explicitamente uma unidade (ou pediu "outra unidade"),
  // filtramos profissionais dessa unidade para não misturar profissional de Moema com Unidade Jardins!
  const unitScopedProfs = explicitUnit
    ? eligibleProfs.filter((p) => getProfUnitIds(p).includes(explicitUnit.id))
    : eligibleProfs;

  if (explicitUnit && !explicitProf && matchedService && unitScopedProfs.length === 0 && eligibleProfs.length > 0) {
    const altUnitIds = getProfUnitIds(eligibleProfs[0]);
    const altUnit = units.find((u) => u.id === altUnitIds[0] || u.id === eligibleProfs[0].unitId);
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

  const finalProfUnitIds = matchedProfessional ? getProfUnitIds(matchedProfessional) : [];
  const pendingUnit =
    pendingUnitRaw &&
    (finalProfUnitIds.length === 0 || finalProfUnitIds.includes(pendingUnitRaw.id))
      ? pendingUnitRaw
      : undefined;
  const matchedUnit =
    explicitUnit ??
    pendingUnit ??
    units.find((u) => u.id === finalProfUnitIds[0]) ??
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
  // NEVER hijack "1"/"2" when awaiting booking confirmation ("1. Sim / 2. Alterar") or pre-registration!
  const allowSlotNumberPick =
    ctx.awaiting !== 'confirm_booking' && ctx.awaiting !== 'collect_client_profile';
  const slotResolution = allowSlotNumberPick
    ? resolvePresentedSlotOption(norm, ctx)
    : { resolvedFromPreviousList: false };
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
      const checked = await Promise.all(
        distinctPresentedDates.map(async (candidateDate) => ({
          candidateDate,
          avail: await getAvailableSlots({
            tenantId: params.tenantId,
            date: candidateDate,
            serviceId: matchedService?.id ?? null,
            professionalId: matchedProfessional?.id ?? null,
            unitId: matchedUnit?.id ?? null,
          }),
        }))
      );
      const datesWithTime = checked
        .filter((c) => c.avail.isOpen && c.avail.slots.some((s) => s.label === timeStr))
        .map((c) => c.candidateDate);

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

  // Detect natural date ranges ("primeira semana de janeiro", "semana que vem", "mais pra frente") and period preference ("à tarde", "de manhã")
  const dateRange = chosenOption ? null : extractDateRangeStartFromMessage(norm, ctx);
  const requestedPeriod = extractPreferredPeriod(norm);
  if (requestedPeriod) {
    ctx.preferredPeriod = requestedPeriod;
  }

  // Helper: resolve display client name and build rich confirmation summary
  const getEffectiveClientName = () =>
    (ctx.confirmedClientName && ctx.confirmedClientName.trim()) ||
    (params.contactName && params.contactName.trim()) ||
    'Cliente WhatsApp';

  const buildBookingSummaryReply = (
    sumDate: string,
    sumTime: string,
    extraIntro = ''
  ): string => {
    const clientDisplay = getEffectiveClientName();
    const vehicleLine =
      segmentProfile === 'auto' && ctx.vehicleInfo ? `🚗 Veículo: *${ctx.vehicleInfo}*\n` : '';
    const problemLine =
      segmentProfile === 'auto' && ctx.problemDescription
        ? `📝 Relato / Motivo: *${ctx.problemDescription}*\n`
        : '';
    return (
      `${extraIntro}${triageFallbackNotice}Perfeito! Antes de finalizar, confira os dados do seu agendamento:\n\n` +
      `👤 Cliente: *${clientDisplay}*\n` +
      vehicleLine +
      problemLine +
      `📌 Serviço: *${matchedService?.name ?? 'Atendimento'}* (${matchedService?.durationMinutes ?? 45} min)\n` +
      `📅 Data: *${formatWeekdayAndDateBr(sumDate)}*\n` +
      `⏰ Horário: *${sumTime}*\n` +
      (matchedProfessional ? `${profIcon} Profissional: *${matchedProfessional.name}*\n` : '') +
      (matchedUnit
        ? `📍 Unidade: *${matchedUnit.name}*${matchedUnit.address ? ` — ${matchedUnit.address}` : ''}\n`
        : '') +
      `\nEstá tudo correto?\n1. Sim, confirmar agendamento\n2. Alterar algum dado`
    );
  };

  // Helper: Pre-registration gate BEFORE confirmation summary
  // Collects missing name (when WhatsApp only has phone), politely confirms ambiguous nicknames ("Juninho JR"),
  // and for automotive (MECANICA) collects car brand/model/year (without license plate) + brief problem description.
  const maybeRequestPreRegistration = (
    targetDate: string,
    targetTime: string
  ): AIScheduleActionResult | null => {
    const currentName = getEffectiveClientName();
    const nameClass = ctx.clientNameConfirmed
      ? 'valid_full_name'
      : classifyClientName(currentName);
    const needsMissingName = nameClass === 'missing_or_phone';
    const needsNicknameConfirm = nameClass === 'nickname_unconfirmed';
    const needsVehicle = segmentProfile === 'auto' && !ctx.vehicleInfo;

    if (!needsMissingName && !needsNicknameConfirm && !needsVehicle) {
      return null;
    }

    ctx.pendingServiceId = matchedService?.id ?? null;
    ctx.pendingServiceName = matchedService?.name ?? 'Atendimento';
    ctx.pendingProfessionalId = matchedProfessional?.id ?? null;
    ctx.pendingUnitId = matchedUnit?.id ?? null;
    ctx.pendingDate = targetDate;
    ctx.pendingTime = targetTime;
    ctx.awaiting = 'collect_client_profile';

    const slotHeader = `Reservei temporariamente *${matchedService?.name ?? 'Atendimento'}* em *${formatWeekdayAndDateBr(targetDate)}* às *${targetTime}*!`;
    const bullets: string[] = [];

    if (needsMissingName) {
      bullets.push('• Seu *nome completo* para o cadastro');
    } else if (needsNicknameConfirm) {
      bullets.push(
        `• Aqui no WhatsApp aparece o nome *${currentName}* — posso considerar esse nome mesmo ou prefere que eu cadastre com *outro nome*?`
      );
    }

    if (needsVehicle) {
      bullets.push('• *Marca, modelo e ano do veículo* (não precisa informar a placa)');
      if (!ctx.problemDescription) {
        bullets.push('• Um breve relato do *problema ou sintoma* do carro (ou se é apenas manutenção preventiva)');
      }
    }

    // Single-question phrasing when only nickname confirmation is needed
    if (!needsMissingName && needsNicknameConfirm && !needsVehicle) {
      return {
        handled: true,
        actionType: 'AWAITING_TIME_CHOICE',
        replyText:
          `${slotHeader}\n\n` +
          `Para finalizar seu pré-cadastro, vi que aqui no WhatsApp aparece *${currentName}*. ` +
          `Posso considerar esse seu nome mesmo ou você deseja que eu cadastre aqui com outro nome?`,
      };
    }

    // Single-question phrasing when only missing name is needed
    if (needsMissingName && !needsVehicle) {
      return {
        handled: true,
        actionType: 'AWAITING_TIME_CHOICE',
        replyText:
          `${slotHeader}\n\n` +
          `Para concluir seu pré-cadastro antes de confirmar, qual é o seu *nome completo*?`,
      };
    }

    return {
      handled: true,
      actionType: 'AWAITING_TIME_CHOICE',
      replyText:
        `${slotHeader}\n\n` +
        `Para fazermos seu pré-cadastro rapidinho antes de confirmar, pode me informar:\n` +
        `${bullets.join('\n')}`,
    };
  };

  // 0-profile. HANDLE PRE-REGISTRATION REPLY (Name / Nickname confirmation / Vehicle + Problem)
  if (ctx.awaiting === 'collect_client_profile' && ctx.pendingDate && ctx.pendingTime) {
    // Allow changing mind mid-pre-registration (e.g. "Na verdade prefiro dia 06/01 às 14:00")
    const changingDateMidProfile =
      Boolean(dateRange) ||
      (Boolean(dateStr) && dateStr !== ctx.pendingDate) ||
      (Boolean(timeStr) && timeStr !== ctx.pendingTime) ||
      /\b(mudei\s+de\s+ideia|outra\s+data|outro\s+dia|outro\s+horario|cancelar)\b/.test(norm);

    if (!changingDateMidProfile) {
      const currentName = getEffectiveClientName();
      const currentNameClass = ctx.clientNameConfirmed
        ? 'valid_full_name'
        : classifyClientName(currentName);

      // Check if user explicitly accepted their WhatsApp nickname ("pode considerar esse mesmo", "sim", "pode deixar")
      const acceptsExistingNickname =
        currentNameClass === 'nickname_unconfirmed' &&
        /\b(pode\s+considerar|esse\s+mesmo|pode\s+deixar|pode\s+manter|manter\s+esse|usar\s+esse|pode\s+ser\s+esse|sim|esta\s+certo|ta\s+certo|isso\s+mesmo|ok)\b/.test(
          norm
        );

      const extractedName = extractClientNameFromProfileReply(params.userMessage);
      if (extractedName) {
        ctx.confirmedClientName = extractedName;
        ctx.clientNameConfirmed = true;
        if (params.contactId) {
          await prisma.contact
            .update({
              where: { id: params.contactId },
              data: { name: extractedName },
            })
            .catch(() => {});
        }
      } else if (acceptsExistingNickname) {
        ctx.confirmedClientName = currentName;
        ctx.clientNameConfirmed = true;
      }

      // Extract vehicle + problem for automotive
      const veh = extractVehicleInfoFromMessage(params.userMessage);
      if (veh) ctx.vehicleInfo = veh;
      const prob = extractProblemDescriptionFromMessage(params.userMessage);
      if (prob) {
        ctx.problemDescription = prob;
      } else if (segmentProfile === 'auto' && veh && !ctx.problemDescription) {
        // Check if there's descriptive text beyond the vehicle/name in the reply
        const leftover = params.userMessage
          .replace(extractedName || '', '')
          .replace(veh, '')
          .replace(/[,;•\-]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (leftover.length >= 8 && !/\b(pode\s+considerar|esse\s+mesmo|meu\s+nome|me\s+chamo)\b/i.test(leftover)) {
          ctx.problemDescription = leftover.slice(0, 140);
        }
      }

      // Check if something essential is STILL missing (ask at most once cleanly without looping)
      const stillNeedsName =
        !ctx.clientNameConfirmed && classifyClientName(getEffectiveClientName()) === 'missing_or_phone';
      const stillNeedsVehicle = segmentProfile === 'auto' && !ctx.vehicleInfo;

      if (stillNeedsName && !ctx.askedQuestions.includes('prereg_retry_name')) {
        ctx.askedQuestions.push('prereg_retry_name');
        return {
          handled: true,
          actionType: 'AWAITING_TIME_CHOICE',
          replyText: stillNeedsVehicle
            ? `Obrigado! Ainda faltou o seu *nome completo* e a *marca/modelo e ano do veículo* (não precisa da placa) para eu montar o resumo do agendamento.`
            : `Obrigado! Qual é o seu *nome completo* para eu salvar no cadastro e confirmar o agendamento?`,
        };
      }

      if (stillNeedsVehicle && !ctx.askedQuestions.includes('prereg_retry_vehicle')) {
        ctx.askedQuestions.push('prereg_retry_vehicle');
        return {
          handled: true,
          actionType: 'AWAITING_TIME_CHOICE',
          replyText: `Anotei seu nome, *${getEffectiveClientName()}*! Qual é a *marca, modelo e ano do veículo* (sem precisar de placa) e qual o *problema ou serviço* desejado?`,
        };
      }

      // Ready -> transition straight to Confirmation Summary!
      ctx.awaiting = 'confirm_booking';
      return {
        handled: true,
        actionType: 'AWAITING_BOOKING_CONFIRMATION',
        replyText: buildBookingSummaryReply(ctx.pendingDate, ctx.pendingTime),
      };
    } else {
      // Customer changed mind mid-pre-registration -> exit profile state and fall through to normal scheduling!
      ctx.awaiting = 'select_date_or_slot';
    }
  }

  // If client previously gave time ("08:30") and now gave the date ("dia 03"), combine them!
  if (dateStr && !timeStr && ctx.pendingTime && ctx.awaiting === 'select_date_or_slot') {
    timeStr = ctx.pendingTime;
  }

  // 0. HANDLE EXPLICIT BOOKING CONFIRMATION STEP (Resumo Prévio -> Confirmar no Neon!)
  if (ctx.awaiting === 'confirm_booking' && ctx.pendingDate && ctx.pendingTime) {
    // Allow inline name correction right at confirmation ("Pode cadastrar como Sérgio Oliveira")
    const inlineNewName = extractClientNameFromProfileReply(params.userMessage);
    const wantsOnlyNameUpdate =
      Boolean(inlineNewName) &&
      /\b(nome|chamo|cadastrar|colocar|salvar|registrar|alterar\s+(?:o\s+)?nome|mudar\s+(?:o\s+)?nome)\b/.test(
        norm
      );
    if (wantsOnlyNameUpdate && inlineNewName) {
      ctx.confirmedClientName = inlineNewName;
      ctx.clientNameConfirmed = true;
      if (params.contactId) {
        await prisma.contact
          .update({ where: { id: params.contactId }, data: { name: inlineNewName } })
          .catch(() => {});
      }
      return {
        handled: true,
        actionType: 'AWAITING_BOOKING_CONFIRMATION',
        replyText: buildBookingSummaryReply(
          ctx.pendingDate,
          ctx.pendingTime,
          `Cadastro atualizado para *${inlineNewName}*! `
        ),
      };
    }

    // Allow inline change of mind right at confirmation ("Na verdade quero na primeira semana de janeiro", "Mudei de ideia, quero dia 06 às 14h", "Quero Clareamento")
    const hasInlineChangeTarget =
      Boolean(dateRange) ||
      Boolean(requestedPeriod) ||
      Boolean(dateStr && dateStr !== ctx.pendingDate) ||
      Boolean(timeStr && timeStr !== ctx.pendingTime) ||
      Boolean(explicitService && explicitService.id !== ctx.pendingServiceId) ||
      Boolean(explicitUnit && explicitUnit.id !== ctx.pendingUnitId);

    const wantsChange =
      hasInlineChangeTarget ||
      /\b(nao|alterar|mudar|trocar|errado|cancelar|corrigir|mudei\s+de\s+ideia|opcao\s*2|opcao\s*dois)\b/.test(
        norm
      ) ||
      /^2\.?$/.test(norm);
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

        const effectiveClientName = getEffectiveClientName();
        const notesParts = [`Agendado e confirmado pelo cliente via ${params.agentName}`];
        if (ctx.vehicleInfo) notesParts.push(`Veículo: ${ctx.vehicleInfo}`);
        if (ctx.problemDescription) notesParts.push(`Relato: ${ctx.problemDescription}`);

        const created = await createAppointment({
          tenantId: params.tenantId,
          contactId: params.contactId ?? null,
          clientName: effectiveClientName,
          clientPhone: params.contactPhone || '',
          serviceId: matchedService?.id ?? null,
          serviceName: matchedService?.name ?? 'Atendimento',
          professionalId: matchedProfessional?.id ?? null,
          unitId: matchedUnit?.id ?? null,
          startAt,
          origin: 'AI',
          notes: notesParts.join(' | '),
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
            `👤 Cliente: *${effectiveClientName}*\n` +
            (segmentProfile === 'auto' && ctx.vehicleInfo ? `🚗 Veículo: *${ctx.vehicleInfo}*\n` : '') +
            `📌 Serviço: *${created.serviceName}* (${created.durationMinutes} min)\n` +
            `📅 Data: *${formatWeekdayAndDateBr(created.date)}* às *${created.startTime}*\n` +
            (created.professionalName ? `${profIcon} Profissional: ${created.professionalName}\n` : '') +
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

    if (hasInlineChangeTarget) {
      // Fall through cleanly to re-evaluate the new date/week/period/service/unit!
      ctx.awaiting = 'select_date_or_slot';
      if (dateRange || (dateStr && dateStr !== ctx.pendingDate)) {
        ctx.pendingDate = null;
        ctx.pendingTime = null;
      }
      if (explicitService && explicitService.id !== ctx.pendingServiceId) {
        ctx.pendingDate = dateStr ?? null;
        ctx.pendingTime = timeStr ?? null;
      }
    } else if (/^(2\.?|nao|alterar|mudar|corrigir|alterar algum dado)$/.test(norm.replace(/[!?.,]+/g, ''))) {
      ctx.awaiting = 'select_date_or_slot';
      ctx.pendingTime = null;
      ctx.presentedOptions = [];
      return {
        handled: true,
        actionType: 'AWAITING_TIME_CHOICE',
        replyText: 'Sem problema! Qual data, horário, serviço, unidade ou nome você gostaria de alterar?',
      };
    }
  }

  // Reject past calendar dates explicitly (never offer waitlist or look up slots for 2016/2020!)
  const todayIso = getTodayBrazilDateStr(0);
  if (dateStr && dateStr < todayIso && !isListMyAppts && !isCancel) {
    const nextDates = await fetchNextThreeAvailableDates({
      tenantId: params.tenantId,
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
    ctx.pendingTime = null;
    ctx.presentedOptions = options;
    ctx.awaiting = blocks.length > 0 ? 'select_date_or_slot' : 'none';
    return {
      handled: true,
      actionType: 'AVAILABILITY_CHECKED',
      replyText:
        `A data *${formatDateBrFromISO(dateStr)}* já passou, então não consigo agendar nela.\n` +
        (blocks.length > 0
          ? `Posso te ajudar com uma das próximas datas livres:\n\n${blocks.join('\n\n')}\n\nQual número ou outra data futura você prefere?`
          : `Qual data futura você gostaria de consultar?`),
    };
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

    // Pre-registration gate (missing phone-only name, ambiguous WhatsApp nickname, or car details in auto)
    const preRegPrompt = maybeRequestPreRegistration(dateStr, timeStr);
    if (preRegPrompt) {
      return preRegPrompt;
    }

    ctx.awaiting = 'confirm_booking';
    const prevListNote = slotResolution.resolvedFromPreviousList
      ? 'Entendi — considerei a opção da lista anterior! '
      : '';

    return {
      handled: true,
      actionType: 'AWAITING_BOOKING_CONFIRMATION',
      replyText: buildBookingSummaryReply(dateStr, timeStr, prevListNote),
    };
  }

  // 5. Client said "Eu quero reservar" without specifying time yet (only if we already presented slots and user isn't asking for new dates)
  const hasShownSlotsNow = ctx.presentedOptions.some((o) => o.type === 'slot');
  const asksForFreshAvailability =
    Boolean(dateRange) ||
    Boolean(requestedPeriod) ||
    /\b(quais\s+(?:as\s+)?datas?|datas?\s+disponiv|horarios?\s+disponiv|ver\s+horarios|tem\s+vaga|tem\s+algum\s+dia|outro\s+dia|outra\s+data)\b/.test(
      norm
    );
  if (
    isReserveIntent(norm) &&
    !timeStr &&
    !dateStr &&
    !asksForFreshAvailability &&
    hasShownSlotsNow &&
    ctx.awaiting === 'select_date_or_slot'
  ) {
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
        `${slotList}\n\nPode responder com o número ou o horário.`,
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

    const filteredDaySlots = requestedPeriod
      ? avail.slots.filter((s) => {
          const hh = Number(s.label.split(':')[0]);
          if (requestedPeriod === 'morning') return hh < 12;
          if (requestedPeriod === 'afternoon') return hh >= 12 && hh < 18;
          return hh >= 17;
        })
      : avail.slots;

    if (!avail.isOpen || filteredDaySlots.length === 0) {
      const nextDates = await fetchNextThreeAvailableDates({
        tenantId: params.tenantId,
        startFromDateStr: dateStr,
        serviceId: matchedService?.id ?? null,
        professionalId: matchedProfessional?.id ?? null,
        unitId: matchedUnit?.id ?? null,
        periodFilter: requestedPeriod ?? null,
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
      replacePresentedSlotOptions(ctx, options, `próximas de ${formatDateBrFromISO(dateStr)}`);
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

    const topSlots = filteredDaySlots.slice(0, 6);
    const options: PresentedOption[] = topSlots.map((s, i) => ({
      index: i + 1,
      type: 'slot',
      label: `${formatDateBrFromISO(dateStr!)} às ${s.label}`,
      date: dateStr!,
      time: s.label,
    }));

    ctx.pendingDate = dateStr;
    replacePresentedSlotOptions(ctx, options, formatDateBrFromISO(dateStr));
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

  // 6b. DATE RANGE / WEEK / PERIOD REQUESTED ("primeira semana de janeiro", "semana que vem", "à tarde", "mais pra frente")
  // Queries REAL Neon availability and ALWAYS replaces `ctx.presentedOptions` so picking "8" selects the exact new slot!
  if (dateRange || requestedPeriod) {
    const startFrom = dateRange?.startFromDateStr ?? ctx.pendingDate ?? undefined;
    const periodLabel =
      requestedPeriod === 'morning'
        ? ' no período da *manhã*'
        : requestedPeriod === 'afternoon'
          ? ' no período da *tarde*'
          : requestedPeriod === 'evening'
            ? ' no *final do dia*'
            : '';

    const nextDates = await fetchNextThreeAvailableDates({
      tenantId: params.tenantId,
      startFromDateStr: startFrom,
      serviceId: matchedService?.id ?? null,
      professionalId: matchedProfessional?.id ?? null,
      unitId: matchedUnit?.id ?? null,
      periodFilter: requestedPeriod ?? null,
    });

    ctx.pendingServiceId = matchedService?.id ?? null;
    ctx.pendingServiceName = matchedService?.name ?? null;
    ctx.pendingProfessionalId = matchedProfessional?.id ?? null;
    ctx.pendingUnitId = matchedUnit?.id ?? null;
    ctx.pendingDate = null;
    ctx.pendingTime = null;

    if (nextDates.length === 0) {
      ctx.awaiting = 'select_date_or_slot';
      return {
        handled: true,
        actionType: 'AVAILABILITY_CHECKED',
        replyText:
          `Consultei nossa agenda oficial para *${dateRange?.label ?? 'esse período'}*${periodLabel} e não encontrei horários livres com os filtros atuais. ` +
          `Gostaria de verificar outro período ou data específica?`,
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

    replacePresentedSlotOptions(ctx, options, dateRange?.label ?? requestedPeriod ?? 'novo período');
    ctx.awaiting = 'select_date_or_slot';

    const rangeIntro = dateRange
      ? `Para *${dateRange.label}*${periodLabel}, encontrei estas opções livres`
      : `Para horários${periodLabel}, encontrei estas opções livres`;

    return {
      handled: true,
      actionType: 'AVAILABILITY_CHECKED',
      replyText:
        `${triageFallbackNotice}${rangeIntro} para *${matchedService?.name ?? 'Atendimento'}*` +
        (matchedProfessional ? ` com *${matchedProfessional.name}*` : '') +
        (matchedUnit ? ` (${matchedUnit.name})` : '') +
        `:\n\n${blocks.join('\n\n')}\n\nQual número funciona melhor para você?`,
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

  replacePresentedSlotOptions(ctx, options, 'próximas datas');
  ctx.awaiting = 'select_date_or_slot';

  return {
    handled: true,
    actionType: 'AVAILABILITY_CHECKED',
    replyText:
      `${triageFallbackNotice}Encontrei estas opções livres para *${matchedService?.name ?? 'Atendimento'}*` +
      (matchedProfessional ? ` com *${matchedProfessional.name}*` : '') +
      (matchedUnit ? ` (${matchedUnit.name})` : '') +
      `:\n\n${blocks.join('\n\n')}\n\nQual número funciona melhor para você? (Ou pode me dizer outra data específica, como "primeira semana de janeiro" ou "dia 10"!)`,
  };
}
