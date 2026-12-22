import { HealthInsurance, Professional, ScheduleService, Unit } from '@prisma/client';
import { prisma } from '../lib/prisma';
import {
  buildReadableAiSummary,
  ConversationAIContext,
  extractFactsFromMessage,
  loadConversationContext,
  PresentedOption,
  saveConversationContext,
} from './conversation-context.service';
import { generateWithConfiguredLLM } from './llm-provider.service';
import { detectConfirmedOrderAndPrepareApproval } from './optical.service';
import {
  handleAIScheduleTool,
  isAffirmativeResponse,
  isBusinessHoursOrLocationQuestion,
  isScheduleIntentMessage,
  isServicesCatalogQuestion,
  isVagueOrGeneralTriageRequest,
} from './schedule-ai-tools.service';
import { loadSkillBundleForSegment } from './skill-loader.service';
import {
  addToWaitlist,
  executeReminderAction,
  executeReminderConfirmAll,
  handleReminderConfirmationReply,
  handleWaitlistOfferReply,
  normalizeNotifyUntilTime,
  ReminderAction,
} from './waitlist.service';

export interface KnowledgeDoc {
  id: string;
  type: 'pdf' | 'url';
  title: string;
  sizeOrUrl: string;
  addedAt: string;
  snippet: string;
}

export interface AIReplyResult {
  text: string;
  triggeredHandoff: boolean;
  includedPixOffer: boolean;
  matchedSource?: string;
  scheduleAction?: string;
  appointmentId?: string;
  context?: ConversationAIContext;
  provider: 'gemini' | 'humanized-conversational-engine' | 'schedule-tool';
}

const FRUSTRATION_KEYWORDS = [
  'reclama',
  'absurdo',
  'horrivel',
  'demora',
  'procon',
  'raiva',
  'pessimo',
  'falar com humano',
  'falar com um humano',
  'falar com o humano',
  'falar com o mano',
  'falar com atendente',
  'falar com alguem',
  'quero humano',
  'atendente humano',
  'atendimento humano',
  'chamar atendente',
  'transferir',
];

const PIX_KEYWORDS = [
  'pix',
  'pagar',
  'pagamento',
  'boleto',
  'fechar',
  'parcela',
  'parcelamento',
  'desconto',
];

const PRICE_KEYWORDS = ['valor', 'preco', 'quanto custa', 'quanto e', 'quanto fica', 'orcamento', 'tabela'];
const AUDIO_KEYWORDS = ['audio', 'voz', 'gravar'];
const LOCATION_KEYWORDS = ['endereco', 'onde fica', 'localizacao', 'unidade', 'unidades', 'estacionamento'];
const HOURS_KEYWORDS = ['horario de funcionamento', 'que horas abre', 'que horas fecha', 'abre sabado', 'funciona'];

// Domain synonym expansion for smarter RAG & Service matching without wasting LLM tokens
const DOMAIN_SYNONYMS: Record<string, string[]> = {
  aparelho: ['invisalign', 'alinhador', 'ortodontia', 'aparelho', 'aparelhos'],
  aparelhos: ['invisalign', 'alinhador', 'ortodontia', 'aparelho', 'aparelhos'],
  ortodontia: ['invisalign', 'alinhador', 'ortodontia', 'aparelho'],
  clareamento: ['clareamento', 'laser', 'branquear', 'branco'],
  lente: ['lente', 'lentes', 'porcelana', 'faceta', 'facetas'],
  lentes: ['lente', 'lentes', 'porcelana', 'faceta', 'facetas'],
  implante: ['implante', 'implantes', 'implantodontia'],
  avaliacao: ['avaliacao', 'escaneamento', 'consulta', 'diagnostico'],
  imovel: ['cobertura', 'apartamento', 'imovel', 'visita', 'lancamento', 'leblon', 'ipanema'],
  cobertura: ['cobertura', 'apartamento', 'imovel', 'visita', 'ipanema', 'leblon'],
  oleo: ['oleo', 'revisao', 'manutencao', 'troca', 'oficina', 'carro', 'veiculo'],
  revisao: ['revisao', 'manutencao', 'oleo', 'freio', 'oficina', 'quilometragem'],
  oculos: ['armacao', 'armacoes', 'lentes', 'receita', 'otica', 'grau'],
  cabelo: ['corte', 'escova', 'coloracao', 'salao', 'procedimento'],
};

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function expandQueryTokens(normMsg: string): string[] {
  const rawTokens = normMsg.split(/[^a-z0-9]+/).filter((t) => t.length > 2);
  const expanded = new Set<string>(rawTokens);
  for (const t of rawTokens) {
    if (DOMAIN_SYNONYMS[t]) {
      for (const syn of DOMAIN_SYNONYMS[t]) expanded.add(syn);
    }
  }
  return Array.from(expanded);
}

function pickVaried(options: string[], ctx: ConversationAIContext): string {
  const unused = options.filter((o) => !ctx.lastReplies.includes(o));
  const pool = unused.length > 0 ? unused : options;
  return pool[ctx.turnCount % pool.length];
}

function formatBRL(val: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val);
}

function detectSegmentProfile(segment: string): 'clinic' | 'optics' | 'auto' | 'beauty' | 'realestate' | 'general' {
  const s = normalizeText(segment);
  if (s.includes('odonto') || s.includes('clinic') || s.includes('saude') || s.includes('medic')) return 'clinic';
  if (s.includes('otic')) return 'optics';
  if (s.includes('oficina') || s.includes('mecan') || s.includes('auto')) return 'auto';
  if (s.includes('salao') || s.includes('belez') || s.includes('estetic')) return 'beauty';
  if (s.includes('imob')) return 'realestate';
  return 'general';
}

const CATALOG_STOPWORDS = new Set([
  'para', 'como', 'tudo', 'muito', 'mais', 'essa', 'esse', 'este', 'esta', 'isso',
  'quero', 'queria', 'gostaria', 'saber', 'sobre', 'fazer', 'voces', 'qual', 'quais',
  'onde', 'quando', 'quanto', 'pode', 'posso', 'tenho', 'estou', 'servicos', 'servico',
  'horario', 'horarios', 'agenda', 'agendar', 'agendamento', 'marcar', 'remarcar',
  'reagendar', 'desmarcar', 'cancelar', 'consulta', 'consultas', 'atendimento',
  'informacao', 'informacoes', 'detalhes', 'detalhamento', 'valor', 'valores', 'preco',
  'precos', 'manha', 'tarde', 'noite', 'aqui', 'falar', 'conhecer', 'lista', 'listar',
  'disponivel', 'disponiveis', 'opcoes', 'opcao', 'melhor', 'favor', 'gentileza',
  'obrigado', 'obrigada', 'clinica', 'clinicas', 'consultorio', 'horas', 'hora',
  'abre', 'fecha', 'funciona', 'semana', 'segunda', 'terca', 'quarta', 'quinta',
  'sexta', 'sabado', 'domingo', 'feira', 'doutor', 'doutora', 'profissional',
  'dentista', 'medico', 'medica', 'procedimento', 'procedimentos', 'tratamento',
  'tratamentos', 'orcamento', 'avaliacao', 'presencial', 'presencialmente', 'dentaria',
  'dentario', 'completa', 'completo', 'geral', 'fila', 'espera', 'encaixe',
  'encaixar', 'desistencia', 'entrar', 'outra', 'outro', 'data',
]);

function matchTenantCatalog(params: {
  tokens: string[];
  services: ScheduleService[];
  professionals: Professional[];
  knowledgeBase: KnowledgeDoc[];
}) {
  const { tokens, services, professionals, knowledgeBase } = params;
  const meaningfulTokens = tokens.filter((t) => t.length > 3 && !CATALOG_STOPWORDS.has(t));

  // Match service strictly by its NAME first (or >= 2 meaningful tokens in description)
  // so generic words like "clinica" or "presencial" in descriptions NEVER hijack unrelated services!
  const matchedService =
    services.find((svc) => {
      const nameNorm = normalizeText(svc.name);
      return meaningfulTokens.some((t) => nameNorm.includes(t));
    }) ??
    (meaningfulTokens.length >= 2
      ? services.find((svc) => {
          const descNorm = normalizeText(svc.description);
          const hits = meaningfulTokens.filter((t) => descNorm.includes(t)).length;
          return hits >= 2;
        })
      : undefined);

  const matchedProfessional = professionals.find((prof) => {
    const nameTokens = normalizeText(prof.name)
      .replace(/\b(dr|dra|doutor|doutora)\.?\b/g, '')
      .trim()
      .split(/\s+/)
      .filter((t) => t.length > 2);
    return nameTokens.some((nameTok) =>
      meaningfulTokens.some((t) => t === nameTok || new RegExp(`\\b${nameTok}\\b`).test(t))
    );
  });

  const matchedDoc = knowledgeBase.find((doc) => {
    const hay = normalizeText(`${doc.title} ${doc.snippet}`);
    return meaningfulTokens.some((t) => hay.includes(t));
  });

  return { matchedService, matchedProfessional, matchedDoc };
}

