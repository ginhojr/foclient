import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bot,
  Building2,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  HeartPulse,
  Loader2,
  LogOut,
  MapPin,
  Plus,
  Save,
  Search,
  Settings,
  Sparkles,
  Stethoscope,
  Trash2,
  Users,
  Wrench,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';
import { BusinessNiche, DayHoursConfig, UnitHoliday } from '../../types/foclient';
import {
  formatCNPJ,
  formatCPF,
  validateCNPJ,
  validateCPF,
  validateRG,
} from '../../utils/documentValidators';
import { formatBRL, formatServicePrice } from '../../utils/foclientLogic';
import { BrandLogo } from '../BrandLogo';
import { TeamAccountsPanel } from './TeamAccountsPanel';

type BusinessHoursMap = Record<string, DayHoursConfig>;

interface NicheCatalogItem {
  id: BusinessNiche;
  label: string;
  shortLabel: string;
  description: string;
  agentRoleDefault: string;
  defaultSpecialties: string[];
  suggestedServices: {
    name: string;
    category: string;
    description: string;
    durationMinutes: number;
    bufferMinutes: number;
    price: number;
    requiresInPersonQuote: boolean;
    color: string;
  }[];
  defaultBusinessHours: BusinessHoursMap;
  defaultNicheAnswers: Record<string, any>;
}

interface UnitDraft {
  id?: string;
  tempKey: string;
  name: string;
  address: string;
  cep: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  phone: string;
  businessHours: BusinessHoursMap;
  holidays: UnitHoliday[];
}

interface ServiceDraft {
  id?: string;
  tempKey: string;
  name: string;
  category: string;
  description: string;
  durationMinutes: number;
  bufferMinutes: number;
  price: number;
  requiresInPersonQuote: boolean;
  color: string;
}

interface ProfUnitScheduleDraft {
  unitKey: string;
  workingHours: BusinessHoursMap;
}

interface ProfessionalDraft {
  id?: string;
  tempKey: string;
  name: string;
  specialty: string;
  email: string;
  phone: string;
  color: string;
  serviceKeys: string[];
  unitSchedules: ProfUnitScheduleDraft[];
}

const DEFAULT_HOURS: BusinessHoursMap = {
  '0': { enabled: false, open: '09:00', close: '13:00' },
  '1': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '2': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '3': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '4': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '5': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '6': { enabled: true, open: '08:00', close: '13:00' },
};

const DAYS_ORDER: { key: string; label: string; short: string }[] = [
  { key: '1', label: 'Segunda', short: 'Seg' },
  { key: '2', label: 'Terça', short: 'Ter' },
  { key: '3', label: 'Quarta', short: 'Qua' },
  { key: '4', label: 'Quinta', short: 'Qui' },
  { key: '5', label: 'Sexta', short: 'Sex' },
  { key: '6', label: 'Sábado', short: 'Sáb' },
  { key: '0', label: 'Domingo', short: 'Dom' },
];

const PROF_COLORS = ['#4f46e5', '#0ea5e9', '#10b981', '#8b5cf6', '#ec4899', '#f59e0b'];

const NICHE_UI: Record<
  BusinessNiche,
  { icon: React.ComponentType<{ className?: string }>; badge: string }
> = {
  ODONTOLOGIA: { icon: Stethoscope, badge: 'Saúde Agendada' },
  ESTETICA: { icon: HeartPulse, badge: 'Beleza & Protocolos' },
  OTICA: { icon: Eye, badge: 'Exames & Lentes' },
  MECANICA: { icon: Wrench, badge: 'Automotivo' },
  IMOBILIARIA: { icon: Building2, badge: 'Imóveis & Visitas' },
  OUTROS: { icon: Settings, badge: 'Serviços & B2B' },
};

const STEP_LABELS = [
  { step: 1, title: 'Nicho & Perfil', icon: Sparkles },
  { step: 2, title: 'Unidades & Horários', icon: Building2 },
  { step: 3, title: 'Serviços', icon: Calendar },
  { step: 4, title: 'Profissionais', icon: Users },
  { step: 5, title: 'Revisão & Ativar', icon: CheckCircle2 },
];

function cloneHours(src?: BusinessHoursMap | null): BusinessHoursMap {
  const base = src && Object.keys(src).length > 0 ? src : DEFAULT_HOURS;
  const out: BusinessHoursMap = {};
  for (const d of DAYS_ORDER) {
    const item = base[d.key] ?? DEFAULT_HOURS[d.key];
    out[d.key] = {
      enabled: Boolean(item.enabled),
      open: item.open || '08:00',
      close: item.close || '18:00',
      ...(item.breakStart && item.breakEnd
        ? { breakStart: item.breakStart, breakEnd: item.breakEnd }
        : {}),
    };
  }
  return out;
}

function summarizeHours(hours?: BusinessHoursMap | null): string {
  if (!hours) return 'Sem horários';
  const active = DAYS_ORDER.filter((d) => hours[d.key]?.enabled);
  if (active.length === 0) return 'Sem dias ativos';
  return active
    .map((d) => `${d.short} ${hours[d.key].open}–${hours[d.key].close}`)
    .join(' · ');
}

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

