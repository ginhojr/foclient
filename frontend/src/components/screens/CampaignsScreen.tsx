import React, { useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bot,
  CheckCircle2,
  FolderOpen,
  Gift,
  Layers,
  Megaphone,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  Workflow,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';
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

export function CampaignsScreen() {
  const { activeTenant } = useFoclient();
  const [tab, setTab] = useState<SubTab>('overview');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Overview + campaigns
  const [kpis, setKpis] = useState<any>(null);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [assets, setAssets] = useState<any[]>([]);
  const [referrals, setReferrals] = useState<any[]>([]);
  const [coupons, setCoupons] = useState<any[]>([]);

  // Visual builder state
  const [editingCampaignId, setEditingCampaignId] = useState<string | null>(null);
  const [builderName, setBuilderName] = useState('Nova Automação Personalizada');
  const [builderNodes, setBuilderNodes] = useState<FlowNode[]>([
    { id: 'n1', type: 'TRIGGER', label: 'Compra realizada', x: 60, y: 120, config: { triggerType: 'PURCHASE_COMPLETED' } },
    { id: 'n2', type: 'DELAY', label: 'Aguardar 24 horas', x: 320, y: 120, config: { amount: 24, unit: 'hours' } },
    {
      id: 'n3',
      type: 'ACTION',
      label: 'Enviar WhatsApp',
      x: 580,
      y: 120,
      config: { actionType: 'SEND_WHATSAPP_TEXT', message: 'Oi {{nome}}! Obrigado pela compra na *{{empresa}}*! 😊' },
    },
  ]);
  const [builderEdges, setBuilderEdges] = useState<FlowEdge[]>([
    { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
    { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
  ]);
  const [savingFlow, setSavingFlow] = useState(false);
  const [simResult, setSimResult] = useState<any>(null);

  // Simplified 4-step Wizard state
  const [wizStep, setWizStep] = useState<1 | 2 | 3 | 4>(1);
  const [wizName, setWizName] = useState('');
  const [wizTrigger, setWizTrigger] = useState('PURCHASE_COMPLETED');
  const [wizDelayHours, setWizDelayHours] = useState(24);
  const [wizOnlyOptIn, setWizOnlyOptIn] = useState(true);
  const [wizMediaType, setWizMediaType] = useState<'none' | 'image' | 'video' | 'document'>('image');
  const [wizMediaUrl, setWizMediaUrl] = useState('');
  const [wizMessage, setWizMessage] = useState(
    'Oi {{nome}}! 😊 A *{{empresa}}* preparou um benefício especial para você. Responda esta mensagem para aproveitar!'
  );
  const [wizBenefitType, setWizBenefitType] = useState('PERCENT_DISCOUNT');
  const [wizBenefitValue, setWizBenefitValue] = useState(10);
  const [wizBudget, setWizBudget] = useState(200);

  // Library form
  const [assetKind, setAssetKind] = useState<'MESSAGE' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'>('MESSAGE');
  const [assetName, setAssetName] = useState('');
  const [assetBody, setAssetBody] = useState('');
  const [assetMediaUrl, setAssetMediaUrl] = useState('');
  const [assetButtons, setAssetButtons] = useState('Quero participar, Falar com atendente');

  // AI Policy state
  const [policy, setPolicy] = useState<any>(null);
  const [tokenBudget, setTokenBudget] = useState<any>(null);
  const [guardTestText, setGuardTestText] = useState(
    'Posso te oferecer 35% de desconto agora mesmo e uma armação gratuita!'
  );
  const [guardTestResult, setGuardTestResult] = useState<any>(null);

  // Referral / Coupon quick actions
  const [redeemCode, setRedeemCode] = useState('');

  const loadAll = async () => {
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
      setFeedback(err?.message || 'Erro ao carregar Campanhas e Automações.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [activeTenant.id]);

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
      setFeedback(`Modelo "${tpl.name}" criado como rascunho! Personalize no Construtor Visual e clique em Ativar.`);
      setTab('builder');
      await loadAll();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao criar campanha a partir do modelo.');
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
    setSavingFlow(true);
    try {
      if (editingCampaignId) {
        await api.updateCampaign(editingCampaignId, {
          name: builderName,
          mode: 'VISUAL',
          nodes: builderNodes,
          edges: builderEdges,
        });
        setFeedback(`Campanha "${builderName}" atualizada (nova versão publicada)!`);
      } else {
        const res = await api.createCampaign({
          name: builderName,
          mode: 'VISUAL',
          status: 'DRAFT',
          nodes: builderNodes,
          edges: builderEdges,
        });
        setEditingCampaignId(res.campaign.id);
        setFeedback(`Campanha "${builderName}" criada com sucesso!`);
      }
      await loadAll();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao salvar fluxo.');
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
      setFeedback(err?.message || 'Erro ao simular fluxo.');
    }
  };

  const handleCreateWizardCampaign = async (activateNow: boolean) => {
    if (!wizName.trim()) {
      setFeedback('Informe um nome para a campanha.');
      return;
    }
    const nodes: FlowNode[] = [
      { id: 'w1', type: 'TRIGGER', label: 'Gatilho inicial', x: 60, y: 120, config: { triggerType: wizTrigger } },
      { id: 'w2', type: 'DELAY', label: `Aguardar ${wizDelayHours}h`, x: 300, y: 120, config: { amount: wizDelayHours, unit: 'hours' } },
      {
        id: 'w3',
        type: 'CONDITION',
        label: 'Validar consentimento',
        x: 540,
        y: 120,
        config: {
          operator: 'AND',
          rules: wizOnlyOptIn
            ? [
                { field: 'lgpdConsent', op: 'eq', value: true },
                { field: 'marketingOptIn', op: 'eq', value: true },
              ]
            : [{ field: 'lgpdConsent', op: 'eq', value: true }],
        },
      },
      {
        id: 'w4',
        type: 'ACTION',
        label: 'Gerar benefício',
        x: 800,
        y: 60,
        config: {
          actionType: 'GENERATE_COUPON',
          type: wizBenefitType,
          value: wizBenefitValue,
          description: `Benefício ${wizName.trim()}`,
          validityDays: 30,
        },
      },
      {
        id: 'w5',
        type: 'ACTION',
        label: 'Enviar WhatsApp',
        x: 1060,
        y: 60,
        config: {
          actionType: wizMediaType === 'none' ? 'SEND_WHATSAPP_TEXT' : 'SEND_WHATSAPP_MEDIA',
          mediaType: wizMediaType === 'none' ? undefined : wizMediaType,
          mediaUrl: wizMediaUrl || undefined,
          message: wizMessage,
        },
      },
    ];
    const edges: FlowEdge[] = [
      { id: 'we1', source: 'w1', target: 'w2', branch: 'default' },
      { id: 'we2', source: 'w2', target: 'w3', branch: 'default' },
      { id: 'we3', source: 'w3', target: 'w4', branch: 'true', label: 'Sim' },
      { id: 'we4', source: 'w4', target: 'w5', branch: 'default' },
    ];
    try {
      await api.createCampaign({
        name: wizName.trim(),
        mode: 'SIMPLE',
        status: activateNow ? 'ACTIVE' : 'DRAFT',
        budgetAmount: wizBudget,
        triggerType: wizTrigger,
        nodes,
        edges,
      });
      setFeedback(`Campanha "${wizName.trim()}" ${activateNow ? 'publicada e ativa' : 'salva como rascunho'}!`);
      setWizName('');
      setWizStep(1);
      setTab('overview');
      await loadAll();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao criar campanha no Modo Simplificado.');
    }
  };

  const handleChangeStatus = async (id: string, status: string) => {
    try {
      await api.updateCampaignStatus(id, status);
      setFeedback(`Status da campanha atualizado para ${STATUS_LABEL[status] || status}.`);
      await loadAll();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao alterar status.');
    }
  };

  const handleSaveAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assetName.trim()) return;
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
      setFeedback('Item salvo na biblioteca da empresa!');
      await loadAll();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao salvar item.');
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    try {
      await api.updateAIPolicy(policy);
      setFeedback('Política comercial e guardrails de IA salvos e ativos no backend!');
      await loadAll();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao salvar política de IA.');
    }
  };

  const handleTestGuard = async () => {
    try {
      const res = await api.testAIPolicyGuard(guardTestText);
      setGuardTestResult(res);
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao testar guardrail.');
    }
  };

  const handleRedeemCoupon = async () => {
    if (!redeemCode.trim()) return;
    try {
      await api.redeemCoupon(redeemCode.trim());
      setFeedback(`Cupom ${redeemCode.toUpperCase()} resgatado com sucesso!`);
      setRedeemCode('');
      await loadAll();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao resgatar cupom.');
    }
  };

  return (
    <div className="space-y-5">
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
                Motor determinístico (zero tokens) + guardrails comerciais validados no backend · {activeTenant.name}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTab('wizard')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
            >
              <Plus className="w-3.5 h-3.5" />
              Nova Campanha
            </button>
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
            { id: 'overview', label: 'Visão Geral & KPIs', icon: BarChart3 },
            { id: 'wizard', label: 'Modo Simplificado', icon: Wand2 },
            { id: 'builder', label: 'Construtor Visual', icon: Workflow },
            { id: 'templates', label: `Modelos (${templates.length || 12})`, icon: Layers },
            { id: 'library', label: `Biblioteca (${assets.length})`, icon: FolderOpen },
            { id: 'referrals', label: `Indicações & Cupons`, icon: Gift },
            { id: 'ai-policy', label: 'Controle da IA & Histórico', icon: ShieldCheck },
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
        <div className="px-4 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200 flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="font-bold ml-3">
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
                { label: 'Disparos Executados', value: kpis.messagesSent },
                { label: 'Taxa de Resposta', value: `${kpis.responseRatePct}%` },
                { label: 'Indicações / Conversões', value: `${kpis.referralsCompleted} / ${kpis.conversions}` },
                { label: 'Receita Atribuída', value: `R$ ${Number(kpis.attributedRevenue).toFixed(2)}` },
                { label: 'ROI / CPA', value: `${kpis.roiPct}% · R$ ${kpis.cpa}` },
                { label: 'Benefícios Concedidos', value: kpis.benefitsGranted },
                { label: 'Custo de Campanhas', value: `R$ ${Number(kpis.campaignCost).toFixed(2)}` },
                { label: 'Falhas de Execução', value: kpis.executionFailures },
                { label: 'Tokens IA (Mês)', value: kpis.monthlyTokensUsed.toLocaleString('pt-BR') },
                { label: 'Custo IA Estimado', value: `US$ ${kpis.estimatedAiCostUsd}` },
                { label: 'Tarefas Abertas', value: kpis.openTasks },
              ].map((card) => (
                <div
                  key={card.label}
                  className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-3"
                >
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{card.label}</div>
                  <div className="text-base font-bold text-slate-900 dark:text-white mt-0.5">{card.value}</div>
                </div>
              ))}
            </div>
          )}

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Campanhas da Empresa ({campaigns.length})
              </h3>
              <button
                type="button"
                onClick={() => setTab('templates')}
                className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Explorar 12 modelos prontos →
              </button>
            </div>
            {campaigns.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Sparkles className="w-8 h-8 text-indigo-400 mx-auto" />
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  Nenhuma campanha criada ainda
                </p>
                <p className="text-xs text-slate-500">
                  Comece usando um dos 12 modelos prontos (como Indicação de Amigos — Ótica) ou o Modo Simplificado.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {campaigns.map((c) => (
                  <div key={c.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">{c.name}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${STATUS_BADGE[c.status] || ''}`}>
                          {STATUS_LABEL[c.status] || c.status}
                        </span>
                        <span className="text-[10px] text-slate-400">v{c.version} · {c.mode}</span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {c.description || 'Campanha personalizada'} · Execuções: {c._count?.runs ?? 0} · Cupons: {c._count?.coupons ?? 0}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleOpenInBuilder(c)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-indigo-50"
                      >
                        Editar Fluxo
                      </button>
                      {c.status !== 'ACTIVE' ? (
                        <button
                          type="button"
                          onClick={() => handleChangeStatus(c.id, 'ACTIVE')}
                          className="p-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600"
                          title="Ativar"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleChangeStatus(c.id, 'PAUSED')}
                          className="p-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-600"
                          title="Pausar"
                        >
                          <Pause className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {c.status !== 'ENDED' && (
                        <button
                          type="button"
                          onClick={() => handleChangeStatus(c.id, 'ENDED')}
                          className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600"
                          title="Encerrar"
                        >
                          <Square className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteCampaign(c.id);
                          await loadAll();
                        }}
                        className="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600"
                        title="Excluir"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: SIMPLIFIED 4-STEP WIZARD */}
      {tab === 'wizard' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center gap-2">
              {[1, 2, 3, 4].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setWizStep(s as 1 | 2 | 3 | 4)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-semibold ${
                    wizStep === s
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                  }`}
                >
                  Etapa {s}
                </button>
              ))}
            </div>

            {wizStep === 1 && (
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">1. Nome e Gatilho da Campanha</h3>
                <input
                  value={wizName}
                  onChange={(e) => setWizName(e.target.value)}
                  placeholder="Ex.: Pós-venda com Cupom de Retorno"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">Quando disparar?</label>
                    <select
                      value={wizTrigger}
                      onChange={(e) => setWizTrigger(e.target.value)}
                      className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                    >
                      <option value="PURCHASE_COMPLETED">Compra realizada</option>
                      <option value="ORDER_COMPLETED">Pedido concluído</option>
                      <option value="PAYMENT_CONFIRMED">Pagamento confirmado</option>
                      <option value="LEAD_CREATED">Novo lead recebido</option>
                      <option value="APPOINTMENT_CREATED">Agendamento realizado</option>
                      <option value="CONTACT_BIRTHDAY">Aniversário do cliente</option>
                      <option value="CONTACT_INACTIVE">Cliente inativo</option>
                      <option value="DEAL_ABANDONED">Negociação abandonada</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">Aguardar antes de enviar (horas)</label>
                    <input
                      type="number"
                      min={0}
                      value={wizDelayHours}
                      onChange={(e) => setWizDelayHours(Number(e.target.value))}
                      className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            {wizStep === 2 && (
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">2. Público, LGPD e Orçamento</h3>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                  <input type="checkbox" checked={wizOnlyOptIn} onChange={(e) => setWizOnlyOptIn(e.target.checked)} />
                  Enviar apenas para contatos com consentimento promocional (LGPD + opt-in)
                </label>
                <div>
                  <label className="text-[11px] font-semibold text-slate-500">Orçamento previsto da campanha (R$)</label>
                  <input
                    type="number"
                    min={0}
                    value={wizBudget}
                    onChange={(e) => setWizBudget(Number(e.target.value))}
                    className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>
              </div>
            )}

            {wizStep === 3 && (
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">3. Mensagem, Mídia e Benefício</h3>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">Mídia anexa</label>
                    <select
                      value={wizMediaType}
                      onChange={(e) => setWizMediaType(e.target.value as any)}
                      className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                    >
                      <option value="none">Somente texto</option>
                      <option value="image">Imagem / Banner</option>
                      <option value="video">Vídeo</option>
                      <option value="document">Documento (PDF)</option>
                    </select>
                  </div>
                  {wizMediaType !== 'none' && (
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500">URL da mídia</label>
                      <input
                        value={wizMediaUrl}
                        onChange={(e) => setWizMediaUrl(e.target.value)}
                        placeholder="https://..."
                        className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                      />
                    </div>
                  )}
                </div>
                <textarea
                  rows={4}
                  value={wizMessage}
                  onChange={(e) => setWizMessage(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">Tipo de Benefício</label>
                    <select
                      value={wizBenefitType}
                      onChange={(e) => setWizBenefitType(e.target.value)}
                      className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                    >
                      <option value="PERCENT_DISCOUNT">Desconto (%)</option>
                      <option value="FIXED_DISCOUNT">Desconto Fixo (R$)</option>
                      <option value="FREE_PRODUCT">Produto Gratuito</option>
                      <option value="GIFT">Brinde</option>
                      <option value="CASHBACK">Cashback</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">Valor / Quantidade</label>
                    <input
                      type="number"
                      min={0}
                      value={wizBenefitValue}
                      onChange={(e) => setWizBenefitValue(Number(e.target.value))}
                      className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            {wizStep === 4 && (
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">4. Revisão e Publicação</h3>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 text-xs space-y-1">
                  <div><strong>Campanha:</strong> {wizName || '(sem nome)'}</div>
                  <div><strong>Gatilho:</strong> {wizTrigger} · <strong>Espera:</strong> {wizDelayHours}h</div>
                  <div><strong>LGPD Opt-in:</strong> {wizOnlyOptIn ? 'Obrigatório' : 'Transacional'}</div>
                  <div><strong>Benefício:</strong> {wizBenefitType} ({wizBenefitValue})</div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleCreateWizardCampaign(false)}
                    className="flex-1 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                  >
                    Salvar Rascunho
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCreateWizardCampaign(true)}
                    className="flex-1 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                  >
                    Publicar e Ativar Agora
                  </button>
                </div>
              </div>
            )}

            <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={wizStep === 1}
                onClick={() => setWizStep((s) => Math.max(1, s - 1) as any)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 disabled:opacity-40"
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

          <div className="lg:col-span-5 space-y-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
              Pré-visualização em tempo real (WhatsApp)
            </div>
            <WhatsAppPreviewCard
              companyName={activeTenant.name}
              message={wizMessage}
              mediaType={wizMediaType}
              mediaUrl={wizMediaUrl}
            />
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
                  {tpl.nodes?.length || 0} blocos · Gatilho: <span className="font-mono">{tpl.triggerType}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleUseTemplate(tpl)}
                className="w-full py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
              >
                Usar e Personalizar Modelo
              </button>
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
              Novo Item na Biblioteca da Empresa (Mensagens, Banners, Vídeos &amp; Docs)
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <input
                value={assetName}
                onChange={(e) => setAssetName(e.target.value)}
                placeholder="Nome (ex.: Banner Indique e Ganhe)"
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
              placeholder="Texto com variáveis {{nome}}, {{produto}}, {{desconto}}, {{beneficio}}, {{validade}}..."
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <input
              value={assetButtons}
              onChange={(e) => setAssetButtons(e.target.value)}
              placeholder="Botões interativos separados por vírgula"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
            >
              Salvar na Biblioteca
            </button>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              {assets.map((a) => (
                <div key={a.id} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">{a.name} ({a.kind})</div>
                    <div className="text-[11px] text-slate-500 truncate">{a.bodyText}</div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteCampaignAsset(a.id);
                      await loadAll();
                    }}
                    className="text-rose-500 p-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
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
            <div className="flex items-center justify-between gap-2">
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
                Política Comercial &amp; Guardrails da IA (Validados no Backend)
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
                placeholder="Ex.: Nunca prometa brindes fora de campanhas ativas; para descontos especiais transfira para o gerente."
                className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>

            {tokenBudget && (
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-300 flex justify-between">
                <span>Consumo hoje: <strong>{tokenBudget.dailyTokensUsed}</strong> / {tokenBudget.dailyLimit} tokens</span>
                <span>Mês: <strong>{tokenBudget.monthlyTokensUsed}</strong> / {tokenBudget.monthlyLimit}</span>
              </div>
            )}

            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
            >
              <Save className="w-3.5 h-3.5" />
              Salvar Regras Comerciais da IA
            </button>
          </form>

          {/* Guardrail Live Tester + Runs History */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
              <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-500" />
                Testar Guardrail Backend ao Vivo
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
                Validar Resposta no Backend
              </button>
              {guardTestResult && (
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 text-xs space-y-1">
                  <div className={guardTestResult.wasModified ? 'text-rose-600 font-bold' : 'text-emerald-600 font-bold'}>
                    {guardTestResult.wasModified
                      ? '🚫 Bloqueado e redirecionado para aprovação humana'
                      : '✅ Dentro da política comercial'}
                  </div>
                  {guardTestResult.violations?.map((v: string, i: number) => (
                    <div key={i} className="text-[11px] text-rose-500">• {v}</div>
                  ))}
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 pt-1">
                    <strong>Texto entregue ao cliente:</strong> {guardTestResult.safeText}
                  </div>
                </div>
              )}
            </div>

            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
              <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-indigo-500" />
                Histórico Recente de Execuções ({runs.length})
              </div>
              <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {runs.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">Nenhuma execução registrada ainda.</p>
                ) : (
                  runs.slice(0, 12).map((r) => (
                    <div key={r.id} className="py-2 text-xs flex items-center justify-between">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white truncate">
                          {r.campaign?.name || 'Automação'} · {r.contact?.name}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {r.stepsExecuted} etapas · {new Date(r.startedAt).toLocaleString('pt-BR')}
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                        <CheckCircle2 className="w-3 h-3" />
                        {r.status}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
