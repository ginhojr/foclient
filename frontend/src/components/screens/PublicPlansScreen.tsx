import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CreditCard,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { api } from '../../services/api';
import { formatBRL } from '../../utils/foclientLogic';
import { BrandLogo } from '../BrandLogo';

export interface PublicPlanSpec {
  id: 'STARTER' | 'GROWTH' | 'SCALE';
  name: string;
  audience: string;
  price: number;
  usersLimit: number;
  whatsappLimit: number;
  aiInteractionsLimit: number;
  highlighted?: boolean;
  features: string[];
}

const FALLBACK_PLANS: PublicPlanSpec[] = [
  {
    id: 'STARTER',
    name: 'Starter',
    audience: 'Para operações individuais e pequenas clínicas ou oficinas',
    price: 197,
    usersLimit: 3,
    whatsappLimit: 1,
    aiInteractionsLimit: 1500,
    features: [
      'Até 3 usuários/atendentes',
      '1 canal WhatsApp conectado',
      '1.500 interações de IA/mês',
      'Agenda Inteligente, Protocolos e CRM Kanban',
      'Suporte por chat e e-mail',
    ],
  },
  {
    id: 'GROWTH',
    name: 'Growth',
    audience: 'Ideal para equipes em crescimento com múltiplas unidades e fila circular',
    price: 397,
    usersLimit: 10,
    whatsappLimit: 2,
    aiInteractionsLimit: 5000,
    highlighted: true,
    features: [
      'Até 10 usuários/atendentes com Round Robin',
      '2 canais WhatsApp conectados',
      '5.000 interações de IA/mês + Base RAG',
      'Múltiplas unidades, feriados e controle financeiro de serviços',
      'Lembretes automáticos WhatsApp e Fila de Encaixes',
    ],
  },
  {
    id: 'SCALE',
    name: 'Scale',
    audience: 'Operações de alto volume, redes multi-unidade e automações avançadas',
    price: 897,
    usersLimit: 30,
    whatsappLimit: 6,
    aiInteractionsLimit: 20000,
    features: [
      'Até 30 usuários/atendentes com governança completa',
      '6 canais WhatsApp conectados',
      '20.000 interações de IA/mês + Multi-LLM',
      'Campanhas, automações e auditoria avançada LGPD',
      'Onboarding assistido prioritário',
    ],
  },
];

function computeTrialEndDateBr(): string {
  const dt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  return dt.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function PublicPlansScreen({
  onSelectPlan,
  onBackToLogin,
}: {
  onSelectPlan: (planId: 'STARTER' | 'GROWTH' | 'SCALE') => void;
  onBackToLogin: () => void;
}) {
  const [plans, setPlans] = useState<PublicPlanSpec[]>(FALLBACK_PLANS);
  const [firstChargeDate, setFirstChargeDate] = useState<string>(() => computeTrialEndDateBr());
  const [trialTerms, setTrialTerms] = useState<string>(
    'Teste gratuito de 30 dias para novos clientes com cartão tokenizado (sem cobrança imediata). Cancele a qualquer momento durante o teste sem nenhum valor cobrado.'
  );

  useEffect(() => {
    api
      .getPublicPlans()
      .then((res) => {
        if (Array.isArray(res.plans) && res.plans.length > 0) {
          setPlans(res.plans);
        }
        if (res.firstChargeDate) setFirstChargeDate(res.firstChargeDate);
        if (res.trialTerms) setTrialTerms(res.trialTerms);
      })
      .catch(() => {
        // Keep clean fallback catalog if backend is momentarily unavailable
      });
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <BrandLogo surface="auto" className="h-8 w-auto" />
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onBackToLogin}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Já tenho conta (Entrar)
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-10">
        <div className="text-center max-w-2xl mx-auto space-y-3">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 text-xs font-semibold">
            <Sparkles className="w-3.5 h-3.5" />
            1 mês gratuito (30 dias) · Sem cobrança hoje
          </span>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white">
            Escolha o plano ideal para automatizar seu atendimento
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {trialTerms}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {plans.map((plan) => (
            <div
              key={plan.id}
              className={`rounded-2xl border p-6 flex flex-col justify-between bg-white dark:bg-slate-900 shadow-xs transition-all ${
                plan.highlighted
                  ? 'border-indigo-600 ring-2 ring-indigo-600/20'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">{plan.name}</h2>
                  {plan.highlighted && (
                    <span className="px-2.5 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-semibold">
                      Mais escolhido
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 min-h-[32px]">
                  {plan.audience}
                </p>

                <div className="mt-5 pb-5 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatBRL(plan.price)}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">/mês após o teste</span>
                  </div>
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold mt-1.5">
                    Hoje: R$ 0,00 · 1ª cobrança prevista em {firstChargeDate}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2 my-4 text-center">
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-2">
                    <p className="text-xs font-bold font-mono text-slate-900 dark:text-white">
                      {plan.usersLimit}
                    </p>
                    <p className="text-[10px] text-slate-500">Usuários</p>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-2">
                    <p className="text-xs font-bold font-mono text-slate-900 dark:text-white">
                      {plan.whatsappLimit}
                    </p>
                    <p className="text-[10px] text-slate-500">WhatsApps</p>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-2">
                    <p className="text-xs font-bold font-mono text-slate-900 dark:text-white">
                      {plan.aiInteractionsLimit.toLocaleString('pt-BR')}
                    </p>
                    <p className="text-[10px] text-slate-500">Msgs IA/mês</p>
                  </div>
                </div>

                <ul className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2">
                      <Check className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                onClick={() => onSelectPlan(plan.id)}
                className={`mt-6 w-full py-2.5 px-4 rounded-xl text-xs font-semibold transition-colors ${
                  plan.highlighted
                    ? 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
                    : 'bg-slate-900 dark:bg-indigo-600/90 hover:bg-slate-800 dark:hover:bg-indigo-600 text-white'
                }`}
              >
                Começar 1 mês grátis no {plan.name}
              </button>
            </div>
          ))}
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <p className="font-bold text-slate-900 dark:text-white">
                Transparência total e cartão tokenizado (ambiente de testes)
              </p>
              <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                Nenhuma cobrança é feita durante os 30 dias gratuitos. Nunca armazenamos dados completos do cartão — apenas o token seguro e os 4 últimos dígitos. Você pode cancelar com 1 clique antes de {firstChargeDate}.
              </p>
            </div>
          </div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold shrink-0">
            <CreditCard className="w-3.5 h-3.5" />
            <span>Gateway Tokenizado</span>
          </div>
        </div>
      </main>
    </div>
  );
}