function HoursGridEditor({
  hours,
  onChange,
  compact = false,
}: {
  hours: BusinessHoursMap;
  onChange: (next: BusinessHoursMap) => void;
  compact?: boolean;
}) {
  const updateDay = (key: string, patch: Partial<DayHoursConfig>) => {
    onChange({
      ...hours,
      [key]: {
        ...(hours[key] ?? DEFAULT_HOURS[key]),
        ...patch,
      },
    });
  };

  return (
    <div className="space-y-1.5">
      {DAYS_ORDER.map((d) => {
        const cfg = hours[d.key] ?? DEFAULT_HOURS[d.key];
        return (
          <div
            key={d.key}
            className={`flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
              cfg.enabled
                ? 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                : 'border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 opacity-65'
            }`}
          >
            <label className="flex items-center gap-2 w-24 shrink-0 font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={cfg.enabled}
                onChange={(e) => updateDay(d.key, { enabled: e.target.checked })}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>{compact ? d.short : d.label}</span>
            </label>

            {cfg.enabled ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <input
                  type="time"
                  value={cfg.open}
                  onChange={(e) => updateDay(d.key, { open: e.target.value })}
                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                />
                <span className="text-slate-400">até</span>
                <input
                  type="time"
                  value={cfg.close}
                  onChange={(e) => updateDay(d.key, { close: e.target.value })}
                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                />
                {!compact && (
                  <>
                    <span className="text-slate-400 ml-1">Intervalo:</span>
                    <input
                      type="time"
                      value={cfg.breakStart || ''}
                      onChange={(e) => updateDay(d.key, { breakStart: e.target.value })}
                      className="px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
                    />
                    <span className="text-slate-400">–</span>
                    <input
                      type="time"
                      value={cfg.breakEnd || ''}
                      onChange={(e) => updateDay(d.key, { breakEnd: e.target.value })}
                      className="px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
                    />
                  </>
                )}
              </div>
            ) : (
              <span className="text-[11px] text-slate-400">Fechado / Sem atendimento</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function OnboardingWizardScreen({ mandatory = false }: { mandatory?: boolean }) {
  const { activeTenant, user, logout, refreshWorkspace, setActiveScreen } = useFoclient();

  const [loading, setLoading] = useState(true);
  const [savingDraft, setSavingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [niches, setNiches] = useState<NicheCatalogItem[]>([]);
  const [step, setStep] = useState<number>(1);

  // Form state
  const [businessNiche, setBusinessNiche] = useState<BusinessNiche>('ODONTOLOGIA');
  const [companyName, setCompanyName] = useState<string>(activeTenant?.name || '');
  const [legalName, setLegalName] = useState<string>('');
  const [companyCpf, setCompanyCpf] = useState<string>('');
  const [companyCnpj, setCompanyCnpj] = useState<string>('');
  const [companyRg, setCompanyRg] = useState<string>('');
  const [docErrors, setDocErrors] = useState<{ cpf?: string; cnpj?: string; rg?: string }>({});
  const [whatsappNumber, setWhatsappNumber] = useState<string>(activeTenant?.whatsappNumber || '');
  const [agentName, setAgentName] = useState<string>('Clara IA');
  const [agentTone, setAgentTone] = useState<'Consultivo' | 'Amigável' | 'Direto'>('Consultivo');
  const [nicheAnswers, setNicheAnswers] = useState<Record<string, any>>({});
  const [insuranceInput, setInsuranceInput] = useState<string>('');
  const [units, setUnits] = useState<UnitDraft[]>([]);
  const [services, setServices] = useState<ServiceDraft[]>([]);
  const [professionals, setProfessionals] = useState<ProfessionalDraft[]>([]);

  // UX: CEP lookup state, holiday inline inputs, scroll-to-new + highlight + anti-duplicate guard
  const [cepLoadingByKey, setCepLoadingByKey] = useState<Record<string, boolean>>({});
  const [cepFeedbackByKey, setCepFeedbackByKey] = useState<
    Record<string, { type: 'ok' | 'err'; text: string }>
  >({});
  const [holidayFormByKey, setHolidayFormByKey] = useState<
    Record<
      string,
      { date: string; name: string; isOpen: boolean; open: string; close: string }
    >
  >({});
  const [highlightedItemKey, setHighlightedItemKey] = useState<string | null>(null);
  const lastAddTsRef = useRef<number>(0);

  const focusAndHighlightItem = (domId: string, itemKey: string) => {
    setHighlightedItemKey(itemKey);
    requestAnimationFrame(() => {
      setTimeout(() => {
        const el = document.getElementById(domId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const firstInput = el.querySelector('input[type="text"]') as HTMLInputElement | null;
          if (firstInput) firstInput.focus({ preventScroll: true });
        }
      }, 60);
    });
    setTimeout(() => {
      setHighlightedItemKey((cur) => (cur === itemKey ? null : cur));
    }, 2600);
  };

  const canTriggerAdd = () => {
    const now = Date.now();
    if (now - lastAddTsRef.current < 450) return false;
    lastAddTsRef.current = now;
    return true;
  };

  const handleLookupUnitCep = async (unitKey: string, rawCep: string) => {
    const digits = rawCep.replace(/\D/g, '');
    if (digits.length !== 8) {
      setCepFeedbackByKey((prev) => ({
        ...prev,
        [unitKey]: {
          type: 'err',
          text: 'Informe um CEP com 8 dígitos (ex.: 01310-100). Você também pode preencher manualmente.',
        },
      }));
      return;
    }

    setCepLoadingByKey((prev) => ({ ...prev, [unitKey]: true }));
    setCepFeedbackByKey((prev) => {
      const next = { ...prev };
      delete next[unitKey];
      return next;
    });

    try {
      const res = await api.lookupCep(digits);
      const addr = res.address;
      if (addr) {
        setUnits((prev) =>
          prev.map((u) => {
            if (u.tempKey !== unitKey) return u;
            const nextStreet = addr.street || u.street;
            const nextNeighborhood = addr.neighborhood || u.neighborhood;
            const nextCity = addr.city || u.city;
            const nextState = addr.state || u.state;
            const composed = [
              [nextStreet, u.number ? `nº ${u.number}` : '', u.complement].filter(Boolean).join(', '),
              [nextNeighborhood, nextCity && nextState ? `${nextCity}/${nextState}` : nextCity]
                .filter(Boolean)
                .join(' — '),
              `CEP ${addr.cep}`,
            ]
              .filter(Boolean)
              .join(' · ');
            return {
              ...u,
              cep: addr.cep,
              street: nextStreet,
              neighborhood: nextNeighborhood,
              city: nextCity,
              state: nextState,
              address: composed,
            };
          })
        );
        setCepFeedbackByKey((prev) => ({
          ...prev,
          [unitKey]: {
            type: 'ok',
            text: `Endereço preenchido (${addr.city}/${addr.state}). Complete o número e ajuste se necessário.`,
          },
        }));
      }
    } catch (err: any) {
      setCepFeedbackByKey((prev) => ({
        ...prev,
        [unitKey]: {
          type: 'err',
          text:
            err?.message ||
            'CEP não encontrado ou serviço indisponível. Preencha o endereço manualmente.',
        },
      }));
    } finally {
      setCepLoadingByKey((prev) => ({ ...prev, [unitKey]: false }));
    }
  };

  const selectedNicheMeta = useMemo(
    () => niches.find((n) => n.id === businessNiche) ?? niches[0],
    [niches, businessNiche]
  );

  // Load current onboarding state & catalog from backend
  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.getOnboardingState();
        if (!active) return;

        const catalog: NicheCatalogItem[] = res.niches || [];
        setNiches(catalog);

        const draft = (res.onboardingDraft ?? {}) as Record<string, any>;
        const niche: BusinessNiche =
          draft.businessNiche || res.businessNiche || 'ODONTOLOGIA';
        const nicheMeta = catalog.find((n) => n.id === niche) ?? catalog[0];

        setBusinessNiche(niche);
        setCompanyName(draft.companyName || res.companyName || activeTenant?.name || '');
        setLegalName(draft.legalName ?? res.legalName ?? '');
        setCompanyCpf(draft.cpf ?? res.cpf ?? '');
        setCompanyCnpj(draft.cnpj ?? res.cnpj ?? '');
        setCompanyRg(draft.rg ?? res.rg ?? '');
        setWhatsappNumber(draft.whatsappNumber ?? res.whatsappNumber ?? '');
        setAgentName(draft.agentName || res.agent?.name || 'Clara IA');
        setAgentTone(draft.agentTone || res.agent?.tone || 'Consultivo');
        setStep(res.onboardingCompleted ? 1 : Math.max(1, Math.min(5, res.onboardingStep || 1)));

        const existingAnswers =
          draft.nicheAnswers ||
          (res.agent?.businessProfile as any)?.nicheAnswers ||
          nicheMeta?.defaultNicheAnswers ||
          {};
        setNicheAnswers(existingAnswers);

        // Units
        if (Array.isArray(draft.units) && draft.units.length > 0) {
          setUnits(
            draft.units.map((u: any) => ({
              id: u.id,
              tempKey: u.tempKey || u.id || uid('unit'),
              name: u.name || '',
              address: u.address || '',
              cep: u.cep || '',
              street: u.street || '',
              number: u.number || '',
              complement: u.complement || '',
              neighborhood: u.neighborhood || '',
              city: u.city || '',
              state: u.state || '',
              phone: u.phone || '',
              businessHours: cloneHours(u.businessHours),
              holidays: Array.isArray(u.holidays) ? u.holidays : [],
            }))
          );
        } else if (Array.isArray(res.units) && res.units.length > 0) {
          setUnits(
            res.units.map((u: any) => ({
              id: u.id,
              tempKey: u.id,
              name: u.name,
              address: u.address || '',
              cep: u.cep || '',
              street: u.street || '',
              number: u.number || '',
              complement: u.complement || '',
              neighborhood: u.neighborhood || '',
              city: u.city || '',
              state: u.state || '',
              phone: u.phone || '',
              businessHours: cloneHours(u.businessHours || res.scheduleConfig?.businessHours),
              holidays: Array.isArray(u.holidays) ? u.holidays : [],
            }))
          );
        } else {
          setUnits([
            {
              tempKey: uid('unit'),
              name: 'Unidade Principal',
              address: '',
              cep: '',
              street: '',
              number: '',
              complement: '',
              neighborhood: '',
              city: '',
              state: '',
              phone: res.whatsappNumber || '',
              businessHours: cloneHours(nicheMeta?.defaultBusinessHours),
              holidays: [],
            },
          ]);
        }

        // Services
        let initialServices: ServiceDraft[] = [];
        if (Array.isArray(draft.services) && draft.services.length > 0) {
          initialServices = draft.services.map((s: any) => ({
            id: s.id,
            tempKey: s.tempKey || s.id || uid('svc'),
            name: s.name || '',
            category: s.category || nicheMeta?.shortLabel || 'Geral',
            description: s.description || '',
            durationMinutes: Number(s.durationMinutes) || 45,
            bufferMinutes: Number(s.bufferMinutes ?? 10),
            price: Number(s.price || 0),
            requiresInPersonQuote: Boolean(s.requiresInPersonQuote),
            color: s.color || '#4f46e5',
          }));
        } else if (Array.isArray(res.services) && res.services.length > 0) {
          initialServices = res.services.map((s: any) => ({
            id: s.id,
            tempKey: s.id,
            name: s.name,
            category: s.category || 'Geral',
            description: s.description || '',
            durationMinutes: s.durationMinutes || 45,
            bufferMinutes: s.bufferMinutes ?? 10,
            price: s.price || 0,
            requiresInPersonQuote: Boolean(s.requiresInPersonQuote),
            color: s.color || '#4f46e5',
          }));
        } else if (nicheMeta?.suggestedServices?.length) {
          initialServices = nicheMeta.suggestedServices.slice(0, 3).map((s) => ({
            tempKey: uid('svc'),
            ...s,
          }));
        }
        setServices(initialServices);

        // Professionals
        const unitFallbackKey =
          (Array.isArray(draft.units) && draft.units[0]?.tempKey) ||
          (Array.isArray(res.units) && res.units[0]?.id) ||
          '';

        if (Array.isArray(draft.professionals) && draft.professionals.length > 0) {
          setProfessionals(
            draft.professionals.map((p: any, idx: number) => ({
              id: p.id,
              tempKey: p.tempKey || p.id || uid('prof'),
              name: p.name || '',
              specialty: p.specialty || nicheMeta?.defaultSpecialties?.[0] || 'Especialista',
              email: p.email || '',
              phone: p.phone || '',
              color: p.color || PROF_COLORS[idx % PROF_COLORS.length],
              serviceKeys: Array.isArray(p.serviceKeys) ? p.serviceKeys : [],
              unitSchedules: Array.isArray(p.unitSchedules)
                ? p.unitSchedules.map((us: any) => ({
                    unitKey: us.unitKey,
                    workingHours: cloneHours(us.workingHours),
                  }))
                : [],
            }))
          );
        } else if (Array.isArray(res.professionals) && res.professionals.length > 0) {
          setProfessionals(
            res.professionals.map((p: any, idx: number) => {
              const schedules: ProfUnitScheduleDraft[] =
                Array.isArray(p.unitSchedules) && p.unitSchedules.length > 0
                  ? p.unitSchedules.map((us: any) => ({
                      unitKey: us.unitId,
                      workingHours: cloneHours(us.workingHours),
                    }))
                  : p.unitId
                    ? [{ unitKey: p.unitId, workingHours: cloneHours(p.workingHours) }]
                    : unitFallbackKey
                      ? [{ unitKey: unitFallbackKey, workingHours: cloneHours(p.workingHours) }]
                      : [];
              return {
                id: p.id,
                tempKey: p.id,
                name: p.name,
                specialty: p.specialty || 'Especialista',
                email: p.email || '',
                phone: p.phone || '',
                color: p.color || PROF_COLORS[idx % PROF_COLORS.length],
                serviceKeys:
                  Array.isArray(p.serviceIds) && p.serviceIds.length > 0
                    ? p.serviceIds
                    : initialServices.map((s) => s.tempKey),
                unitSchedules: schedules,
              };
            })
          );
        } else {
          setProfessionals([]);
        }
      } catch (err: any) {
        if (active) {
          setError(err?.message || 'Erro ao carregar dados do onboarding.');
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [activeTenant?.id]);

  // Ensure every professional has at least one unit schedule if step reaches 4 and list is empty
  useEffect(() => {
    if (step === 4 && professionals.length === 0 && units.length > 0 && services.length > 0) {
      setProfessionals([
        {
          tempKey: uid('prof'),
          name: user?.name || '',
          specialty: selectedNicheMeta?.defaultSpecialties?.[0] || 'Especialista',
          email: user?.email || '',
          phone: whatsappNumber || '',
          color: PROF_COLORS[0],
          serviceKeys: services.map((s) => s.tempKey),
          unitSchedules: [
            {
              unitKey: units[0].tempKey,
              workingHours: cloneHours(units[0].businessHours),
            },
          ],
        },
      ]);
    }
  }, [step, professionals.length, units, services, selectedNicheMeta, user?.name, user?.email, whatsappNumber]);

  const handleSelectNiche = (nextNiche: BusinessNiche) => {
    setBusinessNiche(nextNiche);
    const meta = niches.find((n) => n.id === nextNiche);
    if (!meta) return;
    setNicheAnswers(meta.defaultNicheAnswers || {});
    if (services.length === 0 || services.every((s) => !s.id)) {
      const seeded = meta.suggestedServices.slice(0, 3).map((s) => ({
        tempKey: uid('svc'),
        ...s,
      }));
      setServices(seeded);
      setProfessionals((prev) =>
        prev.map((p) => ({
          ...p,
          specialty: meta.defaultSpecialties[0] || p.specialty,
          serviceKeys: seeded.map((s) => s.tempKey),
        }))
      );
    }
    if (units.length === 1 && !units[0].id) {
      setUnits((prev) =>
        prev.map((u, idx) =>
          idx === 0 ? { ...u, businessHours: cloneHours(meta.defaultBusinessHours) } : u
        )
      );
    }
  };

  const persistDraft = async (nextStep: number, silent = true) => {
    setSavingDraft(true);
    try {
      await api.saveOnboardingDraft({
        step: nextStep,
        businessNiche,
        draft: {
          businessNiche,
          companyName,
          legalName,
          cpf: companyCpf,
          cnpj: companyCnpj,
          rg: companyRg,
          whatsappNumber,
          agentName,
          agentTone,
          nicheAnswers,
          units,
          services,
          professionals,
        },
      });
      if (!silent) {
        setStatusBanner('Rascunho salvo com segurança. Você pode retomar de onde parou a qualquer momento.');
        setTimeout(() => setStatusBanner(null), 4000);
      }
    } catch {
      // ignore draft failure silently on step nav
    } finally {
      setSavingDraft(false);
    }
  };

  // Validation checks per step and overall
  const validationIssues = useMemo(() => {
    const issues: { step: number; message: string }[] = [];
    if (companyName.trim().length < 2) {
      issues.push({ step: 1, message: 'Informe o nome da empresa (mínimo 2 caracteres).' });
    }
    if (companyCpf.trim() && !validateCPF(companyCpf).valid) {
      issues.push({ step: 1, message: validateCPF(companyCpf).error || 'CPF inválido.' });
    }
    if (companyCnpj.trim() && !validateCNPJ(companyCnpj).valid) {
      issues.push({ step: 1, message: validateCNPJ(companyCnpj).error || 'CNPJ inválido.' });
    }
    if (companyRg.trim() && !validateRG(companyRg).valid) {
      issues.push({ step: 1, message: validateRG(companyRg).error || 'RG inválido.' });
    }
    if (units.length === 0) {
      issues.push({ step: 2, message: 'Cadastre ao menos uma unidade de atendimento.' });
    } else {
      for (const u of units) {
        if (u.name.trim().length < 2) {
          issues.push({ step: 2, message: 'Todas as unidades precisam ter um nome válido.' });
        }
        const hasOpen = Object.values(u.businessHours || {}).some((d) => d?.enabled);
        if (!hasOpen) {
          issues.push({
            step: 2,
            message: `Ative pelo menos um dia de funcionamento na unidade "${u.name || 'sem nome'}".`,
          });
        }
      }
    }

    if (services.length === 0) {
      issues.push({ step: 3, message: 'Cadastre ao menos um serviço.' });
    } else {
      for (const s of services) {
        if (s.name.trim().length < 2) {
          issues.push({ step: 3, message: 'Todos os serviços precisam ter um nome válido.' });
        }
        if (!s.durationMinutes || s.durationMinutes < 5) {
          issues.push({ step: 3, message: `Defina a duração do serviço "${s.name || 'sem nome'}".` });
        }
      }
    }

    const validUnitKeys = new Set(units.map((u) => u.tempKey));
    const validSvcKeys = new Set(services.map((s) => s.tempKey));

    if (professionals.length === 0) {
      issues.push({ step: 4, message: 'Cadastre ao menos um profissional ou especialista.' });
    } else {
      for (const p of professionals) {
        if (p.name.trim().length < 2) {
          issues.push({ step: 4, message: 'Todos os profissionais precisam ter nome preenchido.' });
        }
        if (p.specialty.trim().length < 2) {
          issues.push({ step: 4, message: `Informe a especialidade de "${p.name || 'profissional'}".` });
        }
        const linkedSvcs = p.serviceKeys.filter((k) => validSvcKeys.has(k));
        if (linkedSvcs.length === 0) {
          issues.push({
            step: 4,
            message: `Vincule ao menos um serviço ao profissional "${p.name || 'sem nome'}".`,
          });
        }
        const linkedUnits = p.unitSchedules.filter((us) => validUnitKeys.has(us.unitKey));
        if (linkedUnits.length === 0) {
          issues.push({
            step: 4,
            message: `Vincule "${p.name || 'sem nome'}" a pelo menos uma unidade.`,
          });
        } else {
          for (const us of linkedUnits) {
            const hasDay = Object.values(us.workingHours || {}).some((d) => d?.enabled);
            if (!hasDay) {
              const uName = units.find((u) => u.tempKey === us.unitKey)?.name || 'unidade';
              issues.push({
                step: 4,
                message: `Ative ao menos um dia para "${p.name}" na unidade "${uName}".`,
              });
            }
          }
        }
      }
    }
    return issues;
  }, [companyName, units, services, professionals]);

  const currentStepIssues = useMemo(
    () => validationIssues.filter((i) => i.step === step),
    [validationIssues, step]
  );

  const handleNextStep = async () => {
    setError(null);
    if (currentStepIssues.length > 0) {
      setError(currentStepIssues[0].message);
      return;
    }
    const next = Math.min(5, step + 1);
    setStep(next);
    await persistDraft(next, true);
  };

  const handlePrevStep = async () => {
    setError(null);
    const prev = Math.max(1, step - 1);
    setStep(prev);
    await persistDraft(prev, true);
  };

  const handleComplete = async () => {
    setError(null);
    if (validationIssues.length > 0) {
      setError(validationIssues[0].message);
      return;
    }

    const validUnitKeys = new Set(units.map((u) => u.tempKey));
    const validSvcKeys = new Set(services.map((s) => s.tempKey));

    setSubmitting(true);
    try {
      await api.completeOnboarding({
        businessNiche,
        companyName: companyName.trim(),
        legalName: legalName.trim(),
        cpf: companyCpf.trim(),
        cnpj: companyCnpj.trim(),
        rg: companyRg.trim(),
        whatsappNumber: whatsappNumber.trim(),
        agentName: agentName.trim() || 'Clara IA',
        agentTone,
        nicheAnswers,
        units: units.map((u) => ({
          id: u.id,
          tempKey: u.tempKey,
          name: u.name.trim(),
          address: u.address.trim(),
          cep: u.cep.trim(),
          street: u.street.trim(),
          number: u.number.trim(),
          complement: u.complement.trim(),
          neighborhood: u.neighborhood.trim(),
          city: u.city.trim(),
          state: u.state.trim().toUpperCase(),
          phone: u.phone.trim(),
          businessHours: u.businessHours,
          holidays: u.holidays || [],
        })),
        services: services.map((s) => ({
          id: s.id,
          tempKey: s.tempKey,
          name: s.name.trim(),
          category: s.category.trim() || selectedNicheMeta?.shortLabel || 'Geral',
          description: s.description.trim(),
          durationMinutes: Number(s.durationMinutes) || 45,
          bufferMinutes: Number(s.bufferMinutes ?? 10),
          price: s.requiresInPersonQuote ? 0 : Number(s.price || 0),
          requiresInPersonQuote: Boolean(s.requiresInPersonQuote),
          color: s.color || '#4f46e5',
        })),
        professionals: professionals.map((p) => ({
          id: p.id,
          name: p.name.trim(),
          specialty: p.specialty.trim(),
          email: p.email.trim(),
          phone: p.phone.trim(),
          color: p.color || '#4f46e5',
          serviceKeys: p.serviceKeys.filter((k) => validSvcKeys.has(k)),
          unitSchedules: p.unitSchedules
            .filter((us) => validUnitKeys.has(us.unitKey))
            .map((us) => ({
              unitKey: us.unitKey,
              workingHours: us.workingHours,
            })),
        })),
      });

      await refreshWorkspace(activeTenant.id);
      setActiveScreen('schedule');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível concluir o onboarding.');
    } finally {
      setSubmitting(false);
    }
  };

  // Helper toggles for niche chips
  const toggleNicheChip = (field: string, value: string) => {
    const current = Array.isArray(nicheAnswers[field]) ? (nicheAnswers[field] as string[]) : [];
    const next = current.includes(value)
      ? current.filter((item) => item !== value)
      : [...current, value];
    setNicheAnswers({ ...nicheAnswers, [field]: next });
  };

  if (loading) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
        <p className="text-sm font-medium">Carregando Configurações da Empresa...</p>
      </div>
    );
  }

  return (
    <div className={mandatory ? 'min-h-screen bg-slate-50 dark:bg-slate-950 py-6 px-4 sm:px-8' : 'max-w-5xl mx-auto p-4 lg:p-6 pb-10'}>
      <div className="max-w-5xl mx-auto space-y-6">
        {mandatory && (
          <div className="flex items-center justify-between">
            <BrandLogo surface="auto" className="h-8 w-auto" />
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {activeTenant?.name}
            </span>
          </div>
        )}
        {/* Header */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                <Settings className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
                    Configurações da Empresa
                  </h2>
                  {mandatory && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                      Configuração Inicial
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure perfil, unidades com CEP e feriados, serviços, profissionais e contas de acesso integrados à Agenda e à IA.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={savingDraft}
                onClick={() => persistDraft(step, false)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Save className="w-3.5 h-3.5" />
                {savingDraft ? 'Salvando...' : 'Salvar rascunho'}
              </button>
              {mandatory && (
                <button
                  type="button"
                  onClick={logout}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sair
                </button>
              )}
            </div>
          </div>

          {/* Stepper */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-5 pt-4 border-t border-slate-100 dark:border-slate-800">
            {STEP_LABELS.map((item) => {
              const Icon = item.icon;
              const isCurrent = step === item.step;
              const isDone = step > item.step;
              return (
                <button
                  key={item.step}
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep(item.step);
                  }}
                  className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-left transition-all ${
                    isCurrent
                      ? 'border-indigo-500 bg-indigo-50/80 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 shadow-xs'
                      : isDone
                        ? 'border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-500 hover:border-slate-300'
                  }`}
                >
                  <span
                    className={`w-6 h-6 rounded-lg flex items-center justify-center text-[11px] font-bold shrink-0 ${
                      isCurrent
                        ? 'bg-indigo-600 text-white'
                        : isDone
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    {isDone ? <Check className="w-3.5 h-3.5" /> : <Icon className="w-3.5 h-3.5" />}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[10px] uppercase tracking-wider opacity-70">Passo {item.step}</p>
                    <p className="text-xs font-semibold truncate">{item.title}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Alerts */}
        {error && (
          <div className="flex items-start gap-2.5 p-3.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {statusBanner && (
          <div className="flex items-center gap-2.5 p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-700 dark:text-emerald-300 font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusBanner}</span>
          </div>
        )}

        {/* Step Content */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-xs space-y-6">
          {/* STEP 1: NICHO & PERFIL ADAPTATIVO */}
          {step === 1 && (
            <div className="space-y-6">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  1. Qual é o segmento da sua empresa?
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  O questionário, os serviços sugeridos e o comportamento da IA se adaptam automaticamente ao nicho selecionado.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-3">
                  {niches.map((item) => {
                    const Icon = NICHE_UI[item.id].icon;
                    const active = businessNiche === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectNiche(item.id)}
                        className={`p-4 rounded-xl border text-left transition-all ${
                          active
                            ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40 ring-2 ring-indigo-500/20'
                            : 'border-slate-200 dark:border-slate-800 hover:border-indigo-300'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <div
                            className={`w-9 h-9 rounded-lg flex items-center justify-center ${
                              active
                                ? 'bg-indigo-600 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            <Icon className="w-4 h-4" />
                          </div>
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {NICHE_UI[item.id].badge}
                          </span>
                        </div>
                        <p className="text-sm font-bold text-slate-900 dark:text-white">{item.label}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                          {item.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Basic company & AI identity */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Nome da Empresa *
                  </label>
                  <input
                    type="text"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="Ex.: Clínica Sorriso Prime"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    WhatsApp Comercial
                  </label>
                  <input
                    type="text"
                    value={whatsappNumber}
                    onChange={(e) => setWhatsappNumber(e.target.value)}
                    placeholder="+55 (11) 99999-0000"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Nome e Tom da IA
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={agentName}
                      onChange={(e) => setAgentName(e.target.value)}
                      placeholder="Clara IA"
                      className="w-1/2 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                    />
                    <select
                      value={agentTone}
                      onChange={(e) => setAgentTone(e.target.value as any)}
                      className="w-1/2 px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                    >
                      <option value="Consultivo">Consultivo</option>
                      <option value="Amigável">Amigável</option>
                      <option value="Direto">Direto</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Fiscal & Identity documents (PJ + PF separated cleanly) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    CNPJ (Pessoa Jurídica)
                  </label>
                  <input
                    type="text"
                    value={companyCnpj}
                    onChange={(e) => {
                      setCompanyCnpj(formatCNPJ(e.target.value));
                      if (docErrors.cnpj) setDocErrors((prev) => ({ ...prev, cnpj: undefined }));
                    }}
                    onBlur={() => {
                      if (!companyCnpj.trim()) {
                        setDocErrors((prev) => ({ ...prev, cnpj: undefined }));
                        return;
                      }
                      const res = validateCNPJ(companyCnpj);
                      setDocErrors((prev) => ({ ...prev, cnpj: res.valid ? undefined : res.error }));
                    }}
                    placeholder="00.000.000/0000-00"
                    className={`w-full px-3 py-2 rounded-lg border bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white ${
                      docErrors.cnpj
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {docErrors.cnpj && (
                    <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{docErrors.cnpj}</p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Razão Social (se PJ)
                  </label>
                  <input
                    type="text"
                    value={legalName}
                    onChange={(e) => setLegalName(e.target.value)}
                    placeholder="Ex.: Sorriso Prime Odontologia Ltda"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    CPF do Responsável (PF)
                  </label>
                  <input
                    type="text"
                    value={companyCpf}
                    onChange={(e) => {
                      setCompanyCpf(formatCPF(e.target.value));
                      if (docErrors.cpf) setDocErrors((prev) => ({ ...prev, cpf: undefined }));
                    }}
                    onBlur={() => {
                      if (!companyCpf.trim()) {
                        setDocErrors((prev) => ({ ...prev, cpf: undefined }));
                        return;
                      }
                      const res = validateCPF(companyCpf);
                      setDocErrors((prev) => ({ ...prev, cpf: res.valid ? undefined : res.error }));
                    }}
                    placeholder="000.000.000-00"
                    className={`w-full px-3 py-2 rounded-lg border bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white ${
                      docErrors.cpf
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {docErrors.cpf && (
                    <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{docErrors.cpf}</p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    RG (opcional)
                  </label>
                  <input
                    type="text"
                    value={companyRg}
                    onChange={(e) => {
                      setCompanyRg(e.target.value.toUpperCase());
                      if (docErrors.rg) setDocErrors((prev) => ({ ...prev, rg: undefined }));
                    }}
                    onBlur={() => {
                      if (!companyRg.trim()) {
                        setDocErrors((prev) => ({ ...prev, rg: undefined }));
                        return;
                      }
                      const res = validateRG(companyRg);
                      setDocErrors((prev) => ({ ...prev, rg: res.valid ? undefined : res.error }));
                    }}
                    placeholder="Ex.: 12.345.678-X"
                    className={`w-full px-3 py-2 rounded-lg border bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white ${
                      docErrors.rg
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {docErrors.rg && (
                    <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{docErrors.rg}</p>
                  )}
                </div>
              </div>

              {/* Adaptive Niche Questions */}
              <div className="rounded-xl border border-indigo-200/70 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20 p-4 space-y-4">
                <div className="flex items-center gap-2">
                  <Bot className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Perguntas Inteligentes — {selectedNicheMeta?.label}
                  </h3>
                </div>

                {businessNiche === 'ODONTOLOGIA' && (
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="flex items-center gap-2.5 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.acceptsInsurance)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, acceptsInsurance: e.target.checked })
                          }
                        />
                        A clínica aceita convênios odontológicos
                      </label>
                      <label className="flex items-center gap-2.5 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.requiresEvaluationFirst)}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              requiresEvaluationFirst: e.target.checked,
                            })
                          }
                        />
                        Novos pacientes passam por avaliação inicial
                      </label>
                    </div>

                    {Boolean(nicheAnswers.acceptsInsurance) && (
                      <div className="space-y-2">
                        <label className="block font-semibold text-slate-700 dark:text-slate-300">
                          Convênios aceitos (serão cadastrados automaticamente na base da IA)
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {(Array.isArray(nicheAnswers.insuranceNames)
                            ? nicheAnswers.insuranceNames
                            : []
                          ).map((ins: string) => (
                            <span
                              key={ins}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-800 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300"
                            >
                              {ins}
                              <button
                                type="button"
                                onClick={() =>
                                  setNicheAnswers({
                                    ...nicheAnswers,
                                    insuranceNames: (nicheAnswers.insuranceNames || []).filter(
                                      (x: string) => x !== ins
                                    ),
                                  })
                                }
                                className="hover:text-rose-500 ml-0.5"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                        <div className="flex gap-2 max-w-md">
                          <input
                            type="text"
                            value={insuranceInput}
                            onChange={(e) => setInsuranceInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                const v = insuranceInput.trim();
                                if (!v) return;
                                const list = Array.isArray(nicheAnswers.insuranceNames)
                                  ? nicheAnswers.insuranceNames
                                  : [];
                                if (!list.includes(v)) {
                                  setNicheAnswers({ ...nicheAnswers, insuranceNames: [...list, v] });
                                }
                                setInsuranceInput('');
                              }
                            }}
                            placeholder="Adicionar convênio (ex.: SulAmérica Odonto)"
                            className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const v = insuranceInput.trim();
                              if (!v) return;
                              const list = Array.isArray(nicheAnswers.insuranceNames)
                                ? nicheAnswers.insuranceNames
                                : [];
                              if (!list.includes(v)) {
                                setNicheAnswers({ ...nicheAnswers, insuranceNames: [...list, v] });
                              }
                              setInsuranceInput('');
                            }}
                            className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700"
                          >
                            Adicionar
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          Especialidades atendidas
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {(selectedNicheMeta?.defaultSpecialties || []).map((spec) => {
                            const active =
                              Array.isArray(nicheAnswers.specialties) &&
                              nicheAnswers.specialties.includes(spec);
                            return (
                              <button
                                key={spec}
                                type="button"
                                onClick={() => toggleNicheChip('specialties', spec)}
                                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                                  active
                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {spec}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Retorno preventivo recomendado (meses)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={24}
                          value={nicheAnswers.returnCycleMonths ?? 6}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              returnCycleMonths: Number(e.target.value) || 6,
                            })
                          }
                          className="w-32 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-indigo-200/50 dark:border-indigo-900/50">
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.acceptsChildren)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, acceptsChildren: e.target.checked })
                          }
                        />
                        Atende crianças / Odontopediatria
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.offersOnSiteImaging)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, offersOnSiteImaging: e.target.checked })
                          }
                        />
                        Faz raio-X / tomografia no local
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.offersSedation)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, offersSedation: e.target.checked })
                          }
                        />
                        Oferece sedação / óxido nitroso
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={nicheAnswers.acceptsSameDayUrgency !== false}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, acceptsSameDayUrgency: e.target.checked })
                          }
                        />
                        Encaixe de urgência / dor no dia
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Idade mínima atendida (opcional)
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.minPatientAge || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, minPatientAge: e.target.value })
                          }
                          placeholder="Ex.: A partir de 6 anos / Somente adultos"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Política de avaliação p/ orçamento presencial
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.inPersonQuoteEvalPolicy || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, inPersonQuoteEvalPolicy: e.target.value })
                          }
                          placeholder="Ex.: Avaliação 3D R$ 250 abatida no tratamento"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Protocolo para gestantes / lactantes
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.pregnancyProtocol || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, pregnancyProtocol: e.target.value })
                          }
                          placeholder="Ex.: Limpeza liberada no 2º tri; clareamento contraindicado"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {businessNiche === 'ESTETICA' && (
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.offersPackages)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, offersPackages: e.target.checked })
                          }
                        />
                        Trabalha com pacotes / sessões
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.requiresPreEvaluation)}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              requiresPreEvaluation: e.target.checked,
                            })
                          }
                        />
                        Exige avaliação prévia em injetáveis
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={nicheAnswers.servesMen !== false}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, servesMen: e.target.checked })
                          }
                        />
                        Atende público masculino
                      </label>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Manutenção média (dias)
                        </label>
                        <input
                          type="number"
                          min={7}
                          max={365}
                          value={nicheAnswers.defaultMaintenanceDays ?? 30}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              defaultMaintenanceDays: Number(e.target.value) || 30,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Política da avaliação estética
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.evaluationFeePolicy || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, evaluationFeePolicy: e.target.value })
                          }
                          placeholder="Ex.: Cortesia ou R$ 100 abatidos no pacote"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Retoque / revisão pós-procedimento
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.retouchIncludedNote || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, retouchIncludedNote: e.target.value })
                          }
                          placeholder="Ex.: Revisão de Botox inclusa em 15 dias"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Validade dos pacotes (meses)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={24}
                          value={nicheAnswers.packageValidityMonths ?? 6}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              packageValidityMonths: Number(e.target.value) || 6,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Orientações / contraindicações básicas para triagem da IA
                      </label>
                      <textarea
                        rows={2}
                        value={nicheAnswers.contraindicationsNote || ''}
                        onChange={(e) =>
                          setNicheAnswers({ ...nicheAnswers, contraindicationsNote: e.target.value })
                        }
                        placeholder="Ex.: Gestantes, lactantes ou uso de ácidos..."
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  </div>
                )}

                {businessNiche === 'OTICA' && (
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.offersEyeExam)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, offersEyeExam: e.target.checked })
                          }
                        />
                        Realiza exame de vista / optometria
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={nicheAnswers.acceptsWhatsAppPrescriptionPhoto !== false}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              acceptsWhatsAppPrescriptionPhoto: e.target.checked,
                            })
                          }
                        />
                        Aceita foto da receita pelo WhatsApp
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={nicheAnswers.mountsInClientFrame !== false}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              mountsInClientFrame: e.target.checked,
                            })
                          }
                        />
                        Monta lentes na armação do cliente
                      </label>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Validade receita (meses)
                        </label>
                        <input
                          type="number"
                          min={3}
                          max={36}
                          value={nicheAnswers.prescriptionValidityMonths ?? 12}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              prescriptionValidityMonths: Number(e.target.value) || 12,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Visão simples (dias úteis)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={nicheAnswers.simpleLensDays ?? 3}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              simpleLensDays: Number(e.target.value) || 3,
                              deliveryEstimateDays: Number(e.target.value) || 5,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Multifocal (dias úteis)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={nicheAnswers.multifocalLensDays ?? 7}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              multifocalLensDays: Number(e.target.value) || 7,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Garantia (dias)
                        </label>
                        <input
                          type="number"
                          min={30}
                          max={730}
                          value={nicheAnswers.warrantyDays ?? 90}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              warrantyDays: Number(e.target.value) || 90,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Adaptação lente (dias)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={90}
                          value={nicheAnswers.adaptationPeriodDays ?? 30}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              adaptationPeriodDays: Number(e.target.value) || 30,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Entrega / Retirada
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.deliveryOptions || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, deliveryOptions: e.target.value })
                          }
                          placeholder="Ex.: Retirada na loja, Motoboy SP e Correios"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Marcas e laboratórios parceiros
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.brandsAndLabs || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, brandsAndLabs: e.target.value })
                          }
                          placeholder="Ex.: Varilux, Zeiss, Hoya, Ray-Ban, Oakley"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Política de troca / garantia estendida
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.exchangePolicy || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, exchangePolicy: e.target.value })
                          }
                          placeholder="Ex.: 7 dias p/ armação sem uso; lente sob medida não troca"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Tipos de lentes trabalhados
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          'Visão Simples',
                          'Multifocal',
                          'Antirreflexo',
                          'Filtro Azul',
                          'Fotossensível',
                          'Lentes de Contato',
                        ].map((lens) => {
                          const active =
                            Array.isArray(nicheAnswers.lensTypes) &&
                            nicheAnswers.lensTypes.includes(lens);
                          return (
                            <button
                              key={lens}
                              type="button"
                              onClick={() => toggleNicheChip('lensTypes', lens)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                active
                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {lens}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {businessNiche === 'MECANICA' && (
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Troca de óleo (meses)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={24}
                          value={nicheAnswers.oilChangeIntervalMonths ?? 6}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              oilChangeIntervalMonths: Number(e.target.value) || 6,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Troca de óleo (km)
                        </label>
                        <input
                          type="number"
                          step={1000}
                          min={1000}
                          value={nicheAnswers.oilChangeIntervalKm ?? 10000}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              oilChangeIntervalKm: Number(e.target.value) || 10000,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Garantia padrão (dias)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={365}
                          value={nicheAnswers.warrantyDays ?? 90}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              warrantyDays: Number(e.target.value) || 90,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Validade orçamento (dias)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={nicheAnswers.quoteValidityDays ?? 7}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              quoteValidityDays: Number(e.target.value) || 7,
                            })
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.offersPickupDelivery)}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              offersPickupDelivery: e.target.checked,
                            })
                          }
                        />
                        Leva e traz
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.hasTowTruck)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, hasTowTruck: e.target.checked })
                          }
                        />
                        Tem guincho próprio
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.acceptsClientParts)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, acceptsClientParts: e.target.checked })
                          }
                        />
                        Aceita peças do cliente
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={nicheAnswers.preservesFactoryWarranty !== false}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              preservesFactoryWarranty: e.target.checked,
                            })
                          }
                        />
                        Carimba manual / NF
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.acceptsInsurers)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, acceptsInsurers: e.target.checked })
                          }
                        />
                        Atende seguradoras/frotas
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Origem das peças
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.partsOrigin || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, partsOrigin: e.target.value })
                          }
                          placeholder="Ex.: Peças originais ou 1ª linha com NF"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Contato do guincho (próprio ou parceiro)
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.towTruckContact || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, towTruckContact: e.target.value })
                          }
                          placeholder="Ex.: Guincho Parceiro 24h (11) 98888-7777"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Política de diagnóstico / scanner
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.diagnosticFeePolicy || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, diagnosticFeePolicy: e.target.value })
                          }
                          placeholder="Ex.: R$ 150 (abatido se aprovar o serviço)"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>

                    {Boolean(nicheAnswers.acceptsInsurers) && (
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Seguradoras / frotas credenciadas
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.insurerNames || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, insurerNames: e.target.value })
                          }
                          placeholder="Ex.: Porto Seguro, Azul Seguros, Localiza Frotas"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    )}

                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Tipos de veículos atendidos
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          'Carros de Passeio',
                          'SUVs / Pick-ups',
                          'Utilitários',
                          'Importados',
                          'Motos',
                          'Frotas',
                        ].map((vt) => {
                          const active =
                            Array.isArray(nicheAnswers.vehicleTypes) &&
                            nicheAnswers.vehicleTypes.includes(vt);
                          return (
                            <button
                              key={vt}
                              type="button"
                              onClick={() => toggleNicheChip('vehicleTypes', vt)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                active
                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {vt}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {businessNiche === 'IMOBILIARIA' && (
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={nicheAnswers.operatesSales !== false}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, operatesSales: e.target.checked })
                          }
                        />
                        Compra e Venda
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={nicheAnswers.operatesRentals !== false}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, operatesRentals: e.target.checked })
                          }
                        />
                        Locação / Aluguel
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.operatesLaunches)}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, operatesLaunches: e.target.checked })
                          }
                        />
                        Lançamentos na planta
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={nicheAnswers.supportsFgtsAndFinancing !== false}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              supportsFgtsAndFinancing: e.target.checked,
                            })
                          }
                        />
                        Assessoria FGTS e Financiamento
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          Tipos de imóveis
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {['Apartamentos', 'Casas', 'Coberturas', 'Comercial', 'Terrenos', 'Lançamentos'].map(
                            (pt) => {
                              const active =
                                Array.isArray(nicheAnswers.propertyTypes) &&
                                nicheAnswers.propertyTypes.includes(pt);
                              return (
                                <button
                                  key={pt}
                                  type="button"
                                  onClick={() => toggleNicheChip('propertyTypes', pt)}
                                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                    active
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                  }`}
                                >
                                  {pt}
                                </button>
                              );
                            }
                          )}
                        </div>
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          Garantias locatícias aceitas
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {['Fiador', 'Caução', 'Seguro-Fiança', 'Título de Capitalização', 'CredPago'].map(
                            (g) => {
                              const active =
                                Array.isArray(nicheAnswers.rentalGuarantees) &&
                                nicheAnswers.rentalGuarantees.includes(g);
                              return (
                                <button
                                  key={g}
                                  type="button"
                                  onClick={() => toggleNicheChip('rentalGuarantees', g)}
                                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                    active
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                  }`}
                                >
                                  {g}
                                </button>
                              );
                            }
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Bairros / regiões de atuação
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.servedRegions || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, servedRegions: e.target.value })
                          }
                          placeholder="Ex.: Ipanema, Leblon, Barra da Tijuca"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Bancos parceiros p/ financiamento
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.partnerBanks || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, partnerBanks: e.target.value })
                          }
                          placeholder="Ex.: Caixa, Itaú, Bradesco, Santander"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Regra para visitas
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.visitPolicy || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, visitPolicy: e.target.value })
                          }
                          placeholder="Ex.: Acompanhada por corretor com agendamento"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Documentação básica exigida (compra / locação)
                      </label>
                      <input
                        type="text"
                        value={nicheAnswers.requiredDocsNote || ''}
                        onChange={(e) =>
                          setNicheAnswers({ ...nicheAnswers, requiredDocsNote: e.target.value })
                        }
                        placeholder="Ex.: RG/CNH, CPF, comprovante de residência e renda dos últimos 3 meses"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  </div>
                )}

                {businessNiche === 'OUTROS' && (
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Áreas de atuação / especialidades
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.serviceAreas || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, serviceAreas: e.target.value })
                          }
                          placeholder="Ex.: Direito Empresarial, Tributário, Contratos, Consultoria"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Abrangência geográfica
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.serviceCoverage || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, serviceCoverage: e.target.value })
                          }
                          placeholder="Ex.: Todo o Brasil (online) e São Paulo (presencial)"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Modalidades de atendimento
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {['Presencial', 'Online / Videoconferência', 'Telefone', 'Visita Técnica'].map(
                          (mode) => {
                            const active =
                              Array.isArray(nicheAnswers.attendanceModes) &&
                              nicheAnswers.attendanceModes.includes(mode);
                            return (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => toggleNicheChip('attendanceModes', mode)}
                                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                  active
                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {mode}
                              </button>
                            );
                          }
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Política da 1ª consulta / diagnóstico
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.firstConsultationPolicy || ''}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              firstConsultationPolicy: e.target.value,
                            })
                          }
                          placeholder="Ex.: Reunião diagnóstica R$ 350 ou proposta sob consulta"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Documentos / informações recomendadas antes da reunião
                        </label>
                        <input
                          type="text"
                          value={nicheAnswers.preConsultationDocs || ''}
                          onChange={(e) =>
                            setNicheAnswers({ ...nicheAnswers, preConsultationDocs: e.target.value })
                          }
                          placeholder="Ex.: Contrato social, resumo da demanda, CNPJ"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Universal Commercial, Payment, Infrastructure & AI Context (All Niches) */}
                <div className="pt-4 mt-4 border-t border-indigo-200/70 dark:border-indigo-900/60 space-y-3 text-xs">
                  <div>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100">
                      Contexto Comercial, Pagamentos & Estrutura para a IA (WhatsApp)
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Preencha estas regras para a IA responder automaticamente sem precisar acionar um humano.
                    </p>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Formas de pagamento aceitas
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        'Pix',
                        'Cartão de Crédito',
                        'Cartão de Débito',
                        'Dinheiro',
                        'Boleto Bancário',
                        'Transferência Bancária',
                        'Financiamento Bancário',
                      ].map((pm) => {
                        const active =
                          Array.isArray(nicheAnswers.paymentMethods) &&
                          nicheAnswers.paymentMethods.includes(pm);
                        return (
                          <button
                            key={pm}
                            type="button"
                            onClick={() => toggleNicheChip('paymentMethods', pm)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                              active
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {pm}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Desconto à vista Pix (%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={50}
                        value={nicheAnswers.pixDiscountPct ?? 0}
                        onChange={(e) =>
                          setNicheAnswers({
                            ...nicheAnswers,
                            pixDiscountPct: Number(e.target.value) || 0,
                          })
                        }
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Parcelamento sem juros (x)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={24}
                        value={nicheAnswers.maxInstallments ?? 6}
                        onChange={(e) =>
                          setNicheAnswers({
                            ...nicheAnswers,
                            maxInstallments: Number(e.target.value) || 0,
                          })
                        }
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Parcela mínima (R$)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={10}
                        value={nicheAnswers.minInstallmentAmount ?? 0}
                        onChange={(e) =>
                          setNicheAnswers({
                            ...nicheAnswers,
                            minInstallmentAmount: Number(e.target.value) || 0,
                          })
                        }
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div className="flex flex-col justify-center gap-1.5 pt-3">
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.issuesInvoiceForReimbursement)}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              issuesInvoiceForReimbursement: e.target.checked,
                            })
                          }
                        />
                        Emite NF / Recibo
                      </label>
                      <label className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(nicheAnswers.requiresBookingDeposit)}
                          onChange={(e) =>
                            setNicheAnswers({
                              ...nicheAnswers,
                              requiresBookingDeposit: e.target.checked,
                            })
                          }
                        />
                        Exige sinal p/ agendar
                      </label>
                    </div>
                  </div>

                  {Boolean(nicheAnswers.requiresBookingDeposit) && (
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Regra do sinal para agendamento
                      </label>
                      <input
                        type="text"
                        value={nicheAnswers.bookingDepositRule || ''}
                        onChange={(e) =>
                          setNicheAnswers({ ...nicheAnswers, bookingDepositRule: e.target.value })
                        }
                        placeholder="Ex.: Sinal de R$ 50 via Pix abatido do atendimento"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Política de cancelamento / atrasos
                      </label>
                      <input
                        type="text"
                        value={nicheAnswers.cancellationPolicyNote || ''}
                        onChange={(e) =>
                          setNicheAnswers({
                            ...nicheAnswers,
                            cancellationPolicyNote: e.target.value,
                          })
                        }
                        placeholder="Ex.: Sem multa com 2h de aviso; tolerância 15 min"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Estacionamento / referência
                      </label>
                      <input
                        type="text"
                        value={nicheAnswers.parkingInfo || ''}
                        onChange={(e) =>
                          setNicheAnswers({ ...nicheAnswers, parkingInfo: e.target.value })
                        }
                        placeholder="Ex.: Manobrista cortesia ou convênio estacionamento ao lado"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Acessibilidade (elevador / rampa)
                      </label>
                      <input
                        type="text"
                        value={nicheAnswers.accessibilityInfo || ''}
                        onChange={(e) =>
                          setNicheAnswers({ ...nicheAnswers, accessibilityInfo: e.target.value })
                        }
                        placeholder="Ex.: Prédio com elevador, rampa e banheiro PCD"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Orientações extras / FAQ livre para a IA (opcional)
                    </label>
                    <textarea
                      rows={2}
                      value={nicheAnswers.extraFaqForAI || ''}
                      onChange={(e) =>
                        setNicheAnswers({ ...nicheAnswers, extraFaqForAI: e.target.value })
                      }
                      placeholder="Inclua aqui qualquer detalhe especial que clientes costumam perguntar no WhatsApp..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: UNIDADES & HORÁRIOS (COM CEP E FERIADOS) */}
          {step === 2 && (
            <div className="space-y-5">
              <div className="sticky top-0 z-20 -mx-5 sm:-mx-6 px-5 sm:px-6 py-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    2. Unidades, Endereço (CEP), Horários e Feriados
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Consulte o endereço pelo CEP, configure horários por dia da semana e defina feriados por unidade.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!canTriggerAdd()) return;
                    const newKey = uid('unit');
                    setUnits((prev) => [
                      ...prev,
                      {
                        tempKey: newKey,
                        name: `Unidade ${prev.length + 1}`,
                        address: '',
                        cep: '',
                        street: '',
                        number: '',
                        complement: '',
                        neighborhood: '',
                        city: '',
                        state: '',
                        phone: whatsappNumber || '',
                        businessHours: cloneHours(selectedNicheMeta?.defaultBusinessHours),
                        holidays: [],
                      },
                    ]);
                    focusAndHighlightItem(`unit-card-${newKey}`, newKey);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar Unidade
                </button>
              </div>

              <div className="space-y-4">
                {units.map((unit, idx) => {
                  const cepLoading = Boolean(cepLoadingByKey[unit.tempKey]);
                  const cepFb = cepFeedbackByKey[unit.tempKey];
                  const holForm = holidayFormByKey[unit.tempKey] || {
                    date: '',
                    name: '',
                    isOpen: false,
                    open: '09:00',
                    close: '13:00',
                  };
                  const isHighlighted = highlightedItemKey === unit.tempKey;

                  const patchUnit = (patch: Partial<UnitDraft>) =>
                    setUnits((prev) =>
                      prev.map((u) => (u.tempKey === unit.tempKey ? { ...u, ...patch } : u))
                    );

                  return (
                    <div
                      id={`unit-card-${unit.tempKey}`}
                      key={unit.tempKey}
                      className={`rounded-xl border p-4 space-y-4 transition-all ${
                        isHighlighted
                          ? 'border-indigo-500 ring-2 ring-indigo-500/40 bg-indigo-50/40 dark:bg-indigo-950/30'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider">
                          Unidade #{idx + 1}
                        </span>
                        {units.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setUnits((prev) => prev.filter((u) => u.tempKey !== unit.tempKey))
                            }
                            className="inline-flex items-center gap-1 text-xs text-rose-500 hover:text-rose-600 font-medium"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Remover
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                        <div>
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            Nome da Unidade *
                          </label>
                          <input
                            type="text"
                            value={unit.name}
                            onChange={(e) => patchUnit({ name: e.target.value })}
                            placeholder="Ex.: Unidade Centro"
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            Telefone / WhatsApp
                          </label>
                          <input
                            type="text"
                            value={unit.phone}
                            onChange={(e) => patchUnit({ phone: e.target.value })}
                            placeholder="+55 (11) 99999-0000"
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            CEP (preenchimento automático)
                          </label>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={9}
                              value={unit.cep}
                              onChange={(e) => {
                                const digits = e.target.value.replace(/\D/g, '').slice(0, 8);
                                const formatted =
                                  digits.length > 5
                                    ? `${digits.slice(0, 5)}-${digits.slice(5)}`
                                    : digits;
                                patchUnit({ cep: formatted });
                                if (digits.length === 8) {
                                  handleLookupUnitCep(unit.tempKey, digits);
                                }
                              }}
                              placeholder="01310-100"
                              className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                            />
                            <button
                              type="button"
                              disabled={cepLoading}
                              onClick={() => handleLookupUnitCep(unit.tempKey, unit.cep)}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 dark:bg-indigo-600 hover:bg-slate-900 dark:hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold shrink-0"
                            >
                              {cepLoading ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Search className="w-3.5 h-3.5" />
                              )}
                              Buscar
                            </button>
                          </div>
                        </div>
                      </div>

                      {cepFb && (
                        <div
                          className={`px-3 py-2 rounded-lg text-[11px] font-medium flex items-center gap-1.5 ${
                            cepFb.type === 'ok'
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900/60'
                              : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60'
                          }`}
                        >
                          <MapPin className="w-3.5 h-3.5 shrink-0" />
                          <span>{cepFb.text}</span>
                        </div>
                      )}

                      {/* Structured Address Fields (editable manually at any time) */}
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs">
                        <div className="sm:col-span-5">
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            Rua / Logradouro
                          </label>
                          <input
                            type="text"
                            value={unit.street}
                            onChange={(e) => patchUnit({ street: e.target.value })}
                            placeholder="Av. Paulista"
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            Número
                          </label>
                          <input
                            type="text"
                            value={unit.number}
                            onChange={(e) => patchUnit({ number: e.target.value })}
                            placeholder="1000"
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                        <div className="sm:col-span-5">
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            Complemento
                          </label>
                          <input
                            type="text"
                            value={unit.complement}
                            onChange={(e) => patchUnit({ complement: e.target.value })}
                            placeholder="Sala 12, Galpão B..."
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                        <div className="sm:col-span-5">
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            Bairro
                          </label>
                          <input
                            type="text"
                            value={unit.neighborhood}
                            onChange={(e) => patchUnit({ neighborhood: e.target.value })}
                            placeholder="Bela Vista"
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                        <div className="sm:col-span-5">
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            Cidade
                          </label>
                          <input
                            type="text"
                            value={unit.city}
                            onChange={(e) => patchUnit({ city: e.target.value })}
                            placeholder="São Paulo"
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            UF
                          </label>
                          <input
                            type="text"
                            maxLength={2}
                            value={unit.state}
                            onChange={(e) =>
                              patchUnit({ state: e.target.value.toUpperCase().slice(0, 2) })
                            }
                            placeholder="SP"
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 uppercase"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-indigo-500" />
                            Horário de Funcionamento desta Unidade
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              patchUnit({
                                businessHours: cloneHours(selectedNicheMeta?.defaultBusinessHours),
                              })
                            }
                            className="text-[11px] font-semibold text-indigo-600 hover:underline"
                          >
                            Aplicar padrão do nicho
                          </button>
                        </div>
                        <HoursGridEditor
                          hours={unit.businessHours}
                          onChange={(nextHours) => patchUnit({ businessHours: nextHours })}
                        />
                      </div>

                      {/* Feriados por Unidade (Aberta com horário especial ou Fechada) */}
                      <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 space-y-2.5 text-xs">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
                          <CalendarOff className="w-3.5 h-3.5 text-amber-500" />
                          <span>Feriados e Horários Especiais desta Unidade (IA e Agenda respeitam automaticamente)</span>
                        </div>

                        {unit.holidays.length > 0 && (
                          <div className="space-y-1.5">
                            {unit.holidays.map((hol, hIdx) => (
                              <div
                                key={hol.id || `${hol.date}-${hIdx}`}
                                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                                    {hol.date.split('-').reverse().join('/')}
                                  </span>
                                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                                    {hol.name}
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                      hol.isOpen
                                        ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                                    }`}
                                  >
                                    {hol.isOpen
                                      ? `Aberta (${hol.open || '09:00'} – ${hol.close || '13:00'})`
                                      : 'Fechada (sem horários)'}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    patchUnit({
                                      holidays: unit.holidays.filter((_, idxRm) => idxRm !== hIdx),
                                    })
                                  }
                                  className="text-slate-400 hover:text-rose-500"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-dashed border-slate-300 dark:border-slate-700">
                          <input
                            type="date"
                            value={holForm.date}
                            onChange={(e) =>
                              setHolidayFormByKey((prev) => ({
                                ...prev,
                                [unit.tempKey]: { ...holForm, date: e.target.value },
                              }))
                            }
                            className="sm:col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                          />
                          <input
                            type="text"
                            value={holForm.name}
                            onChange={(e) =>
                              setHolidayFormByKey((prev) => ({
                                ...prev,
                                [unit.tempKey]: { ...holForm, name: e.target.value },
                              }))
                            }
                            placeholder="Nome do feriado (ex.: Natal)"
                            className="sm:col-span-3 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                          />
                          <select
                            value={holForm.isOpen ? 'open' : 'closed'}
                            onChange={(e) =>
                              setHolidayFormByKey((prev) => ({
                                ...prev,
                                [unit.tempKey]: { ...holForm, isOpen: e.target.value === 'open' },
                              }))
                            }
                            className="sm:col-span-2 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                          >
                            <option value="closed">Fechada</option>
                            <option value="open">Horário especial</option>
                          </select>
                          {holForm.isOpen ? (
                            <div className="sm:col-span-2 flex items-center gap-1">
                              <input
                                type="time"
                                value={holForm.open}
                                onChange={(e) =>
                                  setHolidayFormByKey((prev) => ({
                                    ...prev,
                                    [unit.tempKey]: { ...holForm, open: e.target.value },
                                  }))
                                }
                                className="w-1/2 px-1 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px]"
                              />
                              <input
                                type="time"
                                value={holForm.close}
                                onChange={(e) =>
                                  setHolidayFormByKey((prev) => ({
                                    ...prev,
                                    [unit.tempKey]: { ...holForm, close: e.target.value },
                                  }))
                                }
                                className="w-1/2 px-1 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px]"
                              />
                            </div>
                          ) : (
                            <span className="sm:col-span-2 text-[11px] text-slate-400">
                              Dia bloqueado
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              if (!holForm.date || holForm.name.trim().length < 2) {
                                setError('Informe a data e o nome do feriado antes de adicionar.');
                                return;
                              }
                              setError(null);
                              const nextHol: UnitHoliday = {
                                id: uid('hol'),
                                date: holForm.date,
                                name: holForm.name.trim(),
                                isOpen: holForm.isOpen,
                                ...(holForm.isOpen
                                  ? { open: holForm.open || '09:00', close: holForm.close || '13:00' }
                                  : {}),
                              };
                              patchUnit({
                                holidays: [
                                  ...unit.holidays.filter((h) => h.date !== holForm.date),
                                  nextHol,
                                ].sort((a, b) => a.date.localeCompare(b.date)),
                              });
                              setHolidayFormByKey((prev) => ({
                                ...prev,
                                [unit.tempKey]: {
                                  date: '',
                                  name: '',
                                  isOpen: false,
                                  open: '09:00',
                                  close: '13:00',
                                },
                              }));
                            }}
                            className="sm:col-span-2 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                          >
                            + Feriado
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 3: SERVIÇOS */}
          {step === 3 && (
            <div className="space-y-5">
              <div className="sticky top-0 z-20 -mx-5 sm:-mx-6 px-5 sm:px-6 py-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    3. Catálogo de Serviços ({selectedNicheMeta?.shortLabel})
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    A IA oferece somente os serviços cadastrados abaixo. Para orçamento presencial, o valor será sempre exibido como "Sob consulta".
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {selectedNicheMeta?.suggestedServices?.length ? (
                    <button
                      type="button"
                      onClick={() => {
                        const existingNames = new Set(services.map((s) => s.name.toLowerCase()));
                        const extras = selectedNicheMeta.suggestedServices
                          .filter((tpl) => !existingNames.has(tpl.name.toLowerCase()))
                          .map((tpl) => ({ tempKey: uid('svc'), ...tpl }));
                        if (extras.length > 0) {
                          setServices((prev) => [...prev, ...extras]);
                          focusAndHighlightItem(`svc-card-${extras[0].tempKey}`, extras[0].tempKey);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs font-semibold hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      Carregar sugestões do nicho
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      if (!canTriggerAdd()) return;
                      const newKey = uid('svc');
                      setServices((prev) => [
                        ...prev,
                        {
                          tempKey: newKey,
                          name: '',
                          category: selectedNicheMeta?.shortLabel || 'Geral',
                          description: '',
                          durationMinutes: 45,
                          bufferMinutes: 10,
                          price: 0,
                          requiresInPersonQuote: false,
                          color: PROF_COLORS[prev.length % PROF_COLORS.length],
                        },
                      ]);
                      focusAndHighlightItem(`svc-card-${newKey}`, newKey);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 shadow-xs"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Novo Serviço
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                {services.map((svc, idx) => (
                  <div
                    id={`svc-card-${svc.tempKey}`}
                    key={svc.tempKey}
                    className={`rounded-xl border p-4 space-y-3 text-xs transition-all ${
                      highlightedItemKey === svc.tempKey
                        ? 'border-indigo-500 ring-2 ring-indigo-500/40 bg-indigo-50/40 dark:bg-indigo-950/30'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-600 dark:text-slate-300">
                        Serviço #{idx + 1}
                      </span>
                      {services.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setServices((prev) => prev.filter((s) => s.tempKey !== svc.tempKey))
                          }
                          className="text-rose-500 hover:text-rose-600 inline-flex items-center gap-1 font-medium"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remover
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <div className="sm:col-span-4">
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Nome do Serviço *
                        </label>
                        <input
                          type="text"
                          value={svc.name}
                          onChange={(e) =>
                            setServices((prev) =>
                              prev.map((s) =>
                                s.tempKey === svc.tempKey ? { ...s, name: e.target.value } : s
                              )
                            )
                          }
                          placeholder={
                            businessNiche === 'IMOBILIARIA'
                              ? 'Ex.: Visita Guiada ao Imóvel'
                              : businessNiche === 'MECANICA'
                                ? 'Ex.: Revisão Preventiva Completa'
                                : businessNiche === 'OTICA'
                                  ? 'Ex.: Exame de Vista / Ajuste de Armação'
                                  : businessNiche === 'ESTETICA'
                                    ? 'Ex.: Limpeza de Pele Profunda'
                                    : 'Ex.: Consulta / Avaliação'
                          }
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Categoria
                        </label>
                        <input
                          type="text"
                          value={svc.category}
                          onChange={(e) =>
                            setServices((prev) =>
                              prev.map((s) =>
                                s.tempKey === svc.tempKey ? { ...s, category: e.target.value } : s
                              )
                            )
                          }
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Duração (min) *
                        </label>
                        <input
                          type="number"
                          min={5}
                          max={480}
                          value={svc.durationMinutes}
                          onChange={(e) =>
                            setServices((prev) =>
                              prev.map((s) =>
                                s.tempKey === svc.tempKey
                                  ? { ...s, durationMinutes: Number(e.target.value) || 30 }
                                  : s
                              )
                            )
                          }
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Valor (R$)
                        </label>
                        <div className="space-y-1.5">
                          {svc.requiresInPersonQuote ? (
                            <div className="w-full px-3 py-2 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 font-semibold">
                              Sob consulta (orçamento presencial)
                            </div>
                          ) : (
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              value={svc.price}
                              onChange={(e) =>
                                setServices((prev) =>
                                  prev.map((s) =>
                                    s.tempKey === svc.tempKey
                                      ? { ...s, price: Number(e.target.value) || 0 }
                                      : s
                                  )
                                )
                              }
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            />
                          )}
                          <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={svc.requiresInPersonQuote}
                              onChange={(e) =>
                                setServices((prev) =>
                                  prev.map((s) =>
                                    s.tempKey === svc.tempKey
                                      ? { ...s, requiresInPersonQuote: e.target.checked }
                                      : s
                                  )
                                )
                              }
                            />
                            Orçamento presencial (sob consulta)
                          </label>
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Descrição curta (usada pela IA para explicar o serviço ao cliente)
                      </label>
                      <input
                        type="text"
                        value={svc.description}
                        onChange={(e) =>
                          setServices((prev) =>
                            prev.map((s) =>
                              s.tempKey === svc.tempKey ? { ...s, description: e.target.value } : s
                            )
                          )
                        }
                        placeholder="Resumo objetivo do procedimento ou serviço"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* STEP 4: PROFISSIONAIS × SERVIÇOS × UNIDADES × HORÁRIOS + CONTAS DE ACESSO */}
          {step === 4 && (
            <div className="space-y-5">
              <div className="sticky top-0 z-20 -mx-5 sm:-mx-6 px-5 sm:px-6 py-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    4. Profissionais, Serviços, Horários e Contas de Acesso
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Defina a especialidade principal, selecione todos ou apenas os serviços que cada profissional executa e gerencie as contas individuais abaixo.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!canTriggerAdd()) return;
                    const newKey = uid('prof');
                    setProfessionals((prev) => [
                      ...prev,
                      {
                        tempKey: newKey,
                        name: '',
                        specialty:
                          selectedNicheMeta?.defaultSpecialties?.[
                            prev.length % (selectedNicheMeta?.defaultSpecialties?.length || 1)
                          ] || 'Especialista',
                        email: '',
                        phone: '',
                        color: PROF_COLORS[prev.length % PROF_COLORS.length],
                        serviceKeys: services.map((s) => s.tempKey),
                        unitSchedules: units[0]
                          ? [
                              {
                                unitKey: units[0].tempKey,
                                workingHours: cloneHours(units[0].businessHours),
                              },
                            ]
                          : [],
                      },
                    ]);
                    focusAndHighlightItem(`prof-card-${newKey}`, newKey);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar Profissional
                </button>
              </div>

              <div className="space-y-5">
                {professionals.map((prof, idx) => (
                  <div
                    id={`prof-card-${prof.tempKey}`}
                    key={prof.tempKey}
                    className={`rounded-xl border p-4 space-y-4 text-xs transition-all ${
                      highlightedItemKey === prof.tempKey
                        ? 'border-indigo-500 ring-2 ring-indigo-500/40 bg-indigo-50/40 dark:bg-indigo-950/30'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-3 h-3 rounded-full"
                          style={{ backgroundColor: prof.color }}
                        />
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          Profissional #{idx + 1}
                        </span>
                      </div>
                      {professionals.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setProfessionals((prev) =>
                              prev.filter((p) => p.tempKey !== prof.tempKey)
                            )
                          }
                          className="text-rose-500 hover:text-rose-600 inline-flex items-center gap-1 font-medium"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remover
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Nome Completo *
                        </label>
                        <input
                          type="text"
                          value={prof.name}
                          onChange={(e) =>
                            setProfessionals((prev) =>
                              prev.map((p) =>
                                p.tempKey === prof.tempKey ? { ...p, name: e.target.value } : p
                              )
                            )
                          }
                          placeholder="Ex.: Dra. Marina Lopes"
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Especialidade principal *
                        </label>
                        <input
                          type="text"
                          list={`specs-${prof.tempKey}`}
                          value={prof.specialty}
                          onChange={(e) =>
                            setProfessionals((prev) =>
                              prev.map((p) =>
                                p.tempKey === prof.tempKey ? { ...p, specialty: e.target.value } : p
                              )
                            )
                          }
                          placeholder="Ex.: Odontologia Estética"
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                        <datalist id={`specs-${prof.tempKey}`}>
                          {(selectedNicheMeta?.defaultSpecialties || []).map((sp) => (
                            <option key={sp} value={sp} />
                          ))}
                        </datalist>
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Telefone / E-mail (opcional)
                        </label>
                        <input
                          type="text"
                          value={prof.phone}
                          onChange={(e) =>
                            setProfessionals((prev) =>
                              prev.map((p) =>
                                p.tempKey === prof.tempKey ? { ...p, phone: e.target.value } : p
                              )
                            )
                          }
                          placeholder="+55 (11) 99999-0000"
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>

                    {/* Linked Services */}
                    <div className="space-y-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700 dark:text-slate-300">
                          Serviços que executa *
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setProfessionals((prev) =>
                              prev.map((p) =>
                                p.tempKey === prof.tempKey
                                  ? { ...p, serviceKeys: services.map((s) => s.tempKey) }
                                  : p
                              )
                            )
                          }
                          className="text-[11px] font-semibold text-indigo-600 hover:underline"
                        >
                          Selecionar todos
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {services.map((svc) => {
                          const checked = prof.serviceKeys.includes(svc.tempKey);
                          return (
                            <button
                              key={svc.tempKey}
                              type="button"
                              onClick={() =>
                                setProfessionals((prev) =>
                                  prev.map((p) => {
                                    if (p.tempKey !== prof.tempKey) return p;
                                    const nextKeys = checked
                                      ? p.serviceKeys.filter((k) => k !== svc.tempKey)
                                      : [...p.serviceKeys, svc.tempKey];
                                    return { ...p, serviceKeys: nextKeys };
                                  })
                                )
                              }
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                                checked
                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {checked && <Check className="w-3 h-3" />}
                              {svc.name || 'Serviço sem nome'}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Multi-Unit Schedules */}
                    <div className="space-y-3 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                      <span className="block font-semibold text-slate-700 dark:text-slate-300">
                        Unidades onde atende e horários por local *
                      </span>
                      <div className="space-y-3">
                        {units.map((u) => {
                          const existingSchedule = prof.unitSchedules.find(
                            (us) => us.unitKey === u.tempKey
                          );
                          const isAssigned = Boolean(existingSchedule);
                          return (
                            <div
                              key={u.tempKey}
                              className={`rounded-xl border p-3 space-y-2.5 ${
                                isAssigned
                                  ? 'border-indigo-200 dark:border-indigo-900/70 bg-white dark:bg-slate-900'
                                  : 'border-slate-200 dark:border-slate-800 bg-slate-100/50 dark:bg-slate-900/40'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <label className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-100 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={isAssigned}
                                    onChange={(e) => {
                                      setProfessionals((prev) =>
                                        prev.map((p) => {
                                          if (p.tempKey !== prof.tempKey) return p;
                                          if (e.target.checked) {
                                            return {
                                              ...p,
                                              unitSchedules: [
                                                ...p.unitSchedules,
                                                {
                                                  unitKey: u.tempKey,
                                                  workingHours: cloneHours(u.businessHours),
                                                },
                                              ],
                                            };
                                          }
                                          return {
                                            ...p,
                                            unitSchedules: p.unitSchedules.filter(
                                              (us) => us.unitKey !== u.tempKey
                                            ),
                                          };
                                        })
                                      );
                                    }}
                                  />
                                  <Building2 className="w-3.5 h-3.5 text-indigo-500" />
                                  <span>{u.name || 'Unidade'}</span>
                                  {u.address && (
                                    <span className="text-[11px] font-normal text-slate-400">
                                      ({u.address})
                                    </span>
                                  )}
                                </label>

                                {isAssigned && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setProfessionals((prev) =>
                                        prev.map((p) =>
                                          p.tempKey === prof.tempKey
                                            ? {
                                                ...p,
                                                unitSchedules: p.unitSchedules.map((us) =>
                                                  us.unitKey === u.tempKey
                                                    ? {
                                                        ...us,
                                                        workingHours: cloneHours(u.businessHours),
                                                      }
                                                    : us
                                                ),
                                              }
                                            : p
                                        )
                                      )
                                    }
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:underline"
                                  >
                                    <Copy className="w-3 h-3" />
                                    Copiar horários da unidade
                                  </button>
                                )}
                              </div>

                              {isAssigned && existingSchedule && (
                                <HoursGridEditor
                                  compact
                                  hours={existingSchedule.workingHours}
                                  onChange={(nextHours) =>
                                    setProfessionals((prev) =>
                                      prev.map((p) =>
                                        p.tempKey === prof.tempKey
                                          ? {
                                              ...p,
                                              unitSchedules: p.unitSchedules.map((us) =>
                                                us.unitKey === u.tempKey
                                                  ? { ...us, workingHours: nextHours }
                                                  : us
                                              ),
                                            }
                                          : p
                                      )
                                    )
                                  }
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {!mandatory && <TeamAccountsPanel professionals={professionals} />}
            </div>
          )}

          {/* STEP 5: REVISÃO & ATIVAÇÃO */}
          {step === 5 && (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  5. Revisão Final — Agenda + IA Prontas para Atender
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Confira o vínculo completo antes de ativar. Tudo será gravado automaticamente na Agenda e no perfil da IA.
                </p>
              </div>

              {validationIssues.length > 0 ? (
                <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-2">
                  <p className="text-xs font-bold text-amber-800 dark:text-amber-300">
                    Pendências obrigatórias antes de concluir ({validationIssues.length}):
                  </p>
                  <ul className="space-y-1.5 text-xs text-amber-800 dark:text-amber-200">
                    {validationIssues.map((issue, i) => (
                      <li key={i} className="flex items-center justify-between gap-2">
                        <span>• {issue.message}</span>
                        <button
                          type="button"
                          onClick={() => setStep(issue.step)}
                          className="text-indigo-600 dark:text-indigo-400 font-semibold underline shrink-0"
                        >
                          Corrigir (Passo {issue.step})
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 flex items-center gap-2.5 text-xs text-emerald-800 dark:text-emerald-200 font-medium">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    Todos os dados obrigatórios estão validados! Clique em{' '}
                    <strong>
                      {mandatory
                        ? 'Concluir Configuração Inicial e Ativar Agenda + IA'
                        : 'Salvar Configurações da Empresa'}
                    </strong>{' '}
                    para sincronizar a Agenda e a IA.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase text-slate-400">Empresa & Nicho</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-white">{companyName}</p>
                  <p className="text-indigo-600 dark:text-indigo-400 font-semibold">
                    {selectedNicheMeta?.label}
                  </p>
                  <p className="text-slate-500">
                    IA: {agentName} ({agentTone})
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase text-slate-400">
                    Unidades ({units.length})
                  </p>
                  {units.map((u) => (
                    <div key={u.tempKey} className="pb-1 border-b last:border-b-0 border-slate-100 dark:border-slate-800">
                      <p className="font-semibold text-slate-800 dark:text-slate-100">{u.name}</p>
                      <p className="text-[11px] text-slate-500">{summarizeHours(u.businessHours)}</p>
                    </div>
                  ))}
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase text-slate-400">
                    Serviços ({services.length})
                  </p>
                  {services.map((s) => (
                    <div key={s.tempKey} className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {s.name} ({s.durationMinutes}m)
                      </span>
                      <span className="text-[11px] text-slate-500 shrink-0">
                        {formatServicePrice(s.price, s.requiresInPersonQuote)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Matrix: Professionals x Services x Units x Hours */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
                <p className="font-bold text-slate-900 dark:text-white">
                  Vínculo Profissional × Serviço × Unidade & Horário ({professionals.length})
                </p>
                <div className="space-y-2.5">
                  {professionals.map((p) => {
                    const pSvcs = services
                      .filter((s) => p.serviceKeys.includes(s.tempKey))
                      .map((s) => s.name);
                    return (
                      <div
                        key={p.tempKey}
                        className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3 space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-900 dark:text-white">
                            {p.name}{' '}
                            <span className="font-normal text-slate-500">({p.specialty})</span>
                          </span>
                          <span className="text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold">
                            Serviços: {pSvcs.join(', ') || 'Nenhum'}
                          </span>
                        </div>
                        <div className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                          {p.unitSchedules.map((us) => {
                            const unitObj = units.find((u) => u.tempKey === us.unitKey);
                            return (
                              <p key={us.unitKey}>
                                • <strong>{unitObj?.name || 'Unidade'}:</strong>{' '}
                                {summarizeHours(us.workingHours)}
                              </p>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Footer Navigation */}
          <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              disabled={step === 1 || submitting}
              onClick={handlePrevStep}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <ArrowLeft className="w-4 h-4" />
              Voltar
            </button>

            {step < 5 ? (
              <button
                type="button"
                onClick={handleNextStep}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs"
              >
                Avançar
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting || validationIssues.length > 0}
                onClick={handleComplete}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Salvando na Agenda e IA...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    {mandatory
                      ? 'Concluir Configuração Inicial e Ativar Agenda + IA'
                      : 'Salvar Configurações da Empresa'}
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
