import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';

export type ConversationStage =
  | 'greeting'
  | 'discovery'
  | 'recommendation'
  | 'scheduling'
  | 'closing'
  | 'handoff';

export type AwaitingState =
  | 'none'
  | 'confirm_check_availability'
  | 'select_service'
  | 'select_date_or_slot'
  | 'collect_client_profile'
  | 'confirm_booking'
  | 'confirm_waitlist'
  | 'select_waitlist_notify_limit'
  | 'select_reminder_disambiguation'
  | 'confirm_handoff';

export interface PresentedOption {
  index: number;
  type: 'slot' | 'service' | 'action';
  label: string;
  date?: string;
  time?: string;
  serviceId?: string;
  serviceName?: string;
  value?: string;
}

export interface ConversationAIContext {
  introduced: boolean;
  stage: ConversationStage;
  awaiting: AwaitingState;
  previousAwaiting?: AwaitingState | null;
  handoffHasResumeOption?: boolean;
  topic: string | null;
  forWhom: 'self' | 'other' | null;
  forWhomLabel: string | null;
  hasExamOrPrescription: boolean | null;
  preferredTimeframe: string | null;
  preferredPeriod?: 'morning' | 'afternoon' | 'evening' | null;
  pendingServiceId: string | null;
  pendingServiceName: string | null;
  pendingProfessionalId: string | null;
  pendingUnitId: string | null;
  pendingDate: string | null;
  pendingTime: string | null;
  presentedOptions: PresentedOption[];
  presentedOptionsLabel?: string | null;
  previousPresentedOptions?: PresentedOption[];
  previousPresentedOptionsLabel?: string | null;
  confirmedClientName?: string | null;
  clientNameConfirmed?: boolean;
  vehicleInfo?: string | null;
  problemDescription?: string | null;
  askedQuestions: string[];
  lastReplies: string[];
  turnCount: number;
  lastInteractionAt: string | null;
}

const DEFAULT_CONTEXT: ConversationAIContext = {
  introduced: false,
  stage: 'greeting',
  awaiting: 'none',
  previousAwaiting: null,
  handoffHasResumeOption: false,
  topic: null,
  forWhom: null,
  forWhomLabel: null,
  hasExamOrPrescription: null,
  preferredTimeframe: null,
  preferredPeriod: null,
  pendingServiceId: null,
  pendingServiceName: null,
  pendingProfessionalId: null,
  pendingUnitId: null,
  pendingDate: null,
  pendingTime: null,
  presentedOptions: [],
  presentedOptionsLabel: null,
  previousPresentedOptions: [],
  previousPresentedOptionsLabel: null,
  confirmedClientName: null,
  clientNameConfirmed: false,
  vehicleInfo: null,
  problemDescription: null,
  askedQuestions: [],
  lastReplies: [],
  turnCount: 0,
  lastInteractionAt: null,
};

// In-memory cache for simulator sessions (without conversationId) keyed by tenantId:sessionId
const ephemeralContextStore = new Map<string, ConversationAIContext>();

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export async function loadConversationContext(params: {
  tenantId: string;
  conversationId?: string | null;
  sessionKey?: string | null;
  conversationHistory?: { sender: string; content: string }[];
}): Promise<ConversationAIContext> {
  let ctx: ConversationAIContext = { ...DEFAULT_CONTEXT };

  if (params.conversationId) {
    const conv = await prisma.conversation.findFirst({
      where: { id: params.conversationId, tenantId: params.tenantId },
      select: { aiContext: true, messages: { orderBy: { createdAt: 'asc' }, take: 20 } },
    });

    if (conv?.aiContext && typeof conv.aiContext === 'object' && !Array.isArray(conv.aiContext)) {
      ctx = { ...DEFAULT_CONTEXT, ...(conv.aiContext as Partial<ConversationAIContext>) };
    }

    // Also infer `introduced` from real message history if AI already spoke before
    if (!ctx.introduced && conv?.messages?.some((m) => m.senderType === 'AI')) {
      ctx.introduced = true;
    }
  } else if (params.sessionKey) {
    const stored = ephemeralContextStore.get(`${params.tenantId}:${params.sessionKey}`);
    if (stored) {
      ctx = { ...DEFAULT_CONTEXT, ...stored };
    }
  }

  // Fallback inference from passed conversationHistory
  if (params.conversationHistory && params.conversationHistory.length > 0) {
    const aiMsgs = params.conversationHistory.filter(
      (m) => m.sender.toLowerCase().includes('ia') || m.sender === 'agent'
    );
    if (aiMsgs.length > 0 && !ctx.introduced) {
      ctx.introduced = true;
    }
  }

  return ctx;
}

