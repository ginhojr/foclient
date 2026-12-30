import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  CreditCard,
  Eye,
  EyeOff,
  HeartPulse,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  User,
  Wrench,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';
import { BusinessNiche } from '../../types/foclient';
import { formatBRL } from '../../utils/foclientLogic';
import {
  evaluatePasswordStrength,
  validateEmail,
} from '../../utils/documentValidators';
import { BrandLogo } from '../BrandLogo';

const MVP_NICHES: {
  id: BusinessNiche;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  {
    id: 'ODONTOLOGIA',
    label: 'Clínica Odontológica',
    subtitle: 'Dentistas, convênios e retornos',
    icon: Stethoscope,
  },
  {
    id: 'ESTETICA',
    label: 'Clínica de Estética',
    subtitle: 'Procedimentos, pacotes e retoques',
    icon: HeartPulse,
  },
  {
    id: 'OTICA',
    label: 'Ótica',
    subtitle: 'Exame de vista, lentes e receita',
    icon: Eye,
  },
  {
    id: 'MECANICA',
    label: 'Oficina Mecânica',
    subtitle: 'Revisões, óleo e boxes/mecânicos',
    icon: Wrench,
  },
  {
    id: 'IMOBILIARIA',
    label: 'Imobiliária',
    subtitle: 'Corretores, visitas e propostas',
    icon: Building2,
  },
  {
    id: 'OUTROS',
    label: 'Serviços / B2B',
    subtitle: 'Atendimento e agenda sob medida',
    icon: Sparkles,
  },
];

const PLAN_SUMMARY: Record<'STARTER' | 'GROWTH' | 'SCALE', { name: string; price: number }> = {
  STARTER: { name: 'Starter', price: 197 },
  GROWTH: { name: 'Growth', price: 397 },
  SCALE: { name: 'Scale', price: 897 },
};

const DEMO_ACCOUNTS = [
  {
    label: 'Super Admin (Todos os Tenants)',
    name: 'Mariana Costa',
    email: 'superadmin@foclient.com.br',
    roleBadge: 'SUPER_ADMIN',
  },
  {
    label: 'Admin — Clínica Sorriso Prime',
    name: 'Dra. Renata Almeida',
    email: 'admin@sorrisoprime.com.br',
    roleBadge: 'TENANT_ADMIN',
  },
  {
    label: 'Atendente — Clínica Sorriso Prime',
    name: 'Lucas Rocha',
    email: 'atendente@sorrisoprime.com.br',
    roleBadge: 'AGENT',
  },
  {
    label: 'Admin — Imobiliária Horizonte',
    name: 'Roberto Campos',
    email: 'admin@imobiliariahorizonte.com.br',
    roleBadge: 'TENANT_ADMIN',
  },
  {
    label: 'Admin — Oficina Mecânica São Cristóvão',
    name: 'Jorge Nogueira',
    email: 'admin@saocristovaoauto.com.br',
    roleBadge: 'TENANT_ADMIN',
  },
];

function detectCardBrand(digits: string): string {
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'Amex';
  if (/^(636368|438935|504175|451416|636297|5067|4576|4011)/.test(digits)) return 'Elo';
  return 'Cartão';
}

