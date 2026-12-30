const API_BASE_URL =
  (import.meta as any).env?.VITE_API_URL || 'http://localhost:3333/api';

const ACCESS_TOKEN_KEY = 'foclient_access_token';
const REFRESH_TOKEN_KEY = 'foclient_refresh_token';
const ACTIVE_TENANT_KEY = 'foclient_active_tenant_id';

export function getStoredAccessToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getStoredRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function getStoredTenantId(): string | null {
  return localStorage.getItem(ACTIVE_TENANT_KEY);
}

export function setAuthTokens(accessToken: string, refreshToken?: string, tenantId?: string) {
  localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  if (refreshToken) localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
  if (tenantId) localStorage.setItem(ACTIVE_TENANT_KEY, tenantId);
}

export function setStoredTenantId(tenantId: string) {
  localStorage.setItem(ACTIVE_TENANT_KEY, tenantId);
}

export function clearAuthTokens() {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(ACTIVE_TENANT_KEY);
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 20000
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error(
        'O servidor demorou para responder (pode estar acordando no Render ou o banco de dados está temporariamente indisponível). Tente novamente em alguns segundos.'
      ) as Error & { code?: string };
      timeoutErr.code = 'REQUEST_TIMEOUT';
      throw timeoutErr;
    }
    if (err instanceof TypeError) {
      const netErr = new Error(
        'Não foi possível conectar ao servidor da API. Verifique sua conexão ou tente novamente em instantes.'
      ) as Error & { code?: string };
      netErr.code = 'NETWORK_ERROR';
      throw netErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function tryRefreshAccessToken(): Promise<string | null> {
  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) return null;

  try {
    const res = await fetchWithTimeout(
      `${API_BASE_URL}/auth/refresh`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      },
      12000
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data.accessToken) {
      localStorage.setItem(ACCESS_TOKEN_KEY, data.accessToken);
      return data.accessToken;
    }
    return null;
  } catch {
    return null;
  }
}

export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {},
  retry = true
): Promise<T> {
  const token = getStoredAccessToken();
  const tenantId = getStoredTenantId();

  const headers: Record<string, string> = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (tenantId) {
    headers['x-tenant-id'] = tenantId;
  }

  // Longer timeout for AI simulations, WhatsApp QR handshakes, imports, and batch campaign executions
  const isLongRunningEndpoint =
    endpoint.includes('/ai-agents/simulate') ||
    endpoint.includes('/whatsapp/connect') ||
    endpoint.includes('/contacts/import') ||
    endpoint.includes('/execute');

  const res = await fetchWithTimeout(
    `${API_BASE_URL}${endpoint}`,
    {
      ...options,
      headers,
    },
    isLongRunningEndpoint ? 45000 : 20000
  );

  if (res.status === 401 && retry && !endpoint.startsWith('/auth/login')) {
    const renewed = await tryRefreshAccessToken();
    if (renewed) {
      return apiRequest<T>(endpoint, options, false);
    }
    clearAuthTokens();
    throw new Error('UNAUTHORIZED');
  }

  if (!res.ok) {
    let errMsg = `Erro HTTP ${res.status}`;
    let alternatives: any[] | undefined;
    let errCode: string | undefined;
    let errEmail: string | undefined;
    try {
      const body = await res.json();
      if (body?.error && body?.message && body.error === 'Internal Server Error') {
        errMsg = body.message;
      } else if (body?.error) {
        errMsg = body.error;
      } else if (body?.message) {
        errMsg = body.message;
      }
      if (Array.isArray(body?.alternatives)) alternatives = body.alternatives;
      if (typeof body?.code === 'string') errCode = body.code;
      if (typeof body?.email === 'string') errEmail = body.email;
    } catch {
      // ignore
    }
    const err = new Error(errMsg) as Error & {
      status?: number;
      alternatives?: any[];
      code?: string;
      email?: string;
    };
    err.status = res.status;
    if (alternatives) err.alternatives = alternatives;
    if (errCode) err.code = errCode;
    if (errEmail) err.email = errEmail;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('text/csv')) {
    return (await res.text()) as unknown as T;
  }

  return res.json() as Promise<T>;
}