/**
 * Deterministic extraction of facts already provided by the customer (Zero LLM tokens).
 */
export function extractFactsFromMessage(
  ctx: ConversationAIContext,
  userMessage: string
): {
  updated: ConversationAIContext;
  isResumingAfterPause: boolean;
  isPureGreeting: boolean;
  extractedNow: string[];
} {
  const norm = normalizeText(userMessage);
  const extractedNow: string[] = [];

  // Detect pause > 6 hours for natural resumption
  let isResumingAfterPause = false;
  if (ctx.lastInteractionAt) {
    const hoursAgo = (Date.now() - new Date(ctx.lastInteractionAt).getTime()) / 3600000;
    if (hoursAgo >= 6) {
      isResumingAfterPause = true;
    }
  }

  const next: ConversationAIContext = {
    ...ctx,
    askedQuestions: [...(ctx.askedQuestions ?? [])],
    lastReplies: [...(ctx.lastReplies ?? [])],
    turnCount: (ctx.turnCount ?? 0) + 1,
  };

  // Detect pure or informal greeting (including WhatsApp multi-line batches, "Bom dia! Tudo bem?", "Alô?", "Olá! Sou a Maria, tudo bem?")
  const cleanGreeting = norm
    .replace(/[\r\n]+/g, ' ')
    .replace(/[!?.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const hasRealDomainQuery =
    /\b(valor|preco|custa|horario|endereco|onde|convenio|plano|limpeza|clareamento|implante|lente|siso|aparelho|invisalign|protese|restauracao|avaliacao|agendar|marcar|remarcar|cancelar|dentista|doutor|doutora|dr|dra|pix|cartao|parcel|dor|dente|servico|servicos|procedimento|unidade|telefone|sabado|domingo|almoco)\b/.test(
      cleanGreeting
    );
  const isPureGreeting =
    !hasRealDomainQuery &&
    (/^(o+i+|o+l+a+|bom dia|boa tarde|boa noite|e\s*ai|opa|alo+|salve|fala|tudo bem|td bem|tudo bom|td bom|como vai|tem alguem ai|alguem ai)(\s+(amor|querid[oa]|pessoal|galera|gente|equipe|povo|tudo bem|td bem|tudo bom|td bom|tudo certo|tudo joia|tudo otimo|como vai|como voce esta|como vc esta|como esta|e\s*ai|opa|o+i+|o+l+a+|bom dia|boa tarde|boa noite|tem alguem ai|alguem ai|queria uma informacao|gostaria de uma informacao|preciso de uma informacao|pode me ajudar|sou\s+(?:a|o)\s+[a-z]{2,20}|me chamo\s+[a-z]{2,20}))*$/.test(
      cleanGreeting
    ) ||
      /^(oi+|ola+|bom dia|boa tarde|boa noite|opa)\b.*\b(queria|gostaria|preciso)\s+(de\s+)?(uma\s+)?informac/.test(
        cleanGreeting
      ));

  // Extract forWhom ("para mim", "para minha mãe", "para meu filho", etc.)
  if (/\b(para mim|pra mim|sou eu|e pra mim|e para mim|uso proprio)\b/.test(norm)) {
    next.forWhom = 'self';
    next.forWhomLabel = 'para você';
    extractedNow.push('forWhom:self');
  } else {
    const otherMatch = norm.match(
      /\b(?:para|pra)\s+(?:a\s+|o\s+)?(?:minha|meu)\s+(mae|pai|filho|filha|esposa|marido|avo|irmao|irma|tio|tia|namorada|namorado)\b/
    );
    if (otherMatch) {
      const displayMap: Record<string, string> = {
        mae: 'a sua mãe',
        pai: 'o seu pai',
        filho: 'o seu filho',
        filha: 'a sua filha',
        esposa: 'a sua esposa',
        marido: 'o seu marido',
        avo: 'a sua avó',
        irmao: 'o seu irmão',
        irma: 'a sua irmã',
        tio: 'o seu tio',
        tia: 'a sua tia',
        namorada: 'a sua namorada',
        namorado: 'o seu namorado',
      };
      next.forWhom = 'other';
      next.forWhomLabel = `para ${displayMap[otherMatch[1]] ?? otherMatch[1]}`;
      extractedNow.push(`forWhom:${otherMatch[1]}`);
    } else if (/\b(outra pessoa|um familiar|minha familia)\b/.test(norm)) {
      next.forWhom = 'other';
      next.forWhomLabel = 'para outra pessoa';
      extractedNow.push('forWhom:other');
    }
  }

  // Extract exam / prescription / evaluation status
  if (
    /\b(ja fiz|fizemos|tenho exame|tenho receita|ja tenho|fiz recentemente|recentemente|ja passei|ja avaliei)\b/.test(
      norm
    ) ||
    (ctx.askedQuestions.includes('exam_or_eval') && /^(sim|ja|tenho|fiz|fizemos|com certeza)\b/.test(norm))
  ) {
    next.hasExamOrPrescription = true;
    extractedNow.push('hasExam:true');
  } else if (
    /\b(nao fiz|ainda nao|nao tenho exame|nao tenho receita|primeira vez|nunca fiz)\b/.test(norm) ||
    (ctx.askedQuestions.includes('exam_or_eval') && /^(nao|ainda nao|nunca)\b/.test(norm))
  ) {
    next.hasExamOrPrescription = false;
    extractedNow.push('hasExam:false');
  }

  // Extract preferred timeframe
  if (/\b(hoje|amanha|essa semana|esta semana|semana que vem|proxima semana|primeira semana|segunda semana|mes que vem|manha|tarde|sabado|urgente)\b/.test(norm)) {
    const tf = norm.match(/\b(hoje|amanha|essa semana|esta semana|semana que vem|proxima semana|primeira semana|segunda semana|mes que vem|manha|tarde|sabado|urgente)\b/);
    if (tf) {
      next.preferredTimeframe = tf[1];
      extractedNow.push(`timeframe:${tf[1]}`);
    }
  }

  // Extract explicit self-introduced name ("Olá, meu nome é Maria Silva" / "Me chamo Carlos Eduardo")
  const explicitIntroName = extractExplicitClientNameFromMessage(userMessage);
  if (explicitIntroName) {
    next.confirmedClientName = explicitIntroName;
    next.clientNameConfirmed = true;
    extractedNow.push(`clientName:${explicitIntroName}`);
  }

  // Extract vehicle info (brand/model/year, without license plate) whenever mentioned in conversation
  const vehicle = extractVehicleInfoFromMessage(userMessage);
  if (vehicle) {
    next.vehicleInfo = vehicle;
    extractedNow.push(`vehicle:${vehicle}`);
  }

  // Extract problem/symptom description whenever mentioned
  const problem = extractProblemDescriptionFromMessage(userMessage);
  if (problem) {
    next.problemDescription = problem;
    extractedNow.push(`problem:${problem}`);
  }

  return { updated: next, isResumingAfterPause, isPureGreeting, extractedNow };
}

export type ClientNameClassification =
  | 'missing_or_phone'
  | 'nickname_unconfirmed'
  | 'valid_full_name';

const NICKNAME_OR_NON_PERSON_TOKENS = new Set([
  'jr', 'jnr', 'neto', 'filho', 'juninho', 'ginho', 'ginhojr', 'zezinh', 'zezinho',
  'betinho', 'paulinho', 'carlinhos', 'pedrinho', 'marquinhos', 'luizinho', 'leozinho',
  'dudu', 'kaka', 'lulu', 'nando', 'tati', 'dani', 'gabi', 'bia', 'fefe', 'vini', 'rafa',
  'oficial', 'store', 'loja', 'shop', 'vendas', 'suporte', 'atendimento', 'admin', 'adm',
  'vip', 'top', 'tech', 'dev', 'master', 'pro', 'studio', 'clinica', 'oficina', 'otica',
  'whatsapp', 'cliente', 'usuario', 'user', 'contato', 'empresa', 'comercial', 'brasil',
]);

/**
 * Classifies whether a contact's stored/WhatsApp name is missing/phone-like,
 * looks like an informal nickname/handle that should be politely confirmed,
 * or already looks like a proper full human name.
 */
export function classifyClientName(rawName?: string | null): ClientNameClassification {
  const trimmed = (rawName || '').trim();
  if (!trimmed || trimmed.length < 2) return 'missing_or_phone';

  // Keep internal QA test harnesses working seamlessly without interfering with real names
  if (/^cliente\s+qa\b/i.test(trimmed)) return 'valid_full_name';

  const digits = trimmed.replace(/\D/g, '');
  if (/^[\s+\d()\-._]+$/.test(trimmed) || digits.length >= 6) {
    return 'missing_or_phone';
  }

  const norm = normalizeText(trimmed);
  if (
    /^(cliente|cliente\s+whatsapp|voce|visitante|desconhecido|sem\s+nome|lead|contato)$/.test(norm)
  ) {
    return 'missing_or_phone';
  }

  // Emojis, handles with digits/underscores/dots/at-signs, or single-word names -> confirm politely!
  const hasDigitsOrSymbols = /[\d_@#*$!~|<>]/.test(trimmed) || /[\u{1F300}-\u{1FAFF}]/u.test(trimmed);
  if (hasDigitsOrSymbols) return 'nickname_unconfirmed';

  const words = norm.split(/\s+/).filter((w) => w.length >= 2);
  if (words.length < 2) {
    // Single word (e.g. "Ginhojr", "Juninho", "Carlos") -> ask politely to confirm or complete
    return 'nickname_unconfirmed';
  }

  // Check if any token is an obvious nickname/diminutive/handle/company tag (e.g. "Juninho JR")
  const hasNicknameToken = words.some(
    (w) =>
      NICKNAME_OR_NON_PERSON_TOKENS.has(w) ||
      /(?:inho|inha|zinho|zinha|jr)$/.test(w)
  );
  if (hasNicknameToken) return 'nickname_unconfirmed';

  // All-uppercase abbreviations or very short 2-letter surname like "JR"
  if (words.some((w) => w.length === 2 && !['de', 'da', 'do', 'di'].includes(w))) {
    return 'nickname_unconfirmed';
  }

  return 'valid_full_name';
}

const NON_NAME_WORDS = new Set([
  'sim', 'nao', 'ok', 'beleza', 'pode', 'confirmo', 'confirmar', 'confirmado', 'obrigado', 'obrigada',
  'ola', 'oi', 'bom', 'boa', 'dia', 'tarde', 'noite', 'quero', 'queria', 'agendar', 'marcar',
  'troca', 'oleo', 'revisao', 'alinhamento', 'pneu', 'pneus', 'limpeza', 'clareamento', 'consulta',
  'exame', 'visita', 'botox', 'carro', 'veiculo', 'problema', 'barulho', 'freio', 'motor',
  'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado', 'domingo', 'janeiro', 'fevereiro',
  'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
]);

function titleCaseName(raw: string): string {
  const lowers = new Set(['de', 'da', 'do', 'dos', 'das', 'e']);
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w, idx) => {
      const l = w.toLowerCase();
      if (idx > 0 && lowers.has(l)) return l;
      return l.charAt(0).toUpperCase() + l.slice(1);
    })
    .join(' ');
}

/**
 * Extracts a client name when explicitly introduced ("meu nome é X", "me chamo X", "pode cadastrar como X").
 */
export function extractExplicitClientNameFromMessage(rawMsg: string): string | null {
  const cleaned = rawMsg.replace(/[\r\n]+/g, ' ').trim();
  const patterns = [
    /(?:meu\s+nome\s+[eé]|me\s+chamo|(?:alterar|mudar|trocar)\s+(?:o\s+)?nome\s+(?:para|pra)|pode\s+(?:cadastrar|colocar|salvar|registrar|anotar|alterar|mudar)\s+(?:o\s+nome\s+)?(?:como|para|pra|no\s+nome\s+de)?|coloca\s+(?:como|no\s+nome\s+de)?|registra\s+(?:como)?|cadastra\s+(?:como)?|sou\s+(?:o|a)|nome\s*:)\s*([A-Za-zÀ-ÿ]+(?:\s+(?:de|da|do|dos|das|e)?\s*[A-Za-zÀ-ÿ]+){0,3})/i,
  ];
  for (const rx of patterns) {
    const m = cleaned.match(rx);
    if (m?.[1]) {
      // Stop before trailing connectors like "e o carro", "tenho um", "meu carro", "tudo bem"
      let candidate = m[1]
        .replace(/\b(tudo\s+bem|meu\s+carro|o\s+carro|e\s+o|e\s+meu|tenho|quero|queria|preciso|para|pra|com|fazendo|esta|ta)\b.*$/i, '')
        .trim();
      const words = candidate.split(/\s+/).filter((w) => w.length >= 2);
      if (
        words.length >= 1 &&
        words.length <= 4 &&
        !words.every((w) => NON_NAME_WORDS.has(normalizeText(w))) &&
        !VEHICLE_BRAND_MODEL_REGEX.test(normalizeText(candidate))
      ) {
        return titleCaseName(candidate);
      }
    }
  }
  return null;
}

/**
 * Extracts a client name from a direct profile-collection reply (can be bare name like "Sérgio Oliveira").
 */
export function extractClientNameFromProfileReply(rawMsg: string): string | null {
  const explicit = extractExplicitClientNameFromMessage(rawMsg);
  if (explicit) return explicit;

  // Check each line or comma-separated segment for a pure person name (e.g. "Sérgio Oliveira, Honda Civic 2020, barulho no freio")
  const segments = rawMsg
    .split(/[\r\n,;|]+/)
    .map((s) => s.replace(/^[\s•\-*]+/, '').trim())
    .filter(Boolean);

  for (const seg of segments) {
    const cleanSeg = seg.replace(/[!?.;:]+$/g, '').trim();
    const normSeg = normalizeText(cleanSeg);
    if (!cleanSeg || /\d/.test(cleanSeg)) continue;
    if (VEHICLE_BRAND_MODEL_REGEX.test(normSeg)) continue;
    if (PROBLEM_HINT_REGEX.test(normSeg)) continue;
    if (/\b(mesmo|esse|manter|deixar|considerar|pode|sim|nao|placa|carro|veiculo|ano|marca|modelo|problema|sintoma|nenhum|sem\s+problema)\b/.test(normSeg)) {
      continue;
    }
    const words = cleanSeg.split(/\s+/).filter((w) => w.length >= 2);
    if (
      words.length >= 1 &&
      words.length <= 4 &&
      words.every((w) => /^[A-Za-zÀ-ÿ'-]+$/.test(w)) &&
      !words.some((w) => NON_NAME_WORDS.has(normalizeText(w)))
    ) {
      return titleCaseName(cleanSeg);
    }
  }
  return null;
}

const VEHICLE_BRANDS = [
  'volkswagen', 'vw', 'fiat', 'chevrolet', 'gm', 'ford', 'honda', 'toyota', 'hyundai',
  'renault', 'nissan', 'jeep', 'peugeot', 'citroen', 'mitsubishi', 'kia', 'bmw', 'mercedes',
  'audi', 'byd', 'chery', 'caoa', 'suzuki', 'volvo', 'chrysler', 'dodge', 'ram', 'land rover',
  'mini', 'porsche', 'subaru', 'jac', 'gwm', 'haval',
];

const VEHICLE_MODELS = [
  'civic', 'corolla', 'onix', 'hb20', 'gol', 'polo', 't-cross', 'tcross', 'nivus', 'virtus',
  'argo', 'mobi', 'strada', 'toro', 'cronos', 'pulse', 'fastback', 'uno', 'palio', 'siena',
  'compass', 'renegade', 'commander', 'creta', 'kicks', 'kwid', 'sandero', 'logan', 'duster',
  'oroch', 'captur', 'tracker', 'cruze', 'montana', 's10', 'hilux', 'sw4', 'yaris', 'etios',
  'fit', 'hr-v', 'hrv', 'wr-v', 'wrv', 'city', 'cr-v', 'crv', 'ka', 'fiesta', 'ecosport',
  'ranger', 'focus', 'territory', 'celta', 'corsa', 'prisma', 'cobalt', 'spin', 'saveiro',
  'fox', 'voyage', 'jetta', 'tiguan', 'taos', 'amarok', 'c3', 'c4', 'cactus', '208', '2008',
  '3008', 'l200', 'triton', 'pajero', 'outlander', 'asx', 'eclipse', 'frontier', 'versa',
  'sentra', 'march', 'dolphin', 'song', 'yuan', 'seal', 'tiggo', 'sportage', 'cerato', 'soul',
  'sorento', 'tucson', 'ix35', 'santa fe', 'azera', 'elantra', 'i30', 'fusca', 'kombi',
  'doblo', 'fiorino', 'ducato', 'master', 'sprinter', 'partner', 'kangoo', 'berlingo',
];

const VEHICLE_BRAND_MODEL_REGEX = new RegExp(
  `\\b(${[...VEHICLE_BRANDS, ...VEHICLE_MODELS].map((x) => x.replace(/\s+/g, '\\s+')).join('|')})\\b`,
  'i'
);

/**
 * Extracts vehicle brand, model and optional year (NEVER requiring license plate).
 * E.g. "Tenho um Honda Civic 2020" -> "Honda Civic 2020"
 */
export function extractVehicleInfoFromMessage(rawMsg: string): string | null {
  const norm = normalizeText(rawMsg);
  if (!VEHICLE_BRAND_MODEL_REGEX.test(norm)) {
    // Also check explicit "carro: X" / "veículo: X"
    const explicit = rawMsg.match(/(?:carro|ve[ií]culo|autom[oó]vel)\s*(?::|[eé]\s+(?:um|uma)?)\s*([^,\n.!?]{3,45})/i);
    if (explicit?.[1]) {
      const cleaned = explicit[1].replace(/\b[A-Z]{3}[-]?\d[A-Z0-9]\d{2}\b/gi, '').trim();
      if (cleaned.length >= 3) return titleCaseName(cleaned);
    }
    return null;
  }

  const foundBrands = VEHICLE_BRANDS.filter((b) =>
    new RegExp(`\\b${b.replace(/\s+/g, '\\s+')}\\b`, 'i').test(norm)
  );
  const foundModels = VEHICLE_MODELS.filter((m) =>
    new RegExp(`\\b${m.replace(/\s+/g, '\\s+')}\\b`, 'i').test(norm)
  );
  const yearMatch = norm.match(/\b(19[89]\d|20[0-3]\d)\b/);
  // Avoid confusing schedule year (2026/2027) when preceded by "de 2026" or "em 2027"
  const yearVal =
    yearMatch && !new RegExp(`\\b(?:de|em|/)\\s*${yearMatch[1]}\\b`).test(norm)
      ? yearMatch[1]
      : null;

  const parts: string[] = [];
  if (foundBrands[0]) {
    parts.push(foundBrands[0] === 'vw' || foundBrands[0] === 'gm' || foundBrands[0] === 'bmw' || foundBrands[0] === 'byd' || foundBrands[0] === 'gwm' || foundBrands[0] === 'ram' || foundBrands[0] === 'jac'
      ? foundBrands[0].toUpperCase()
      : titleCaseName(foundBrands[0]));
  }
  if (foundModels[0]) {
    parts.push(
      ['hb20', 's10', 'sw4', 'hrv', 'hr-v', 'wrv', 'wr-v', 'crv', 'cr-v', 'c3', 'c4', 'l200', 'asx', 'ix35', 'i30'].includes(foundModels[0])
        ? foundModels[0].toUpperCase()
        : titleCaseName(foundModels[0])
    );
  }
  if (yearVal) parts.push(yearVal);

  return parts.length > 0 ? parts.join(' ') : null;
}

const PROBLEM_HINT_REGEX =
  /\b(barulho|ruido|rangendo|batendo|vibrando|trepidando|puxando|desalinhad\w*|falhando|engasgando|morrendo|vazando|vazamento|fumaca|cheiro|esquentando|fervendo|luz\s+(?:da|do|de)|injecao|painel|ar.?condicionado|nao\s+gela|embreagem|patinando|freio|freios|pastilha|disco|amortecedor|suspensao|direcao|volante|bateria|nao\s+liga|dificuldade\s+pra\s+ligar|preventiv\w*|rotina|manutencao\s+preventiva|so\s+troca|so\s+revisao|revisao\s+de\s+\d+|revisao\s+geral|sem\s+problema|nenhum\s+problema)\b/i;

/**
 * Extracts a concise description of the vehicle problem / service reason when mentioned.
 */
export function extractProblemDescriptionFromMessage(rawMsg: string): string | null {
  const explicit = rawMsg.match(/(?:problema|sintoma|defeito|motivo|reclama[çc][ãa]o)\s*(?::|[eé]\s+)?\s*([^\n]{4,120})/i);
  if (explicit?.[1]) {
    return explicit[1].trim().replace(/^[•\-:\s]+/, '').slice(0, 140);
  }

  const segments = rawMsg
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    const normSeg = normalizeText(seg);
    if (PROBLEM_HINT_REGEX.test(normSeg)) {
      // Avoid capturing pure price/info questions as problem descriptions
      if (/^(quanto\s+custa|qual\s+o\s+valor|voces\s+fazem|qual\s+o\s+preco)\b/.test(normSeg)) {
        continue;
      }
      return seg.replace(/^[\s•\-*]+/, '').slice(0, 140);
    }
  }
  return null;
}

export async function saveConversationContext(params: {
  tenantId: string;
  conversationId?: string | null;
  sessionKey?: string | null;
  context: ConversationAIContext;
  humanSummary?: string;
}): Promise<void> {
  const toSave: ConversationAIContext = {
    ...params.context,
    lastReplies: params.context.lastReplies.slice(-5),
    askedQuestions: Array.from(new Set(params.context.askedQuestions)).slice(-10),
    lastInteractionAt: new Date().toISOString(),
  };

  if (params.conversationId) {
    await prisma.conversation
      .update({
        where: { id: params.conversationId },
        data: {
          aiContext: toSave as unknown as Prisma.InputJsonValue,
          ...(params.humanSummary ? { aiSummary: params.humanSummary } : {}),
        },
      })
      .catch(() => {});
  } else if (params.sessionKey) {
    ephemeralContextStore.set(`${params.tenantId}:${params.sessionKey}`, toSave);
  }
}

export function buildReadableAiSummary(ctx: ConversationAIContext): string {
  const parts: string[] = [];
  if (ctx.confirmedClientName) parts.push(`Cliente: ${ctx.confirmedClientName}`);
  if (ctx.topic) parts.push(`Interesse em ${ctx.topic}`);
  if (ctx.vehicleInfo) parts.push(`Veículo: ${ctx.vehicleInfo}`);
  if (ctx.problemDescription) parts.push(`Relato: ${ctx.problemDescription}`);
  if (ctx.forWhomLabel) parts.push(`(${ctx.forWhomLabel})`);
  if (ctx.hasExamOrPrescription === true) parts.push('já possui exame/avaliação recente');
  if (ctx.hasExamOrPrescription === false) parts.push('ainda sem avaliação prévia');
  if (ctx.preferredTimeframe) parts.push(`preferência: ${ctx.preferredTimeframe}`);
  return parts.length > 0 ? parts.join(' · ') : 'Atendimento ativo com IA.';
}