function getFirstChargeDateBr(): string {
  const dt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  return dt.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function LoginScreen({
  initialMode = 'login',
  initialPlan = 'GROWTH',
  onOpenPlans,
}: {
  initialMode?: 'login' | 'register';
  initialPlan?: 'STARTER' | 'GROWTH' | 'SCALE';
  onOpenPlans?: () => void;
}) {
  const { login, registerTenant, verifyEmailCode, acceptTeamInvite, authLoading } = useFoclient();

  const [inviteToken, setInviteToken] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('invite');
  });

  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  // Start strictly EMPTY (no prefilled credentials!)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [companyName, setCompanyName] = useState('');
  const [businessNiche, setBusinessNiche] = useState<BusinessNiche>('ODONTOLOGIA');
  const [name, setName] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [selectedPlan, setSelectedPlan] = useState<'STARTER' | 'GROWTH' | 'SCALE'>(initialPlan);

  // Tokenized card (sandbox/gateway simulation — raw number/CVV are NEVER sent to backend)
  const [includeTrialCard, setIncludeTrialCard] = useState(true);
  const [cardNumber, setCardNumber] = useState('');
  const [cardExpiry, setCardExpiry] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [billingConsent, setBillingConsent] = useState(false);

  // Email verification step
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [verifyInfo, setVerifyInfo] = useState<string | null>(null);
  const [resendingCode, setResendingCode] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState<{
    companyName?: boolean;
    name?: boolean;
    email?: boolean;
    password?: boolean;
    confirmPassword?: boolean;
  }>({});

  const markTouched = (field: keyof typeof touched) =>
    setTouched((prev) => (prev[field] ? prev : { ...prev, [field]: true }));

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    setSelectedPlan(initialPlan);
  }, [initialPlan]);

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    setError(null);
    setPendingVerifyEmail(null);
    setDevCodeHint(null);
    setVerifyInfo(null);
    setTouched({});
    // Never carry over pre-filled or demo credentials when switching to registration
    if (next === 'register') {
      setEmail('');
      setPassword('');
      setConfirmPassword('');
    }
  };

  const validateEmailInput = (raw: string): string | null => {
    const res = validateEmail(raw);
    return res.valid ? null : res.error || 'Informe um endereço de e-mail válido.';
  };

  const validatePasswordPolicy = (pass: string): string | null => {
    const strength = evaluatePasswordStrength(pass);
    if (!strength.rules.minLength) {
      return 'A senha deve ter pelo menos 8 caracteres.';
    }
    if (!strength.rules.hasUppercase) {
      return 'A senha deve incluir pelo menos uma letra maiúscula.';
    }
    if (!strength.rules.hasLowercase) {
      return 'A senha deve incluir pelo menos uma letra minúscula.';
    }
    if (!strength.rules.hasNumber) {
      return 'A senha deve incluir pelo menos um número.';
    }
    if (!strength.rules.hasSpecial) {
      return 'A senha deve incluir pelo menos um caractere especial (ex.: @, #, !, $).';
    }
    return null;
  };

  const passwordStrength = evaluatePasswordStrength(password);
  const companyNameError =
    mode === 'register' && touched.companyName && companyName.trim().length < 2
      ? 'Informe o nome da empresa (mín. 2 caracteres).'
      : null;
  const responsibleNameError =
    mode === 'register' && touched.name && name.trim().length < 2
      ? 'Informe o nome do responsável (mín. 2 caracteres).'
      : null;
  const emailFieldError = touched.email ? validateEmailInput(email) : null;
  const emailFieldValid = touched.email && !emailFieldError && email.trim().length > 0;
  const passwordFieldError =
    mode === 'register' && touched.password ? validatePasswordPolicy(password) : null;
  const confirmPasswordFieldError =
    mode === 'register' &&
    (touched.confirmPassword || confirmPassword.length > 0) &&
    confirmPassword !== password
      ? 'As senhas informadas não coincidem.'
      : null;

  const handleAcceptInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || authLoading || !inviteToken) return;
    setError(null);

    const passErr = validatePasswordPolicy(password);
    if (passErr) {
      setError(passErr);
      return;
    }
    if (password !== confirmPassword) {
      setError('A confirmação de senha não confere.');
      return;
    }

    setSubmitting(true);
    try {
      await acceptTeamInvite(inviteToken, password);
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', window.location.pathname);
      }
      setInviteToken(null);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível ativar sua conta pelo convite.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || authLoading || !pendingVerifyEmail) return;
    setError(null);

    const cleanCode = verifyCode.replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setError('Digite os 6 dígitos numéricos enviados para seu e-mail.');
      return;
    }

    setSubmitting(true);
    try {
      await verifyEmailCode(pendingVerifyEmail, cleanCode);
    } catch (err: any) {
      setError(err?.message || 'Código inválido ou expirado.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    if (!pendingVerifyEmail || resendingCode) return;
    setResendingCode(true);
    setError(null);
    try {
      const res = await api.resendVerification(pendingVerifyEmail);
      setVerifyInfo(res.message || 'Novo código gerado.');
      if (res.devVerificationCode) {
        setDevCodeHint(res.devVerificationCode);
      }
    } catch (err: any) {
      setError(err?.message || 'Não foi possível reenviar o código.');
    } finally {
      setResendingCode(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || authLoading) return;
    setError(null);
    setTouched({
      companyName: true,
      name: true,
      email: true,
      password: true,
      confirmPassword: true,
    });

    const emailErr = validateEmailInput(email);
    if (emailErr) {
      setError(emailErr);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email.trim().toLowerCase(), password);
      } else {
        if (companyName.trim().length < 2) {
          setError('Informe o nome da empresa.');
          return;
        }
        if (name.trim().length < 2) {
          setError('Informe o nome do responsável.');
          return;
        }
        const passErr = validatePasswordPolicy(password);
        if (passErr) {
          setError(passErr);
          return;
        }
        if (password !== confirmPassword) {
          setError('As senhas informadas não coincidem.');
          return;
        }

        let cardToken: string | undefined;
        let cardBrand: string | undefined;
        let cardLast4: string | undefined;

        if (includeTrialCard) {
          const digits = cardNumber.replace(/\D/g, '');
          if (digits.length < 13 || digits.length > 19) {
            setError('Informe um número de cartão válido para o teste gratuito (ambiente de testes).');
            return;
          }
          if (!/^\d{2}\/\d{2}$/.test(cardExpiry.trim())) {
            setError('Informe a validade do cartão no formato MM/AA.');
            return;
          }
          if (!/^\d{3,4}$/.test(cardCvv.trim())) {
            setError('Informe o CVV (3 ou 4 dígitos).');
            return;
          }
          if (!billingConsent) {
            setError(
              'Confirme o consentimento para iniciar o teste gratuito de 30 dias sem cobrança imediata.'
            );
            return;
          }
          // Tokenize locally (sandbox gateway token) — NEVER transmit raw card number or CVV!
          cardBrand = detectCardBrand(digits);
          cardLast4 = digits.slice(-4);
          cardToken = `tok_sandbox_${Date.now().toString(36)}_${cardLast4}`;
        }

        const selectedMeta = MVP_NICHES.find((n) => n.id === businessNiche);
        const res = await registerTenant({
          companyName: companyName.trim(),
          businessNiche,
          segment: selectedMeta?.label || 'Clínica Odontológica',
          name: name.trim(),
          whatsappNumber: whatsappNumber.trim(),
          email: email.trim().toLowerCase(),
          password,
          selectedPlan,
          cardToken,
          cardBrand,
          cardLast4,
          billingConsent,
        });

        if (res?.verificationRequired) {
          setPendingVerifyEmail(res.email);
          setVerifyInfo(res.message || `Enviamos um código de 6 dígitos para ${res.email}.`);
          setDevCodeHint(res.devVerificationCode ?? null);
          setVerifyCode('');
        }
      }
    } catch (err: any) {
      if (err?.code === 'EMAIL_NOT_VERIFIED' && err?.email) {
        setPendingVerifyEmail(err.email);
        setVerifyInfo('Confirme o código de 6 dígitos enviado ao seu e-mail para liberar o acesso.');
        setError(null);
      } else {
        setError(err?.message || 'Não foi possível autenticar. Verifique os dados e tente novamente.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const isBusy = submitting || authLoading;
  const planMeta = PLAN_SUMMARY[selectedPlan];
  const firstChargeDate = getFirstChargeDateBr();

  return (
    <div className="min-h-screen w-full bg-slate-50 dark:bg-slate-950 flex flex-col lg:flex-row">
      {/* Left Brand Showcase */}
      <div className="hidden lg:flex lg:w-5/12 xl:w-1/2 bg-slate-900 text-white p-12 flex-col justify-between relative overflow-hidden">
        <div className="relative z-10">
          <div className="flex items-center gap-3.5 mb-10">
            <BrandLogo surface="dark" className="h-10 w-auto" />
            <span className="px-2.5 py-0.5 text-[11px] rounded-full bg-indigo-500/20 text-indigo-300 font-medium border border-indigo-400/20">
              SaaS Multi-tenant
            </span>
          </div>

          <h1 className="text-3xl xl:text-4xl font-bold tracking-tight leading-tight max-w-lg">
            Atendimento WhatsApp Real, Agentes de IA, Agenda e CRM em um só lugar.
          </h1>
          <p className="text-slate-400 text-sm mt-4 max-w-md leading-relaxed">
            Conecte seu WhatsApp, distribua atendimentos em fila circular para sua equipe, controle orçamentos presenciais por protocolo e teste grátis por 30 dias.
          </p>

          <div className="mt-8 space-y-3.5 text-xs text-slate-300">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Isolamento completo entre empresas e controle de permissões por perfil</span>
            </div>
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>WhatsApp Multi-Device Real + Fila Round Robin + Intervenção Humana</span>
            </div>
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Agenda com feriados por unidade, protocolos e painel financeiro de serviços</span>
            </div>
          </div>

          {onOpenPlans && (
            <button
              type="button"
              onClick={onOpenPlans}
              className="mt-8 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white transition-colors"
            >
              <Sparkles className="w-4 h-4 text-indigo-300" />
              Ver Planos, Limites e Teste Grátis de 30 dias
            </button>
          )}
        </div>

        <div className="relative z-10 pt-8 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <span>FOCLIENT Cloud · Neon PostgreSQL</span>
          <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
            <ShieldCheck className="w-4 h-4" />
            LGPD & RBAC Ativos
          </span>
        </div>
      </div>

      {/* Right Auth Form */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-10 overflow-y-auto">
        <div className="w-full max-w-md space-y-5">
          <div className="flex items-center justify-between lg:hidden">
            <BrandLogo surface="auto" className="h-9 w-auto" />
            {onOpenPlans && (
              <button
                type="button"
                onClick={onOpenPlans}
                className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Ver Planos
              </button>
            )}
          </div>

          {/* CASE A: Accept Team Invite */}
          {inviteToken ? (
            <div className="space-y-5">
              <div>
                <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
                  Ativar Conta de Acesso
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Defina sua senha individual para acessar o painel da sua empresa.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleAcceptInviteSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Nova Senha (mín. 8 caracteres, letra e número)
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Crie uma senha segura"
                      className="w-full pl-9 pr-10 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label="Mostrar ou ocultar senha"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Confirmar Senha
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repita a senha"
                      className="w-full pl-9 pr-10 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((v) => !v)}
                      aria-label="Mostrar ou ocultar confirmação de senha"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-2"
                >
                  {isBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isBusy ? 'Ativando conta...' : 'Definir Senha e Entrar'}
                </button>
              </form>
            </div>
          ) : pendingVerifyEmail ? (
            /* CASE B: Email Ownership Verification */
            <div className="space-y-5">
              <div>
                <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
                  Confirme seu E-mail
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Digite o código de 6 dígitos enviado para <strong>{pendingVerifyEmail}</strong>.
                </p>
              </div>

              {verifyInfo && (
                <div className="p-3 rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/40 text-xs text-indigo-800 dark:text-indigo-200 space-y-1.5">
                  <p>{verifyInfo}</p>
                  {devCodeHint && (
                    <p className="font-mono font-bold text-sm text-indigo-700 dark:text-indigo-300">
                      Código de teste (sandbox): {devCodeHint}
                    </p>
                  )}
                </div>
              )}

              {error && (
                <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleVerifyEmailSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Código de Confirmação (6 dígitos)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full px-4 py-3 text-center font-mono text-lg tracking-[0.4em] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-2"
                >
                  {isBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isBusy ? 'Validando...' : 'Confirmar E-mail e Acessar'}
                </button>
              </form>

              <div className="flex items-center justify-between text-xs pt-2">
                <button
                  type="button"
                  disabled={resendingCode}
                  onClick={handleResendCode}
                  className="inline-flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400 font-semibold hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${resendingCode ? 'animate-spin' : ''}`} />
                  Reenviar código
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingVerifyEmail(null);
                    setError(null);
                  }}
                  className="text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                >
                  Voltar
                </button>
              </div>
            </div>
          ) : (
            /* CASE C: Login / Register */
            <>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
                    {mode === 'login' ? 'Acessar Plataforma' : 'Criar Conta SaaS'}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {mode === 'login'
                      ? 'Entre com seu e-mail e senha cadastrados.'
                      : 'Cadastre sua empresa e comece com 1 mês gratuito.'}
                  </p>
                </div>
                {onOpenPlans && (
                  <button
                    type="button"
                    onClick={onOpenPlans}
                    className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 shrink-0"
                  >
                    <Sparkles className="w-3 h-3" />
                    Planos
                  </button>
                )}
              </div>

              {/* Mode Tabs */}
              <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
                    mode === 'login'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Entrar
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
                    mode === 'register'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Criar Conta SaaS
                </button>
              </div>

              {error && (
                <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleSubmit} noValidate className="space-y-3.5" autoComplete="off">
                {mode === 'register' && (
                  <>
                    {/* Selected Plan Banner */}
                    <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 p-3 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <p className="font-bold text-indigo-900 dark:text-indigo-200">
                          Plano {planMeta.name} — 30 dias grátis
                        </p>
                        <p className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80">
                          Hoje R$ 0,00 · Depois {formatBRL(planMeta.price)}/mês em {firstChargeDate}
                        </p>
                      </div>
                      <select
                        value={selectedPlan}
                        onChange={(e) => setSelectedPlan(e.target.value as any)}
                        aria-label="Plano selecionado"
                        className="px-2 py-1 rounded-lg border border-indigo-300 dark:border-indigo-800 bg-white dark:bg-slate-900 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300"
                      >
                        <option value="STARTER">Starter</option>
                        <option value="GROWTH">Growth</option>
                        <option value="SCALE">Scale</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Nome da Empresa *
                      </label>
                      <div className="relative">
                        <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          required
                          value={companyName}
                          onChange={(e) => setCompanyName(e.target.value)}
                          onBlur={() => markTouched('companyName')}
                          aria-invalid={Boolean(companyNameError)}
                          placeholder="Ex.: Oficina Auto Prime ou Clínica Vida"
                          className={`w-full pl-9 pr-3 py-2.5 rounded-lg border ${
                            companyNameError
                              ? 'border-rose-400 dark:border-rose-500 focus:border-rose-500'
                              : 'border-slate-200 dark:border-slate-700 focus:border-indigo-500'
                          } bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none`}
                        />
                      </div>
                      {companyNameError && (
                        <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                          {companyNameError}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Segmento / Profissão *
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        {MVP_NICHES.map((item) => {
                          const Icon = item.icon;
                          const active = businessNiche === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => setBusinessNiche(item.id)}
                              className={`p-2.5 rounded-xl border text-left transition-all ${
                                active
                                  ? 'border-indigo-600 bg-indigo-50/80 dark:bg-indigo-950/50 ring-1 ring-indigo-500/30'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-300'
                              }`}
                            >
                              <div className="flex items-center gap-1.5">
                                <Icon
                                  className={`w-3.5 h-3.5 shrink-0 ${
                                    active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400'
                                  }`}
                                />
                                <span className="text-[11px] font-bold text-slate-900 dark:text-white truncate">
                                  {item.label}
                                </span>
                              </div>
                              <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                                {item.subtitle}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Nome do Responsável *
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            required
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            onBlur={() => markTouched('name')}
                            aria-invalid={Boolean(responsibleNameError)}
                            placeholder="Seu nome completo"
                            className={`w-full pl-9 pr-3 py-2.5 rounded-lg border ${
                              responsibleNameError
                                ? 'border-rose-400 dark:border-rose-500 focus:border-rose-500'
                                : 'border-slate-200 dark:border-slate-700 focus:border-indigo-500'
                            } bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none`}
                          />
                        </div>
                        {responsibleNameError && (
                          <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                            {responsibleNameError}
                          </p>
                        )}
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          WhatsApp da Empresa
                        </label>
                        <div className="relative">
                          <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="tel"
                            value={whatsappNumber}
                            onChange={(e) => setWhatsappNumber(e.target.value)}
                            placeholder="(11) 99999-0000"
                            className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                          />
                        </div>
                      </div>
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    E-mail {mode === 'register' ? '(pessoal ou corporativo) *' : ''}
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value.replace(/\s+/g, ''))}
                      onBlur={() => markTouched('email')}
                      aria-invalid={Boolean(emailFieldError)}
                      placeholder="exemplo@email.com"
                      className={`w-full pl-9 pr-3 py-2.5 rounded-lg border ${
                        emailFieldError
                          ? 'border-rose-400 dark:border-rose-500 focus:border-rose-500'
                          : emailFieldValid
                          ? 'border-emerald-400 dark:border-emerald-600 focus:border-emerald-500'
                          : 'border-slate-200 dark:border-slate-700 focus:border-indigo-500'
                      } bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none`}
                    />
                  </div>
                  {emailFieldError && (
                    <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                      {emailFieldError}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Senha{' '}
                    {mode === 'register'
                      ? '(8+ caracteres, maiúscula, minúscula, número e especial) *'
                      : ''}
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onBlur={() => markTouched('password')}
                      aria-invalid={Boolean(passwordFieldError)}
                      placeholder={mode === 'register' ? 'Crie uma senha forte' : 'Digite sua senha'}
                      className={`w-full pl-9 pr-10 py-2.5 rounded-lg border ${
                        passwordFieldError
                          ? 'border-rose-400 dark:border-rose-500 focus:border-rose-500'
                          : mode === 'register' && password.length > 0 && passwordStrength.valid
                          ? 'border-emerald-400 dark:border-emerald-600 focus:border-emerald-500'
                          : 'border-slate-200 dark:border-slate-700 focus:border-indigo-500'
                      } bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Visualizar senha'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {mode === 'register' && (password.length > 0 || touched.password) && (
                    <div className="mt-1.5 space-y-1">
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
                        {[
                          { ok: passwordStrength.rules.minLength, label: '8+ caracteres' },
                          { ok: passwordStrength.rules.hasUppercase, label: 'Maiúscula' },
                          { ok: passwordStrength.rules.hasLowercase, label: 'Minúscula' },
                          { ok: passwordStrength.rules.hasNumber, label: 'Número' },
                          { ok: passwordStrength.rules.hasSpecial, label: 'Especial (@#!)' },
                        ].map((rule) => (
                          <span
                            key={rule.label}
                            className={
                              rule.ok
                                ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                : touched.password
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {rule.ok ? '✓' : '•'} {rule.label}
                          </span>
                        ))}
                      </div>
                      {passwordFieldError && (
                        <p className="text-[11px] text-rose-600 dark:text-rose-400">
                          {passwordFieldError}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {mode === 'register' && (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Confirmar Senha *
                      </label>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type={showConfirmPassword ? 'text' : 'password'}
                          required
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          onBlur={() => markTouched('confirmPassword')}
                          aria-invalid={Boolean(confirmPasswordFieldError)}
                          placeholder="Repita a senha"
                          className={`w-full pl-9 pr-10 py-2.5 rounded-lg border ${
                            confirmPasswordFieldError
                              ? 'border-rose-400 dark:border-rose-500 focus:border-rose-500'
                              : confirmPassword.length > 0 && confirmPassword === password
                              ? 'border-emerald-400 dark:border-emerald-600 focus:border-emerald-500'
                              : 'border-slate-200 dark:border-slate-700 focus:border-indigo-500'
                          } bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword((prev) => !prev)}
                          aria-label={showConfirmPassword ? 'Ocultar confirmação' : 'Visualizar confirmação'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                        >
                          {showConfirmPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      {confirmPasswordFieldError && (
                        <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                          {confirmPasswordFieldError}
                        </p>
                      )}
                    </div>

                    {/* Tokenized Card for 30-day Free Trial (Sandbox) */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3.5 space-y-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={includeTrialCard}
                            onChange={(e) => setIncludeTrialCard(e.target.checked)}
                          />
                          <CreditCard className="w-3.5 h-3.5 text-indigo-500" />
                          <span>Cadastrar cartão para teste gratuito (1 mês)</span>
                        </label>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-semibold">
                          R$ 0 hoje
                        </span>
                      </div>

                      {includeTrialCard && (
                        <>
                          <div className="grid grid-cols-12 gap-2">
                            <input
                              type="text"
                              inputMode="numeric"
                              value={cardNumber}
                              onChange={(e) =>
                                setCardNumber(
                                  e.target.value
                                    .replace(/\D/g, '')
                                    .slice(0, 16)
                                    .replace(/(\d{4})(?=\d)/g, '$1 ')
                                )
                              }
                              placeholder="Número do cartão (teste)"
                              className="col-span-12 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                            />
                            <input
                              type="text"
                              value={cardExpiry}
                              onChange={(e) => {
                                const d = e.target.value.replace(/\D/g, '').slice(0, 4);
                                setCardExpiry(d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d);
                              }}
                              placeholder="MM/AA"
                              className="col-span-6 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                            />
                            <input
                              type="password"
                              inputMode="numeric"
                              maxLength={4}
                              value={cardCvv}
                              onChange={(e) => setCardCvv(e.target.value.replace(/\D/g, '').slice(0, 4))}
                              placeholder="CVV"
                              className="col-span-6 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                            />
                          </div>

                          <label className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer leading-relaxed">
                            <input
                              type="checkbox"
                              checked={billingConsent}
                              onChange={(e) => setBillingConsent(e.target.checked)}
                              className="mt-0.5"
                            />
                            <span>
                              Autorizo iniciar <strong>30 dias gratuitos</strong> sem cobrança hoje. Caso não cancele antes de <strong>{firstChargeDate}</strong>, a 1ª cobrança será de <strong>{formatBRL(planMeta.price)}/mês</strong> (cartão tokenizado, sem armazenar dados completos).
                            </span>
                          </label>
                        </>
                      )}
                    </div>
                  </>
                )}

                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors shadow-xs inline-flex items-center justify-center gap-2"
                >
                  {isBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isBusy
                    ? mode === 'login'
                      ? 'Autenticando...'
                      : 'Criando empresa e enviando confirmação...'
                    : mode === 'login'
                      ? 'Entrar no Painel FOCLIENT'
                      : 'Criar Conta e Confirmar E-mail'}
                </button>
              </form>

              {mode === 'login' && (
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <KeyRound className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Contas de Demonstração (clique para preencher — Senha: 123456)</span>
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    {DEMO_ACCOUNTS.map((acc) => (
                      <button
                        key={acc.email}
                        type="button"
                        onClick={() => {
                          setEmail(acc.email);
                          setPassword('123456');
                          setError(null);
                        }}
                        className={`flex items-center justify-between px-3 py-2 rounded-lg border text-left transition-colors ${
                          email === acc.email
                            ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {acc.label}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {acc.email}
                          </p>
                        </div>
                        <span className="ml-2 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 shrink-0">
                          {acc.roleBadge}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
