export type ScreenId =
  | 'dashboard'
  | 'inbox'
  | 'schedule'
  | 'campaigns'
  | 'optics'
  | 'kanban'
  | 'contacts'
  | 'ai-studio'
  | 'channels'
  | 'billing'
  | 'onboarding'
  | 'super-admin';

export type BusinessNiche =
  | 'ODONTOLOGIA'
  | 'ESTETICA'
  | 'OTICA'
  | 'MECANICA'
  | 'IMOBILIARIA'
  | 'OUTROS';

export type AppointmentStatus =
  | 'SCHEDULED'
  | 'CONFIRMED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW';

export type AppointmentOrigin = 'MANUAL' | 'AI' | 'WHATSAPP' | 'WEBSITE';

export interface DayHoursConfig {
  enabled: boolean;
  open: string;
  close: string;
  breakStart?: string;
  breakEnd?: string;
}

export interface ScheduleConfig {
  id: string;
  tenantId: string;
  timezone: string;
  businessHours: Record<string, DayHoursConfig>;
  minAdvanceMinutes: number;
  slotIntervalMinutes: number;
  bufferMinutes: number;
  maxConcurrentPerSlot: number;
  allowAiBooking: boolean;
  allowAiReschedule: boolean;
  allowAiCancel: boolean;
  requireCancelAdvanceMinutes: number;
  reminderHoursBefore: number[];
  reminderMinutesBefore?: number[];
  sendConfirmationWhatsapp: boolean;
  sendRescheduleWhatsapp: boolean;
  sendCancelWhatsapp: boolean;
  aiProactiveFeedback?: boolean;
  aiProactiveFeedbackDelayMin?: number;
  aiProactiveNoShowRecovery?: boolean;
  aiProactiveCancelReengage?: boolean;
  aiProactiveWaitlistOffer?: boolean;
  aiProactiveReturnReminder?: boolean;
}

export interface UnitHoliday {
  id?: string;
  date: string; // YYYY-MM-DD
  name: string;
  isOpen: boolean;
  open?: string;
  close?: string;
  breakStart?: string;
  breakEnd?: string;
}

export interface ScheduleUnit {
  id: string;
  name: string;
  address: string;
  cep?: string;
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  phone: string;
  businessHours?: Record<string, DayHoursConfig> | null;
  holidays?: UnitHoliday[] | null;
  isActive: boolean;
}

export interface ProfessionalUnitSchedule {
  id?: string;
  unitId: string;
  workingHours: Record<string, DayHoursConfig>;
  isActive?: boolean;
  unit?: ScheduleUnit | null;
}

export interface ScheduleProfessional {
  id: string;
  unitId: string | null;
  userId?: string | null;
  name: string;
  specialty: string;
  email: string;
  phone: string;
  color: string;
  serviceIds?: string[];
  workingHours?: Record<string, DayHoursConfig> | null;
  unitSchedules?: ProfessionalUnitSchedule[];
  maxConcurrent: number;
  isActive: boolean;
}

export interface ScheduleServiceItem {
  id: string;
  name: string;
  category?: string;
  description: string;
  durationMinutes: number;
  bufferMinutes: number;
  price: number;
  requiresInPersonQuote?: boolean;
  color: string;
  isActive: boolean;
}

export interface ScheduleBlock {
  id: string;
  professionalId: string | null;
  unitId: string | null;
  title: string;
  reason: string;
  startAt: string;
  endAt: string;
  isAllDay: boolean;
}

export interface AppointmentRecord {
  id: string;
  tenantId: string;
  contactId: string | null;
  clientName: string;
  clientPhone: string;
  serviceId: string | null;
  serviceName: string;
  professionalId: string | null;
  professionalName: string | null;
  professionalColor: string;
  unitId: string | null;
  unitName: string | null;
  startAt: string;
  endAt: string;
  date: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  status: AppointmentStatus;
  origin: AppointmentOrigin;
  notes: string;
  internalNotes: string;
  createdByType: 'OWNER' | 'STAFF' | 'AI' | 'SYSTEM';
  requiresInPersonQuote?: boolean;
  servicePrice?: number;
  protocolId?: string | null;
  protocolCode?: string | null;
  protocolQuoteStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  protocolNegotiatedAmount?: number;
  protocolAmountReceived?: number;
  createdAt: string;
  updatedAt: string;
}

export interface AvailabilitySlot {
  startAt: string;
  endAt: string;
  label: string;
}

