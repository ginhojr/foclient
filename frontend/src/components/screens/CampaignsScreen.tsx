import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  FolderOpen,
  Gift,
  Layers,
  Loader2,
  Mail,
  Megaphone,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Users,
  Wand2,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';
import { CRM_STAGES } from '../../types/foclient';
import { formatBRL } from '../../utils/foclientLogic';
import { FlowEdge, FlowNode, VisualFlowBuilder } from '../campaigns/VisualFlowBuilder';
import { WhatsAppPreviewCard } from '../campaigns/WhatsAppPreviewCard';

type SubTab =
  | 'overview'
  | 'wizard'
  | 'builder'
  | 'templates'
  | 'library'
  | 'referrals'
  | 'ai-policy';

type DeliveryChannel = 'WHATSAPP' | 'EMAIL' | 'BOTH';
type CampaignLaunchMode = 'DISPATCH' | 'AUTOMATION';

const STATUS_BADGE: Record<string, string> = {
  ACTIVE: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  PAUSED: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  SCHEDULED: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  ENDED: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  DRAFT: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300',
};

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Ativa',
  PAUSED: 'Pausada',
  SCHEDULED: 'Agendada',
  ENDED: 'Encerrada',
  DRAFT: 'Rascunho',
};

const TRIGGER_LABELS: Record<string, string> = {
  SCHEDULED_DATETIME: 'Disparo para público / Agendado',
  CONTACT_CREATED: 'Novo contato cadastrado',
  LEAD_CREATED: 'Novo lead recebido',
  MESSAGE_RECEIVED: 'Mensagem recebida no WhatsApp',
  APPOINTMENT_CREATED: 'Agendamento realizado',
  CRM_STAGE_CHANGED: 'Etapa do CRM alterada',
  TAG_CHANGED: 'Etiqueta adicionada ou removida',
  PURCHASE_COMPLETED: 'Compra / Protocolo fechado',
  ORDER_COMPLETED: 'Pedido concluído',
  PAYMENT_CONFIRMED: 'Pagamento Pix confirmado',
  CONTACT_BIRTHDAY: 'Aniversário do cliente',
  CONTACT_INACTIVE: 'Cliente inativo',
  DEAL_ABANDONED: 'Negociação abandonada',
  REFERRAL_COMPLETED: 'Indicação concluída',
};

const BENEFIT_LABELS: Record<string, string> = {
  NONE: 'Sem cupom/benefício (apenas mensagem)',
  PERCENT_DISCOUNT: 'Desconto percentual (%)',
  FIXED_DISCOUNT: 'Desconto fixo (R$)',
  FREE_PRODUCT: 'Item / serviço cortesia',
  GIFT: 'Brinde especial',
  CASHBACK: 'Cashback',
};

const CHANNEL_LABELS: Record<DeliveryChannel, string> = {
  WHATSAPP: 'WhatsApp',
  EMAIL: 'E-mail',
  BOTH: 'WhatsApp + E-mail',
};

const RUN_STATUS_LABELS: Record<string, string> = {
  COMPLETED: 'Concluída',
  WAITING: 'Aguardando espera',
  RUNNING: 'Executando',
  FAILED: 'Falhou',
  CANCELLED: 'Cancelada',
};

