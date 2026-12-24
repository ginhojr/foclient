import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  DollarSign,
  Edit3,
  FileText,
  Loader2,
  QrCode,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { PLAN_CATALOG } from '../../data/mockTenants';
import { api } from '../../services/api';
import { PlanTier, ServiceFinancialSummary, ServiceProtocol } from '../../types/foclient';
import { formatBRL, formatCompactNumber } from '../../utils/foclientLogic';
import { ProtocolEditModal } from './ProtocolEditModal';

export function BillingScreen() {
  const { user, activeTenant, changePlanTier, refreshWorkspace, showToast } = useFoclient();
  const isAdminOrManager =
    user?.role === 'SUPER_ADMIN' || user?.role === 'TENANT_ADMIN' || user?.role === 'MANAGER';

  const [activeTab, setActiveTab] = useState<'services' | 'saas'>('services');
  const [invoiceFilter, setInvoiceFilter] = useState<'todos' | 'Pix no Chat' | 'Assinatura SaaS'>(
    'todos'
  );

  // Protocols & Service Revenue state (completely separate from SaaS subscription!)
  const [loadingProtocols, setLoadingProtocols] = useState(true);
  const [protocols, setProtocols] = useState<ServiceProtocol[]>([]);
  const [summary, setSummary] = useState<ServiceFinancialSummary>({
    totalProtocols: 0,
    totalQuoted: 0,
    totalSold: 0,
    totalReceived: 0,
    pendingToReceive: 0,
    pendingQuotesCount: 0,
    approvedQuotesCount: 0,
    rejectedQuotesCount: 0,
    inPersonQuotesCount: 0,
  });
  const [quoteStatusFilter, setQuoteStatusFilter] = useState<string>('ALL');
  const [editingProtocol, setEditingProtocol] = useState<ServiceProtocol | null>(null);

  // SaaS Trial cancel state
  const [cancellingTrial, setCancellingTrial] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);

  const loadProtocolsFinance = useCallback(async () => {
    setLoadingProtocols(true);
    try {
      const res = await api.getProtocolsFinancialSummary(
        quoteStatusFilter !== 'ALL' ? { quoteStatus: quoteStatusFilter } : undefined
      );
      setProtocols(res.protocols || []);
      if (res.summary) setSummary(res.summary);
    } catch {
      // ignore
    } finally {
      setLoadingProtocols(false);
    }
  }, [quoteStatusFilter]);

  useEffect(() => {
    loadProtocolsFinance();
  }, [activeTenant.id, loadProtocolsFinance]);

  const billing = activeTenant.billing;
  const isTrialing =
    billing.subscriptionStatus === 'TRIALING' || activeTenant.status === 'Trial';
  const isCancelled = billing.subscriptionStatus === 'CANCELLED';

  const trialDaysLeft = useMemo(() => {
    if (!billing.trialEndsAt) return null;
    const diffMs = new Date(billing.trialEndsAt).getTime() - Date.now();
    return Math.max(0, Math.ceil(diffMs / (24 * 60 * 60 * 1000)));
  }, [billing.trialEndsAt]);

  const handleCancelTrial = async () => {
    if (cancellingTrial) return;
    setCancellingTrial(true);
    try {
      const res = await api.cancelTrial('Cancelamento solicitado durante período de teste gratuito.');
      showToast(res.message || 'Teste cancelado sem nenhuma cobrança.');
      setConfirmCancelOpen(false);
      await refreshWorkspace(activeTenant.id);
    } catch (err: any) {
      showToast(err?.message || 'Erro ao cancelar renovação do teste.');
    } finally {
      setCancellingTrial(false);
    }
  };

  const usageMeters = [
    {
      label: 'Usuários Ativos',
      used: billing.usersUsed,
      limit: billing.usersLimit,
      display: `${billing.usersUsed}/${billing.usersLimit}`,
    },
    {
      label: 'Números WhatsApp Oficial',
      used: billing.whatsappUsed,
      limit: billing.whatsappLimit,
      display: `${billing.whatsappUsed}/${billing.whatsappLimit}`,
    },
    {
      label: 'Interações de IA no Mês',
      used: billing.aiInteractionsUsed,
      limit: billing.aiInteractionsLimit,
      display: `${formatCompactNumber(billing.aiInteractionsUsed)}/${formatCompactNumber(
        billing.aiInteractionsLimit
      )}`,
    },
  ];

  const filteredInvoices = useMemo(
    () =>
      activeTenant.invoices.filter((inv) =>
        invoiceFilter === 'todos' ? true : inv.type === invoiceFilter
      ),
    [activeTenant.invoices, invoiceFilter]
  );

  const tiers: PlanTier[] = ['Starter', 'Growth', 'Scale'];

  return (
    <div className="p-4 lg:p-6 max-w-[1440px] mx-auto space-y-6">
      {/* Clear Separation Tabs: Service Revenue vs. SaaS Subscription */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setActiveTab('services')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
              activeTab === 'services'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <DollarSign className="w-4 h-4 text-emerald-500" />
            Financeiro dos Atendimentos (Protocolos)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('saas')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
              activeTab === 'saas'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <CreditCard className="w-4 h-4 text-indigo-500" />
            Planos & Assinatura SaaS
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* TAB 1: FINANCEIRO DOS ATENDIMENTOS (ORÇAMENTO x VENDA x RECEBIMENTO) */}
      {/* ===================================================================== */}
      {activeTab === 'services' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Total Orçado ({summary.totalProtocols} protocolos)
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
                {formatBRL(summary.totalQuoted)}
              </p>
              <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                {summary.pendingQuotesCount} pendente(s) · {summary.inPersonQuotesCount} presencial(is)
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Total Fechado / Vendido
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">
                {formatBRL(summary.totalSold)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {summary.approvedQuotesCount} aprovado(s) · {summary.rejectedQuotesCount} recusado(s)
              </p>
            </div>

            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-4">
              <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                Efetivamente Recebido (Serviços)
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300 mt-1">
                {formatBRL(summary.totalReceived)}
              </p>
              <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 mt-1">
                Receita originada na plataforma
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Saldo Pendente a Receber
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
                {formatBRL(summary.pendingToReceive)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Diferença entre venda e recebimento
              </p>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <FileText className="w-4 h-4 text-indigo-500" />
                  Protocolos de Atendimento, Orçamentos e Recebimentos
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Diferencia orçamento presencial, valor negociado/venda e valor efetivamente recebido. Não se confunde com a assinatura SaaS.
                </p>
              </div>
              <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs">
                {[
                  { id: 'ALL', label: 'Todos' },
                  { id: 'PENDING', label: 'Pendentes' },
                  { id: 'APPROVED', label: 'Aprovados' },
                  { id: 'REJECTED', label: 'Recusados' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setQuoteStatusFilter(opt.id)}
                    className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                      quoteStatusFilter === opt.id
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {loadingProtocols ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                <span>Carregando protocolos financeiros...</span>
              </div>
            ) : protocols.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                Nenhum protocolo encontrado para este filtro. Novos agendamentos (incluindo orçamentos presenciais) criam protocolos automaticamente.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-4">Protocolo</th>
                      <th className="py-3 px-4">Cliente & Serviço</th>
                      <th className="py-3 px-4">Profissional</th>
                      <th className="py-3 px-4">Orçamento</th>
                      <th className="py-3 px-4 text-right">Negociado</th>
                      <th className="py-3 px-4 text-right">Recebido</th>
                      <th className="py-3 px-4 text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {protocols.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-mono font-bold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                          {p.code}
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900 dark:text-white">{p.contactName}</p>
                          <p className="text-[11px] text-slate-500">
                            {p.serviceName}
                            {p.isInPersonQuote ? ' · Orçamento presencial' : ''}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                          {p.professionalName || p.assignedUserName || '—'}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                              p.quoteStatus === 'APPROVED'
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                                : p.quoteStatus === 'REJECTED'
                                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                            }`}
                          >
                            {p.quoteStatus === 'APPROVED'
                              ? 'Aprovado'
                              : p.quoteStatus === 'REJECTED'
                                ? 'Recusado'
                                : 'Pendente'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                          {p.negotiatedAmount > 0
                            ? formatBRL(p.negotiatedAmount)
                            : p.isInPersonQuote
                              ? 'Sob consulta'
                              : formatBRL(p.quotedAmount)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
                          {formatBRL(p.amountReceived)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setEditingProtocol(p)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-[11px] font-semibold"
                          >
                            <Edit3 className="w-3 h-3" />
                            Atualizar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 2: PLANOS & ASSINATURA SAAS                                      */}
      {/* ===================================================================== */}
      {activeTab === 'saas' && (
        <div className="space-y-6">
          {/* Trial / Subscription Status Banner */}
          {isTrialing && !isCancelled && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/80 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-emerald-900 dark:text-emerald-200">
                    Período de Teste Gratuito Ativo
                    {trialDaysLeft !== null ? ` (${trialDaysLeft} dias restantes)` : ' (30 dias grátis)'}
                  </p>
                  <p className="text-emerald-800/90 dark:text-emerald-300/90 mt-0.5">
                    Nenhuma cobrança foi realizada. A 1ª cobrança recorrente de{' '}
                    <strong>{formatBRL(billing.monthlyPrice)}/mês</strong> ocorrerá em{' '}
                    <strong>{billing.renewalDate}</strong>
                    {billing.cardLast4
                      ? ` no cartão tokenizado ${billing.cardBrand || 'Cartão'} •••• ${billing.cardLast4}.`
                      : '.'}
                  </p>
                </div>
              </div>
              {isAdminOrManager && (
                <button
                  type="button"
                  onClick={() => setConfirmCancelOpen(true)}
                  className="px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 font-semibold shrink-0"
                >
                  Cancelar teste sem cobrança
                </button>
              )}
            </div>
          )}

          {isCancelled && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-center gap-3 text-xs text-amber-900 dark:text-amber-200">
              <XCircle className="w-5 h-5 text-amber-600 shrink-0" />
              <span>
                <strong>Renovação automática cancelada.</strong> Nenhuma cobrança recorrente será realizada ao final do período atual.
              </span>
            </div>
          )}

          {/* Current Plan & Consumption Bars */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-slate-100 dark:border-slate-800">
              <div>
                <p className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                  Assinatura SaaS · {activeTenant.name}
                </p>
                <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white mt-0.5">
                  Plano {billing.tier} —{' '}
                  <span className="font-mono tabular-nums">{formatBRL(billing.monthlyPrice)}</span>/mês
                </h2>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 text-right">
                <p>
                  {isTrialing ? '1ª cobrança prevista em ' : 'Próxima renovação em '}
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                    {billing.renewalDate}
                  </span>
                </p>
                {billing.cardLast4 && (
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Cartão tokenizado: {billing.cardBrand || 'Cartão'} •••• {billing.cardLast4}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-5">
              {usageMeters.map((meter) => {
                const pct = Math.min(100, Math.round((meter.used / meter.limit) * 100));
                const barColor =
                  pct >= 95 ? 'bg-rose-500' : pct >= 75 ? 'bg-amber-500' : 'bg-indigo-600';

                return (
                  <div key={meter.label} className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {meter.label}
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                        {meter.display}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${barColor}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {pct}% da franquia mensal utilizada
                    </p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Comparative Plans for Upgrade */}
          <section aria-label="Comparativo de planos">
            <div className="mb-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Planos & Upgrade FOCLIENT
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Altere sua franquia instantaneamente conforme o crescimento da equipe e canais WhatsApp
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {tiers.map((tier) => {
                const spec = PLAN_CATALOG[tier];
                const isCurrent = billing.tier === tier;

                return (
                  <div
                    key={tier}
                    className={`rounded-xl border p-5 flex flex-col justify-between bg-white dark:bg-slate-900 ${
                      isCurrent
                        ? 'border-indigo-600 ring-1 ring-indigo-600/30'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-base font-bold text-slate-900 dark:text-white">
                          {spec.name}
                        </h4>
                        {isCurrent && (
                          <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                            Plano Atual
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {spec.audience}
                      </p>

                      <p className="mt-4 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                        {formatBRL(spec.price)}
                        <span className="text-xs font-sans font-normal text-slate-500 dark:text-slate-400">
                          {' '}
                          /mês
                        </span>
                      </p>

                      <ul className="mt-4 space-y-2 text-xs text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-4">
                        {spec.features.map((feat) => (
                          <li key={feat} className="flex items-start gap-2">
                            <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled={isCurrent || !isAdminOrManager}
                      onClick={() => changePlanTier(tier)}
                      className={`mt-5 w-full py-2.5 px-4 rounded-lg text-xs font-semibold transition-colors ${
                        isCurrent
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-default'
                          : 'bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white'
                      }`}
                    >
                      {isCurrent ? 'Plano Ativo' : `Migrar para ${spec.name}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Invoices & Pix Payments Table */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Histórico de Faturas SaaS & Pagamentos Pix
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Situação das faturas da assinatura e recebimentos Pix emitidos no chat
                </p>
              </div>

              <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 self-start sm:self-auto">
                {(['todos', 'Assinatura SaaS', 'Pix no Chat'] as const).map((filterVal) => (
                  <button
                    key={filterVal}
                    type="button"
                    onClick={() => setInvoiceFilter(filterVal)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      invoiceFilter === filterVal
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {filterVal === 'todos' ? 'Todos' : filterVal}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-4">Data</th>
                    <th className="py-3 px-4">Descrição</th>
                    <th className="py-3 px-4">Tipo</th>
                    <th className="py-3 px-4">Cliente / Ref.</th>
                    <th className="py-3 px-4 text-right">Valor</th>
                    <th className="py-3 px-4 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filteredInvoices.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        Nenhuma fatura registrada ainda. Durante o período de teste gratuito não há cobrança.
                      </td>
                    </tr>
                  ) : (
                    filteredInvoices.map((inv) => (
                      <tr
                        key={inv.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {inv.date}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                          {inv.description}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                            {inv.type === 'Pix no Chat' ? (
                              <QrCode className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <CreditCard className="w-3.5 h-3.5 text-indigo-500" />
                            )}
                            {inv.type}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                          {inv.clientOrRef}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {formatBRL(inv.amount)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {inv.status === 'Pago' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Pago
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-semibold">
                              <Clock className="w-3.5 h-3.5" />
                              Pendente
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Cancel Trial Confirmation Dialog */}
      {confirmCancelOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
          onClick={() => setConfirmCancelOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 space-y-4 text-xs shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Cancelar teste gratuito sem cobrança?
                </h3>
                <p className="text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  Ao confirmar, a renovação automática de{' '}
                  <strong>{formatBRL(billing.monthlyPrice)}/mês</strong> prevista para{' '}
                  <strong>{billing.renewalDate}</strong> será cancelada imediatamente e nenhum valor será cobrado.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={cancellingTrial}
                onClick={() => setConfirmCancelOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold"
              >
                Manter teste
              </button>
              <button
                type="button"
                disabled={cancellingTrial}
                onClick={handleCancelTrial}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white font-semibold"
              >
                {cancellingTrial && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Confirmar Cancelamento
              </button>
            </div>
          </div>
        </div>
      )}

      {editingProtocol && (
        <ProtocolEditModal
          protocol={editingProtocol}
          onClose={() => setEditingProtocol(null)}
          onSaved={() => {
            showToast('Protocolo e valores financeiros atualizados!');
            loadProtocolsFinance();
          }}
        />
      )}
    </div>
  );
}
