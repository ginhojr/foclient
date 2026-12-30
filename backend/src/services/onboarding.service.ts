import { Prisma } from '@prisma/client';
import { recordAuditLog } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { emitToTenant } from '../lib/socket';
import { composeUnitAddress, formatCep } from './cep.service';
import type { BusinessHoursMap, DayHoursConfig, UnitHoliday } from './schedule.service';

const DEFAULT_ODONTO_BUSINESS_HOURS: BusinessHoursMap = {
  '0': { enabled: false, open: '09:00', close: '13:00' },
  '1': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '2': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '3': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '4': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '5': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '6': { enabled: true, open: '08:00', close: '13:00' },
};

export type BusinessNiche =
  | 'ODONTOLOGIA'
  | 'ESTETICA'
  | 'OTICA'
  | 'MECANICA'
  | 'IMOBILIARIA'
  | 'OUTROS';

export interface SuggestedServiceTemplate {
  name: string;
  category: string;
  description: string;
  durationMinutes: number;
  bufferMinutes: number;
  price: number;
  requiresInPersonQuote: boolean;
  color: string;
}

export interface NicheCatalogItem {
  id: BusinessNiche;
  label: string;
  shortLabel: string;
  description: string;
  agentRoleDefault: string;
  defaultSpecialties: string[];
  suggestedServices: SuggestedServiceTemplate[];
  defaultBusinessHours: BusinessHoursMap;
  defaultNicheAnswers: Record<string, unknown>;
}

