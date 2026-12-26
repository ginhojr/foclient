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
  | 'confirm_booking'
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
  pendingServiceId: string | null;
  pendingServiceName: string | null;
  pendingProfessionalId: string | null;
  pendingUnitId: string | null;
  pendingDate: string | null;
  pendingTime: string | null;
  presentedOptions: PresentedOption[];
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
  pendingServiceId: null,
  pendingServiceName: null,
  pendingProfessionalId: null,
  pendingUnitId: null,
  pendingDate: null,
  pendingTime: null,
  presentedOptions: [],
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
  if (/\b(hoje|amanha|essa semana|esta semana|semana que vem|manha|tarde|sabado|urgente)\b/.test(norm)) {
    const tf = norm.match(/\b(hoje|amanha|essa semana|esta semana|semana que vem|manha|tarde|sabado|urgente)\b/);
    if (tf) {
      next.preferredTimeframe = tf[1];
      extractedNow.push(`timeframe:${tf[1]}`);
    }
  }

  return { updated: next, isResumingAfterPause, isPureGreeting, extractedNow };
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
  if (ctx.topic) parts.push(`Interesse em ${ctx.topic}`);
  if (ctx.forWhomLabel) parts.push(`(${ctx.forWhomLabel})`);
  if (ctx.hasExamOrPrescription === true) parts.push('já possui exame/avaliação recente');
  if (ctx.hasExamOrPrescription === false) parts.push('ainda sem avaliação prévia');
  if (ctx.preferredTimeframe) parts.push(`preferência: ${ctx.preferredTimeframe}`);
  return parts.length > 0 ? parts.join(' · ') : 'Atendimento ativo com Clara IA.';
}