export interface AppointmentAuditRecord {
  id: string;
  appointmentId: string;
  actorType: 'OWNER' | 'STAFF' | 'AI' | 'SYSTEM';
  actorName: string;
  action: 'CREATED' | 'UPDATED' | 'RESCHEDULED' | 'CANCELLED' | 'DELETED' | 'STATUS_CHANGED';
  previousData: any;
  newData: any;
  createdAt: string;
  appointment?: {
    clientName: string;
    serviceName: string;
    startAt: string;
  };
}

export interface AppointmentNotificationRecord {
  id: string;
  appointmentId: string;
  type:
    | 'CONFIRMATION'
    | 'REMINDER'
    | 'RESCHEDULE'
    | 'CANCELLATION'
    | 'UPDATE'
    | 'FEEDBACK'
    | 'NO_SHOW_RECOVERY';
  reminderOffsetHours: number | null;
  reminderOffsetMinutes?: number | null;
  scheduledFor: string;
  sentAt: string | null;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED_NO_CONSENT';
  recipientPhone: string;
  messagePreview: string;
  errorMessage: string | null;
  createdAt: string;
  appointment?: {
    clientName: string;
    serviceName: string;
    startAt: string;
  };
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'SUPER_ADMIN' | 'TENANT_ADMIN' | 'MANAGER' | 'AGENT';
  tenantId: string;
  tenantName: string;
  isAvailableForQueue?: boolean;
  isOnVacation?: boolean;
  permissions?: Record<string, boolean>;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: 'SUPER_ADMIN' | 'TENANT_ADMIN' | 'MANAGER' | 'AGENT';
  isActive: boolean;
  emailVerified?: boolean;
  isAvailableForQueue: boolean;
  isOnVacation: boolean;
  vacationNote: string;
  permissions: Record<string, boolean>;
  invitePending: boolean;
  activeConversationsCount: number;
  professionalId: string | null;
  professionalName: string | null;
  professionalSpecialty: string | null;
  createdAt: string;
}