export const MVP_NICHE_CATALOG: NicheCatalogItem[] = [
  {
    id: 'ODONTOLOGIA',
    label: 'Clínica Odontológica',
    shortLabel: 'Odontologia',
    description: 'Dentistas, especialidades, convênios, retornos periódicos e múltiplas unidades.',
    agentRoleDefault: 'Recepcionista Digital Odontológica',
    defaultSpecialties: [
      'Clínica Geral',
      'Odontologia Estética',
      'Ortodontia',
      'Implantodontia',
      'Endodontia',
      'Odontopediatria',
    ],
    suggestedServices: [
      {
        name: 'Limpeza / Profilaxia Dental',
        category: 'Prevenção',
        description: 'Remoção de tártaro, profilaxia completa e orientação preventiva.',
        durationMinutes: 45,
        bufferMinutes: 10,
        price: 220,
        requiresInPersonQuote: false,
        color: '#0ea5e9',
      },
      {
        name: 'Clareamento a Laser',
        category: 'Estética Dental',
        description: 'Sessão de clareamento dental em consultório com protocolo de baixa sensibilidade.',
        durationMinutes: 60,
        bufferMinutes: 15,
        price: 1190,
        requiresInPersonQuote: false,
        color: '#4f46e5',
      },
      {
        name: 'Consulta / Avaliação Clínica Geral',
        category: 'Avaliação',
        description: 'Avaliação odontológica completa com plano de tratamento personalizado.',
        durationMinutes: 30,
        bufferMinutes: 10,
        price: 150,
        requiresInPersonQuote: false,
        color: '#10b981',
      },
      {
        name: 'Manutenção Ortodôntica',
        category: 'Ortodontia',
        description: 'Acompanhamento mensal de aparelho fixo ou alinhadores transparentes.',
        durationMinutes: 30,
        bufferMinutes: 10,
        price: 180,
        requiresInPersonQuote: false,
        color: '#8b5cf6',
      },
    ],
    defaultBusinessHours: DEFAULT_ODONTO_BUSINESS_HOURS,
    defaultNicheAnswers: {
      acceptsInsurance: true,
      insuranceNames: ['Amil Dental', 'Bradesco Dental'],
      specialties: ['Clínica Geral', 'Odontologia Estética', 'Ortodontia'],
      returnCycleMonths: 6,
      requiresEvaluationFirst: true,
      acceptsChildren: false,
      minPatientAge: '',
      offersOnSiteImaging: false,
      offersSedation: false,
      acceptsSameDayUrgency: true,
      inPersonQuoteEvalPolicy: '',
      pregnancyProtocol: '',
      paymentMethods: ['Pix', 'Cartão de Crédito', 'Cartão de Débito'],
      pixDiscountPct: 0,
      maxInstallments: 6,
      minInstallmentAmount: 0,
      issuesInvoiceForReimbursement: true,
      requiresBookingDeposit: false,
      bookingDepositRule: '',
      cancellationPolicyNote: '',
      parkingInfo: '',
      accessibilityInfo: '',
      extraFaqForAI: '',
    },
  },
  {
    id: 'ESTETICA',
    label: 'Clínica de Estética',
    shortLabel: 'Estética',
    description: 'Procedimentos faciais/corporais, pacotes de sessões, retoques e triagem segura.',
    agentRoleDefault: 'Consultora Digital de Estética',
    defaultSpecialties: [
      'Estética Facial',
      'Harmonização Facial',
      'Estética Corporal',
      'Biomedicina Estética',
      'Laser & Depilação',
    ],
    suggestedServices: [
      {
        name: 'Limpeza de Pele Profunda',
        category: 'Facial',
        description: 'Higienização, extração, máscara calmante e hidratação facial.',
        durationMinutes: 60,
        bufferMinutes: 15,
        price: 190,
        requiresInPersonQuote: false,
        color: '#ec4899',
      },
      {
        name: 'Avaliação Estética Personalizada',
        category: 'Avaliação',
        description: 'Análise de pele e montagem de protocolo ou pacote de sessões.',
        durationMinutes: 30,
        bufferMinutes: 10,
        price: 0,
        requiresInPersonQuote: false,
        color: '#8b5cf6',
      },
      {
        name: 'Aplicação de Toxina Botulínica',
        category: 'Injetáveis',
        description: 'Protocolo personalizado de suavização de linhas de expressão.',
        durationMinutes: 45,
        bufferMinutes: 15,
        price: 0,
        requiresInPersonQuote: true,
        color: '#4f46e5',
      },
      {
        name: 'Drenagem Linfática Corporal',
        category: 'Corporal',
        description: 'Sessão de drenagem linfática manual (avulsa ou em pacote).',
        durationMinutes: 60,
        bufferMinutes: 10,
        price: 160,
        requiresInPersonQuote: false,
        color: '#10b981',
      },
    ],
    defaultBusinessHours: {
      '0': { enabled: false, open: '09:00', close: '13:00' },
      '1': { enabled: true, open: '09:00', close: '19:00', breakStart: '12:00', breakEnd: '13:00' },
      '2': { enabled: true, open: '09:00', close: '19:00', breakStart: '12:00', breakEnd: '13:00' },
      '3': { enabled: true, open: '09:00', close: '19:00', breakStart: '12:00', breakEnd: '13:00' },
      '4': { enabled: true, open: '09:00', close: '19:00', breakStart: '12:00', breakEnd: '13:00' },
      '5': { enabled: true, open: '09:00', close: '19:00', breakStart: '12:00', breakEnd: '13:00' },
      '6': { enabled: true, open: '09:00', close: '14:00' },
    },
    defaultNicheAnswers: {
      offersPackages: true,
      defaultMaintenanceDays: 30,
      contraindicationsNote:
        'Gestantes, lactantes ou clientes em uso recente de ácidos devem informar na triagem antes de procedimentos invasivos.',
      requiresPreEvaluation: true,
      evaluationFeePolicy: '',
      servesMen: true,
      retouchIncludedNote: '',
      packageValidityMonths: 6,
      paymentMethods: ['Pix', 'Cartão de Crédito', 'Cartão de Débito'],
      pixDiscountPct: 0,
      maxInstallments: 6,
      minInstallmentAmount: 0,
      issuesInvoiceForReimbursement: false,
      requiresBookingDeposit: false,
      bookingDepositRule: '',
      cancellationPolicyNote: '',
      parkingInfo: '',
      accessibilityInfo: '',
      extraFaqForAI: '',
    },
  },
  {
    id: 'OTICA',
    label: 'Ótica',
    shortLabel: 'Ótica',
    description: 'Exame de vista, optometristas, consultoria de lentes, receita e pedidos.',
    agentRoleDefault: 'Consultora Digital de Ótica',
    defaultSpecialties: [
      'Optometria / Exame de Vista',
      'Consultoria de Lentes e Armações',
      'Adaptação de Lentes de Contato',
      'Manutenção e Ajustes',
    ],
    suggestedServices: [
      {
        name: 'Exame de Vista / Optometria',
        category: 'Exame',
        description: 'Avaliação visual completa para prescrição ou atualização de grau.',
        durationMinutes: 30,
        bufferMinutes: 10,
        price: 0,
        requiresInPersonQuote: false,
        color: '#0ea5e9',
      },
      {
        name: 'Consultoria de Armação e Lentes',
        category: 'Consultoria',
        description: 'Escolha de armação e orçamento de lentes com receita em mãos.',
        durationMinutes: 30,
        bufferMinutes: 10,
        price: 0,
        requiresInPersonQuote: true,
        color: '#4f46e5',
      },
      {
        name: 'Ajuste e Manutenção de Óculos',
        category: 'Assistência',
        description: 'Alinhamento de hastes, troca de plaquetas e limpeza ultrassônica.',
        durationMinutes: 20,
        bufferMinutes: 5,
        price: 0,
        requiresInPersonQuote: false,
        color: '#10b981',
      },
    ],
    defaultBusinessHours: {
      '0': { enabled: false, open: '09:00', close: '13:00' },
      '1': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
      '2': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
      '3': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
      '4': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
      '5': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
      '6': { enabled: true, open: '09:00', close: '13:00' },
    },
    defaultNicheAnswers: {
      offersEyeExam: true,
      prescriptionValidityMonths: 12,
      lensTypes: ['Visão Simples', 'Multifocal', 'Antirreflexo', 'Filtro Azul', 'Fotossensível'],
      deliveryEstimateDays: 5,
      simpleLensDays: 3,
      multifocalLensDays: 7,
      acceptsWhatsAppPrescriptionPhoto: true,
      warrantyDays: 90,
      adaptationPeriodDays: 30,
      mountsInClientFrame: true,
      deliveryOptions: 'Retirada na loja',
      brandsAndLabs: '',
      exchangePolicy: '',
      paymentMethods: ['Pix', 'Cartão de Crédito', 'Cartão de Débito'],
      pixDiscountPct: 0,
      maxInstallments: 10,
      minInstallmentAmount: 0,
      issuesInvoiceForReimbursement: true,
      requiresBookingDeposit: false,
      bookingDepositRule: '',
      cancellationPolicyNote: '',
      parkingInfo: '',
      accessibilityInfo: '',
      extraFaqForAI: '',
    },
  },
  {
    id: 'MECANICA',
    label: 'Oficina Mecânica',
    shortLabel: 'Oficina Mecânica',
    description: 'Troca de óleo, revisão preventiva, diagnóstico, boxes/unidades e mecânicos.',
    agentRoleDefault: 'Consultor Técnico de Oficina',
    defaultSpecialties: [
      'Mecânica Geral & Revisão',
      'Troca de Óleo & Filtros',
      'Suspensão, Freios e Alinhamento',
      'Injeção Eletrônica & Diagnóstico',
      'Ar-condicionado Automotivo',
    ],
    suggestedServices: [
      {
        name: 'Troca de Óleo e Filtros',
        category: 'Preventiva',
        description: 'Substituição de óleo do motor, filtro de óleo e checagem de fluidos.',
        durationMinutes: 45,
        bufferMinutes: 15,
        price: 290,
        requiresInPersonQuote: false,
        color: '#f59e0b',
      },
      {
        name: 'Revisão Preventiva Completa',
        category: 'Revisão',
        description: 'Inspeção completa de freios, suspensão, fluidos, correias e scanner.',
        durationMinutes: 90,
        bufferMinutes: 15,
        price: 0,
        requiresInPersonQuote: true,
        color: '#4f46e5',
      },
      {
        name: 'Alinhamento e Balanceamento',
        category: 'Rodas e Direção',
        description: 'Alinhamento 3D e balanceamento das 4 rodas.',
        durationMinutes: 60,
        bufferMinutes: 10,
        price: 180,
        requiresInPersonQuote: false,
        color: '#0ea5e9',
      },
      {
        name: 'Diagnóstico Eletrônico (Scanner)',
        category: 'Diagnóstico',
        description: 'Leitura de falhas na central eletrônica e relatório técnico.',
        durationMinutes: 45,
        bufferMinutes: 15,
        price: 150,
        requiresInPersonQuote: false,
        color: '#10b981',
      },
    ],
    defaultBusinessHours: {
      '0': { enabled: false, open: '08:00', close: '12:00' },
      '1': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:30' },
      '2': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:30' },
      '3': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:30' },
      '4': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:30' },
      '5': { enabled: true, open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:30' },
      '6': { enabled: true, open: '08:00', close: '12:00' },
    },
    defaultNicheAnswers: {
      vehicleTypes: ['Carros de Passeio', 'SUVs / Pick-ups', 'Utilitários'],
      oilChangeIntervalMonths: 6,
      oilChangeIntervalKm: 10000,
      offersPickupDelivery: false,
      warrantyDays: 90,
      partsOrigin: 'Peças originais ou de primeira linha com garantia',
      acceptsClientParts: false,
      hasTowTruck: false,
      towTruckContact: '',
      diagnosticFeePolicy: '',
      preservesFactoryWarranty: true,
      acceptsInsurers: false,
      insurerNames: '',
      quoteValidityDays: 7,
      paymentMethods: ['Pix', 'Cartão de Crédito', 'Cartão de Débito'],
      pixDiscountPct: 0,
      maxInstallments: 6,
      minInstallmentAmount: 0,
      issuesInvoiceForReimbursement: true,
      requiresBookingDeposit: false,
      bookingDepositRule: '',
      cancellationPolicyNote: '',
      parkingInfo: '',
      accessibilityInfo: '',
      extraFaqForAI: '',
    },
  },
  {
    id: 'IMOBILIARIA',
    label: 'Imobiliária',
    shortLabel: 'Imobiliária',
    description: 'Corretores, visitas guiadas, captação de imóveis, propostas e financiamento.',
    agentRoleDefault: 'Consultora Digital Imobiliária',
    defaultSpecialties: [
      'Corretor Alto Padrão',
      'Locação Residencial',
      'Lançamentos & Plantão',
      'Consultoria de Investimentos',
      'Imóveis Comerciais',
    ],
    suggestedServices: [
      {
        name: 'Visita Guiada ao Imóvel',
        category: 'Atendimento',
        description: 'Visita presencial acompanhada por corretor especialista no imóvel escolhido.',
        durationMinutes: 60,
        bufferMinutes: 15,
        price: 0,
        requiresInPersonQuote: true,
        color: '#4f46e5',
      },
      {
        name: 'Reunião de Proposta / Financiamento',
        category: 'Negociação',
        description: 'Apresentação de condições comerciais, simulação de financiamento e proposta.',
        durationMinutes: 45,
        bufferMinutes: 15,
        price: 0,
        requiresInPersonQuote: true,
        color: '#10b981',
      },
      {
        name: 'Avaliação e Captação de Imóvel',
        category: 'Captação',
        description: 'Vistoria técnica e estudo de mercado para venda ou locação do imóvel.',
        durationMinutes: 60,
        bufferMinutes: 15,
        price: 0,
        requiresInPersonQuote: true,
        color: '#0ea5e9',
      },
    ],
    defaultBusinessHours: DEFAULT_ODONTO_BUSINESS_HOURS,
    defaultNicheAnswers: {
      propertyTypes: ['Apartamentos', 'Casas', 'Comercial', 'Lançamentos'],
      operatesSales: true,
      operatesRentals: true,
      operatesLaunches: true,
      servedRegions: '',
      supportsFgtsAndFinancing: true,
      partnerBanks: 'Caixa, Itaú, Bradesco e Santander',
      rentalGuarantees: ['Fiador', 'Caução', 'Seguro-Fiança'],
      visitPolicy: 'Visitas acompanhadas por corretor mediante agendamento prévio.',
      requiredDocsNote: 'RG/CNH, CPF, comprovante de residência e comprovante de renda dos últimos 3 meses.',
      paymentMethods: ['Pix', 'Financiamento Bancário', 'Transferência Bancária'],
      pixDiscountPct: 0,
      maxInstallments: 0,
      minInstallmentAmount: 0,
      issuesInvoiceForReimbursement: false,
      requiresBookingDeposit: false,
      bookingDepositRule: '',
      cancellationPolicyNote: '',
      parkingInfo: '',
      accessibilityInfo: '',
      extraFaqForAI: '',
    },
  },
  {
    id: 'OUTROS',
    label: 'Serviços Gerais / B2B',
    shortLabel: 'Serviços',
    description: 'Operações comerciais, consultorias, advocacia, salões e empresas de atendimento sob medida.',
    agentRoleDefault: 'Especialista Digital de Atendimento',
    defaultSpecialties: ['Atendimento Comercial', 'Consultoria', 'Suporte Técnico', 'Vendas'],
    suggestedServices: [
      {
        name: 'Atendimento / Diagnóstico Inicial',
        category: 'Avaliação',
        description: 'Conversa inicial para entender a necessidade do cliente e montar proposta.',
        durationMinutes: 45,
        bufferMinutes: 10,
        price: 0,
        requiresInPersonQuote: true,
        color: '#4f46e5',
      },
    ],
    defaultBusinessHours: DEFAULT_ODONTO_BUSINESS_HOURS,
    defaultNicheAnswers: {
      serviceAreas: '',
      attendanceModes: ['Presencial', 'Online / Videoconferência'],
      serviceCoverage: '',
      firstConsultationPolicy: '',
      preConsultationDocs: '',
      paymentMethods: ['Pix', 'Cartão de Crédito', 'Transferência Bancária'],
      pixDiscountPct: 0,
      maxInstallments: 6,
      minInstallmentAmount: 0,
      issuesInvoiceForReimbursement: true,
      requiresBookingDeposit: false,
      bookingDepositRule: '',
      cancellationPolicyNote: '',
      parkingInfo: '',
      accessibilityInfo: '',
      extraFaqForAI: '',
    },
  },
];

const DAY_LABELS_SHORT: Record<string, string> = {
  '0': 'Dom',
  '1': 'Seg',
  '2': 'Ter',
  '3': 'Qua',
  '4': 'Qui',
  '5': 'Sex',
  '6': 'Sáb',
};

export function resolveBusinessNiche(input?: string | null): BusinessNiche | null {
  if (!input) return null;
  const norm = input
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (norm === 'odontologia' || norm.includes('odonto') || norm.includes('dent')) {
    return 'ODONTOLOGIA';
  }
  if (norm === 'estetica' || norm.includes('estetic') || norm.includes('belez')) {
    return 'ESTETICA';
  }
  if (norm === 'otica' || norm.includes('otic') || norm.includes('oculo')) {
    return 'OTICA';
  }
  if (norm === 'mecanica' || norm.includes('mecan') || norm.includes('oficina') || norm.includes('auto')) {
    return 'MECANICA';
  }
  if (norm === 'imobiliaria' || norm.includes('imob') || norm.includes('imove') || norm.includes('corretor')) {
    return 'IMOBILIARIA';
  }
  if (norm === 'outros' || norm.includes('servico') || norm.includes('comercial') || norm.includes('b2b')) {
    return 'OUTROS';
  }
  return null;
}

export function getNicheMeta(niche: BusinessNiche): NicheCatalogItem {
  return MVP_NICHE_CATALOG.find((item) => item.id === niche) ?? MVP_NICHE_CATALOG[0];
}

export function formatBusinessHoursSummary(hours?: BusinessHoursMap | null): string {
  if (!hours || typeof hours !== 'object') return 'Horário comercial padrão';

  const order = ['1', '2', '3', '4', '5', '6', '0'];
  const groups: { days: string[]; sig: string }[] = [];

  for (const key of order) {
    const cfg = hours[key];
    if (!cfg || !cfg.enabled) continue;
    const breakPart =
      cfg.breakStart && cfg.breakEnd ? ` (pausa ${cfg.breakStart}–${cfg.breakEnd})` : '';
    const sig = `${cfg.open} às ${cfg.close}${breakPart}`;
    const last = groups[groups.length - 1];
    if (last && last.sig === sig) {
      last.days.push(DAY_LABELS_SHORT[key]);
    } else {
      groups.push({ days: [DAY_LABELS_SHORT[key]], sig });
    }
  }

  if (groups.length === 0) return 'Sem dias ativos configurados';

  return groups
    .map((g) => {
      const dayRange =
        g.days.length >= 3
          ? `${g.days[0]} a ${g.days[g.days.length - 1]}`
          : g.days.join(' e ');
      return `${dayRange}: ${g.sig}`;
    })
    .join(' | ');
}

export function mergeBusinessHours(hoursList: BusinessHoursMap[]): BusinessHoursMap {
  const merged: BusinessHoursMap = {};
  for (let d = 0; d <= 6; d += 1) {
    const key = String(d);
    const active = hoursList.map((h) => h?.[key]).filter((c): c is DayHoursConfig => Boolean(c?.enabled));
    if (active.length === 0) {
      merged[key] = { enabled: false, open: '08:00', close: '18:00' };
      continue;
    }
    const open = active.reduce((min, cur) => (cur.open < min ? cur.open : min), active[0].open);
    const close = active.reduce((max, cur) => (cur.close > max ? cur.close : max), active[0].close);
    const sampleBreak = active.length === 1 ? active[0] : undefined;
    merged[key] = {
      enabled: true,
      open,
      close,
      ...(sampleBreak?.breakStart && sampleBreak?.breakEnd
        ? { breakStart: sampleBreak.breakStart, breakEnd: sampleBreak.breakEnd }
        : {}),
    };
  }
  return merged;
}

export interface OnboardingUnitInput {
  id?: string;
  tempKey: string;
  name: string;
  address?: string;
  cep?: string;
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  phone?: string;
  businessHours: BusinessHoursMap;
  holidays?: UnitHoliday[];
}

export interface OnboardingServiceInput {
  id?: string;
  tempKey: string;
  name: string;
  category?: string;
  description?: string;
  durationMinutes: number;
  bufferMinutes?: number;
  price?: number;
  requiresInPersonQuote?: boolean;
  color?: string;
}

export interface OnboardingProfessionalUnitScheduleInput {
  unitKey: string; // matches OnboardingUnitInput.tempKey or existing unit.id
  workingHours: BusinessHoursMap;
}

export interface OnboardingProfessionalInput {
  id?: string;
  name: string;
  specialty: string;
  email?: string;
  phone?: string;
  color?: string;
  serviceKeys: string[]; // matches OnboardingServiceInput.tempKey or existing service.id
  unitSchedules: OnboardingProfessionalUnitScheduleInput[];
}

export interface CompleteOnboardingInput {
  businessNiche: BusinessNiche;
  companyName: string;
  legalName?: string;
  cpf?: string;
  cnpj?: string;
  rg?: string;
  whatsappNumber?: string;
  agentName?: string;
  agentTone?: 'Consultivo' | 'Amigável' | 'Direto';
  nicheAnswers: Record<string, unknown>;
  units: OnboardingUnitInput[];
  services: OnboardingServiceInput[];
  professionals: OnboardingProfessionalInput[];
  slotIntervalMinutes?: number;
}

function buildUniversalCommercialSummary(a: Record<string, unknown>): string {
  const parts: string[] = [];
  const methods = Array.isArray(a.paymentMethods) ? a.paymentMethods.filter(Boolean) : [];
  if (methods.length > 0) {
    const pixOff = Number(a.pixDiscountPct) > 0 ? ` (${Number(a.pixDiscountPct)}% off no Pix à vista)` : '';
    const inst =
      Number(a.maxInstallments) > 1
        ? ` em até ${Number(a.maxInstallments)}x${Number(a.minInstallmentAmount) > 0 ? ` (parcela mínima R$ ${Number(a.minInstallmentAmount)})` : ''}`
        : '';
    parts.push(`Pagamentos: ${methods.join(', ')}${pixOff}${inst}.`);
  }
  if (a.issuesInvoiceForReimbursement === true) {
    parts.push('Emitimos nota fiscal/recibo.');
  }
  if (typeof a.cancellationPolicyNote === 'string' && a.cancellationPolicyNote.trim()) {
    parts.push(`Cancelamento/atraso: ${a.cancellationPolicyNote.trim()}`);
  }
  return parts.join(' ');
}

function buildNicheSystemPrompt(params: {
  companyName: string;
  niche: BusinessNiche;
  nicheAnswers: Record<string, unknown>;
}): string {
  const meta = getNicheMeta(params.niche);
  const a = params.nicheAnswers || {};
  const commercialSuffix = buildUniversalCommercialSummary(a);
  const tail = commercialSuffix ? ` ${commercialSuffix}` : '';

  if (params.niche === 'ODONTOLOGIA') {
    const insNames = Array.isArray(a.insuranceNames) ? a.insuranceNames.filter(Boolean) : [];
    const insText =
      a.acceptsInsurance && insNames.length > 0
        ? `Aceitamos os convênios: ${insNames.join(', ')}.`
        : 'Trabalhamos com atendimento particular (com recibo/nota fiscal para reembolso quando aplicável).';
    const cycle = Number(a.returnCycleMonths) || 6;
    return `Você é o agente comercial e de recepção da ${params.companyName} (${meta.label}). Atenda com empatia, confirme sempre o procedimento desejado antes de oferecer horários, informe profissionais e horários reais por unidade e nunca invente preços ou coberturas. ${insText} Retorno preventivo recomendado a cada ${cycle} meses.${tail}`;
  }

  if (params.niche === 'ESTETICA') {
    const maint = Number(a.defaultMaintenanceDays) || 30;
    const contra =
      typeof a.contraindicationsNote === 'string' && a.contraindicationsNote.trim()
        ? ` Atenção de triagem: ${a.contraindicationsNote.trim()}`
        : '';
    return `Você é o agente consultivo da ${params.companyName} (${meta.label}). Qualifique o objetivo estético do cliente, explique procedimentos e pacotes cadastrados, informe exatamente qual especialista realiza cada serviço e seus horários por unidade. Prazo médio de retorno/manutenção: ${maint} dias.${contra}${tail}`;
  }

  if (params.niche === 'OTICA') {
    const validity = Number(a.prescriptionValidityMonths) || 12;
    const examText = a.offersEyeExam
      ? 'Realizamos exame de vista/optometria mediante agendamento.'
      : 'Solicitamos receita oftalmológica atualizada para orçamento e confecção de lentes.';
    const delivery = Number(a.deliveryEstimateDays) || 5;
    return `Você é o consultor digital da ${params.companyName} (${meta.label}). Ajude clientes a escolher armações, tirar dúvidas sobre lentes e agendar atendimento com nossos especialistas. ${examText} Validade padrão de receita: ${validity} meses. Prazo médio de entrega: ${delivery} dias úteis.${tail}`;
  }

  if (params.niche === 'MECANICA') {
    const oilMonths = Number(a.oilChangeIntervalMonths) || 6;
    const oilKm = Number(a.oilChangeIntervalKm) || 10000;
    const warranty = Number(a.warrantyDays) || 90;
    return `Você é o consultor técnico da ${params.companyName} (${meta.label}). Pergunte o modelo/ano do veículo e o serviço desejado, informe valores ou orçamento presencial conforme o catálogo e agende com nossos mecânicos nos horários reais de cada unidade. Troca de óleo recomendada a cada ${oilMonths} meses ou ${oilKm.toLocaleString('pt-BR')} km. Garantia padrão dos serviços: ${warranty} dias.${tail}`;
  }

  if (params.niche === 'IMOBILIARIA') {
    const ops = [
      a.operatesSales !== false ? 'compra/venda' : '',
      a.operatesRentals !== false ? 'locação' : '',
      a.operatesLaunches ? 'lançamentos' : '',
    ]
      .filter(Boolean)
      .join(', ');
    const regions =
      typeof a.servedRegions === 'string' && a.servedRegions.trim()
        ? ` Regiões atendidas: ${a.servedRegions.trim()}.`
        : '';
    return `Você é a consultora imobiliária da ${params.companyName} (${meta.label}). Qualifique se o cliente busca ${ops || 'compra ou locação'}, região, perfil do imóvel e faixa de investimento, e conduza para agendamento de visita guiada ou reunião de proposta com nossos corretores.${regions}${tail}`;
  }

  // OUTROS (Advocacia, Consultorias, Serviços B2B/B2C)
  const areas =
    typeof a.serviceAreas === 'string' && a.serviceAreas.trim()
      ? ` Áreas de atuação: ${a.serviceAreas.trim()}.`
      : '';
  return `Você é o especialista digital de atendimento da ${params.companyName} (${meta.label}). Faça a triagem inicial da demanda com cordialidade e clareza, informe modalidades de atendimento e agende diagnóstico com nossa equipe sem inventar prazos ou resultados garantidos.${areas}${tail}`;
}

export async function getTenantOnboardingState(tenantId: string) {
  const [tenant, units, services, professionals, scheduleConfig, insurances] = await Promise.all([
    prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { aiAgent: true },
    }),
    prisma.unit.findMany({
      where: { tenantId, isActive: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.scheduleService.findMany({
      where: { tenantId, isActive: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.professional.findMany({
      where: { tenantId, isActive: true },
      include: {
        unitSchedules: {
          where: { isActive: true },
          include: { unit: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.scheduleConfig.findUnique({ where: { tenantId } }),
    prisma.healthInsurance.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
    }),
  ]);

  if (!tenant) {
    throw new Error('Empresa não encontrada.');
  }

  const inferredNiche =
    resolveBusinessNiche(tenant.businessNiche) ?? resolveBusinessNiche(tenant.segment) ?? 'ODONTOLOGIA';

  return {
    tenantId: tenant.id,
    companyName: tenant.name,
    legalName: tenant.legalName || '',
    cpf: tenant.cpf || '',
    cnpj: tenant.cnpj || '',
    rg: tenant.rg || '',
    segment: tenant.segment,
    businessNiche: resolveBusinessNiche(tenant.businessNiche) ?? inferredNiche,
    whatsappNumber: tenant.whatsappNumber,
    onboardingCompleted: tenant.onboardingCompleted,
    onboardingStep: tenant.onboardingStep,
    onboardingDraft: (tenant.onboardingDraft ?? {}) as Record<string, unknown>,
    agent: tenant.aiAgent
      ? {
          name: tenant.aiAgent.name,
          tone: tenant.aiAgent.tone,
          businessProfile: (tenant.aiAgent.businessProfile ?? {}) as Record<string, unknown>,
        }
      : null,
    scheduleConfig,
    units,
    services,
    professionals,
    insurances,
  };
}

export async function saveOnboardingDraft(params: {
  tenantId: string;
  step: number;
  businessNiche?: BusinessNiche;
  draft: Record<string, unknown>;
}) {
  const nicheMeta = params.businessNiche ? getNicheMeta(params.businessNiche) : null;
  const updated = await prisma.tenant.update({
    where: { id: params.tenantId },
    data: {
      onboardingStep: Math.max(1, Math.min(5, params.step)),
      onboardingDraft: params.draft as Prisma.InputJsonValue,
      ...(params.businessNiche && nicheMeta
        ? {
            businessNiche: params.businessNiche,
            segment: nicheMeta.label,
          }
        : {}),
    },
    select: {
      id: true,
      businessNiche: true,
      segment: true,
      onboardingCompleted: true,
      onboardingStep: true,
      onboardingDraft: true,
    },
  });
  return updated;
}

export async function completeTenantOnboarding(params: {
  tenantId: string;
  userId?: string;
  ipAddress?: string;
  data: CompleteOnboardingInput;
}) {
  const { tenantId, data } = params;
  const nicheMeta = getNicheMeta(data.businessNiche);

  // Domain integrity validations
  if (!data.units.length) {
    throw new Error('Cadastre ao menos uma unidade de atendimento com horários válidos.');
  }
  if (!data.services.length) {
    throw new Error('Cadastre ao menos um serviço antes de concluir o onboarding.');
  }
  if (!data.professionals.length) {
    throw new Error('Cadastre ao menos um profissional/especialista antes de concluir o onboarding.');
  }

  const unitKeySet = new Set(data.units.map((u) => u.tempKey));
  const serviceKeySet = new Set(data.services.map((s) => s.tempKey));

  for (const unit of data.units) {
    const hasOpenDay = Object.values(unit.businessHours || {}).some((d) => d?.enabled);
    if (!hasOpenDay) {
      throw new Error(`A unidade "${unit.name}" precisa ter ao menos um dia de funcionamento ativo.`);
    }
  }

  for (const prof of data.professionals) {
    const validSvcs = prof.serviceKeys.filter((k) => serviceKeySet.has(k));
    if (validSvcs.length === 0) {
      throw new Error(`O profissional "${prof.name}" precisa estar vinculado a pelo menos um serviço.`);
    }
    const validUnits = prof.unitSchedules.filter((us) => unitKeySet.has(us.unitKey));
    if (validUnits.length === 0) {
      throw new Error(`O profissional "${prof.name}" precisa atuar em pelo menos uma unidade.`);
    }
    for (const us of validUnits) {
      const hasWorkingDay = Object.values(us.workingHours || {}).some((d) => d?.enabled);
      if (!hasWorkingDay) {
        const uName = data.units.find((u) => u.tempKey === us.unitKey)?.name ?? 'unidade';
        throw new Error(
          `Defina ao menos um dia de atendimento para "${prof.name}" na unidade "${uName}".`
        );
      }
    }
  }

  const globalHours = mergeBusinessHours(data.units.map((u) => u.businessHours));

  const result = await prisma.$transaction(
    async (tx) => {
      // Load existing tenant records in parallel to minimize Neon roundtrips
      const [existingUnits, existingServices, existingProfs, existingInsurances, existingAgent] =
        await Promise.all([
          tx.unit.findMany({ where: { tenantId } }),
          tx.scheduleService.findMany({ where: { tenantId } }),
          tx.professional.findMany({ where: { tenantId } }),
          tx.healthInsurance.findMany({ where: { tenantId } }),
          tx.aIAgent.findUnique({ where: { tenantId } }),
        ]);

      // 1. Sync Units (preserve existing IDs if editing, create new ones, deactivate removed ones)
      const existingUnitIds = new Set(existingUnits.map((u) => u.id));
    const unitKeyToRealId = new Map<string, string>();
    const keptUnitIds = new Set<string>();
    const savedUnits: { id: string; tempKey: string; name: string; address: string; phone: string; businessHours: BusinessHoursMap }[] = [];

    for (const u of data.units) {
      const existingId = u.id && existingUnitIds.has(u.id) ? u.id : undefined;
      const composedAddress = composeUnitAddress(u);
      const cleanHolidays = (u.holidays || []).map((h, i) => ({
        id: h.id || `hol-${h.date}-${i}`,
        date: h.date,
        name: h.name.trim(),
        isOpen: Boolean(h.isOpen),
        ...(h.isOpen && h.open && h.close ? { open: h.open, close: h.close } : {}),
        ...(h.isOpen && h.breakStart && h.breakEnd
          ? { breakStart: h.breakStart, breakEnd: h.breakEnd }
          : {}),
      }));
      const unitPayload = {
        name: u.name.trim(),
        address: composedAddress,
        cep: formatCep(u.cep || ''),
        street: (u.street || '').trim(),
        number: (u.number || '').trim(),
        complement: (u.complement || '').trim(),
        neighborhood: (u.neighborhood || '').trim(),
        city: (u.city || '').trim(),
        state: (u.state || '').trim().toUpperCase(),
        phone: (u.phone || '').trim(),
        businessHours: u.businessHours as unknown as Prisma.InputJsonValue,
        holidays: cleanHolidays as unknown as Prisma.InputJsonValue,
        isActive: true,
      };
      const record = existingId
        ? await tx.unit.update({
            where: { id: existingId },
            data: unitPayload,
          })
        : await tx.unit.create({
            data: {
              tenantId,
              ...unitPayload,
            },
          });

      unitKeyToRealId.set(u.tempKey, record.id);
      unitKeyToRealId.set(record.id, record.id);
      keptUnitIds.add(record.id);
      savedUnits.push({
        id: record.id,
        tempKey: u.tempKey,
        name: record.name,
        address: record.address,
        phone: record.phone,
        businessHours: u.businessHours,
      });
    }

    const unitsToDeactivate = existingUnits.filter((u) => !keptUnitIds.has(u.id)).map((u) => u.id);
    if (unitsToDeactivate.length > 0) {
      await tx.unit.updateMany({
        where: { tenantId, id: { in: unitsToDeactivate } },
        data: { isActive: false },
      });
    }

    // 2. Sync ScheduleServices
    const existingServiceIds = new Set(existingServices.map((s) => s.id));
    const serviceKeyToRealId = new Map<string, string>();
    const keptServiceIds = new Set<string>();
    const savedServices: {
      id: string;
      tempKey: string;
      name: string;
      category: string;
      durationMinutes: number;
      price: number;
      requiresInPersonQuote: boolean;
    }[] = [];

    for (const s of data.services) {
      const existingId = s.id && existingServiceIds.has(s.id) ? s.id : undefined;
      const record = existingId
        ? await tx.scheduleService.update({
            where: { id: existingId },
            data: {
              name: s.name.trim(),
              category: (s.category || nicheMeta.shortLabel).trim(),
              description: (s.description || '').trim(),
              durationMinutes: s.durationMinutes,
              bufferMinutes: s.bufferMinutes ?? 10,
              price: s.requiresInPersonQuote ? 0 : Number(s.price || 0),
              requiresInPersonQuote: Boolean(s.requiresInPersonQuote),
              color: s.color || '#4f46e5',
              isActive: true,
            },
          })
        : await tx.scheduleService.create({
            data: {
              tenantId,
              name: s.name.trim(),
              category: (s.category || nicheMeta.shortLabel).trim(),
              description: (s.description || '').trim(),
              durationMinutes: s.durationMinutes,
              bufferMinutes: s.bufferMinutes ?? 10,
              price: s.requiresInPersonQuote ? 0 : Number(s.price || 0),
              requiresInPersonQuote: Boolean(s.requiresInPersonQuote),
              color: s.color || '#4f46e5',
              isActive: true,
            },
          });

      serviceKeyToRealId.set(s.tempKey, record.id);
      serviceKeyToRealId.set(record.id, record.id);
      keptServiceIds.add(record.id);
      savedServices.push({
        id: record.id,
        tempKey: s.tempKey,
        name: record.name,
        category: record.category,
        durationMinutes: record.durationMinutes,
        price: record.price,
        requiresInPersonQuote: record.requiresInPersonQuote,
      });
    }

    const servicesToDeactivate = existingServices
      .filter((s) => !keptServiceIds.has(s.id))
      .map((s) => s.id);
    if (servicesToDeactivate.length > 0) {
      await tx.scheduleService.updateMany({
        where: { tenantId, id: { in: servicesToDeactivate } },
        data: { isActive: false },
      });
    }

    // 3. Sync Professionals + ProfessionalUnitSchedules (multi-unit!)
    const existingProfIds = new Set(existingProfs.map((p) => p.id));
    const keptProfIds = new Set<string>();
    const savedProfSummaries: {
      id: string;
      name: string;
      specialty: string;
      services: string[];
      units: { unitId: string; unitName: string; hoursSummary: string }[];
    }[] = [];

    for (const p of data.professionals) {
      const resolvedServiceIds = Array.from(
        new Set(
          p.serviceKeys
            .map((k) => serviceKeyToRealId.get(k))
            .filter((id): id is string => Boolean(id))
        )
      );

      const resolvedUnitSchedules = p.unitSchedules
        .map((us) => {
          const realUnitId = unitKeyToRealId.get(us.unitKey);
          return realUnitId ? { unitId: realUnitId, workingHours: us.workingHours } : null;
        })
        .filter((x): x is { unitId: string; workingHours: BusinessHoursMap } => Boolean(x));

      const primaryUnitId = resolvedUnitSchedules[0]?.unitId ?? savedUnits[0]?.id ?? null;
      const mergedProfHours = mergeBusinessHours(resolvedUnitSchedules.map((u) => u.workingHours));
      const existingId = p.id && existingProfIds.has(p.id) ? p.id : undefined;

      const profRecord = existingId
        ? await tx.professional.update({
            where: { id: existingId },
            data: {
              name: p.name.trim(),
              specialty: p.specialty.trim() || 'Atendimento Especializado',
              email: (p.email || '').trim(),
              phone: (p.phone || '').trim(),
              color: p.color || '#4f46e5',
              unitId: primaryUnitId,
              serviceIds: resolvedServiceIds,
              workingHours: mergedProfHours as unknown as Prisma.InputJsonValue,
              isActive: true,
            },
          })
        : await tx.professional.create({
            data: {
              tenantId,
              name: p.name.trim(),
              specialty: p.specialty.trim() || 'Atendimento Especializado',
              email: (p.email || '').trim(),
              phone: (p.phone || '').trim(),
              color: p.color || '#4f46e5',
              unitId: primaryUnitId,
              serviceIds: resolvedServiceIds,
              workingHours: mergedProfHours as unknown as Prisma.InputJsonValue,
              isActive: true,
            },
          });

      keptProfIds.add(profRecord.id);

      // Replace unit schedules for this professional cleanly in a single batch
      await tx.professionalUnitSchedule.deleteMany({
        where: { tenantId, professionalId: profRecord.id },
      });

      if (resolvedUnitSchedules.length > 0) {
        await tx.professionalUnitSchedule.createMany({
          data: resolvedUnitSchedules.map((us) => ({
            tenantId,
            professionalId: profRecord.id,
            unitId: us.unitId,
            workingHours: us.workingHours as unknown as Prisma.InputJsonValue,
            isActive: true,
          })),
        });
      }

      savedProfSummaries.push({
        id: profRecord.id,
        name: profRecord.name,
        specialty: profRecord.specialty,
        services: savedServices
          .filter((s) => resolvedServiceIds.includes(s.id))
          .map((s) => s.name),
        units: resolvedUnitSchedules.map((us) => {
          const u = savedUnits.find((item) => item.id === us.unitId);
          return {
            unitId: us.unitId,
            unitName: u?.name ?? 'Unidade',
            hoursSummary: formatBusinessHoursSummary(us.workingHours),
          };
        }),
      });
    }

    const profsToDeactivate = existingProfs.filter((p) => !keptProfIds.has(p.id)).map((p) => p.id);
    if (profsToDeactivate.length > 0) {
      await tx.professional.updateMany({
        where: { tenantId, id: { in: profsToDeactivate } },
        data: { isActive: false },
      });
    }

    // 4. Sync ScheduleConfig
    const scheduleConfig = await tx.scheduleConfig.upsert({
      where: { tenantId },
      update: {
        businessHours: globalHours as unknown as Prisma.InputJsonValue,
        slotIntervalMinutes: data.slotIntervalMinutes ?? 30,
      },
      create: {
        tenantId,
        timezone: 'America/Sao_Paulo',
        businessHours: globalHours as unknown as Prisma.InputJsonValue,
        slotIntervalMinutes: data.slotIntervalMinutes ?? 30,
        minAdvanceMinutes: 30,
        bufferMinutes: 10,
        maxConcurrentPerSlot: 1,
        allowAiBooking: true,
        allowAiReschedule: true,
        allowAiCancel: true,
        requireCancelAdvanceMinutes: 60,
        reminderHoursBefore: [24, 2],
        reminderMinutesBefore: [1440, 120],
        sendConfirmationWhatsapp: true,
        sendRescheduleWhatsapp: true,
        sendCancelWhatsapp: true,
      },
    });

    // 5. Sync HealthInsurances for ODONTOLOGIA if configured
    if (data.businessNiche === 'ODONTOLOGIA') {
      const acceptsIns = Boolean(data.nicheAnswers?.acceptsInsurance);
      const rawNames = Array.isArray(data.nicheAnswers?.insuranceNames)
        ? (data.nicheAnswers.insuranceNames as unknown[])
            .map((x) => String(x || '').trim())
            .filter(Boolean)
        : [];
      const unitNames = savedUnits.map((u) => u.name);

      if (acceptsIns && rawNames.length > 0) {
        for (const insName of rawNames) {
          const existing = existingInsurances.find(
            (i) => i.name.toLowerCase() === insName.toLowerCase()
          );
          if (!existing) {
            await tx.healthInsurance.create({
              data: {
                tenantId,
                name: insName,
                isAccepted: true,
                acceptedUnits: unitNames,
                coveredServices: savedServices
                  .filter((s) => !s.requiresInPersonQuote)
                  .map((s) => s.name),
                privateOnlyServices: [],
              },
            });
          } else {
            await tx.healthInsurance.update({
              where: { id: existing.id },
              data: { isAccepted: true, acceptedUnits: unitNames },
            });
          }
        }
      }
    }

    // 6. Build structured businessProfile & update AIAgent
    const paymentSummary = buildUniversalCommercialSummary(data.nicheAnswers || {});
    const businessProfile = {
      businessNiche: data.businessNiche,
      nicheLabel: nicheMeta.label,
      companyName: data.companyName.trim(),
      whatsappNumber: (data.whatsappNumber || '').trim(),
      onboardingCompletedAt: new Date().toISOString(),
      nicheAnswers: data.nicheAnswers,
      ...(paymentSummary ? { paymentMethods: paymentSummary } : {}),
      units: savedUnits.map((u) => ({
        id: u.id,
        name: u.name,
        address: u.address,
        phone: u.phone,
        hoursSummary: formatBusinessHoursSummary(u.businessHours),
      })),
      services: savedServices.map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        durationMinutes: s.durationMinutes,
        price: s.price,
        requiresInPersonQuote: s.requiresInPersonQuote,
      })),
      professionals: savedProfSummaries,
    };

    const generatedPrompt = buildNicheSystemPrompt({
      companyName: data.companyName.trim(),
      niche: data.businessNiche,
      nicheAnswers: data.nicheAnswers,
    });

    const aiAgent = existingAgent
      ? await tx.aIAgent.update({
          where: { tenantId },
          data: {
            name: (data.agentName || existingAgent.name || 'Clara IA').trim(),
            roleTitle: `${nicheMeta.agentRoleDefault} — ${data.companyName.trim()}`,
            tone: data.agentTone || existingAgent.tone || 'Consultivo',
            systemPrompt: generatedPrompt,
            businessProfile: businessProfile as unknown as Prisma.InputJsonValue,
          },
        })
      : await tx.aIAgent.create({
          data: {
            tenantId,
            name: (data.agentName || 'Clara IA').trim(),
            roleTitle: `${nicheMeta.agentRoleDefault} — ${data.companyName.trim()}`,
            tone: data.agentTone || 'Consultivo',
            systemPrompt: generatedPrompt,
            businessProfile: businessProfile as unknown as Prisma.InputJsonValue,
          },
        });

    // 7. Update Tenant as onboardingCompleted = true
    const tenant = await tx.tenant.update({
      where: { id: tenantId },
      data: {
        name: data.companyName.trim(),
        legalName: data.legalName?.trim() || null,
        cpf: data.cpf?.trim() || null,
        cnpj: data.cnpj?.trim() || null,
        rg: data.rg?.trim() || null,
        segment: nicheMeta.label,
        businessNiche: data.businessNiche,
        ...(data.whatsappNumber?.trim() ? { whatsappNumber: data.whatsappNumber.trim() } : {}),
        onboardingCompleted: true,
        onboardingStep: 5,
        onboardingDraft: Prisma.JsonNull,
      },
    });

    return {
      tenant,
      aiAgent,
      scheduleConfig,
      unitsCount: savedUnits.length,
      servicesCount: savedServices.length,
      professionalsCount: savedProfSummaries.length,
      businessProfile,
    };
    },
    { maxWait: 10000, timeout: 30000 }
  );

  await recordAuditLog({
    tenantId,
    userId: params.userId,
    action: 'ONBOARDING_COMPLETED',
    entity: 'tenants',
    entityId: tenantId,
    metadata: {
      businessNiche: data.businessNiche,
      unitsCount: result.unitsCount,
      servicesCount: result.servicesCount,
      professionalsCount: result.professionalsCount,
    },
    ipAddress: params.ipAddress,
  });

  emitToTenant(tenantId, 'schedule:config_updated', {
    tenantId,
    config: result.scheduleConfig,
  });
  emitToTenant(tenantId, 'schedule:updated', {
    tenantId,
    action: 'ONBOARDING_COMPLETED',
  });

  return result;
}