export const api = {
  // Auth & Tenants
  login: (email: string, password: string) =>
    apiRequest('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  register: (payload: {
    companyName: string;
    businessNiche: string;
    segment?: string;
    name: string;
    whatsappNumber?: string;
    email: string;
    password: string;
    selectedPlan?: 'STARTER' | 'GROWTH' | 'SCALE';
    cardToken?: string;
    cardBrand?: string;
    cardLast4?: string;
    billingConsent?: boolean;
  }) =>
    apiRequest('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  verifyEmail: (email: string, code: string) =>
    apiRequest('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),
  resendVerification: (email: string) =>
    apiRequest('/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  acceptInvite: (token: string, password: string) =>
    apiRequest('/auth/accept-invite', {
      method: 'POST',
      body: JSON.stringify({ token, password }),
    }),
  lookupCep: (cep: string) => apiRequest(`/utils/cep/${encodeURIComponent(cep)}`),
  getPublicPlans: () => apiRequest('/public/plans'),
  // Onboarding Inteligente por Profissão
  getOnboardingCatalog: () => apiRequest('/onboarding/catalog'),
  getOnboardingState: () => apiRequest('/onboarding/state'),
  saveOnboardingDraft: (payload: {
    step: number;
    businessNiche?: string;
    draft: Record<string, unknown>;
  }) =>
    apiRequest('/onboarding/draft', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  completeOnboarding: (payload: Record<string, unknown>) =>
    apiRequest('/onboarding/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  me: () => apiRequest('/auth/me'),
  getTenants: () => apiRequest('/tenants'),
  switchTenant: (tenantId: string) =>
    apiRequest('/tenants/switch', {
      method: 'POST',
      body: JSON.stringify({ tenantId }),
    }),

  // Dashboard
  getDashboardMetrics: () => apiRequest('/dashboard/metrics'),

  // Inbox & Conversations
  getConversations: () => apiRequest('/conversations'),
  openConversationForContact: (contactId: string) =>
    apiRequest('/conversations/open', {
      method: 'POST',
      body: JSON.stringify({ contactId }),
    }),
  getMessages: (conversationId: string) =>
    apiRequest(`/conversations/${conversationId}/messages`),
  sendMessage: (
    conversationId: string,
    content: string,
    mode: 'client_reply' | 'internal_note'
  ) =>
    apiRequest(`/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, mode }),
    }),
  toggleHandoff: (conversationId: string, aiActive?: boolean) =>
    apiRequest(`/conversations/${conversationId}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ aiActive }),
    }),
  transferConversation: (conversationId: string, targetUserId?: string | null, reason?: string) =>
    apiRequest(`/conversations/${conversationId}/transfer`, {
      method: 'POST',
      body: JSON.stringify({ targetUserId: targetUserId ?? null, reason }),
    }),

  // WhatsApp Real Engine (Baileys Multi-Device / Meta Cloud API Strategy)
  getWhatsAppStatus: () => apiRequest('/whatsapp/status'),
  connectWhatsApp: (options?: { fresh?: boolean }) =>
    apiRequest('/whatsapp/connect', {
      method: 'POST',
      body: JSON.stringify({ fresh: Boolean(options?.fresh) }),
    }),
  disconnectWhatsApp: () => apiRequest('/whatsapp/disconnect', { method: 'POST' }),
  sendDirectWhatsApp: (to: string, text: string) =>
    apiRequest('/whatsapp/send', {
      method: 'POST',
      body: JSON.stringify({ to, text }),
    }),
  configureWhatsAppProvider: (payload: {
    provider: 'BAILEYS' | 'META_CLOUD_API';
    phoneNumberId?: string;
    accessToken?: string;
    displayPhoneNumber?: string;
  }) =>
    apiRequest('/whatsapp/provider', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // CRM Kanban
  getDeals: () => apiRequest('/deals'),
  createDeal: (payload: {
    title: string;
    clientName: string;
    phone: string;
    value: number;
    stage: string;
    origin: string;
    tags: string[];
  }) =>
    apiRequest('/deals', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  moveDealStage: (dealId: string, stage: string) =>
    apiRequest(`/deals/${dealId}/stage`, {
      method: 'PATCH',
      body: JSON.stringify({ stage }),
    }),

  // Contacts & LGPD
  getContacts: (params?: { q?: string; tag?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.tag) qs.set('tag', params.tag);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest(`/contacts${suffix}`);
  },
  createContact: (payload: {
    name: string;
    legalName?: string;
    cpf?: string;
    cnpj?: string;
    rg?: string;
    phone: string;
    email?: string;
    stage?: string;
    tags?: string[];
    origin?: string;
    lgpdConsent?: boolean;
  }) =>
    apiRequest('/contacts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  patchContact: (contactId: string, patch: Record<string, unknown>) =>
    apiRequest(`/contacts/${contactId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  importContacts: (rows: { name: string; phone: string; email: string; tag: string }[]) =>
    apiRequest('/contacts/import', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    }),
  anonymizeContact: (contactId: string) =>
    apiRequest(`/contacts/${contactId}/anonymize`, {
      method: 'POST',
    }),
  exportContactsCsv: () => apiRequest<string>('/contacts/export'),
  deleteConversation: (conversationId: string) =>
    apiRequest(`/conversations/${conversationId}`, {
      method: 'DELETE',
    }),

  // AI Agents Studio
  getAIAgent: () => apiRequest('/ai-agents'),
  updateAIAgent: (payload: Record<string, unknown>) =>
    apiRequest('/ai-agents', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  addKnowledgeSource: (payload: {
    type: 'pdf' | 'url';
    title: string;
    sizeOrUrl: string;
    snippet: string;
  }) =>
    apiRequest('/ai-agents/knowledge', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  removeKnowledgeSource: (sourceId: string) =>
    apiRequest(`/ai-agents/knowledge/${sourceId}`, {
      method: 'DELETE',
    }),
  simulateAIAgent: (
    message: string,
    config?: Record<string, unknown>,
    sessionKey?: string
  ) =>
    apiRequest('/ai-agents/simulate', {
      method: 'POST',
      body: JSON.stringify({ message, config, sessionKey }),
    }),
  rateAIMessage: (
    conversationId: string,
    messageId: string,
    rating: 'GOOD' | 'BAD',
    note?: string
  ) =>
    apiRequest(`/conversations/${conversationId}/messages/${messageId}/feedback`, {
      method: 'PATCH',
      body: JSON.stringify({ rating, note }),
    }),
  getAIEnrichment: () => apiRequest('/ai-agents/enrichment'),
  approveAIEnrichment: (id: string, answer: string, title?: string) =>
    apiRequest(`/ai-agents/enrichment/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ answer, title }),
    }),
  ignoreAIEnrichment: (id: string) =>
    apiRequest(`/ai-agents/enrichment/${id}/ignore`, {
      method: 'PATCH',
    }),

  // Billing & Pix
  getSubscription: () => apiRequest('/billing/subscription'),
  updateSubscription: (tier: 'Starter' | 'Growth' | 'Scale') =>
    apiRequest('/billing/subscription', {
      method: 'PATCH',
      body: JSON.stringify({ tier }),
    }),
  savePaymentMethod: (payload: {
    cardToken: string;
    cardBrand: string;
    cardLast4: string;
    billingConsent: boolean;
  }) =>
    apiRequest('/billing/subscription/payment-method', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelTrial: (reason?: string) =>
    apiRequest('/billing/subscription/cancel-trial', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  // Equipe, Contas, Disponibilidade na Fila & Remanejamento
  getTeamMembers: () => apiRequest('/team/members'),
  createTeamMember: (payload: {
    name: string;
    email: string;
    role: 'TENANT_ADMIN' | 'MANAGER' | 'AGENT';
    professionalId?: string | null;
    isAvailableForQueue?: boolean;
    permissions?: Record<string, boolean>;
    sendInvite?: boolean;
    initialPassword?: string;
  }) =>
    apiRequest('/team/members', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTeamMember: (id: string, payload: Record<string, unknown>) =>
    apiRequest(`/team/members/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  inviteTeamMember: (id: string) =>
    apiRequest(`/team/members/${id}/invite`, { method: 'POST' }),
  updateMyAvailability: (payload: {
    isAvailableForQueue: boolean;
    isOnVacation?: boolean;
    vacationNote?: string;
  }) =>
    apiRequest('/team/me/availability', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  reassignMemberWorkload: (
    id: string,
    payload: { targetUserId?: string | null; conversationIds?: string[]; reason?: string }
  ) =>
    apiRequest(`/team/members/${id}/reassign`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Protocolos & Financeiro de Serviços
  getProtocols: (params?: {
    contactId?: string;
    professionalId?: string;
    quoteStatus?: string;
    saleStatus?: string;
    startDate?: string;
    endDate?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.contactId) qs.set('contactId', params.contactId);
    if (params?.professionalId) qs.set('professionalId', params.professionalId);
    if (params?.quoteStatus) qs.set('quoteStatus', params.quoteStatus);
    if (params?.saleStatus) qs.set('saleStatus', params.saleStatus);
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest(`/protocols${suffix}`);
  },
  getProtocolsFinancialSummary: (params?: {
    startDate?: string;
    endDate?: string;
    professionalId?: string;
    quoteStatus?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    if (params?.professionalId) qs.set('professionalId', params.professionalId);
    if (params?.quoteStatus) qs.set('quoteStatus', params.quoteStatus);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest(`/protocols/financial-summary${suffix}`);
  },
  createProtocol: (payload: Record<string, unknown>) =>
    apiRequest('/protocols', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProtocol: (id: string, payload: Record<string, unknown>) =>
    apiRequest(`/protocols/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  generatePix: (conversationId: string, description: string, amount: number) =>
    apiRequest('/pix/generate', {
      method: 'POST',
      body: JSON.stringify({ conversationId, description, amount }),
    }),
  confirmPixWebhook: (payload: {
    pixChargeId?: string;
    messageId?: string;
    conversationId?: string;
  }) =>
    apiRequest('/pix/webhook', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Schedule (Agenda Inteligente e Compartilhada)
  getScheduleBootstrap: (params?: { startDate?: string; endDate?: string }) => {
    const qs = new URLSearchParams();
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest(`/schedule/bootstrap${suffix}`);
  },
  getScheduleAvailability: (params: {
    date: string;
    serviceId?: string;
    durationMinutes?: number;
    professionalId?: string;
    unitId?: string;
    excludeAppointmentId?: string;
    ignoreMinAdvance?: boolean;
  }) => {
    const qs = new URLSearchParams({ date: params.date });
    if (params.serviceId) qs.set('serviceId', params.serviceId);
    if (params.durationMinutes) qs.set('durationMinutes', String(params.durationMinutes));
    if (params.professionalId) qs.set('professionalId', params.professionalId);
    if (params.unitId) qs.set('unitId', params.unitId);
    if (params.excludeAppointmentId) qs.set('excludeAppointmentId', params.excludeAppointmentId);
    if (params.ignoreMinAdvance) qs.set('ignoreMinAdvance', 'true');
    return apiRequest(`/schedule/availability?${qs.toString()}`);
  },
  createAppointment: (payload: Record<string, unknown>) =>
    apiRequest('/schedule/appointments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAppointment: (id: string, payload: Record<string, unknown>) =>
    apiRequest(`/schedule/appointments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  rescheduleAppointment: (id: string, payload: Record<string, unknown>) =>
    apiRequest(`/schedule/appointments/${id}/reschedule`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  updateAppointmentStatus: (id: string, status: string) =>
    apiRequest(`/schedule/appointments/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  cancelAppointment: (id: string, reason?: string) =>
    apiRequest(`/schedule/appointments/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  deleteAppointment: (id: string, reason?: string) =>
    apiRequest(
      `/schedule/appointments/${id}${reason ? `?reason=${encodeURIComponent(reason)}` : ''}`,
      { method: 'DELETE' }
    ),
  getScheduleAudit: (appointmentId?: string) =>
    apiRequest(`/schedule/audit${appointmentId ? `?appointmentId=${appointmentId}` : ''}`),
  getScheduleNotifications: () => apiRequest('/schedule/notifications'),
  processScheduleReminders: () =>
    apiRequest('/schedule/notifications/process', { method: 'POST' }),
  sendManualAppointmentReminder: (appointmentId: string) =>
    apiRequest(`/schedule/appointments/${appointmentId}/send-reminder`, { method: 'POST' }),
  updateScheduleConfig: (payload: Record<string, unknown>) =>
    apiRequest('/schedule/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  createScheduleUnit: (payload: Record<string, unknown>) =>
    apiRequest('/schedule/units', { method: 'POST', body: JSON.stringify(payload) }),
  updateScheduleUnit: (id: string, payload: Record<string, unknown>) =>
    apiRequest(`/schedule/units/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteScheduleUnit: (id: string) =>
    apiRequest(`/schedule/units/${id}`, { method: 'DELETE' }),
  createScheduleProfessional: (payload: {
    name: string;
    specialty?: string;
    unitId?: string | null;
    color?: string;
    maxConcurrent?: number;
  }) =>
    apiRequest('/schedule/professionals', { method: 'POST', body: JSON.stringify(payload) }),
  deleteScheduleProfessional: (id: string) =>
    apiRequest(`/schedule/professionals/${id}`, { method: 'DELETE' }),
  createScheduleService: (payload: {
    name: string;
    description?: string;
    durationMinutes: number;
    bufferMinutes?: number;
    price?: number;
    requiresInPersonQuote?: boolean;
    color?: string;
  }) =>
    apiRequest('/schedule/services', { method: 'POST', body: JSON.stringify(payload) }),
  deleteScheduleService: (id: string) =>
    apiRequest(`/schedule/services/${id}`, { method: 'DELETE' }),
  previewScheduleBlock: (payload: {
    startAt: string;
    endAt: string;
    professionalId?: string | null;
    unitId?: string | null;
  }) =>
    apiRequest('/schedule/blocks/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  notifyBlockAffected: (blockId: string, appointmentIds: string[], customMessage?: string) =>
    apiRequest(`/schedule/blocks/${blockId}/notify-affected`, {
      method: 'POST',
      body: JSON.stringify({ appointmentIds, customMessage }),
    }),
  createScheduleBlock: (payload: {
    title: string;
    reason?: string;
    professionalId?: string | null;
    unitId?: string | null;
    startAt: string;
    endAt: string;
    isAllDay?: boolean;
  }) =>
    apiRequest('/schedule/blocks', { method: 'POST', body: JSON.stringify(payload) }),
  deleteScheduleBlock: (id: string) =>
    apiRequest(`/schedule/blocks/${id}`, { method: 'DELETE' }),

  // Waitlist & Slot Recovery (Fila de Encaixes)
  getWaitlist: (status?: string) =>
    apiRequest(`/schedule/waitlist${status ? `?status=${status}` : ''}`),
  addToWaitlist: (payload: Record<string, unknown>) =>
    apiRequest('/schedule/waitlist', { method: 'POST', body: JSON.stringify(payload) }),
  cancelWaitlistEntry: (id: string) =>
    apiRequest(`/schedule/waitlist/${id}`, { method: 'DELETE' }),

  // Health / Dental Insurances (Convênios)
  getInsurances: () => apiRequest('/ai-agents/insurances'),
  createInsurance: (payload: Record<string, unknown>) =>
    apiRequest('/ai-agents/insurances', { method: 'POST', body: JSON.stringify(payload) }),
  updateInsurance: (id: string, payload: Record<string, unknown>) =>
    apiRequest(`/ai-agents/insurances/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteInsurance: (id: string) =>
    apiRequest(`/ai-agents/insurances/${id}`, { method: 'DELETE' }),

  // Multi-Provider LLM (Gemini + OpenRouter) & Central Modular Skill
  getLLMModels: (params?: { provider?: string; freeOnly?: boolean; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.provider) qs.set('provider', params.provider);
    if (params?.freeOnly) qs.set('freeOnly', 'true');
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest(`/ai-agents/llm/models${suffix}`);
  },
  updateLLMConfig: (payload: Record<string, unknown>) =>
    apiRequest('/ai-agents/llm/config', { method: 'PUT', body: JSON.stringify(payload) }),
  getLLMUsage: () => apiRequest('/ai-agents/llm/usage'),
  getSkillModules: () => apiRequest('/ai-agents/skills'),
  updateSkillModule: (name: string, content: string) =>
    apiRequest(`/ai-agents/skills/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),

  // Optics Module (Fornecedores, Esteira 13 Etapas, Central de Aprovação Humana)
  getOpticsOverview: () => apiRequest('/optics/overview'),
  createSupplier: (payload: Record<string, unknown>) =>
    apiRequest('/optics/suppliers', { method: 'POST', body: JSON.stringify(payload) }),
  deleteSupplier: (id: string) =>
    apiRequest(`/optics/suppliers/${id}`, { method: 'DELETE' }),
  createOpticalOrder: (payload: Record<string, unknown>) =>
    apiRequest('/optics/orders', { method: 'POST', body: JSON.stringify(payload) }),
  updateOpticalOrderStage: (
    id: string,
    payload: { stage: string; note?: string; notifyClient?: boolean }
  ) =>
    apiRequest(`/optics/orders/${id}/stage`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  createSupplierApproval: (payload: Record<string, unknown>) =>
    apiRequest('/optics/approvals', { method: 'POST', body: JSON.stringify(payload) }),
  approveSupplierOrder: (id: string, editedMessage?: string) =>
    apiRequest(`/optics/approvals/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ editedMessage }),
    }),
  rejectSupplierOrder: (id: string, reason?: string) =>
    apiRequest(`/optics/approvals/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  // Campaigns, Automations, AI Policy Guardrails, Referrals & Coupons
  getCampaignsOverview: () => apiRequest('/campaigns/overview'),
  getCampaignTemplates: () => apiRequest('/campaigns/templates'),
  createCampaign: (payload: Record<string, unknown>) =>
    apiRequest('/campaigns', { method: 'POST', body: JSON.stringify(payload) }),
  updateCampaign: (id: string, payload: Record<string, unknown>) =>
    apiRequest(`/campaigns/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  updateCampaignStatus: (id: string, status: string, scheduledAt?: string | null) =>
    apiRequest(`/campaigns/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, scheduledAt }),
    }),
  deleteCampaign: (id: string) => apiRequest(`/campaigns/${id}`, { method: 'DELETE' }),
  simulateCampaign: (payload: Record<string, unknown>) =>
    apiRequest('/campaigns/simulate', { method: 'POST', body: JSON.stringify(payload) }),
  previewCampaignAudience: (payload: {
    audienceSegment?: Record<string, unknown>;
    category?: string;
    contactIds?: string[];
  }) =>
    apiRequest('/campaigns/audience-preview', { method: 'POST', body: JSON.stringify(payload) }),
  executeCampaign: (
    id: string,
    payload: { contactIds?: string[]; dryRun?: boolean; skipDelay?: boolean; batchKey?: string }
  ) =>
    apiRequest(`/campaigns/${id}/execute`, { method: 'POST', body: JSON.stringify(payload) }),
  retryCampaignRun: (campaignId: string, runId: string) =>
    apiRequest(`/campaigns/${campaignId}/runs/${runId}/retry`, { method: 'POST' }),
  triggerCampaignEvent: (payload: Record<string, unknown>) =>
    apiRequest('/campaigns/trigger-event', { method: 'POST', body: JSON.stringify(payload) }),
  getCampaignRuns: (campaignId?: string) =>
    apiRequest(`/campaigns/runs${campaignId ? `?campaignId=${encodeURIComponent(campaignId)}` : ''}`),
  getContactCampaignHistory: (contactId: string) =>
    apiRequest(`/campaigns/contacts/${contactId}/history`),
  getCampaignAssets: () => apiRequest('/campaigns/assets'),
  createCampaignAsset: (payload: Record<string, unknown>) =>
    apiRequest('/campaigns/assets', { method: 'POST', body: JSON.stringify(payload) }),
  deleteCampaignAsset: (id: string) => apiRequest(`/campaigns/assets/${id}`, { method: 'DELETE' }),
  getAIPolicy: () => apiRequest('/campaigns/ai-policy'),
  updateAIPolicy: (payload: Record<string, unknown>) =>
    apiRequest('/campaigns/ai-policy', { method: 'PUT', body: JSON.stringify(payload) }),
  testAIPolicyGuard: (sampleReply: string) =>
    apiRequest('/campaigns/ai-policy/test-guard', {
      method: 'POST',
      body: JSON.stringify({ sampleReply }),
    }),
  getReferralsAndCoupons: () => apiRequest('/campaigns/referrals'),
  createReferralLink: (campaignId: string, referrerContactId: string) =>
    apiRequest('/campaigns/referrals/link', {
      method: 'POST',
      body: JSON.stringify({ campaignId, referrerContactId }),
    }),
  registerReferral: (referralCode: string, referredContactId: string) =>
    apiRequest('/campaigns/referrals/register', {
      method: 'POST',
      body: JSON.stringify({ referralCode, referredContactId }),
    }),
  qualifyReferral: (referredContactId: string, revenueAmount: number) =>
    apiRequest('/campaigns/referrals/qualify', {
      method: 'POST',
      body: JSON.stringify({ referredContactId, revenueAmount }),
    }),
  createCoupon: (payload: Record<string, unknown>) =>
    apiRequest('/campaigns/coupons', { method: 'POST', body: JSON.stringify(payload) }),
  redeemCoupon: (code: string) =>
    apiRequest('/campaigns/coupons/redeem', { method: 'POST', body: JSON.stringify({ code }) }),
};