export interface ServiceProtocol {
  id: string;
  tenantId: string;
  code: string;
  contactId: string;
  contactName: string;
  contactPhone: string;
  conversationId: string | null;
  appointmentId: string | null;
  appointmentStartAt: string | null;
  appointmentStatus: string | null;
  unitName: string | null;
  serviceId: string | null;
  serviceName: string;
  professionalId: string | null;
  professionalName: string | null;
  assignedUserId: string | null;
  assignedUserName: string | null;
  isInPersonQuote: boolean;
  quoteStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  quotedAmount: number;
  negotiatedAmount: number;
  saleStatus: 'OPEN' | 'SOLD' | 'LOST';
  amountReceived: number;
  pendingAmount: number;
  paymentMethod: string;
  paidAt: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceFinancialSummary {
  totalProtocols: number;
  totalQuoted: number;
  totalSold: number;
  totalReceived: number;
  pendingToReceive: number;
  pendingQuotesCount: number;
  approvedQuotesCount: number;
  rejectedQuotesCount: number;
  inPersonQuotesCount: number;
}

export interface WhatsAppLiveStatus {
  provider: 'BAILEYS' | 'OPENWA' | 'META_CLOUD_API';
  engineName: string;
  status: 'DISCONNECTED' | 'CONNECTING' | 'QR_READY' | 'CONNECTED';
  statusDetail?: string | null;
  qrCode: string | null;
  phoneNumber: string | null;
  lastConnectedAt?: string | null;
}

export type ThemeMode = 'light' | 'dark';

export type CrmStage =
  | 'novo_lead'
  | 'qualificado_ia'
  | 'proposta_enviada'
  | 'aguardando_pagamento'
  | 'ganho';

export const CRM_STAGES: { id: CrmStage; label: string; shortLabel: string }[] = [
  { id: 'novo_lead', label: 'Novo Lead', shortLabel: 'Novo Lead' },
  { id: 'qualificado_ia', label: 'Qualificado pela IA', shortLabel: 'Qualificado IA' },
  { id: 'proposta_enviada', label: 'Proposta Enviada', shortLabel: 'Proposta' },
  { id: 'aguardando_pagamento', label: 'Aguardando Pagamento', shortLabel: 'Aguard. Pix' },
  { id: 'ganho', label: 'Ganho', shortLabel: 'Ganho' },
];

export type ConversationStatus = 'ia' | 'humano' | 'aguardando';

export type MessageSender = 'client' | 'human' | 'ai' | 'internal_note';

export interface PixChargePayload {
  id: string;
  description: string;
  amount: number;
  status: 'pendente' | 'pago';
  copyPasteCode: string;
  expiresAt: string;
  paidAt?: string;
}

export interface ChatMessage {
  id: string;
  sender: MessageSender;
  senderName: string;
  content: string;
  timestamp: string;
  pix?: PixChargePayload;
}

export interface Conversation {
  id: string;
  contactId: string;
  assignedUserId?: string | null;
  assignedUserName?: string | null;
  status: ConversationStatus;
  unreadCount: number;
  channel: 'WhatsApp Oficial';
  lastMessageAt: string;
  lastMessageAtIso?: string;
  aiActive: boolean;
  aiSummary: string;
  messages: ChatMessage[];
}

export type LgpdStatus = 'ativo' | 'opt_out' | 'anonimizado';

export interface Contact {
  id: string;
  name: string;
  legalName?: string;
  cpf?: string;
  cnpj?: string;
  rg?: string;
  phone: string;
  email: string;
  stage: CrmStage;
  tags: string[];
  lgpdStatus: LgpdStatus;
  lgpdVerifiedAt?: string;
  origin: string;
  avatarInitials: string;
}

export interface Deal {
  id: string;
  contactId: string;
  title: string;
  clientName: string;
  value: number;
  stage: CrmStage;
  tags: string[];
  origin: string;
  lastInteraction: string;
}

export type AgentTone = 'Consultivo' | 'Amigável' | 'Direto';

export interface KnowledgeSource {
  id: string;
  type: 'pdf' | 'url';
  title: string;
  sizeOrUrl: string;
  addedAt: string;
  snippet: string;
}

export interface AIAgentConfig {
  name: string;
  roleTitle: string;
  tone: AgentTone;
  systemPrompt: string;
  skills: {
    transcribeAudio: boolean;
    generatePixLink: boolean;
    handoffOnFrustration: boolean;
  };
  knowledgeBase: KnowledgeSource[];
}

export type PlanTier = 'Starter' | 'Growth' | 'Scale';

export interface TenantPlanUsage {
  tier: PlanTier;
  monthlyPrice: number;
  usersUsed: number;
  usersLimit: number;
  whatsappUsed: number;
  whatsappLimit: number;
  aiInteractionsUsed: number;
  aiInteractionsLimit: number;
  renewalDate: string;
  subscriptionStatus?: 'TRIALING' | 'ACTIVE' | 'CANCELLED' | 'PAST_DUE' | string;
  trialEndsAt?: string | null;
  cardBrand?: string | null;
  cardLast4?: string | null;
  cancelledAt?: string | null;
}

export interface BillingInvoice {
  id: string;
  date: string;
  description: string;
  type: 'Assinatura SaaS' | 'Pix no Chat';
  clientOrRef: string;
  amount: number;
  status: 'Pago' | 'Pendente';
}

export interface DailyVolumePoint {
  day: string;
  ia: number;
  humano: number;
}

export interface ActivityEvent {
  id: string;
  type: 'pix_confirmed' | 'ai_handoff' | 'deal_won';
  title: string;
  subtitle: string;
  timestamp: string;
  amount?: number;
}

export type TenantStatus = 'Ativo' | 'Trial' | 'Inadimplente';

export interface TenantData {
  id: string;
  name: string;
  segment: string;
  businessNiche?: BusinessNiche | null;
  onboardingCompleted?: boolean;
  onboardingStep?: number;
  whatsappNumber: string;
  status: TenantStatus;
  mrr: number;
  avgResponseSeconds: number;
  baseChatsToday: number;
  chatsGrowthPct: number;
  baseAiResolvedPct: number;
  dailyVolume: DailyVolumePoint[];
  recentActivity: ActivityEvent[];
  contacts: Contact[];
  conversations: Conversation[];
  deals: Deal[];
  agentConfig: AIAgentConfig;
  billing: TenantPlanUsage;
  invoices: BillingInvoice[];
  quickReplies: { shortcut: string; title: string; text: string }[];
}

export interface AppNotification {
  id: string;
  tenantId: string;
  title: string;
  description: string;
  time: string;
  read: boolean;
  screen: ScreenId;
  conversationId?: string;
  contactId?: string;
  kind?: 'message' | 'handoff' | 'system';
}

export interface AIUnansweredQuestionRecord {
  id: string;
  tenantId: string;
  conversationId: string | null;
  contactName: string;
  question: string;
  aiResponse: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'IGNORED';
  adminAnswer: string | null;
  resolvedAt: string | null;
  createdAt: string;
}