export function CampaignsScreen() {
  const { user, activeTenant } = useFoclient();
  const canManage =
    user?.role === 'SUPER_ADMIN' || user?.role === 'TENANT_ADMIN' || user?.role === 'MANAGER';

  const [tab, setTab] = useState<SubTab>('overview');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Overview + campaigns
  const [kpis, setKpis] = useState<any>(null);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [assets, setAssets] = useState<any[]>([]);
  const [referrals, setReferrals] = useState<any[]>([]);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [retryingRunId, setRetryingRunId] = useState<string | null>(null);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Controlled Execution / Test Dispatch Modal
  const [execCampaign, setExecCampaign] = useState<any | null>(null);
  const [execScope, setExecScope] = useState<'segment' | 'manual'>('manual');
  const [execSelectedIds, setExecSelectedIds] = useState<string[]>([]);
  const [execContactSearch, setExecContactSearch] = useState('');
  const [execSkipDelay, setExecSkipDelay] = useState(true);
  const [execBusy, setExecBusy] = useState(false);
  const [execPreview, setExecPreview] = useState<any | null>(null);
  const [execResult, setExecResult] = useState<any | null>(null);

  // Visual builder state
  const [editingCampaignId, setEditingCampaignId] = useState<string | null>(null);
  const [builderName, setBuilderName] = useState('Nova Automação Personalizada');
  const [builderNodes, setBuilderNodes] = useState<FlowNode[]>([
    { id: 'n1', type: 'TRIGGER', label: 'Novo contato cadastrado', x: 40, y: 110, config: { triggerType: 'CONTACT_CREATED' } },
    {
      id: 'n2',
      type: 'ACTION',
      label: 'Enviar WhatsApp',
      x: 320,
      y: 110,
      config: { actionType: 'SEND_WHATSAPP_TEXT', message: 'Olá {{nome}}! Obrigado pelo contato com a *{{empresa}}*.' },
    },
  ]);
  const [builderEdges, setBuilderEdges] = useState<FlowEdge[]>([
    { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
  ]);
  const [savingFlow, setSavingFlow] = useState(false);
  const [simResult, setSimResult] = useState<any>(null);

  // Intuitive 4-step Wizard state
  const [wizEditingId, setWizEditingId] = useState<string | null>(null);
  const [wizStep, setWizStep] = useState<1 | 2 | 3 | 4>(1);
  const [wizName, setWizName] = useState('');
  const [wizDescription, setWizDescription] = useState('');
  const [wizLaunchMode, setWizLaunchMode] = useState<CampaignLaunchMode>('DISPATCH');
  const [wizTrigger, setWizTrigger] = useState('CONTACT_CREATED');
  const [wizScheduledAt, setWizScheduledAt] = useState('');
  const [wizDelayHours, setWizDelayHours] = useState(0);
  const [wizChannel, setWizChannel] = useState<DeliveryChannel>('WHATSAPP');
  const [wizEmailSubject, setWizEmailSubject] = useState('Novidade especial da {{empresa}} para você, {{nome}}');
  const [wizOnlyOptIn, setWizOnlyOptIn] = useState(true);
  const [wizSelectedTags, setWizSelectedTags] = useState<string[]>([]);
  const [wizExcludeTags, setWizExcludeTags] = useState<string[]>([]);
  const [wizSelectedStages, setWizSelectedStages] = useState<string[]>([]);
  const [wizManualContactIds, setWizManualContactIds] = useState<string[]>([]);
  const [wizContactSearch, setWizContactSearch] = useState('');
  const [wizAudiencePreview, setWizAudiencePreview] = useState<any | null>(null);
  const [wizLoadingPreview, setWizLoadingPreview] = useState(false);
  const [wizShowExcluded, setWizShowExcluded] = useState(false);
  const [wizMediaType, setWizMediaType] = useState<'none' | 'image' | 'video' | 'document'>('none');
  const [wizMediaUrl, setWizMediaUrl] = useState('');
  const [wizMessage, setWizMessage] = useState(
    'Olá {{nome}}! A *{{empresa}}* tem uma condição especial preparada para você. Responda esta mensagem para saber mais!'
  );
  const [wizBenefitType, setWizBenefitType] = useState('NONE');
  const [wizBenefitValue, setWizBenefitValue] = useState(10);
  const [wizBudget, setWizBudget] = useState(0);
  const [savingWizard, setSavingWizard] = useState(false);

  // Library form
  const [assetKind, setAssetKind] = useState<'MESSAGE' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'>('MESSAGE');
  const [assetName, setAssetName] = useState('');
  const [assetBody, setAssetBody] = useState('');
  const [assetMediaUrl, setAssetMediaUrl] = useState('');
  const [assetButtons, setAssetButtons] = useState('Quero participar, Falar com atendente');
  const [savingAsset, setSavingAsset] = useState(false);

  // AI Policy state
  const [policy, setPolicy] = useState<any>(null);
  const [tokenBudget, setTokenBudget] = useState<any>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [guardTestText, setGuardTestText] = useState(
    'Posso te oferecer 35% de desconto agora mesmo e uma condição gratuita!'
  );
  const [guardTestResult, setGuardTestResult] = useState<any>(null);

  // Referral / Coupon quick actions
  const [redeemCode, setRedeemCode] = useState('');

  const notify = useCallback((type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
  }, []);

  const availableTags = useMemo(() => {
    const set = new Set<string>();
    for (const c of activeTenant.contacts) {
      for (const t of c.tags || []) set.add(t);
    }
    return Array.from(set).sort();
  }, [activeTenant.contacts]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, tpl, runsRes, assetsRes, polRes, refRes] = await Promise.all([
        api.getCampaignsOverview(),
        api.getCampaignTemplates(),
        api.getCampaignRuns(),
        api.getCampaignAssets(),
        api.getAIPolicy(),
        api.getReferralsAndCoupons(),
      ]);
      setKpis(ov.kpis || null);
      setCampaigns(ov.campaigns || []);
      setTemplates(tpl.templates || []);
      setRuns(runsRes.runs || []);
      setAssets(assetsRes.assets || []);
      setPolicy(polRes.policy || null);
      setTokenBudget(polRes.budget || null);
      setReferrals(refRes.referrals || []);
      setCoupons(refRes.coupons || []);
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao carregar Campanhas e Automações.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadAll();
  }, [activeTenant.id, loadAll]);

  // Live audience preview whenever Step 2 or Step 4 filters change
  const refreshWizardAudiencePreview = useCallback(async () => {
    setWizLoadingPreview(true);
    try {
      const res = await api.previewCampaignAudience({
        audienceSegment: {
          tags: wizSelectedTags,
          excludeTags: wizExcludeTags,
          stages: wizSelectedStages,
          contactIds: wizManualContactIds,
          requireMarketingOptIn: wizOnlyOptIn,
          channel: wizChannel,
        },
        category: wizOnlyOptIn ? 'CUSTOM' : 'REMINDER',
      });
      setWizAudiencePreview(res);
    } catch {
      setWizAudiencePreview(null);
    } finally {
      setWizLoadingPreview(false);
    }
  }, [
    wizSelectedTags,
    wizExcludeTags,
    wizSelectedStages,
    wizManualContactIds,
    wizOnlyOptIn,
    wizChannel,
  ]);

  useEffect(() => {
    if (tab === 'wizard' && (wizStep === 2 || wizStep === 4)) {
      refreshWizardAudiencePreview();
    }
  }, [tab, wizStep, refreshWizardAudiencePreview]);

  const resetWizard = () => {
    setWizEditingId(null);
    setWizStep(1);
    setWizName('');
    setWizDescription('');
    setWizLaunchMode('DISPATCH');
    setWizTrigger('CONTACT_CREATED');
    setWizScheduledAt('');
    setWizDelayHours(0);
    setWizChannel('WHATSAPP');
    setWizEmailSubject('Novidade especial da {{empresa}} para você, {{nome}}');
    setWizOnlyOptIn(true);
    setWizSelectedTags([]);
    setWizExcludeTags([]);
    setWizSelectedStages([]);
    setWizManualContactIds([]);
    setWizContactSearch('');
    setWizMediaType('none');
    setWizMediaUrl('');
    setWizMessage(
      'Olá {{nome}}! A *{{empresa}}* tem uma condição especial preparada para você. Responda esta mensagem para saber mais!'
    );
    setWizBenefitType('NONE');
    setWizBenefitValue(10);
    setWizBudget(0);
    setWizAudiencePreview(null);
  };

  const openCampaignInWizard = (camp: any) => {
    const flow = camp.flows?.[0];
    const nodes: FlowNode[] = Array.isArray(flow?.nodes) ? flow.nodes : [];
    const seg = (camp.audienceSegment || {}) as any;
    const delayNode = nodes.find((n) => n.type === 'DELAY');
    const waNode = nodes.find(
      (n) =>
        n.type === 'ACTION' &&
        (n.config?.actionType === 'SEND_WHATSAPP_TEXT' || n.config?.actionType === 'SEND_WHATSAPP_MEDIA')
    );
    const emailNode = nodes.find((n) => n.type === 'ACTION' && n.config?.actionType === 'SEND_EMAIL');
    const couponNode = nodes.find((n) => n.type === 'ACTION' && n.config?.actionType === 'GENERATE_COUPON');

    setWizEditingId(camp.id);
    setWizName(camp.name || '');
    setWizDescription(camp.description || '');
    const trig = flow?.triggerType || 'SCHEDULED_DATETIME';
    setWizLaunchMode(trig === 'SCHEDULED_DATETIME' ? 'DISPATCH' : 'AUTOMATION');
    setWizTrigger(trig === 'SCHEDULED_DATETIME' ? 'CONTACT_CREATED' : trig);
    setWizScheduledAt(camp.scheduledAt ? new Date(camp.scheduledAt).toISOString().slice(0, 16) : '');
    setWizDelayHours(Number(delayNode?.config?.amount ?? 0));
    setWizChannel(
      seg.channel || (waNode && emailNode ? 'BOTH' : emailNode ? 'EMAIL' : 'WHATSAPP')
    );
    setWizEmailSubject(emailNode?.config?.subject || 'Novidade especial da {{empresa}}');
    setWizOnlyOptIn(seg.requireMarketingOptIn !== false);
    setWizSelectedTags(Array.isArray(seg.tags) ? seg.tags : []);
    setWizExcludeTags(Array.isArray(seg.excludeTags) ? seg.excludeTags : []);
    setWizSelectedStages(Array.isArray(seg.stages) ? seg.stages : []);
    setWizManualContactIds(Array.isArray(seg.contactIds) ? seg.contactIds : []);
    setWizMediaType(
      waNode?.config?.actionType === 'SEND_WHATSAPP_MEDIA'
        ? (waNode?.config?.mediaType || 'image')
        : 'none'
    );
    setWizMediaUrl(waNode?.config?.mediaUrl || '');
    setWizMessage(waNode?.config?.message || emailNode?.config?.message || '');
    setWizBenefitType(couponNode?.config?.type || 'NONE');
    setWizBenefitValue(Number(couponNode?.config?.value ?? 10));
    setWizBudget(Number(camp.budgetAmount ?? 0));
    setWizStep(1);
    setTab('wizard');
  };

  const openExecutionModal = async (camp: any) => {
    setExecCampaign(camp);
    setExecResult(null);
    setExecContactSearch('');
    const seg = (camp.audienceSegment || {}) as any;
    const preIds: string[] = Array.isArray(seg.contactIds) ? seg.contactIds : [];
    setExecSelectedIds(preIds);
    setExecScope(preIds.length > 0 ? 'manual' : 'segment');
    setExecSkipDelay(true);
    try {
      const prev = await api.previewCampaignAudience({
        audienceSegment: seg,
        category: camp.category,
      });
      setExecPreview(prev);
    } catch {
      setExecPreview(null);
    }
  };

  const handleRunControlledExecution = async (dryRun: boolean) => {
    if (!execCampaign || execBusy) return;
    if (execScope === 'manual' && execSelectedIds.length === 0) {
      notify('err', 'Selecione pelo menos 1 contato para o disparo controlado ou mude para "Público da segmentação".');
      return;
    }
    setExecBusy(true);
    setExecResult(null);
    try {
      const res = await api.executeCampaign(execCampaign.id, {
        contactIds: execScope === 'manual' ? execSelectedIds : undefined,
        dryRun,
        skipDelay: execSkipDelay,
      });
      setExecResult(res);
      if (!dryRun) {
        notify(
          'ok',
          `Campanha "${execCampaign.name}" processada: ${res.runsCreated} execução(ões), ${res.whatsappDeliveredProvider} WhatsApp real, ${res.emailSentReal} e-mail(s) real, ${res.emailSandbox} e-mail(s) sandbox.`
        );
        await loadAll();
      }
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao executar campanha.');
    } finally {
      setExecBusy(false);
    }
  };

  const handleUseTemplate = async (tpl: any) => {
    try {
      const res = await api.createCampaign({
        name: tpl.name,
        description: tpl.description,
        category: tpl.category,
        mode: 'VISUAL',
        status: 'DRAFT',
        templateKey: tpl.key,
      });
      const camp = res.campaign;
      setEditingCampaignId(camp.id);
      setBuilderName(camp.name);
      setBuilderNodes(camp.flows?.[0]?.nodes || tpl.nodes);
      setBuilderEdges(camp.flows?.[0]?.edges || tpl.edges);
      setSimResult(null);
      notify('ok', `Modelo "${tpl.name}" criado como rascunho! Personalize no Construtor Visual e ative quando estiver pronto.`);
      setTab('builder');
      await loadAll();
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao criar campanha a partir do modelo.');
    }
  };

  const handleOpenInBuilder = (camp: any) => {
    setEditingCampaignId(camp.id);
    setBuilderName(camp.name);
    const flow = camp.flows?.[0];
    setBuilderNodes(Array.isArray(flow?.nodes) ? flow.nodes : []);
    setBuilderEdges(Array.isArray(flow?.edges) ? flow.edges : []);
    setSimResult(null);
    setTab('builder');
  };

  const handleSaveBuilder = async () => {
    if (savingFlow) return;
    setSavingFlow(true);
    try {
      if (editingCampaignId) {
        await api.updateCampaign(editingCampaignId, {
          name: builderName,
          mode: 'VISUAL',
          nodes: builderNodes,
          edges: builderEdges,
        });
        notify('ok', `Automação "${builderName}" atualizada com sucesso!`);
      } else {
        const res = await api.createCampaign({
          name: builderName,
          mode: 'VISUAL',
          status: 'DRAFT',
          nodes: builderNodes,
          edges: builderEdges,
        });
        setEditingCampaignId(res.campaign.id);
        notify('ok', `Automação "${builderName}" criada como rascunho!`);
      }
      await loadAll();
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao salvar fluxo.');
    } finally {
      setSavingFlow(false);
    }
  };

  const handleSimulateBuilder = async () => {
    try {
      const res = await api.simulateCampaign({
        nodes: builderNodes,
        edges: builderEdges,
      });
      setSimResult(res);
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao simular fluxo.');
    }
  };

  const handleSaveWizardCampaign = async (mode: 'DRAFT' | 'ACTIVE' | 'ACTIVE_AND_EXECUTE') => {
    if (savingWizard) return;
    if (!wizName.trim()) {
      setWizStep(1);
      notify('err', 'Informe um nome claro para a campanha antes de salvar.');
      return;
    }
    if (!wizMessage.trim()) {
      setWizStep(3);
      notify('err', 'Escreva o texto da mensagem antes de salvar.');
      return;
    }

    const effectiveTrigger = wizLaunchMode === 'DISPATCH' ? 'SCHEDULED_DATETIME' : wizTrigger;
    const hasFutureSchedule =
      wizLaunchMode === 'DISPATCH' &&
      wizScheduledAt &&
      new Date(wizScheduledAt).getTime() > Date.now() + 60_000;

    const targetStatus =
      mode === 'DRAFT' ? 'DRAFT' : hasFutureSchedule && mode === 'ACTIVE' ? 'SCHEDULED' : 'ACTIVE';

    // Build clean deterministic DAG matching user choices
    const nodes: FlowNode[] = [];
    const edges: FlowEdge[] = [];
    let xPos = 40;

    const pushLinear = (node: Omit<FlowNode, 'x' | 'y'>, branch: 'default' | 'true' = 'default') => {
      const full: FlowNode = { ...node, x: xPos, y: 110 };
      if (nodes.length > 0) {
        const prev = nodes[nodes.length - 1];
        edges.push({
          id: `we_${nodes.length}`,
          source: prev.id,
          target: full.id,
          branch,
          label: branch === 'true' ? 'Sim' : undefined,
        });
      }
      nodes.push(full);
      xPos += 250;
    };

    pushLinear({
      id: 'w_trigger',
      type: 'TRIGGER',
      label: TRIGGER_LABELS[effectiveTrigger] || 'Gatilho inicial',
      config: { triggerType: effectiveTrigger },
    });

    if (wizLaunchMode === 'AUTOMATION' && wizDelayHours > 0) {
      pushLinear({
        id: 'w_delay',
        type: 'DELAY',
        label: `Aguardar ${wizDelayHours}h`,
        config: { amount: wizDelayHours, unit: 'hours' },
      });
    }

    pushLinear({
      id: 'w_cond',
      type: 'CONDITION',
      label: wizOnlyOptIn ? 'LGPD + Opt-in promocional' : 'LGPD ativo',
      config: {
        operator: 'AND',
        rules: wizOnlyOptIn
          ? [
              { field: 'lgpdConsent', op: 'eq', value: true },
              { field: 'marketingOptIn', op: 'eq', value: true },
            ]
          : [{ field: 'lgpdConsent', op: 'eq', value: true }],
      },
    });

    let nextBranch: 'default' | 'true' = 'true';

    if (wizBenefitType !== 'NONE') {
      pushLinear(
        {
          id: 'w_coupon',
          type: 'ACTION',
          label: 'Gerar cupom/benefício',
          config: {
            actionType: 'GENERATE_COUPON',
            type: wizBenefitType,
            value: wizBenefitValue,
            description: `Benefício · ${wizName.trim()}`,
            validityDays: 30,
          },
        },
        nextBranch
      );
      nextBranch = 'default';
    }

    if (wizChannel === 'WHATSAPP' || wizChannel === 'BOTH') {
      const useMedia = wizMediaType !== 'none' && wizMediaUrl.trim().length > 0;
      pushLinear(
        {
          id: 'w_wa',
          type: 'ACTION',
          label: useMedia ? 'Enviar mídia WhatsApp' : 'Enviar mensagem WhatsApp',
          config: {
            actionType: useMedia ? 'SEND_WHATSAPP_MEDIA' : 'SEND_WHATSAPP_TEXT',
            mediaType: useMedia ? wizMediaType : undefined,
            mediaUrl: useMedia ? wizMediaUrl.trim() : undefined,
            message: wizMessage.trim(),
          },
        },
        nextBranch
      );
      nextBranch = 'default';
    }

    if (wizChannel === 'EMAIL' || wizChannel === 'BOTH') {
      pushLinear(
        {
          id: 'w_email',
          type: 'ACTION',
          label: 'Enviar e-mail',
          config: {
            actionType: 'SEND_EMAIL',
            subject: wizEmailSubject.trim() || `Comunicado de {{empresa}}`,
            message: wizMessage.trim(),
          },
        },
        nextBranch
      );
    }

    const audienceSegment = {
      tags: wizSelectedTags,
      excludeTags: wizExcludeTags,
      stages: wizSelectedStages,
      contactIds: wizManualContactIds,
      requireMarketingOptIn: wizOnlyOptIn,
      channel: wizChannel,
    };

    const payload = {
      name: wizName.trim(),
      description:
        wizDescription.trim() ||
        `${CHANNEL_LABELS[wizChannel]} · ${TRIGGER_LABELS[effectiveTrigger] || effectiveTrigger}`,
      category: wizOnlyOptIn ? 'CUSTOM' : 'REMINDER',
      mode: 'SIMPLE',
      status: targetStatus,
      budgetAmount: wizBudget,
      scheduledAt:
        wizLaunchMode === 'DISPATCH' && wizScheduledAt
          ? new Date(wizScheduledAt).toISOString()
          : null,
      audienceSegment,
      triggerType: effectiveTrigger,
      nodes,
      edges,
    };

    setSavingWizard(true);
    try {
      let savedCamp: any;
      if (wizEditingId) {
        const res = await api.updateCampaign(wizEditingId, payload);
        savedCamp = res.campaign;
        if (savedCamp?.status !== targetStatus) {
          await api.updateCampaignStatus(wizEditingId, targetStatus, payload.scheduledAt);
          savedCamp = { ...savedCamp, status: targetStatus };
        }
        notify('ok', `Campanha "${wizName.trim()}" atualizada (${STATUS_LABEL[targetStatus]})!`);
      } else {
        const res = await api.createCampaign(payload);
        savedCamp = res.campaign;
        notify(
          'ok',
          `Campanha "${wizName.trim()}" ${
            targetStatus === 'DRAFT'
              ? 'salva como rascunho'
              : targetStatus === 'SCHEDULED'
                ? 'agendada com sucesso'
                : 'publicada e ativa'
          }!`
        );
      }
      // Immediately reflect in list before async reload finishes
      if (savedCamp) {
        setCampaigns((prev) => [savedCamp, ...prev.filter((c) => c.id !== savedCamp.id)]);
      }
      resetWizard();
      setTab('overview');
      await loadAll();
      if (mode === 'ACTIVE_AND_EXECUTE' && savedCamp) {
        await openExecutionModal(savedCamp);
      }
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao salvar campanha.');
    } finally {
      setSavingWizard(false);
    }
  };

  const handleChangeStatus = async (id: string, status: string) => {
    try {
      await api.updateCampaignStatus(id, status);
      notify('ok', `Status da campanha atualizado para ${STATUS_LABEL[status] || status}.`);
      await loadAll();
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao alterar status.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await api.deleteCampaign(deleteTarget.id);
      const removedName = deleteTarget.name;
      setCampaigns((prev) => prev.filter((c) => c.id !== deleteTarget.id));
      setDeleteTarget(null);
      notify('ok', `Campanha "${removedName}" excluída com sucesso.`);
      await loadAll();
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao excluir campanha.');
    } finally {
      setDeleting(false);
    }
  };

  const handleRetryRun = async (campaignId: string, runId: string) => {
    if (retryingRunId) return;
    setRetryingRunId(runId);
    try {
      await api.retryCampaignRun(campaignId, runId);
      notify('ok', 'Execução reprocessada com sucesso.');
      await loadAll();
    } catch (err: any) {
      notify('err', err?.message || 'Falha ao reprocessar execução.');
    } finally {
      setRetryingRunId(null);
    }
  };

  const handleSaveAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assetName.trim() || savingAsset) return;
    setSavingAsset(true);
    try {
      await api.createCampaignAsset({
        kind: assetKind,
        name: assetName.trim(),
        bodyText: assetBody,
        mediaUrl: assetMediaUrl || null,
        buttons: assetButtons
          .split(',')
          .map((b) => b.trim())
          .filter(Boolean),
      });
      setAssetName('');
      setAssetBody('');
      setAssetMediaUrl('');
      notify('ok', 'Item salvo na biblioteca da empresa!');
      await loadAll();
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao salvar item.');
    } finally {
      setSavingAsset(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy || savingPolicy) return;
    setSavingPolicy(true);
    try {
      await api.updateAIPolicy(policy);
      notify('ok', 'Política comercial e guardrails de IA salvos e ativos no servidor!');
      await loadAll();
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao salvar política de IA.');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleTestGuard = async () => {
    try {
      const res = await api.testAIPolicyGuard(guardTestText);
      setGuardTestResult(res);
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao testar guardrail.');
    }
  };

  const handleRedeemCoupon = async () => {
    if (!redeemCode.trim()) return;
    try {
      await api.redeemCoupon(redeemCode.trim());
      notify('ok', `Cupom ${redeemCode.toUpperCase()} resgatado com sucesso!`);
      setRedeemCode('');
      await loadAll();
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao resgatar cupom.');
    }
  };

  const toggleItem = (list: string[], item: string, setter: (v: string[]) => void) => {
    setter(list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  };

  const insertVariable = (v: string) => {
    setWizMessage((prev) => `${prev}${prev.endsWith(' ') || prev.length === 0 ? '' : ' '}{{${v}}}`);
  };

  const filteredWizContacts = useMemo(() => {
    const q = wizContactSearch.trim().toLowerCase();
    if (!q) return activeTenant.contacts.slice(0, 30);
    return activeTenant.contacts
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          (c.email || '').toLowerCase().includes(q)
      )
      .slice(0, 30);
  }, [activeTenant.contacts, wizContactSearch]);

  const filteredExecContacts = useMemo(() => {
    const q = execContactSearch.trim().toLowerCase();
    if (!q) return activeTenant.contacts;
    return activeTenant.contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q)
    );
  }, [activeTenant.contacts, execContactSearch]);

  return (
    <div className="p-4 lg:p-6 max-w-[1440px] mx-auto space-y-5">
      {/* Header + Sub-tabs */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
              <Megaphone className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Campanhas, Automações &amp; Controle da IA
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Crie campanhas segmentadas por WhatsApp ou E-mail, automações por gatilho e acompanhe cada entrega ·{' '}
                <strong>{activeTenant.name}</strong>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {canManage && (
              <button
                type="button"
                onClick={() => {
                  resetWizard();
                  setTab('wizard');
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
              >
                <Plus className="w-3.5 h-3.5" />
                Nova Campanha
              </button>
            )}
            <button
              type="button"
              onClick={loadAll}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
              title="Atualizar dados"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'overview', label: 'Visão Geral & Disparos', icon: BarChart3 },
            { id: 'wizard', label: wizEditingId ? 'Editar Campanha' : 'Criar Campanha (Guiado)', icon: Wand2 },
            { id: 'builder', label: 'Construtor Visual', icon: Workflow },
            { id: 'templates', label: `Modelos (${templates.length || 12})`, icon: Layers },
            { id: 'library', label: `Biblioteca (${assets.length})`, icon: FolderOpen },
            { id: 'referrals', label: 'Indicações & Cupons', icon: Gift },
            { id: 'ai-policy', label: 'Regras da IA & Logs', icon: ShieldCheck },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as SubTab)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'err'
              ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
              : 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="font-bold shrink-0">
            ×
          </button>
        </div>
      )}

      {/* TAB 1: OVERVIEW & KPIs */}
      {tab === 'overview' && (
        <div className="space-y-4">
          {kpis && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { label: 'Público Elegível (LGPD)', value: kpis.eligibleAudience },
                { label: 'Execuções Concluídas', value: kpis.runsProcessed ?? kpis.messagesSent },
                { label: 'Entregues no Provedor', value: kpis.messagesDelivered },
                { label: 'Aguardando / Sandbox', value: `${kpis.runsWaiting ?? 0} / ${kpis.messagesLocalOrSandbox ?? 0}` },
                { label: 'Falhas de Execução', value: kpis.executionFailures },
                { label: 'Benefícios / Cupons', value: kpis.benefitsGranted },
                { label: 'Receita Atribuída', value: formatBRL(Number(kpis.attributedRevenue || 0)) },
                { label: 'Custo (Ativas)', value: formatBRL(Number(kpis.campaignCost || 0)) },
                { label: 'ROI / CPA', value: `${kpis.roiPct}% · ${formatBRL(Number(kpis.cpa || 0))}` },
                { label: 'Taxa de Resposta', value: `${kpis.responseRatePct}%` },
                { label: 'Indicações / Conversões', value: `${kpis.referralsCompleted} / ${kpis.conversions}` },
                { label: 'Tokens IA (Mês)', value: Number(kpis.monthlyTokensUsed || 0).toLocaleString('pt-BR') },
              ].map((card) => (
                <div
                  key={card.label}
                  className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-3"
                >
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{card.label}</div>
                  <div className="text-sm sm:text-base font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                    {card.value}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Campanhas e Automações de {activeTenant.name} ({campaigns.length})
              </h3>
              <button
                type="button"
                onClick={() => setTab('templates')}
                className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
              >
                Explorar {templates.length || 12} modelos prontos →
              </button>
            </div>
            {campaigns.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <Sparkles className="w-8 h-8 text-indigo-400 mx-auto" />
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  Nenhuma campanha criada ainda em {activeTenant.name}
                </p>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Clique em <strong>Nova Campanha</strong> para criar um disparo segmentado (WhatsApp ou E-mail) ou uma automação por gatilho em 4 passos simples.
                </p>
                {canManage && (
                  <button
                    type="button"
                    onClick={() => {
                      resetWizard();
                      setTab('wizard');
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Criar Primeira Campanha
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {campaigns.map((c) => {
                  const flow = c.flows?.[0];
                  const trigLabel = TRIGGER_LABELS[flow?.triggerType] || flow?.triggerType || 'Campanha';
                  const chan = (c.audienceSegment?.channel as DeliveryChannel) || 'WHATSAPP';
                  return (
                    <div key={c.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">{c.name}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${STATUS_BADGE[c.status] || ''}`}>
                            {STATUS_LABEL[c.status] || c.status}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-semibold">
                            {CHANNEL_LABELS[chan] || chan}
                          </span>
                          <span className="text-[10px] text-slate-400">v{c.version}</span>
                        </div>
                        <p className="text-xs text-slate-500">
                          {trigLabel} · Execuções: <strong>{c._count?.runs ?? 0}</strong> · Cupons:{' '}
                          <strong>{c._count?.coupons ?? 0}</strong>
                          {c.scheduledAt ? ` · Agendada: ${new Date(c.scheduledAt).toLocaleString('pt-BR')}` : ''}
                        </p>
                      </div>
                      {canManage && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openExecutionModal(c)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition"
                            title="Simular ou disparar para contatos selecionados"
                          >
                            <Send className="w-3 h-3" />
                            Disparar / Testar
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              c.mode === 'SIMPLE' ? openCampaignInWizard(c) : handleOpenInBuilder(c)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-indigo-50"
                          >
                            <Edit3 className="w-3 h-3" />
                            Editar
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenInBuilder(c)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            Fluxo
                          </button>
                          {c.status !== 'ACTIVE' ? (
                            <button
                              type="button"
                              onClick={() => handleChangeStatus(c.id, 'ACTIVE')}
                              className="p-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600"
                              title="Ativar campanha"
                            >
                              <Play className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleChangeStatus(c.id, 'PAUSED')}
                              className="p-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-600"
                              title="Pausar campanha"
                            >
                              <Pause className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {c.status !== 'ENDED' && (
                            <button
                              type="button"
                              onClick={() => handleChangeStatus(c.id, 'ENDED')}
                              className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600"
                              title="Encerrar campanha"
                            >
                              <Square className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(c)}
                            className="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600"
                            title="Excluir campanha"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Recent Executions with Expandable Logs right on Overview */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Activity className="w-4 h-4 text-indigo-500" />
                Histórico de Execuções &amp; Evidência de Entrega ({runs.length})
              </h3>
            </div>
            {runs.length === 0 ? (
              <p className="text-xs text-slate-500">
                Nenhuma execução registrada ainda. Crie uma campanha e clique em <strong>Disparar / Testar</strong> para ver o log completo de cada envio.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {runs.slice(0, 15).map((r) => {
                  const isOpen = expandedRunId === r.id;
                  const logs = Array.isArray(r.logs) ? r.logs : [];
                  const deliveryBadges = logs
                    .map((lg: any) => lg.outputSummary?.deliveryState)
                    .filter(Boolean);
                  return (
                    <div key={r.id} className="py-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {r.campaign?.name || 'Automação'} · {r.contact?.name || 'Contato'}{' '}
                            <span className="font-mono text-[11px] text-slate-400">
                              {r.contact?.phone || ''}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {r.stepsExecuted} etapa(s) · {new Date(r.startedAt).toLocaleString('pt-BR')}
                            {r.errorMessage ? ` · Erro: ${r.errorMessage}` : ''}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {deliveryBadges.map((st: string, i: number) => (
                            <span
                              key={i}
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                st === 'DELIVERED_PROVIDER' || st === 'SENT_RESEND'
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                                  : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                              }`}
                            >
                              {st === 'DELIVERED_PROVIDER'
                                ? 'WhatsApp Entregue'
                                : st === 'SENT_RESEND'
                                  ? 'E-mail Enviado'
                                  : st === 'SANDBOX_NO_PROVIDER'
                                    ? 'E-mail Sandbox'
                                    : st === 'LOCAL_ONLY_DISCONNECTED'
                                      ? 'WA Local (Offline)'
                                      : st}
                            </span>
                          ))}
                          <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                            {RUN_STATUS_LABELS[r.status] || r.status}
                          </span>
                          {r.status === 'FAILED' && r.campaignId && canManage && (
                            <button
                              type="button"
                              disabled={retryingRunId === r.id}
                              onClick={() => handleRetryRun(r.campaignId, r.id)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-semibold"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Reprocessar
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setExpandedRunId(isOpen ? null : r.id)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-600 dark:text-slate-300"
                          >
                            Logs ({logs.length})
                            {isOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          </button>
                        </div>
                      </div>
                      {isOpen && (
                        <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 space-y-1.5 text-[11px]">
                          {logs.length === 0 ? (
                            <p className="text-slate-400">Sem logs detalhados para esta execução.</p>
                          ) : (
                            logs.map((lg: any) => (
                              <div key={lg.id} className="flex flex-wrap items-center justify-between gap-2 border-b last:border-b-0 border-slate-200/70 dark:border-slate-800 pb-1 last:pb-0">
                                <span className="font-mono text-indigo-600 dark:text-indigo-400">
                                  [{lg.nodeType}] {lg.status} ({lg.durationMs}ms)
                                </span>
                                <span className="text-slate-600 dark:text-slate-300 break-all">
                                  {JSON.stringify(lg.outputSummary || {})}
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: INTUITIVE 4-STEP GUIDED CAMPAIGN WIZARD */}
      {tab === 'wizard' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { n: 1, title: '1. Tipo e Canal' },
                { n: 2, title: '2. Público-Alvo' },
                { n: 3, title: '3. Mensagem' },
                { n: 4, title: '4. Revisar e Ativar' },
              ].map((s) => (
                <button
                  key={s.n}
                  type="button"
                  onClick={() => setWizStep(s.n as 1 | 2 | 3 | 4)}
                  className={`py-2 px-2 rounded-xl text-xs font-semibold transition ${
                    wizStep === s.n
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {s.title}
                </button>
              ))}
            </div>

            {/* STEP 1 */}
            {wizStep === 1 && (
              <div className="space-y-4">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  1. Nome, Modo de Envio e Canal
                </h3>
                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Nome da campanha *
                  </label>
                  <input
                    value={wizName}
                    onChange={(e) => setWizName(e.target.value)}
                    placeholder="Ex.: Retorno de Clientes VIP — Dezembro"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Como esta campanha deve funcionar?
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setWizLaunchMode('DISPATCH')}
                      className={`p-3 rounded-xl border text-left transition ${
                        wizLaunchMode === 'DISPATCH'
                          ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                        <CalendarClock className="w-4 h-4 text-indigo-600" />
                        Campanha para Público
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Você escolhe quem recebe e dispara agora (controlado) ou agenda data e hora.
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setWizLaunchMode('AUTOMATION')}
                      className={`p-3 rounded-xl border text-left transition ${
                        wizLaunchMode === 'AUTOMATION'
                          ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                        <Zap className="w-4 h-4 text-amber-500" />
                        Automação por Evento
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Dispara sozinha quando um cliente é cadastrado, agenda, muda de etapa ou fecha venda.
                      </p>
                    </button>
                  </div>
                </div>

                {wizLaunchMode === 'DISPATCH' ? (
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Agendar data/horário (opcional — deixe em branco para disparar sob demanda)
                    </label>
                    <input
                      type="datetime-local"
                      value={wizScheduledAt}
                      onChange={(e) => setWizScheduledAt(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Evento que dispara a automação
                      </label>
                      <select
                        value={wizTrigger}
                        onChange={(e) => setWizTrigger(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                      >
                        <option value="CONTACT_CREATED">Novo contato cadastrado</option>
                        <option value="LEAD_CREATED">Novo lead recebido</option>
                        <option value="APPOINTMENT_CREATED">Agendamento realizado</option>
                        <option value="CRM_STAGE_CHANGED">Etapa do CRM alterada</option>
                        <option value="TAG_CHANGED">Etiqueta alterada no contato</option>
                        <option value="PURCHASE_COMPLETED">Compra / Protocolo fechado</option>
                        <option value="PAYMENT_CONFIRMED">Pagamento Pix confirmado</option>
                        <option value="MESSAGE_RECEIVED">Mensagem recebida no WhatsApp</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Atraso antes de enviar (horas · 0 = imediato)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={wizDelayHours}
                        onChange={(e) => setWizDelayHours(Math.max(0, Number(e.target.value)))}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Canal de envio
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'WHATSAPP' as DeliveryChannel, label: 'WhatsApp', icon: MessageSquare },
                      { id: 'EMAIL' as DeliveryChannel, label: 'E-mail', icon: Mail },
                      { id: 'BOTH' as DeliveryChannel, label: 'WhatsApp + E-mail', icon: Send },
                    ].map((ch) => {
                      const Icon = ch.icon;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => setWizChannel(ch.id)}
                          className={`py-2 px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 ${
                            wizChannel === ch.id
                              ? 'border-indigo-600 bg-indigo-600 text-white'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          {ch.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* STEP 2: AUDIENCE SEGMENTATION + REAL PREVIEW */}
            {wizStep === 2 && (
              <div className="space-y-4">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  2. Quem vai receber (Segmentação &amp; Prévia Real)
                </h3>

                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={wizOnlyOptIn}
                    onChange={(e) => setWizOnlyOptIn(e.target.checked)}
                  />
                  Exigir consentimento promocional (LGPD + opt-in de marketing)
                </label>

                {availableTags.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Filtrar por etiquetas (opcional — vazio = todas)
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {availableTags.map((tag) => {
                        const active = wizSelectedTags.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => toggleItem(wizSelectedTags, tag, setWizSelectedTags)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition ${
                              active
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Filtrar por etapa do funil CRM (opcional)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {CRM_STAGES.map((st) => {
                      const active = wizSelectedStages.includes(st.id);
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => toggleItem(wizSelectedStages, st.id, setWizSelectedStages)}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition ${
                            active
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {st.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Manual contact picker for safe QA / targeted lists */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Selecionar contatos específicos (opcional · {wizManualContactIds.length} selecionado(s))
                    </label>
                    {wizManualContactIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setWizManualContactIds([])}
                        className="text-[11px] text-rose-600 hover:underline font-semibold"
                      >
                        Limpar seleção
                      </button>
                    )}
                  </div>
                  <input
                    value={wizContactSearch}
                    onChange={(e) => setWizContactSearch(e.target.value)}
                    placeholder="Buscar contato por nome, WhatsApp ou e-mail..."
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs"
                  />
                  <div className="max-h-36 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredWizContacts.map((c) => {
                      const checked = wizManualContactIds.includes(c.id);
                      return (
                        <label
                          key={c.id}
                          className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleItem(wizManualContactIds, c.id, setWizManualContactIds)
                              }
                            />
                            <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                              {c.name}
                            </span>
                          </span>
                          <span className="text-[11px] text-slate-400 font-mono shrink-0">
                            {wizChannel === 'EMAIL' ? c.email || 'sem e-mail' : c.phone}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Real-time Eligibility Preview Card */}
                <div className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
                      <Users className="w-4 h-4" />
                      Prévia de Destinatários ({CHANNEL_LABELS[wizChannel]})
                    </span>
                    <button
                      type="button"
                      onClick={refreshWizardAudiencePreview}
                      className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      {wizLoadingPreview ? 'Calculando...' : 'Recalcular'}
                    </button>
                  </div>
                  {wizAudiencePreview && (
                    <>
                      <div className="flex flex-wrap gap-3 text-xs">
                        <span className="font-bold text-emerald-700 dark:text-emerald-300">
                          ✓ {wizAudiencePreview.eligibleCount} elegível(is)
                        </span>
                        <span className="font-semibold text-amber-700 dark:text-amber-300">
                          • {wizAudiencePreview.excludedCount} excluído(s)
                        </span>
                        <span className="text-slate-500">
                          (de {wizAudiencePreview.totalScanned} contatos analisados)
                        </span>
                      </div>
                      {wizAudiencePreview.excludedCount > 0 && (
                        <div>
                          <button
                            type="button"
                            onClick={() => setWizShowExcluded((v) => !v)}
                            className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 underline"
                          >
                            {wizShowExcluded ? 'Ocultar motivos de exclusão' : 'Ver motivos de exclusão'}
                          </button>
                          {wizShowExcluded && (
                            <div className="mt-2 max-h-28 overflow-y-auto space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                              {wizAudiencePreview.excludedSample.slice(0, 12).map((ex: any) => (
                                <div key={ex.id} className="flex justify-between gap-2">
                                  <span className="truncate font-medium">{ex.name}</span>
                                  <span className="text-amber-700 dark:text-amber-400 shrink-0">{ex.reason}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Orçamento previsto (R$ — opcional; só entra no custo ao ativar)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={wizBudget}
                    onChange={(e) => setWizBudget(Math.max(0, Number(e.target.value)))}
                    className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>
              </div>
            )}

            {/* STEP 3: MESSAGE, CHANNEL CONTENT & OPTIONAL BENEFIT */}
            {wizStep === 3 && (
              <div className="space-y-3.5">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  3. Mensagem, Mídia e Benefício (Opcional)
                </h3>

                {(wizChannel === 'EMAIL' || wizChannel === 'BOTH') && (
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Assunto do E-mail *
                    </label>
                    <input
                      value={wizEmailSubject}
                      onChange={(e) => setWizEmailSubject(e.target.value)}
                      placeholder="Ex.: Condição especial da {{empresa}} para {{nome}}"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </div>
                )}

                {(wizChannel === 'WHATSAPP' || wizChannel === 'BOTH') && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Mídia anexa no WhatsApp
                      </label>
                      <select
                        value={wizMediaType}
                        onChange={(e) => setWizMediaType(e.target.value as any)}
                        className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                      >
                        <option value="none">Somente texto (recomendado)</option>
                        <option value="image">Imagem / Banner (via URL)</option>
                        <option value="video">Vídeo (via URL)</option>
                        <option value="document">Documento PDF (via URL)</option>
                      </select>
                    </div>
                    {wizMediaType !== 'none' && (
                      <div>
                        <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          URL pública da mídia
                        </label>
                        <input
                          value={wizMediaUrl}
                          onChange={(e) => setWizMediaUrl(e.target.value)}
                          placeholder="https://..."
                          className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                        />
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Texto da mensagem *
                    </label>
                    <div className="flex flex-wrap gap-1">
                      {['nome', 'empresa', 'codigo_cupom', 'desconto', 'validade'].map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => insertVariable(v)}
                          className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 text-[10px] font-mono text-indigo-600 dark:text-indigo-400"
                        >
                          +{`{{${v}}}`}
                        </button>
                      ))}
                    </div>
                  </div>
                  <textarea
                    rows={4}
                    value={wizMessage}
                    onChange={(e) => setWizMessage(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Gerar cupom/benefício automático?
                    </label>
                    <select
                      value={wizBenefitType}
                      onChange={(e) => setWizBenefitType(e.target.value)}
                      className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                    >
                      <option value="NONE">Não (apenas enviar mensagem)</option>
                      <option value="PERCENT_DISCOUNT">Desconto (%)</option>
                      <option value="FIXED_DISCOUNT">Desconto Fixo (R$)</option>
                      <option value="FREE_PRODUCT">Serviço / Produto Cortesia</option>
                      <option value="GIFT">Brinde</option>
                      <option value="CASHBACK">Cashback</option>
                    </select>
                  </div>
                  {wizBenefitType !== 'NONE' && (
                    <div>
                      <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Valor / Percentual
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={wizBenefitValue}
                        onChange={(e) => setWizBenefitValue(Math.max(0, Number(e.target.value)))}
                        className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* STEP 4: HUMAN-READABLE REVIEW & LAUNCH */}
            {wizStep === 4 && (
              <div className="space-y-4">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  4. Revisão Final e Publicação
                </h3>
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs space-y-1.5">
                  <div>
                    <strong>Campanha:</strong> {wizName || '(informe um nome na Etapa 1)'}
                  </div>
                  <div>
                    <strong>Modo:</strong>{' '}
                    {wizLaunchMode === 'DISPATCH'
                      ? wizScheduledAt
                        ? `Agendada para ${new Date(wizScheduledAt).toLocaleString('pt-BR')}`
                        : 'Disparo controlado sob demanda'
                      : `Automação (${TRIGGER_LABELS[wizTrigger] || wizTrigger}) · Espera: ${
                          wizDelayHours === 0 ? 'Imediato' : `${wizDelayHours}h`
                        }`}
                  </div>
                  <div>
                    <strong>Canal:</strong> {CHANNEL_LABELS[wizChannel]}
                  </div>
                  <div>
                    <strong>Público elegível estimado:</strong>{' '}
                    {wizAudiencePreview
                      ? `${wizAudiencePreview.eligibleCount} elegível(is) · ${wizAudiencePreview.excludedCount} excluído(s)`
                      : 'Calculando...'}
                  </div>
                  <div>
                    <strong>LGPD / Opt-in:</strong>{' '}
                    {wizOnlyOptIn ? 'Exige opt-in promocional ativo' : 'Transacional (apenas consentimento LGPD)'}
                  </div>
                  <div>
                    <strong>Benefício:</strong>{' '}
                    {wizBenefitType === 'NONE'
                      ? BENEFIT_LABELS.NONE
                      : `${BENEFIT_LABELS[wizBenefitType] || wizBenefitType} (${wizBenefitValue})`}
                  </div>
                  <div>
                    <strong>Orçamento:</strong> {formatBRL(wizBudget)}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={savingWizard}
                    onClick={() => handleSaveWizardCampaign('DRAFT')}
                    className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    {savingWizard ? 'Salvando...' : 'Salvar Rascunho'}
                  </button>
                  <button
                    type="button"
                    disabled={savingWizard}
                    onClick={() => handleSaveWizardCampaign('ACTIVE')}
                    className="py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    {savingWizard
                      ? 'Publicando...'
                      : wizLaunchMode === 'DISPATCH' && wizScheduledAt
                        ? 'Agendar Campanha'
                        : 'Publicar e Ativar'}
                  </button>
                  <button
                    type="button"
                    disabled={savingWizard}
                    onClick={() => handleSaveWizardCampaign('ACTIVE_AND_EXECUTE')}
                    className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Ativar e Disparar / Testar
                  </button>
                </div>
              </div>
            )}

            <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={wizStep === 1}
                onClick={() => setWizStep((s) => Math.max(1, s - 1) as any)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 disabled:opacity-40"
              >
                ← Voltar
              </button>
              {wizStep < 4 && (
                <button
                  type="button"
                  onClick={() => setWizStep((s) => Math.min(4, s + 1) as any)}
                  className="px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold"
                >
                  Próxima Etapa →
                </button>
              )}
            </div>
          </div>

          <div className="lg:col-span-5 space-y-3">
            {(wizChannel === 'WHATSAPP' || wizChannel === 'BOTH') && (
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Pré-visualização no WhatsApp
                </div>
                <WhatsAppPreviewCard
                  companyName={activeTenant.name}
                  message={wizMessage}
                  mediaType={wizMediaType !== 'none' && wizMediaUrl.trim() ? wizMediaType : 'none'}
                  mediaUrl={wizMediaUrl}
                />
              </div>
            )}
            {(wizChannel === 'EMAIL' || wizChannel === 'BOTH') && (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300">
                  <Mail className="w-4 h-4" />
                  Pré-visualização do E-mail
                </div>
                <div className="text-[11px] text-slate-500 border-b border-slate-100 dark:border-slate-800 pb-1.5">
                  <strong>Assunto:</strong>{' '}
                  {wizEmailSubject
                    .replace(/\{\{empresa\}\}/g, activeTenant.name)
                    .replace(/\{\{nome\}\}/g, 'Maria Silva')}
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                  {wizMessage
                    .replace(/\{\{empresa\}\}/g, activeTenant.name)
                    .replace(/\{\{nome\}\}/g, 'Maria Silva')
                    .replace(/\{\{codigo_cupom\}\}/g, 'FC-DEMO01')}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: VISUAL FLOW BUILDER */}
      {tab === 'builder' && (
        <VisualFlowBuilder
          companyName={activeTenant.name}
          campaignName={builderName}
          onCampaignNameChange={setBuilderName}
          nodes={builderNodes}
          edges={builderEdges}
          onChange={(n, e) => {
            setBuilderNodes(n);
            setBuilderEdges(e);
          }}
          onSave={handleSaveBuilder}
          onSimulate={handleSimulateBuilder}
          saving={savingFlow}
          simulationResult={simResult}
        />
      )}

      {/* TAB 4: 12 CUSTOMIZABLE TEMPLATES */}
      {tab === 'templates' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {templates.map((tpl) => (
            <div
              key={tpl.key}
              className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-1.5">
                <span className="inline-block px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                  {tpl.badge}
                </span>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">{tpl.name}</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{tpl.description}</p>
                <div className="text-[11px] text-slate-400">
                  {tpl.nodes?.length || 0} blocos · Gatilho:{' '}
                  <span className="font-medium text-slate-600 dark:text-slate-300">
                    {TRIGGER_LABELS[tpl.triggerType] || tpl.triggerType}
                  </span>
                </div>
              </div>
              {canManage && (
                <button
                  type="button"
                  onClick={() => handleUseTemplate(tpl)}
                  className="w-full py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
                >
                  Usar e Personalizar Modelo
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* TAB 5: MEDIA & MESSAGE LIBRARY */}
      {tab === 'library' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form
            onSubmit={handleSaveAsset}
            className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3"
          >
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Novo Item na Biblioteca de {activeTenant.name}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                value={assetName}
                onChange={(e) => setAssetName(e.target.value)}
                placeholder="Nome (ex.: Mensagem de Boas-vindas)"
                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                required
              />
              <select
                value={assetKind}
                onChange={(e) => setAssetKind(e.target.value as any)}
                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="MESSAGE">Mensagem Predefinida</option>
                <option value="IMAGE">Imagem / Banner</option>
                <option value="VIDEO">Vídeo</option>
                <option value="DOCUMENT">Documento</option>
              </select>
            </div>
            {assetKind !== 'MESSAGE' && (
              <input
                value={assetMediaUrl}
                onChange={(e) => setAssetMediaUrl(e.target.value)}
                placeholder="URL da mídia (imagem, vídeo ou PDF)"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            )}
            <textarea
              rows={3}
              value={assetBody}
              onChange={(e) => setAssetBody(e.target.value)}
              placeholder="Texto com variáveis {{nome}}, {{empresa}}, {{desconto}}, {{codigo_cupom}}..."
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <input
              value={assetButtons}
              onChange={(e) => setAssetButtons(e.target.value)}
              placeholder="Botões interativos separados por vírgula"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            {canManage && (
              <button
                type="submit"
                disabled={savingAsset}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {savingAsset ? 'Salvando...' : 'Salvar na Biblioteca'}
              </button>
            )}

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              {assets.length === 0 ? (
                <p className="text-xs text-slate-400">Nenhum item salvo na biblioteca ainda.</p>
              ) : (
                assets.map((a) => (
                  <div
                    key={a.id}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {a.name} ({a.kind})
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">{a.bodyText}</div>
                    </div>
                    {canManage && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.deleteCampaignAsset(a.id);
                            notify('ok', `Item "${a.name}" removido da biblioteca.`);
                            await loadAll();
                          } catch (err: any) {
                            notify('err', err?.message || 'Erro ao remover item.');
                          }
                        }}
                        className="text-rose-500 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </form>

          <div className="lg:col-span-5">
            <WhatsAppPreviewCard
              companyName={activeTenant.name}
              message={assetBody}
              mediaType={
                assetKind === 'MESSAGE' ? 'none' : (assetKind.toLowerCase() as 'image' | 'video' | 'document')
              }
              mediaUrl={assetMediaUrl}
              buttons={assetButtons.split(',').map((b) => b.trim())}
            />
          </div>
        </div>
      )}

      {/* TAB 6: REFERRALS & COUPONS */}
      {tab === 'referrals' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Rastreamento de Indicações ({referrals.length})
            </h3>
            {referrals.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhuma indicação registrada ainda.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {referrals.map((r) => (
                  <div key={r.id} className="py-2.5 text-xs flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {r.referrerContact?.name} → {r.referredContact?.name || 'Aguardando amigo'}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Código: <span className="font-mono">{r.referralCode}</span> · {r.campaign?.name}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                      {r.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Cupons &amp; Benefícios ({coupons.length})
              </h3>
              <div className="flex gap-1.5">
                <input
                  value={redeemCode}
                  onChange={(e) => setRedeemCode(e.target.value)}
                  placeholder="Validar código..."
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={handleRedeemCoupon}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
                >
                  Resgatar
                </button>
              </div>
            </div>
            {coupons.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhum cupom emitido ainda.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {coupons.map((cp) => (
                  <div key={cp.id} className="py-2.5 text-xs flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">
                        <span className="font-mono text-indigo-600 dark:text-indigo-400">{cp.code}</span> · {cp.description}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {cp.contact?.name} · Usos: {cp.usedCount}/{cp.maxUses}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                      {cp.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 7: AI POLICY & GUARDRAILS + EXECUTION HISTORY */}
      {tab === 'ai-policy' && policy && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form
            onSubmit={handleSavePolicy}
            className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-3"
          >
            <div className="flex items-center gap-2">
              <Bot className="w-4 h-4 text-indigo-600" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Política Comercial &amp; Guardrails da IA (Validados no Servidor)
              </h3>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-500">Objetivo do Atendimento</label>
              <textarea
                rows={2}
                value={policy.objective || ''}
                onChange={(e) => setPolicy({ ...policy, objective: e.target.value })}
                className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-slate-500">Desconto Máx. (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={policy.maxDiscountPct ?? 10}
                  onChange={(e) => setPolicy({ ...policy, maxDiscountPct: Number(e.target.value) })}
                  className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-500">Desconto Máx. (R$)</label>
                <input
                  type="number"
                  min={0}
                  value={policy.maxDiscountAmount ?? 100}
                  onChange={(e) => setPolicy({ ...policy, maxDiscountAmount: Number(e.target.value) })}
                  className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-500">Máx. Tentativas</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={policy.maxContactAttempts ?? 3}
                  onChange={(e) => setPolicy({ ...policy, maxContactAttempts: Number(e.target.value) })}
                  className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-500">Teto Tokens/Dia</label>
                <input
                  type="number"
                  min={1000}
                  value={policy.dailyTokenLimit ?? 150000}
                  onChange={(e) => setPolicy({ ...policy, dailyTokenLimit: Number(e.target.value) })}
                  className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-500">Instruções Personalizadas</label>
              <textarea
                rows={2}
                value={policy.customInstructions || ''}
                onChange={(e) => setPolicy({ ...policy, customInstructions: e.target.value })}
                placeholder="Ex.: Nunca prometa brindes fora de campanhas ativas; para descontos especiais transfira para o gestor."
                className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>

            {tokenBudget && (
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap justify-between gap-2">
                <span>
                  Consumo hoje: <strong>{tokenBudget.dailyTokensUsed}</strong> / {tokenBudget.dailyLimit} tokens
                </span>
                <span>
                  Mês: <strong>{tokenBudget.monthlyTokensUsed}</strong> / {tokenBudget.monthlyLimit}
                </span>
              </div>
            )}

            {canManage && (
              <button
                type="submit"
                disabled={savingPolicy}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {savingPolicy ? 'Salvando...' : 'Salvar Regras Comerciais da IA'}
              </button>
            )}
          </form>

          {/* Guardrail Live Tester */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
              <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-500" />
                Testar Guardrail Comercial ao Vivo
              </div>
              <textarea
                rows={2}
                value={guardTestText}
                onChange={(e) => setGuardTestText(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={handleTestGuard}
                className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-indigo-600 text-white text-xs font-semibold"
              >
                Validar Resposta no Servidor
              </button>
              {guardTestResult && (
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 text-xs space-y-1">
                  <div className={guardTestResult.wasModified ? 'text-rose-600 font-bold' : 'text-emerald-600 font-bold'}>
                    {guardTestResult.wasModified
                      ? 'Bloqueado e redirecionado para aprovação humana'
                      : 'Dentro da política comercial'}
                  </div>
                  {guardTestResult.violations?.map((v: string, i: number) => (
                    <div key={i} className="text-[11px] text-rose-500">
                      • {v}
                    </div>
                  ))}
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 pt-1">
                    <strong>Texto entregue ao cliente:</strong> {guardTestResult.safeText}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CONFIRM DELETE CAMPAIGN */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-rose-100 dark:bg-rose-950 text-rose-600">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Excluir campanha permanentemente?
                </h3>
                <p className="text-xs text-slate-500">
                  A campanha <strong>"{deleteTarget.name}"</strong> e seus fluxos vinculados serão removidos. Esta ação não pode ser desfeita.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {deleting ? 'Excluindo...' : 'Confirmar Exclusão'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CONTROLLED EXECUTION / SAFE TEST DISPATCH */}
      {execCampaign && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Disparo Controlado &amp; Teste — {execCampaign.name}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Escolha contatos de teste específicos ou execute para todo o público elegível (com respeito a LGPD e anti-duplicidade).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExecCampaign(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {execPreview && (
              <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  Público da segmentação:{' '}
                  <strong className="text-emerald-600">{execPreview.eligibleCount} elegível(is)</strong> ·{' '}
                  <strong className="text-amber-600">{execPreview.excludedCount} excluído(s)</strong>
                </span>
                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={execSkipDelay}
                    onChange={(e) => setExecSkipDelay(e.target.checked)}
                  />
                  Pular espera (enviar imediatamente)
                </label>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setExecScope('manual')}
                className={`py-2 px-3 rounded-xl border text-xs font-semibold ${
                  execScope === 'manual'
                    ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-200'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                Contatos selecionados ({execSelectedIds.length}) — Teste Seguro
              </button>
              <button
                type="button"
                onClick={() => setExecScope('segment')}
                className={`py-2 px-3 rounded-xl border text-xs font-semibold ${
                  execScope === 'segment'
                    ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-200'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                Todo o público da segmentação ({execPreview?.eligibleCount ?? 0})
              </button>
            </div>

            {execScope === 'manual' && (
              <div className="space-y-2">
                <input
                  value={execContactSearch}
                  onChange={(e) => setExecContactSearch(e.target.value)}
                  placeholder="Filtrar contatos (ex.: QA, número de teste)..."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs"
                />
                <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredExecContacts.map((c) => {
                    const checked = execSelectedIds.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleItem(execSelectedIds, c.id, setExecSelectedIds)}
                          />
                          <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                            {c.name}
                          </span>
                        </span>
                        <span className="text-[11px] font-mono text-slate-400 shrink-0">
                          {c.phone} {c.email ? `· ${c.email}` : ''}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={execBusy}
                onClick={() => handleRunControlledExecution(true)}
                className="flex-1 py-2.5 px-3 rounded-xl border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs font-semibold hover:bg-indigo-50 dark:hover:bg-indigo-950/30 disabled:opacity-50"
              >
                {execBusy ? 'Processando...' : 'Simular (Dry-Run sem enviar)'}
              </button>
              <button
                type="button"
                disabled={execBusy}
                onClick={() => handleRunControlledExecution(false)}
                className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {execBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                {execBusy ? 'Disparando...' : 'Executar Disparo Real'}
              </button>
            </div>

            {execResult && (
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30 p-3.5 space-y-2 text-xs">
                <div className="font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  {execResult.dryRun ? 'Resultado da Simulação (Dry-Run)' : 'Evidência da Execução'}
                </div>
                {execResult.dryRun ? (
                  <div className="space-y-1.5">
                    <p>
                      Elegíveis: <strong>{execResult.eligibleCount}</strong> · Excluídos:{' '}
                      <strong>{execResult.excludedCount}</strong>
                    </p>
                    {(execResult.previews || []).map((p: any) => (
                      <div key={p.contactId} className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px]">
                        <div className="font-bold">{p.contactName} ({p.phone})</div>
                        {(p.steps || []).map((st: any) => (
                          <div key={st.step} className="text-slate-600 dark:text-slate-300">
                            {st.step}. [{st.type}] {st.preview}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                      <div className="p-2 rounded-lg bg-white dark:bg-slate-900">
                        <div className="text-slate-400">Processadas</div>
                        <div className="font-bold text-slate-900 dark:text-white">{execResult.runsCreated}</div>
                      </div>
                      <div className="p-2 rounded-lg bg-white dark:bg-slate-900">
                        <div className="text-slate-400">WhatsApp Real</div>
                        <div className="font-bold text-emerald-600">{execResult.whatsappDeliveredProvider}</div>
                      </div>
                      <div className="p-2 rounded-lg bg-white dark:bg-slate-900">
                        <div className="text-slate-400">E-mail (Real / Sandbox)</div>
                        <div className="font-bold text-indigo-600">
                          {execResult.emailSentReal} / {execResult.emailSandbox}
                        </div>
                      </div>
                      <div className="p-2 rounded-lg bg-white dark:bg-slate-900">
                        <div className="text-slate-400">Pulados / Falhas</div>
                        <div className="font-bold text-amber-600">
                          {execResult.skippedDedupeOrCap} / {execResult.failed}
                        </div>
                      </div>
                    </div>
                    {(execResult.details || []).map((d: any) => (
                      <div
                        key={d.contactId}
                        className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] flex flex-wrap justify-between gap-2"
                      >
                        <span className="font-semibold">{d.contactName}</span>
                        <span className="font-mono text-indigo-600 dark:text-indigo-400">
                          {d.status}
                          {d.deliveries?.length > 0
                            ? ` · ${d.deliveries.map((x: any) => `${x.channel}:${x.deliveryState}`).join(', ')}`
                            : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