function extractRelevantSentenceFromDoc(doc: KnowledgeDoc, tokens: string[]): string {
  const sentences = doc.snippet
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const hit = sentences.find((s) => {
    const normS = normalizeText(s);
    return tokens.some((t) => t.length > 3 && normS.includes(t));
  });
  return hit || sentences[0] || doc.snippet;
}

export async function generateAgentReply(params: {
  tenantId: string;
  userMessage: string;
  conversationId?: string | null;
  sessionKey?: string | null;
  contactId?: string | null;
  contactName?: string;
  contactPhone?: string;
  quotedMessageId?: string | null;
  conversationHistory?: { sender: string; content: string }[];
  overrideConfig?: {
    name?: string;
    tone?: string;
    systemPrompt?: string;
    skills?: {
      transcribeAudio?: boolean;
      generatePixLink?: boolean;
      handoffOnFrustration?: boolean;
    };
    knowledgeBase?: KnowledgeDoc[];
  };
}): Promise<AIReplyResult> {
  const [tenant, services, professionals, units, scheduleConfig, insurances] = await Promise.all([
    prisma.tenant.findUnique({
      where: { id: params.tenantId },
      include: { aiAgent: true },
    }),
    prisma.scheduleService.findMany({
      where: { tenantId: params.tenantId, isActive: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.professional.findMany({
      where: { tenantId: params.tenantId, isActive: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.unit.findMany({
      where: { tenantId: params.tenantId, isActive: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.scheduleConfig.findUnique({ where: { tenantId: params.tenantId } }),
    prisma.healthInsurance.findMany({
      where: { tenantId: params.tenantId },
      orderBy: { name: 'asc' },
    }),
  ]);

  const tenantName = tenant?.name ?? 'FOCLIENT';
  const tenantSegment = tenant?.segment ?? 'Atendimento Comercial';
  const segmentProfile = detectSegmentProfile(tenantSegment);
  const dbAgent = tenant?.aiAgent;

  const rawAgentName = params.overrideConfig?.name ?? dbAgent?.name ?? 'Clara';
  // Use natural short first name in conversation (e.g. "Clara" instead of "Clara IA")
  const shortAgentName = rawAgentName.replace(/\s+IA$/i, '').trim() || rawAgentName;
  const tone = (params.overrideConfig?.tone ?? dbAgent?.tone ?? 'Consultivo') as
    | 'Consultivo'
    | 'Amigável'
    | 'Direto';
  const systemPrompt =
    params.overrideConfig?.systemPrompt ??
    dbAgent?.systemPrompt ??
    `Atue como atendente consultiva da ${tenantName}.`;
  const transcribeAudio =
    params.overrideConfig?.skills?.transcribeAudio ?? dbAgent?.transcribeAudio ?? true;
  const generatePixLink =
    params.overrideConfig?.skills?.generatePixLink ?? dbAgent?.generatePixLink ?? true;
  const handoffOnFrustration =
    params.overrideConfig?.skills?.handoffOnFrustration ?? dbAgent?.handoffOnFrustration ?? true;

  const knowledgeBase: KnowledgeDoc[] =
    params.overrideConfig?.knowledgeBase ??
    (Array.isArray(dbAgent?.knowledgeDocuments)
      ? (dbAgent!.knowledgeDocuments as unknown as KnowledgeDoc[])
      : []);

  // Load & update persistent conversational memory (Zero LLM tokens)
  const loadedCtx = await loadConversationContext({
    tenantId: params.tenantId,
    conversationId: params.conversationId,
    sessionKey: params.sessionKey,
    conversationHistory: params.conversationHistory,
  });

  const cleanedUserMessage = params.userMessage
    .replace(/^\[Áudio transcrito\]:\s*/i, '')
    .trim();

  // Capture previous AI interaction timestamp BEFORE extractFactsFromMessage updates lastInteractionAt
  const previousLastInteractionAt = loadedCtx.lastInteractionAt
    ? new Date(loadedCtx.lastInteractionAt)
    : null;

  const { updated: ctx, isResumingAfterPause, isPureGreeting, extractedNow } =
    extractFactsFromMessage(loadedCtx, cleanedUserMessage);

  const norm = normalizeText(cleanedUserMessage);
  const tokens = expandQueryTokens(norm);
  let isScheduleMsg = isScheduleIntentMessage(params.userMessage, ctx);
  const isFrustrated =
    !isScheduleMsg && FRUSTRATION_KEYWORDS.some((kw) => norm.includes(kw));
  const wantsPix = PIX_KEYWORDS.some((kw) => norm.includes(kw));
  const asksPrice = PRICE_KEYWORDS.some((kw) => norm.includes(kw));
  const mentionsAudio = AUDIO_KEYWORDS.some((kw) => norm.includes(kw));
  const asksLocation = LOCATION_KEYWORDS.some((kw) => norm.includes(kw));
  const asksHours = HOURS_KEYWORDS.some((kw) => norm.includes(kw));
  const asksServicesCatalog = isServicesCatalogQuestion(params.userMessage);
  const asksInsurance =
    /\b(convenio|convenios|plano|planos|unimed|bradesco|sulamerica|sul\s+america|amil|odonto|reembolso|particular)\b/.test(
      norm
    );

  const { matchedService, matchedProfessional, matchedDoc } = matchTenantCatalog({
    tokens,
    services,
    professionals,
    knowledgeBase,
  });

  const asksHoursOrLocation = isBusinessHoursOrLocationQuestion(cleanedUserMessage);

  // Update detected topic in memory (NEVER overwrite pendingService on hours/location/catalog questions!)
  if (matchedService && !asksHoursOrLocation && !asksServicesCatalog) {
    ctx.topic = matchedService.name;
    ctx.pendingServiceId = matchedService.id;
    ctx.pendingServiceName = matchedService.name;
  } else if (norm.includes('aparelho')) {
    ctx.topic = segmentProfile === 'clinic' ? 'aparelhos / ortodontia' : 'aparelhos';
  } else if (norm.includes('implante')) {
    ctx.topic = 'implantes';
  } else if (norm.includes('clareamento')) {
    ctx.topic = 'clareamento';
  } else if (norm.includes('lente')) {
    ctx.topic = 'lentes de porcelana';
  } else if (matchedDoc && !ctx.topic) {
    ctx.topic = matchedDoc.title.replace(/\.(pdf|docx?)$/i, '').replace(/_/g, ' ');
  }

  if (matchedProfessional && !asksHoursOrLocation && !asksServicesCatalog) {
    ctx.pendingProfessionalId = matchedProfessional.id;
    if (matchedProfessional.unitId) ctx.pendingUnitId = matchedProfessional.unitId;
  }

  const finalize = async (result: AIReplyResult): Promise<AIReplyResult> => {
    ctx.introduced = true;
    ctx.lastReplies.push(result.text);
    await saveConversationContext({
      tenantId: params.tenantId,
      conversationId: params.conversationId,
      sessionKey: params.sessionKey,
      context: ctx,
      humanSummary: buildReadableAiSummary(ctx),
    });
    return { ...result, context: ctx };
  };

  // Helper to list real tenant services with numbered options
  const buildServicesCatalogReply = () => {
    if (services.length === 0) {
      ctx.awaiting = 'confirm_handoff';
      return 'No momento ainda não tenho o catálogo de serviços cadastrado aqui. Deseja falar com um de nossos atendentes?\n\n1. Sim, falar com atendente';
    }
    const opts: PresentedOption[] = services.map((s, idx) => ({
      index: idx + 1,
      type: 'service',
      label: s.name,
      serviceId: s.id,
      serviceName: s.name,
    }));
    ctx.presentedOptions = opts;
    ctx.awaiting = 'select_service';
    const lines = services
      .map((s, idx) => {
        const priceLabel = s.requiresInPersonQuote
          ? 'Orçamento presencial'
          : s.price > 0
            ? formatBRL(s.price)
            : 'Consulte';
        return `${idx + 1}. *${s.name}* (${s.durationMinutes} min · ${priceLabel})`;
      })
      .join('\n');
    return `Aqui na ${tenantName} temos estes serviços cadastrados:\n\n${lines}\n\nQual número ou serviço você gostaria de consultar ou agendar?`;
  };

  // Helper: deterministic Health Insurance lookup (never invents coverage!)
  const handleInsuranceQuery = (): string | null => {
    if (!asksInsurance) return null;
    if (insurances.length === 0) return null;

    const normNoSpaces = norm.replace(/\s+/g, '');
    const matchedIns: HealthInsurance | undefined = insurances.find((ins) => {
      const insNorm = normalizeText(ins.name);
      const insNoSpaces = insNorm.replace(/\s+/g, '');
      const firstWord = insNorm.split(/\s+/)[0];
      return (
        norm.includes(insNorm) ||
        normNoSpaces.includes(insNoSpaces) ||
        (firstWord.length >= 4 && (norm.includes(firstWord) || normNoSpaces.includes(firstWord)))
      );
    });

    if (matchedIns) {
      if (!matchedIns.isAccepted) {
        return `No momento não atendemos diretamente pelo convênio *${matchedIns.name}*. ${matchedIns.restrictions || matchedIns.conditions || 'Podemos atender no particular com emissão de nota fiscal para reembolso.'} Gostaria de ver nossos horários ou valores particulares?`;
      }
      const cov =
        matchedIns.coveredServices.length > 0
          ? `Procedimentos cobertos: ${matchedIns.coveredServices.join(', ')}.`
          : '';
      const priv =
        matchedIns.privateOnlyServices.length > 0
          ? ` Exclusivamente particulares: ${matchedIns.privateOnlyServices.join(', ')}.`
          : '';
      const unitInfo =
        matchedIns.acceptedUnits.length > 0
          ? ` Atendido em: ${matchedIns.acceptedUnits.join(' e ')}.`
          : '';
      return `Sim, aceitamos *${matchedIns.name}*! ${cov}${priv}${unitInfo} Quer que eu consulte horários disponíveis para você?`;
    }

    const accepted = insurances.filter((i) => i.isAccepted);
    if (accepted.length === 0) {
      return `No momento trabalhamos exclusivamente com atendimento particular aqui na ${tenantName}. Emitimos nota fiscal para reembolso!`;
    }
    const listStr = accepted.map((i) => `*${i.name}*`).join(', ');
    const samplePrivate = accepted[0]?.privateOnlyServices?.slice(0, 3).join(', ');
    return (
      `Aceitamos os seguintes convênios aqui na ${tenantName}: ${listStr}.\n` +
      (samplePrivate
        ? `Procedimentos como *${samplePrivate}* são realizados apenas no particular, enquanto consultas clínicas e prevenção possuem cobertura conforme o plano.\n`
        : '') +
      `Qual é o seu convênio ou procedimento de interesse?`
    );
  };

  // 0. PRIORITY: REMINDER DISAMBIGUATION CHOICE, QUOTED REMINDER REPLY, OR NEWER REMINDER / WAITLIST OFFER
  // Runs BEFORE stale menus (confirm_handoff, select_service, confirm_waitlist) so a freshly sent
  // reminder or waitlist offer is NEVER hijacked by an old menu stuck in conversation context!
  if (ctx.awaiting === 'select_reminder_disambiguation') {
    const pickedMatch = norm.replace(/[!?.,]+$/g, '').trim().match(/^(?:(?:opcao|numero)\s+)?(\d{1,2})$/);
    const pickedNum = pickedMatch ? Number(pickedMatch[1]) : null;
    const pickedOpt =
      pickedNum !== null
        ? ctx.presentedOptions.find((o) => o.index === pickedNum && o.type === 'action')
        : undefined;

    if (pickedOpt?.value?.startsWith('reminder_all:')) {
      const ids = pickedOpt.value.slice('reminder_all:'.length).split(',').filter(Boolean);
      const batchRes = await executeReminderConfirmAll({
        tenantId: params.tenantId,
        appointmentIds: ids,
      });
      ctx.awaiting = 'none';
      ctx.presentedOptions = [];
      return finalize({
        text: batchRes.replyText,
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'schedule-tool',
      });
    }

    if (pickedOpt?.value?.startsWith('reminder:')) {
      const [, apptId, actionStr] = pickedOpt.value.split(':');
      if (apptId && actionStr) {
        const execRes = await executeReminderAction({
          tenantId: params.tenantId,
          appointmentId: apptId,
          action: actionStr as ReminderAction,
        });
        if (execRes.action === 'RESCHEDULE_REQUESTED') {
          ctx.stage = 'scheduling';
          ctx.awaiting = 'select_date_or_slot';
          ctx.presentedOptions = [];
        } else {
          ctx.awaiting = 'none';
          ctx.presentedOptions = [];
        }
        return finalize({
          text: execRes.replyText || 'Pronto! Atualizei seu agendamento.',
          triggeredHandoff: false,
          includedPixOffer: false,
          appointmentId: execRes.appointmentId,
          provider: 'schedule-tool',
        });
      }
    }

    if (/\b(cancelar|deixa pra la|nenhum|nenhuma|nao quero)\b/.test(norm)) {
      ctx.awaiting = 'none';
      ctx.presentedOptions = [];
      return finalize({
        text: 'Tudo bem! Não alterei nenhum dos seus agendamentos. Se precisar de algo, é só chamar!',
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'schedule-tool',
      });
    }

    // If user typed something unrelated (e.g. a new question), clear disambiguation and continue normally
    ctx.awaiting = 'none';
    ctx.presentedOptions = [];
  }

  {
    const hasExplicitQuote = Boolean(params.quotedMessageId);
    const allowAnyRecentReminder =
      ctx.awaiting === 'none' || isResumingAfterPause || hasExplicitQuote;

    // Check waitlist offer first when idle, resuming after pause, or quoting
    if (allowAnyRecentReminder) {
      const waitlistReply = await handleWaitlistOfferReply({
        tenantId: params.tenantId,
        contactId: params.contactId,
        contactPhone: params.contactPhone,
        userMessage: params.userMessage,
      });
      if (waitlistReply.handled && waitlistReply.replyText) {
        ctx.awaiting = 'none';
        ctx.presentedOptions = [];
        return finalize({
          text: waitlistReply.replyText,
          triggeredHandoff: false,
          includedPixOffer: false,
          appointmentId: waitlistReply.appointmentId,
          provider: 'schedule-tool',
        });
      }
    }

    // Check reminder confirmation reply:
    // - If idle / resuming after pause / quoting a specific reminder: check all active reminders.
    // - Even if an older menu is active (`ctx.awaiting !== 'none'`): STILL check reminders sent AFTER
    //   the last AI interaction (`onlySentAfter: previousLastInteractionAt`) so a new reminder ALWAYS wins!
    const reminderReply = await handleReminderConfirmationReply({
      tenantId: params.tenantId,
      contactId: params.contactId,
      contactPhone: params.contactPhone,
      userMessage: params.userMessage,
      quotedMessageId: params.quotedMessageId,
      onlySentAfter: allowAnyRecentReminder ? null : previousLastInteractionAt,
    });
    if (reminderReply.handled && reminderReply.replyText) {
      if (reminderReply.needsDisambiguation && reminderReply.disambiguationOptions?.length) {
        ctx.awaiting = 'select_reminder_disambiguation';
        ctx.presentedOptions = reminderReply.disambiguationOptions.map((opt) => ({
          index: opt.index,
          type: 'action',
          label: opt.label,
          value:
            opt.action === 'CONFIRM_ALL'
              ? `reminder_all:${(opt.appointmentIds || []).join(',')}`
              : `reminder:${opt.appointmentId}:${opt.action}`,
        }));
      } else if (reminderReply.action === 'RESCHEDULE_REQUESTED') {
        ctx.stage = 'scheduling';
        ctx.awaiting = 'select_date_or_slot';
        ctx.presentedOptions = [];
      } else {
        ctx.awaiting = 'none';
        ctx.presentedOptions = [];
      }
      return finalize({
        text: reminderReply.replyText,
        triggeredHandoff: false,
        includedPixOffer: false,
        appointmentId: reminderReply.appointmentId,
        provider: 'schedule-tool',
      });
    }
  }

  // 0a. Handle confirmation of human handoff ("Sim" or "1" after AI offered human)
  if (ctx.awaiting === 'confirm_handoff') {
    const hasResumeOption = Boolean(ctx.handoffHasResumeOption);

    if (isAffirmativeResponse(norm) || /^1\.?$/.test(norm)) {
      ctx.awaiting = 'none';
      ctx.previousAwaiting = null;
      ctx.handoffHasResumeOption = false;
      ctx.stage = 'handoff';
      return finalize({
        text: `Perfeito! Já estou chamando um atendente da equipe da ${tenantName} para falar com você agora mesmo.`,
        triggeredHandoff: true,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }

    if (
      hasResumeOption &&
      (/^2\.?$/.test(norm) ||
        /\b(continuar|onde paramos|retomar|escolher data|escolher datas|ver horarios)\b/.test(norm))
    ) {
      ctx.awaiting =
        ctx.previousAwaiting && ctx.previousAwaiting !== 'confirm_handoff'
          ? ctx.previousAwaiting
          : 'select_date_or_slot';
      ctx.previousAwaiting = null;
      ctx.handoffHasResumeOption = false;
      const resumePrompt = ctx.pendingDate
        ? `ver horários para ${ctx.pendingDate}`
        : 'ver horários disponíveis';
      const resumeResult = await handleAIScheduleTool({
        tenantId: params.tenantId,
        tenantName,
        agentName: rawAgentName,
        userMessage: resumePrompt,
        ctx,
        contactId: params.contactId,
        contactName: params.contactName,
        contactPhone: params.contactPhone,
      });
      if (resumeResult.handled && resumeResult.replyText) {
        ctx.stage = 'scheduling';
        return finalize({
          text: resumeResult.replyText,
          triggeredHandoff: Boolean(resumeResult.triggeredHandoff),
          includedPixOffer: false,
          scheduleAction: resumeResult.actionType,
          appointmentId: resumeResult.appointmentId,
          provider: 'schedule-tool',
        });
      }
    }

    if (
      (hasResumeOption ? /^3\.?$/.test(norm) : /^2\.?$/.test(norm)) ||
      asksServicesCatalog
    ) {
      ctx.awaiting = 'none';
      ctx.previousAwaiting = null;
      ctx.handoffHasResumeOption = false;
      return finalize({
        text: buildServicesCatalogReply(),
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }

    // Restore previous awaiting state so direct replies like "dia 05" or "09:30" resume seamlessly
    ctx.awaiting =
      ctx.previousAwaiting && ctx.previousAwaiting !== 'confirm_handoff'
        ? ctx.previousAwaiting
        : 'none';
    ctx.previousAwaiting = null;
    ctx.handoffHasResumeOption = false;
    isScheduleMsg = isScheduleIntentMessage(params.userMessage, ctx);
  }

const SPOKEN_PT_NUMBERS: Record<string, number> = {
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
  setimo: 7,
  setima: 7,
  oito: 8,
  oitavo: 8,
  oitava: 8,
  nove: 9,
  nono: 9,
  nona: 9,
  dez: 10,
  decimo: 10,
  decima: 10,
  onze: 11,
  doze: 12,
};

function parseOptionNumber(normText: string): number | null {
  const cleaned = normText.replace(/[!?.,]+$/g, '').trim();
  const digitMatch = cleaned.match(
    /^(?:(?:eu\s+)?(?:quero\s+)?(?:a\s+|o\s+)?(?:opcao|numero|item)\s+)?(\d{1,2})$/
  );
  if (digitMatch) return Number(digitMatch[1]);
  const spokenMatch = cleaned.match(
    /^(?:(?:eu\s+)?(?:quero\s+)?(?:a\s+|o\s+)?(?:opcao|numero|item)\s+)?(um|uma|primeiro|primeira|dois|duas|segundo|segunda|tres|terceiro|terceira|quatro|quarto|quarta|cinco|quinto|quinta|seis|sexto|sexta|sete|setimo|setima|oito|oitavo|oitava|nove|nono|nona|dez|decimo|decima|onze|doze)$/
  );
  if (spokenMatch) return SPOKEN_PT_NUMBERS[spokenMatch[1]] ?? null;
  return null;
}

  // 0b. Handle numbered selection (digits or spoken PT-BR like "opção cinco") or vague/triage reply when awaiting service choice
  if (ctx.awaiting === 'select_service' && !asksServicesCatalog) {
    const pickedNum = parseOptionNumber(norm);
    const pickedOpt =
      pickedNum !== null
        ? ctx.presentedOptions.find((o) => o.index === pickedNum && o.type === 'service')
        : undefined;
    const generalTriageSvc =
      services.find((s) => {
        const n = normalizeText(s.name);
        return n.includes('geral') || n.includes('triagem');
      }) ?? services[0];
    const isTriagePick =
      pickedOpt?.value === '__triage__' ||
      (!pickedOpt && !matchedService && isVagueOrGeneralTriageRequest(norm));

    const chosenSvc = pickedOpt?.serviceId
      ? services.find((s) => s.id === pickedOpt.serviceId)
      : isTriagePick
        ? generalTriageSvc
        : matchedService;

    if (chosenSvc) {
      if (pickedOpt?.value?.startsWith('__switch_prof__:')) {
        const switchedProfId = pickedOpt.value.slice('__switch_prof__:'.length).trim();
        if (switchedProfId) {
          ctx.pendingProfessionalId = switchedProfId;
          const switchedProf = professionals.find((p) => p.id === switchedProfId);
          if (switchedProf?.unitId) ctx.pendingUnitId = switchedProf.unitId;
        }
      }
      ctx.pendingServiceId = chosenSvc.id;
      ctx.pendingServiceName = chosenSvc.name;
      ctx.topic = chosenSvc.name;

      const triageIntro = isTriagePick
        ? `Como você não direcionou para um serviço específico, vou te direcionar para o nosso serviço geral (*${chosenSvc.name}* — consulta de triagem inicial).\n\n`
        : '';

      // If client already gave a date/time (or came directly from scheduling), immediately resume scheduling!
      if (ctx.pendingDate || ctx.pendingTime || ctx.stage === 'scheduling') {
        ctx.awaiting = 'select_date_or_slot';
        ctx.presentedOptions = [];
        const resumeMsg =
          ctx.pendingDate && ctx.pendingTime
            ? `agendar ${chosenSvc.name} dia ${ctx.pendingDate} às ${ctx.pendingTime}`
            : ctx.pendingDate
              ? `ver horários para ${chosenSvc.name} dia ${ctx.pendingDate}`
              : `ver horários disponíveis para ${chosenSvc.name}`;
        const schedRes = await handleAIScheduleTool({
          tenantId: params.tenantId,
          tenantName,
          agentName: rawAgentName,
          userMessage: resumeMsg,
          ctx,
          contactId: params.contactId,
          contactName: params.contactName,
          contactPhone: params.contactPhone,
        });
        if (schedRes.handled && schedRes.replyText) {
          ctx.stage = 'scheduling';
          return finalize({
            text: `${triageIntro}${schedRes.replyText}`,
            triggeredHandoff: Boolean(schedRes.triggeredHandoff),
            includedPixOffer: false,
            scheduleAction: schedRes.actionType,
            appointmentId: schedRes.appointmentId,
            provider: 'schedule-tool',
          });
        }
      }

      ctx.awaiting = 'confirm_check_availability';
      const desc = chosenSvc.description ? ` ${chosenSvc.description}` : '';
      const priceText = chosenSvc.requiresInPersonQuote
        ? ` Este procedimento tem *orçamento definido presencialmente* após avaliação clínica.`
        : chosenSvc.price > 0
          ? ` Valor: ${formatBRL(chosenSvc.price)}.`
          : '';
      const unitSummary =
        chosenSvc.requiresInPersonQuote && units.length > 0
          ? `\n📍 Atendemos em: ${units.map((u) => `${u.name} (${u.address})`).join(' | ')}.`
          : '';
      const deliveryText = chosenSvc.deliveryTime ? ` Prazo: ${chosenSvc.deliveryTime}.` : '';
      return finalize({
        text: `${triageIntro}Ótima escolha! *${chosenSvc.name}* (${chosenSvc.durationMinutes} min).${desc}${priceText}${deliveryText}${unitSummary}\n\nDeseja que eu consulte os horários livres na nossa agenda?\n1. Sim, ver horários\n2. Falar com atendente`,
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }
  }

  // Shared helper: register in waitlist preserving the REAL service & professional (NEVER silently fall back to services[0]!)
  const registerWaitlistFromContext = async (
    notifyUntilTime?: string | null
  ): Promise<AIReplyResult | null> => {
    if (!params.contactPhone) return null;
    const resolvedSvc =
      matchedService ??
      (ctx.pendingServiceId ? services.find((s) => s.id === ctx.pendingServiceId) : undefined) ??
      (ctx.pendingServiceName
        ? services.find((s) => normalizeText(s.name) === normalizeText(ctx.pendingServiceName!))
        : undefined) ??
      null;
    const resolvedServiceName =
      resolvedSvc?.name ?? ctx.pendingServiceName ?? ctx.topic ?? 'Atendimento Geral';
    const resolvedProfId = matchedProfessional?.id ?? ctx.pendingProfessionalId ?? null;
    const resolvedProf = resolvedProfId
      ? professionals.find((p) => p.id === resolvedProfId) ?? null
      : null;
    const normalizedLimit = normalizeNotifyUntilTime(notifyUntilTime);

    await addToWaitlist({
      tenantId: params.tenantId,
      contactId: params.contactId ?? null,
      clientName: params.contactName || 'Cliente WhatsApp',
      clientPhone: params.contactPhone,
      serviceId: resolvedSvc?.id ?? null,
      serviceName: resolvedServiceName,
      professionalId: resolvedProfId,
      unitId: ctx.pendingUnitId ?? resolvedProf?.unitId ?? null,
      preferredDate: ctx.pendingDate ?? null,
      preferredTime: ctx.pendingTime ?? null,
      notifyUntilTime: normalizedLimit,
      notes: `Solicitado via WhatsApp: "${params.userMessage}"`,
    });

    const prefDateBr = ctx.pendingDate ? ctx.pendingDate.split('-').reverse().join('/') : null;
    const prefLabel =
      prefDateBr && ctx.pendingTime
        ? ` (${prefDateBr} às ${ctx.pendingTime})`
        : prefDateBr
          ? ` (${prefDateBr})`
          : '';
    const profLabel = resolvedProf ? ` com *${resolvedProf.name}*` : '';
    const notifyLabel = normalizedLimit
      ? ` — avisos permitidos até às *${normalizedLimit}*`
      : ' — avisos permitidos em qualquer horário até às *22:00*';

    ctx.awaiting = 'none';
    ctx.presentedOptions = [];

    return finalize({
      text: `Prontinho! Cadastrei você na nossa *fila de encaixe* para *${resolvedServiceName}*${profLabel}${prefLabel}${notifyLabel}. Se houver alguma desistência compatível dentro desse horário, eu te aviso por aqui e você terá *1 hora* para confirmar a vaga. Caso eu não envie mensagem, significa que infelizmente não houve encaixe disponível.`,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'schedule-tool',
    });
  };

  const askWaitlistNotifyLimit = (): Promise<AIReplyResult> => {
    ctx.awaiting = 'select_waitlist_notify_limit';
    ctx.presentedOptions = [];
    return finalize({
      text:
        `Perfeito! Antes de finalizar seu cadastro na *fila de encaixe*, qual o *horário máximo do dia* que posso te enviar mensagem avisando caso surja uma vaga? ⏰\n\n` +
        `Exemplo: digite *17h*, *18h*, *20h* ou *qualquer horário* _(nunca enviamos avisos após as 22h)_.`,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'schedule-tool',
    });
  };

  // 0b-waitlist. Handle guided question for waitlist notification cutoff time (e.g. "até 17h" or "qualquer horário")
  if (ctx.awaiting === 'select_waitlist_notify_limit') {
    const wantsAnyTime = /\b(qualquer|sem limite|tanto faz|nao importa|livre|sempre|todos|toda hora)\b/.test(
      norm
    );
    const extractedLimit = normalizeNotifyUntilTime(params.userMessage);

    if (wantsAnyTime || extractedLimit) {
      const reg = await registerWaitlistFromContext(wantsAnyTime ? null : extractedLimit);
      if (reg) return reg;
    }

    if (/\b(cancelar|deixa pra la|nao quero mais|desistir|nao precisa)\b/.test(norm)) {
      ctx.awaiting = 'none';
      ctx.presentedOptions = [];
      return finalize({
        text: 'Tudo bem! Não finalizei o cadastro na fila de encaixe. Se quiser ver outros horários disponíveis, é só me falar!',
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'schedule-tool',
      });
    }

    return finalize({
      text:
        `Não consegui identificar o horário limite. Pode me informar até que horas posso te avisar caso abra uma vaga de encaixe?\n` +
        `Exemplo: *17h*, *18:30*, *20h* ou *qualquer horário*.`,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'schedule-tool',
    });
  }

  // 0c. Handle dedicated waitlist confirmation state (numbered options 1/2/3 + "Sim" -> join waitlist!)
  if (ctx.awaiting === 'confirm_waitlist') {
    const pickedWaitlistNum = parseOptionNumber(norm);
    const pickedWaitlistOpt =
      pickedWaitlistNum !== null
        ? ctx.presentedOptions.find((o) => o.index === pickedWaitlistNum && o.type === 'action')
        : undefined;

    const wantsJoinWaitlist =
      pickedWaitlistOpt?.value === 'join_waitlist' ||
      isAffirmativeResponse(norm) ||
      /\b(fila|encaixe|encaixar|espera|desistencia|entrar)\b/.test(norm);

    if (wantsJoinWaitlist) {
      if (!params.contactPhone) {
        ctx.awaiting = 'none';
      } else {
        const inlineLimit = normalizeNotifyUntilTime(params.userMessage);
        if (inlineLimit && /\b(ate|avisa|avisar|mandar|receber|notifica)\b/.test(norm)) {
          const reg = await registerWaitlistFromContext(inlineLimit);
          if (reg) return reg;
        }
        return askWaitlistNotifyLimit();
      }
    }

    if (pickedWaitlistOpt?.value === 'pick_same_day_slot' && ctx.pendingDate) {
      ctx.pendingTime = null;
      ctx.awaiting = 'select_date_or_slot';
      ctx.presentedOptions = [];
      const sameDayRes = await handleAIScheduleTool({
        tenantId: params.tenantId,
        tenantName,
        agentName: rawAgentName,
        userMessage: `ver horários disponíveis dia ${ctx.pendingDate}`,
        ctx,
        contactId: params.contactId,
        contactName: params.contactName,
        contactPhone: params.contactPhone,
      });
      if (sameDayRes.handled && sameDayRes.replyText) {
        ctx.stage = 'scheduling';
        return finalize({
          text: sameDayRes.replyText,
          triggeredHandoff: Boolean(sameDayRes.triggeredHandoff),
          includedPixOffer: false,
          scheduleAction: sameDayRes.actionType,
          appointmentId: sameDayRes.appointmentId,
          provider: 'schedule-tool',
        });
      }
    }

    const wantsOtherDate =
      pickedWaitlistOpt?.value === 'other_date' ||
      /\b(outra data|outro dia|outras datas|nao|não|proximo|proxima|outro horario)\b/.test(norm);

    if (wantsOtherDate) {
      ctx.pendingDate = null;
      ctx.pendingTime = null;
      ctx.awaiting = 'select_date_or_slot';
      ctx.presentedOptions = [];
      const otherDateRes = await handleAIScheduleTool({
        tenantId: params.tenantId,
        tenantName,
        agentName: rawAgentName,
        userMessage: 'ver próximos horários disponíveis',
        ctx,
        contactId: params.contactId,
        contactName: params.contactName,
        contactPhone: params.contactPhone,
      });
      if (otherDateRes.handled && otherDateRes.replyText) {
        ctx.stage = 'scheduling';
        return finalize({
          text: otherDateRes.replyText,
          triggeredHandoff: Boolean(otherDateRes.triggeredHandoff),
          includedPixOffer: false,
          scheduleAction: otherDateRes.actionType,
          appointmentId: otherDateRes.appointmentId,
          provider: 'schedule-tool',
        });
      }
    }

    // If customer typed a specific time/date directly (e.g., "14:00" or "dia 15"), exit confirm_waitlist and let schedule tool handle it
    ctx.awaiting = 'select_date_or_slot';
    ctx.presentedOptions = [];
    isScheduleMsg = isScheduleIntentMessage(params.userMessage, ctx);
  }

  // 1. IMMEDIATE HUMAN HANDOFF ON FRUSTRATION OR EXPLICIT HUMAN REQUEST
  if (isFrustrated && handoffOnFrustration) {
    ctx.stage = 'handoff';
    ctx.awaiting = 'none';
    const text =
      norm.includes('humano') || norm.includes('atendente') || norm.includes('transferir')
        ? `Claro! Já estou chamando um especialista da nossa equipe aqui na ${tenantName} para continuar com você agora mesmo.`
        : `Sinto muito por essa experiência. Vou transferir seu atendimento agora mesmo para um responsável da ${tenantName} resolver isso com prioridade.`;
    return finalize({
      text,
      triggeredHandoff: true,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // (Waitlist offer & reminder confirmation replies are now prioritized in block 0 above.)

  // 1a-bis. EXPLICIT WAITLIST REGISTRATION ("encaixe", "encaixar", "lista de espera")
  if (
    /\b(lista de espera|fila de espera|fila de encaixe|encaixe|encaixar|me avise se abrir|avisa se abrir|desistencia|entrar na fila)\b/.test(
      norm
    )
  ) {
    if (params.contactPhone) {
      const inlineLimit = normalizeNotifyUntilTime(params.userMessage);
      if (inlineLimit && /\b(ate|avisa|avisar|mandar|receber|notifica)\b/.test(norm)) {
        const reg = await registerWaitlistFromContext(inlineLimit);
        if (reg) return reg;
      }
      return askWaitlistNotifyLimit();
    }
  }

  // 1b. PRIORITY: Explicit services catalog question ("Quais os serviços disponível?") OR replying "Serviço" to change booking
  const isBareFieldChange =
    /^(servico|servicos|tratamento|procedimento|alterar servico|mudar servico|trocar servico)$/.test(
      norm
    );
  const isBareUnitChange = /^(unidade|unidades|local|endereco|alterar unidade|mudar unidade)$/.test(
    norm
  );
  const isBareDateTimeChange =
    /^(data|horario|hora|dia|alterar data|alterar horario|mudar data|mudar horario)$/.test(norm);

  if (asksServicesCatalog || isBareFieldChange) {
    ctx.stage = 'discovery';
    return finalize({
      text: buildServicesCatalogReply(),
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  if (isBareUnitChange && units.length > 0) {
    const unitLines = units
      .map((u, idx) => `${idx + 1}. *${u.name}*${u.address ? ` — ${u.address}` : ''}`)
      .join('\n');
    return finalize({
      text: `Claro! Temos estas unidades disponíveis:\n\n${unitLines}\n\nQual unidade você prefere?`,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  if (isBareDateTimeChange) {
    ctx.stage = 'scheduling';
    ctx.awaiting = 'select_date_or_slot';
    return finalize({
      text: 'Perfeito! Para qual nova data ou horário você gostaria de alterar?',
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'schedule-tool',
    });
  }

  // 1b-ter. PRIORITY: Business Hours & Clinic Units / Location BEFORE schedule tool!
  if (isBusinessHoursOrLocationQuestion(cleanedUserMessage)) {
    const bh = (scheduleConfig?.businessHours ?? {}) as Record<
      string,
      { enabled?: boolean; open?: string; close?: string; breakStart?: string; breakEnd?: string }
    >;
    const mon = bh['1'];
    const sat = bh['6'];
    const sun = bh['0'];
    const breakLabel =
      mon?.breakStart && mon?.breakEnd ? ` (intervalo das ${mon.breakStart} às ${mon.breakEnd})` : '';
    const hoursDesc = mon?.enabled
      ? `• *Segunda a Sexta:* das ${mon.open} às ${mon.close}${breakLabel}` +
        (sat?.enabled ? `\n• *Sábado:* das ${sat.open} às ${sat.close}` : '\n• *Sábado:* fechado') +
        (sun?.enabled ? `\n• *Domingo:* das ${sun.open} às ${sun.close}` : '\n• *Domingo:* fechado')
      : 'Atendemos em horário comercial.';

    const unitLines =
      units.length > 0
        ? `\n\n📍 *Nossas unidades:*\n` +
          units
            .map((u) => `• *${u.name}*${u.address ? ` — ${u.address}` : ''}`)
            .join('\n')
        : '';

    return finalize({
      text:
        `Aqui na *${tenantName}*, nosso horário de atendimento é:\n\n${hoursDesc}${unitLines}\n\n` +
        `Posso te ajudar com mais alguma informação ou deseja consultar horários livres para agendamento?`,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 1c. PRIORITY: Health Insurance lookup — EXCEPT when client is confirming a pending booking!
  const isConfirmingBookingNow =
    ctx.awaiting === 'confirm_booking' ||
    /\b(confirmo|confirmar)\b.*\b(agendamento|consulta|horario|reserva)\b/.test(norm);

  if (!isConfirmingBookingNow) {
    const insuranceReply = handleInsuranceQuery();
    if (insuranceReply) {
      ctx.stage = 'discovery';
      ctx.awaiting = 'confirm_check_availability';
      return finalize({
        text: insuranceReply,
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }
  }

  // 1d. OPTICS / SUPPLIER CONFIRMED-ORDER DETECTION (creates PENDING Human Approval, NEVER auto-sends!)
  const confirmedOrder = await detectConfirmedOrderAndPrepareApproval({
    tenantId: params.tenantId,
    contactId: params.contactId,
    conversationId: params.conversationId,
    clientName: params.contactName || 'Cliente WhatsApp',
    clientPhone: params.contactPhone || '',
    userMessage: params.userMessage,
  });
  if (confirmedOrder.detected && confirmedOrder.replyText) {
    return finalize({
      text: confirmedOrder.replyText,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 2. REAL SHARED SCHEDULE TOOL (Zero hallucination, real DB validation, full state continuity)
  if (isScheduleMsg) {
    const schedResult = await handleAIScheduleTool({
      tenantId: params.tenantId,
      tenantName,
      agentName: rawAgentName,
      userMessage: params.userMessage,
      ctx,
      contactId: params.contactId,
      contactName: params.contactName,
      contactPhone: params.contactPhone,
    });

    if (schedResult.handled && schedResult.replyText) {
      ctx.stage = 'scheduling';
      return finalize({
        text: schedResult.replyText,
        triggeredHandoff: Boolean(schedResult.triggeredHandoff),
        includedPixOffer: false,
        scheduleAction: schedResult.actionType,
        appointmentId: schedResult.appointmentId,
        provider: 'schedule-tool',
      });
    }
  }

  // 2b. Explicit services catalog question ("Quais serviços vocês têm?", "Qual servi os vocês tem?")
  if (asksServicesCatalog) {
    ctx.stage = 'discovery';
    return finalize({
      text: buildServicesCatalogReply(),
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 2c. Professional + Unit verification (never invent where a professional works!)
  if (matchedProfessional && (asksLocation || norm.includes('atende') || norm.includes('unidade'))) {
    const profUnit = units.find((u) => u.id === matchedProfessional.unitId);
    const reply = profUnit
      ? `Sim! ${matchedProfessional.name} (${matchedProfessional.specialty}) está vinculado(a) à *${profUnit.name}*${profUnit.address ? ` (${profUnit.address})` : ''}. Quer que eu consulte horários disponíveis com ${matchedProfessional.name}?`
      : `Temos ${matchedProfessional.name} (${matchedProfessional.specialty}) em nossa equipe, mas não tenho a unidade específica confirmada no cadastro. Deseja que eu consulte os horários disponíveis ou fale com nossa equipe?`;
    ctx.pendingProfessionalId = matchedProfessional.id;
    ctx.pendingUnitId = profUnit?.id ?? null;
    ctx.awaiting = 'confirm_check_availability';
    return finalize({
      text: reply,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 2d. Untranscribed audio received -> ALWAYS handle deterministically BEFORE LLM (never blame the customer!)
  if (norm.includes('audio de voz enviado pelo cliente')) {
    const hasOngoingContext = Boolean(
      ctx.pendingServiceId ||
        ctx.pendingServiceName ||
        ctx.pendingDate ||
        ctx.pendingTime ||
        ctx.presentedOptions.length > 0 ||
        ctx.stage === 'scheduling'
    );
    ctx.previousAwaiting = ctx.awaiting ?? null;
    ctx.awaiting = 'confirm_handoff';

    if (hasOngoingContext) {
      ctx.handoffHasResumeOption = true;
      const svcLabel = ctx.pendingServiceName ? ` (*${ctx.pendingServiceName}*)` : '';
      return finalize({
        text:
          `Recebi o seu áudio, mas no momento não consegui ouvir/transcrever o conteúdo automaticamente.\n\n` +
          `Como já estávamos no seu atendimento${svcLabel}, você pode *enviar outro áudio*, *escrever diretamente* o que deseja (ex.: *"dia 08 às 09:00"*), ou escolher uma opção:\n\n` +
          `1. Sim, falar com atendente humano\n` +
          `2. Continuar agendamento de onde paramos\n` +
          `3. Ver serviços disponíveis`,
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }

    ctx.handoffHasResumeOption = false;
    return finalize({
      text:
        'Recebi o seu áudio, mas no momento não consegui ouvir/transcrever o conteúdo automaticamente. ' +
        'Você pode *enviar outro áudio*, *escrever em poucas palavras* o que precisa ou escolher uma opção:\n\n' +
        '1. Sim, falar com atendente humano\n' +
        '2. Ver serviços disponíveis',
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 3. PROVIDER-AGNOSTIC LLM (Gemini or OpenRouter + Central Modular Skill + Automatic Fallback)
  const skillBundle = loadSkillBundleForSegment(tenantSegment);
  const ragContext =
    knowledgeBase.length > 0
      ? knowledgeBase.map((d) => `- [${d.title}]: ${d.snippet}`).join('\n')
      : 'Nenhum documento adicional.';
  const servicesContext =
    services.length > 0
      ? services
          .map(
            (s) =>
              `- ${s.name} (${s.durationMinutes} min, ${s.requiresInPersonQuote ? 'orçamento presencial' : s.price > 0 ? formatBRL(s.price) : 'consulte'}): ${s.description}`
          )
          .join('\n')
      : 'Nenhum serviço cadastrado.';
  const professionalsContext =
    professionals.length > 0
      ? professionals
          .map((p) => {
            const pUnit = units.find((u) => u.id === p.unitId)?.name;
            const pSvcs = p.serviceIds?.length
              ? services
                  .filter((s) => p.serviceIds.includes(s.id))
                  .map((s) => s.name)
                  .join(', ')
              : 'Todos os serviços';
            return `- ${p.name} (${p.specialty})${pUnit ? ` · ${pUnit}` : ''} | Realiza: ${pSvcs}`;
          })
          .join('\n')
      : 'Nenhum profissional cadastrado.';
  const unitsContext =
    units.length > 0 ? units.map((u) => `- ${u.name}: ${u.address}`).join('\n') : '';
  const insurancesContext =
    insurances.length > 0
      ? insurances
          .map(
            (i) =>
              `- ${i.name} (${i.isAccepted ? 'ACEITO' : 'NÃO ACEITO'}): cobertos=[${i.coveredServices.join(', ')}], particulares=[${i.privateOnlyServices.join(', ')}]`
          )
          .join('\n')
      : '';
  const historyText = (params.conversationHistory ?? [])
    .slice(-8)
    .map((m) => `${m.sender}: ${m.content}`)
    .join('\n');

  const llmSystemPrompt = [
    skillBundle.combinedPrompt,
    `Você é ${shortAgentName}, atendente da ${tenantName} (${tenantSegment}). Tom: ${tone}.`,
    `Instruções da empresa: ${systemPrompt}`,
    ctx.introduced
      ? 'VOCÊ JÁ SE APRESENTOU NESTA CONVERSA. NÃO repita saudações nem se apresente de novo.'
      : 'Apresente-se brevemente em 1 frase.',
    'REGRA ABSOLUTA DE AGENDA E EQUIPE: Você NÃO tem permissão para gravar agendamentos diretamente. NUNCA diga "Agendamento confirmado" nem afirme que marcou ou reservou um horário. NUNCA mencione nem confirme disponibilidade com um profissional que NÃO esteja na lista "Profissionais" abaixo — se o cliente citar um nome que não existe na lista, informe educadamente e apresente apenas os profissionais reais cadastrados. Se o cliente ainda não informou qual serviço deseja, PERGUNTE primeiro qual serviço ele procura antes de sugerir horários.',
    `Serviços:\n${servicesContext}`,
    `Profissionais:\n${professionalsContext}`,
    unitsContext ? `Unidades:\n${unitsContext}` : '',
    insurancesContext ? `Convênios:\n${insurancesContext}` : '',
    `Base RAG:\n${ragContext}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const llmRes = await generateWithConfiguredLLM({
    tenantId: params.tenantId,
    systemPrompt: llmSystemPrompt,
    userPrompt: `${historyText ? `Histórico:\n${historyText}\n\n` : ''}Nova mensagem do cliente: "${params.userMessage}"`,
    provider: dbAgent?.llmProvider,
    model: dbAgent?.llmModel,
    fallbackProvider: dbAgent?.llmFallbackProvider,
    fallbackModel: dbAgent?.llmFallbackModel,
    geminiApiKey: dbAgent?.encryptedApiKey,
    openRouterApiKey: dbAgent?.encryptedOpenRouterKey,
    coArenaApiKey: dbAgent?.encryptedCoArenaKey,
  });

  if (llmRes?.text) {
    const llmPromisedHandoff =
      /\b(vou transferir|estou transferindo|transferindo seu atendimento|conectando voce|chamar um especialista humano|encaminhar para um atendente humano)\b/i.test(
        normalizeText(llmRes.text)
      );
    if (llmPromisedHandoff) {
      ctx.stage = 'handoff';
      ctx.awaiting = 'none';
    }
    return finalize({
      text: llmRes.text,
      triggeredHandoff: llmPromisedHandoff,
      includedPixOffer: wantsPix && generatePixLink,
      matchedSource: matchedDoc?.title,
      provider: 'gemini',
    });
  }

  // 4. HUMANIZED CONVERSATIONAL ENGINE (Zero tokens, zero robotic repetition, 100% tenant-isolated)

  // 4a. Pure Greeting ("Olá", "Oi", "Bom dia")
  if (isPureGreeting) {
    if (!ctx.introduced) {
      ctx.stage = 'greeting';
      const firstGreetings: Record<string, string[]> = {
        Consultivo: [
          `Oi! Tudo bem? Sou a ${shortAgentName}, da ${tenantName}. Como posso te ajudar hoje?`,
          `Olá! Aqui é a ${shortAgentName}, da ${tenantName}. Em que posso te ajudar hoje?`,
        ],
        Amigável: [
          `Oi! Tudo bem por aí? Sou a ${shortAgentName}, da ${tenantName}. Me conta, como posso te ajudar hoje?`,
        ],
        Direto: [`Olá! Sou a ${shortAgentName}, da ${tenantName}. Como posso ajudar?`],
      };
      return finalize({
        text: pickVaried(firstGreetings[tone] ?? firstGreetings.Consultivo, ctx),
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }

    if (isResumingAfterPause && ctx.topic) {
      return finalize({
        text: `Oi de volta! Seguimos falando sobre ${ctx.topic} ou precisa de ajuda com outra coisa hoje?`,
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }

    return finalize({
      text: pickVaried(
        [
          'Oi! Pode falar, como posso te ajudar agora?',
          'Oi! Estou por aqui. Em que posso te ajudar?',
          'Tudo bem! Me conta o que você precisa hoje.',
        ],
        ctx
      ),
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 4b. Audio message received WITHOUT transcription available vs. client asking if they can send audio
  if (norm.includes('audio de voz enviado pelo cliente')) {
    const hasOngoingContext = Boolean(
      ctx.pendingServiceId ||
        ctx.pendingServiceName ||
        ctx.pendingDate ||
        ctx.pendingTime ||
        ctx.presentedOptions.length > 0 ||
        ctx.stage === 'scheduling'
    );
    ctx.previousAwaiting = ctx.awaiting ?? null;
    ctx.awaiting = 'confirm_handoff';

    if (hasOngoingContext) {
      ctx.handoffHasResumeOption = true;
      const svcLabel = ctx.pendingServiceName ? ` (*${ctx.pendingServiceName}*)` : '';
      return finalize({
        text:
          `Recebi o seu áudio, mas no momento não consegui transcrever o conteúdo automaticamente.\n\n` +
          `Como já estávamos no seu atendimento${svcLabel}, você pode *enviar outro áudio* para tentar novamente, *escrever diretamente a data ou horário* que deseja (ex.: *"dia 05 às 10:00"*), ou escolher uma opção:\n\n` +
          `1. Sim, falar com atendente humano\n` +
          `2. Continuar agendamento de onde paramos (escolher datas e horários)\n` +
          `3. Ver serviços disponíveis`,
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }

    ctx.handoffHasResumeOption = false;
    return finalize({
      text:
        'Recebi o seu áudio, mas no momento não consegui transcrever o conteúdo automaticamente. ' +
        'Você pode *enviar outro áudio*, *escrever em poucas palavras* o que precisa ou escolher uma opção:\n\n' +
        '1. Sim, falar com atendente humano\n' +
        '2. Ver serviços disponíveis',
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  if (mentionsAudio && transcribeAudio) {
    return finalize({
      text: 'Pode mandar seu áudio sim! Assim que chegar, eu transcrevo e já te respondo por aqui.',
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 4c. Location / Units question (real DB units)
  if (asksLocation && units.length > 0) {
    const unitList = units
      .map((u) => (u.address ? `${u.name} (${u.address})` : u.name))
      .join(' e ');
    return finalize({
      text: `Atendemos em ${unitList}. Qual unidade fica melhor para você?`,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 4d. Business Hours question (real DB scheduleConfig)
  if (asksHours && scheduleConfig) {
    const bh = (scheduleConfig.businessHours ?? {}) as Record<
      string,
      { enabled?: boolean; open?: string; close?: string }
    >;
    const mon = bh['1'];
    const sat = bh['6'];
    const hoursDesc =
      mon?.enabled
        ? `de segunda a sexta das ${mon.open} às ${mon.close}${sat?.enabled ? ` e aos sábados das ${sat.open} às ${sat.close}` : ''}`
        : 'em horário comercial';
    return finalize({
      text: `Funcionamos ${hoursDesc}. Se quiser, já posso ver um horário livre para você!`,
      triggeredHandoff: false,
      includedPixOffer: false,
      provider: 'humanized-conversational-engine',
    });
  }

  // 4e. Client just answered a discovery question (e.g. "Para minha mãe" / "Sim, fizemos recentemente")
  if (extractedNow.length > 0 && !asksPrice && !wantsPix) {
    // Client answered "for whom"
    if (extractedNow.some((e) => e.startsWith('forWhom:'))) {
      ctx.stage = 'discovery';
      if (ctx.hasExamOrPrescription === null && !ctx.askedQuestions.includes('exam_or_eval')) {
        ctx.askedQuestions.push('exam_or_eval');
        const evalQuestion =
          segmentProfile === 'optics'
            ? `Legal! ${ctx.forWhom === 'other' ? 'A pessoa' : 'Você'} já tem a receita atualizada ou ainda precisa fazer o exame?`
            : segmentProfile === 'clinic'
              ? `Entendi, ${ctx.forWhomLabel}. ${ctx.forWhom === 'other' ? 'Já chegaram' : 'Você já chegou'} a fazer algum exame ou avaliação recente?`
              : `Perfeito, ${ctx.forWhomLabel}! Já tem alguma preferência de data ou quer que eu te passe as opções disponíveis?`;
        return finalize({
          text: evalQuestion,
          triggeredHandoff: false,
          includedPixOffer: false,
          provider: 'humanized-conversational-engine',
        });
      }
    }

    // Client answered exam/evaluation status
    if (extractedNow.includes('hasExam:true')) {
      ctx.stage = 'recommendation';
      ctx.awaiting = 'confirm_check_availability';
      const nextStep =
        ctx.topic
          ? `Ótimo! Com essa avaliação recente fica muito mais fácil orientar a melhor opção para ${ctx.topic}. Quer que eu veja os horários disponíveis na nossa agenda para conversar com o especialista?`
          : `Ótimo! Com esse resultado em mãos já conseguimos agilizar bastante o atendimento. Quer que eu consulte um horário livre na nossa agenda?`;
      return finalize({
        text: nextStep,
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }

    if (extractedNow.includes('hasExam:false')) {
      ctx.stage = 'recommendation';
      ctx.awaiting = 'confirm_check_availability';
      const evalSvc = services.find((s) =>
        normalizeText(s.name).includes('avaliac') || normalizeText(s.name).includes('consulta')
      );
      const svcInfo = evalSvc
        ? `Podemos começar com uma ${evalSvc.name} (${evalSvc.durationMinutes} min${evalSvc.price > 0 ? `, ${formatBRL(evalSvc.price)}` : ''}).`
        : 'Podemos começar agendando uma avaliação inicial sem complicação.';
      return finalize({
        text: `Sem problema! ${svcInfo} Quer que eu veja os horários livres para esta semana?`,
        triggeredHandoff: false,
        includedPixOffer: false,
        provider: 'humanized-conversational-engine',
      });
    }
  }

  // 4f. Price / Commercial / Pix inquiry (only using real registered prices!)
  if (asksPrice || wantsPix) {
    ctx.stage = 'closing';
    const parts: string[] = [];

    if (matchedService && matchedService.requiresInPersonQuote) {
      const unitList = units.map((u) => `${u.name} (${u.address})`).join(' e ');
      parts.push(
        `Para *${matchedService.name}*, o orçamento é definido presencialmente após avaliação clínica. Atendemos em ${unitList || tenantName} (Seg–Sex 08h às 18h, Sáb 08h às 13h).`
      );
    } else if (matchedService && matchedService.price > 0) {
      parts.push(
        `O valor de ${matchedService.name} é ${formatBRL(matchedService.price)} (${matchedService.durationMinutes} min).`
      );
    } else if (matchedDoc) {
      parts.push(extractRelevantSentenceFromDoc(matchedDoc, tokens));
    } else if (services.some((s) => s.price > 0)) {
      const topServices = services
        .filter((s) => s.price > 0)
        .slice(0, 3)
        .map((s) => `${s.name} (${formatBRL(s.price)})`)
        .join(', ');
      parts.push(`Nossos principais valores cadastrados são: ${topServices}.`);
    } else {
      parts.push(
        `Para passar o valor exato${ctx.topic ? ` de ${ctx.topic}` : ''}, precisamos confirmar os detalhes do seu caso.`
      );
    }

    if (wantsPix && generatePixLink) {
      parts.push(
        'Se quiser já garantir, posso gerar o código Pix aqui mesmo pelo chat com confirmação automática.'
      );
    } else if (wantsPix && !generatePixLink) {
      parts.push('Posso chamar um consultor para enviar a cobrança oficial para você agora.');
    } else {
      ctx.awaiting = 'confirm_check_availability';
      parts.push('Quer que eu veja os horários disponíveis ou prefere tirar mais alguma dúvida?');
    }

    return finalize({
      text: parts.join(' '),
      triggeredHandoff: false,
      includedPixOffer: wantsPix && generatePixLink,
      matchedSource: matchedDoc?.title,
      provider: 'humanized-conversational-engine',
    });
  }

  // 4g. Specific Service / Product / RAG Match (e.g. "Gostaria de saber sobre os aparelhos")
  if (matchedService || matchedDoc || matchedProfessional || norm.includes('aparelho')) {
    ctx.stage = 'discovery';
    const infoParts: string[] = [];

    if (!ctx.introduced) {
      infoParts.push(`Oi! Sou a ${shortAgentName}, da ${tenantName}.`);
    }

    if (matchedDoc) {
      const snippet = extractRelevantSentenceFromDoc(matchedDoc, tokens);
      infoParts.push(snippet);
    } else if (matchedService) {
      infoParts.push(
        `Trabalhamos com ${matchedService.name} (${matchedService.durationMinutes} min${matchedService.price > 0 ? `, ${formatBRL(matchedService.price)}` : ''})${matchedService.description ? ` — ${matchedService.description}` : '.'}`
      );
    }

    if (matchedProfessional && !infoParts.some((p) => p.includes(matchedProfessional.name))) {
      ctx.pendingProfessionalId = matchedProfessional.id;
      if (matchedProfessional.unitId) {
        ctx.pendingUnitId = matchedProfessional.unitId;
      }
      infoParts.push(
        `Essa área é acompanhada por ${matchedProfessional.name} (${matchedProfessional.specialty}).`
      );
    }

    if (infoParts.length === 0 || (infoParts.length === 1 && !ctx.introduced)) {
      infoParts.push(
        `Claro! Aqui na ${tenantName} temos opções para ${ctx.topic || 'o que você procura'}.`
      );
    }

    // Ask ONE natural, non-repeated discovery question
    if (matchedService && (/\b(eu gostaria|quero fazer|quero realizar|voces fazem|fazem esse)\b/.test(norm))) {
      ctx.forWhom = ctx.forWhom ?? 'self';
      ctx.pendingServiceId = matchedService.id;
      ctx.pendingServiceName = matchedService.name;
      ctx.awaiting = 'confirm_check_availability';
      if (!ctx.askedQuestions.includes('offer_schedule')) {
        ctx.askedQuestions.push('offer_schedule');
      }
      infoParts.push('Quer que eu veja os horários livres na nossa agenda para você?');
    } else if (
      (segmentProfile === 'clinic' || segmentProfile === 'optics') &&
      ctx.forWhom === null &&
      !ctx.askedQuestions.includes('for_whom')
    ) {
      ctx.askedQuestions.push('for_whom');
      infoParts.push('Você está procurando para você ou para outra pessoa?');
    } else if (
      ctx.hasExamOrPrescription === null &&
      !ctx.askedQuestions.includes('exam_or_eval') &&
      (segmentProfile === 'clinic' || segmentProfile === 'optics')
    ) {
      ctx.askedQuestions.push('exam_or_eval');
      infoParts.push('Já chegou a fazer alguma avaliação recente ou seria a primeira consulta?');
    } else if (!ctx.askedQuestions.includes('offer_schedule')) {
      ctx.askedQuestions.push('offer_schedule');
      ctx.awaiting = 'confirm_check_availability';
      infoParts.push('Quer que eu veja os horários livres na nossa agenda para conversarmos melhor?');
    } else {
      ctx.awaiting = 'confirm_check_availability';
      infoParts.push('Quer que eu consulte os horários livres na nossa agenda?');
    }

    return finalize({
      text: infoParts.join(' '),
      triggeredHandoff: false,
      includedPixOffer: false,
      matchedSource: matchedDoc?.title,
      provider: 'humanized-conversational-engine',
    });
  }

  // 4h. Unknown / Unregistered Service or Question -> NEVER invent, register in AI Enrichment Queue!
  const fallbackReply =
    `Não tenho essa informação confirmada aqui no momento. Posso encaminhar você para um de nossos atendentes para ajudar com isso.\n\n` +
    `1. Sim, falar com atendente\n` +
    `2. Ver serviços disponíveis`;

  await prisma.aIUnansweredQuestion
    .create({
      data: {
        tenantId: params.tenantId,
        conversationId: params.conversationId ?? null,
        contactName: params.contactName || 'Cliente',
        question: params.userMessage.trim(),
        aiResponse: fallbackReply,
        reason: 'Serviço ou informação não localizada na base de conhecimento e catálogo da empresa.',
        status: 'PENDING',
      },
    })
    .catch(() => {});

  ctx.stage = 'discovery';
  ctx.awaiting = 'confirm_handoff';
  ctx.handoffHasResumeOption = false;

  return finalize({
    text: fallbackReply,
    triggeredHandoff: false,
    includedPixOffer: false,
    provider: 'humanized-conversational-engine',
  });
}
