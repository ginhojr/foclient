export interface FlowNode {
  id: string;
  type: 'TRIGGER' | 'CONDITION' | 'DELAY' | 'ACTION' | 'AI_AGENT';
  label: string;
  x: number;
  y: number;
  config: Record<string, any>;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  branch?: 'default' | 'true' | 'false';
  label?: string;
}

export interface CampaignTemplateDefinition {
  key: string;
  name: string;
  category: string;
  badge: string;
  description: string;
  recommendedFor: string;
  triggerType: string;
  triggerConfig: Record<string, any>;
  audienceSegment: Record<string, any>;
  defaultBudget: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export const CAMPAIGN_TEMPLATES: CampaignTemplateDefinition[] = [
  {
    key: 'referral_optics_free_frame',
    name: 'Indicação de Amigos — Armação Gratuita (Modelo Ótica)',
    category: 'REFERRAL',
    badge: 'Destaque · Indicação',
    description:
      'Após uma compra, aguarda 24h, valida consentimento promocional, envia banner com link exclusivo de indicação e libera benefício configurável quando o amigo indicado concluir uma compra.',
    recommendedFor: 'Óticas, clínicas, varejo e serviços recorrentes (100% personalizável)',
    triggerType: 'PURCHASE_COMPLETED',
    triggerConfig: { minPurchaseAmount: 0 },
    audienceSegment: { marketingOptIn: true, lgpdConsent: true },
    defaultBudget: 500,
    nodes: [
      {
        id: 'n1',
        type: 'TRIGGER',
        label: 'Compra realizada',
        x: 60,
        y: 120,
        config: { triggerType: 'PURCHASE_COMPLETED' },
      },
      {
        id: 'n2',
        type: 'DELAY',
        label: 'Aguardar 24 horas',
        x: 300,
        y: 120,
        config: { amount: 24, unit: 'hours' },
      },
      {
        id: 'n3',
        type: 'CONDITION',
        label: 'Pode receber promoções?',
        x: 540,
        y: 120,
        config: {
          operator: 'AND',
          rules: [
            { field: 'lgpdConsent', op: 'eq', value: true },
            { field: 'marketingOptIn', op: 'eq', value: true },
          ],
        },
      },
      {
        id: 'n4',
        type: 'ACTION',
        label: 'Gerar link exclusivo de indicação',
        x: 800,
        y: 60,
        config: {
          actionType: 'GENERATE_REFERRAL_LINK',
          referrerRewardType: 'FREE_PRODUCT',
          referrerRewardValue: 1,
          referrerRewardDescription: 'Armação Gratuita (Campanha Indique e Ganhe)',
          referredRewardType: 'PERCENT_DISCOUNT',
          referredRewardValue: 10,
          referredRewardDescription: '10% de desconto na primeira compra',
          validityDays: 30,
        },
      },
      {
        id: 'n5',
        type: 'ACTION',
        label: 'Enviar banner + convite WhatsApp',
        x: 1060,
        y: 60,
        config: {
          actionType: 'SEND_WHATSAPP_MEDIA',
          mediaType: 'image',
          mediaUrl: 'https://placehold.co/1080x1080/4f46e5/ffffff/png?text=Indique+e+Ganhe+1+Armacao',
          message:
            'Oi {{nome}}! 😊 Obrigado pela sua compra na *{{empresa}}*!\n\nQue tal ganhar *1 armação gratuita*? Indique um amigo com seu link exclusivo:\n👉 {{link_indicacao}}\n\nCódigo: *{{codigo_indicacao}}*\nAssim que seu amigo concluir a compra, seu benefício é liberado automaticamente! 🎉',
        },
      },
      {
        id: 'n6',
        type: 'ACTION',
        label: 'Adicionar etiqueta "Embaixador"',
        x: 1320,
        y: 60,
        config: { actionType: 'ADD_REMOVE_TAG', mode: 'add', tag: 'Campanha Indicação' },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
      { id: 'e3', source: 'n3', target: 'n4', branch: 'true', label: 'Sim' },
      { id: 'e4', source: 'n4', target: 'n5', branch: 'default' },
      { id: 'e5', source: 'n5', target: 'n6', branch: 'default' },
    ],
  },
  {
    key: 'post_sale_onboarding',
    name: 'Pós-venda & Acompanhamento',
    category: 'POST_SALE',
    badge: 'Relacionamento',
    description: 'Acompanha o cliente após pedido concluído para garantir adaptação e gerar recompra.',
    recommendedFor: 'Todas as empresas',
    triggerType: 'ORDER_COMPLETED',
    triggerConfig: {},
    audienceSegment: { lgpdConsent: true },
    defaultBudget: 0,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Pedido concluído', x: 60, y: 120, config: { triggerType: 'ORDER_COMPLETED' } },
      { id: 'n2', type: 'DELAY', label: 'Aguardar 48 horas', x: 300, y: 120, config: { amount: 48, unit: 'hours' } },
      {
        id: 'n3',
        type: 'ACTION',
        label: 'Enviar mensagem de pós-venda',
        x: 560,
        y: 120,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Olá {{nome}}! Tudo bem? Passando para saber como está sua experiência com {{produto}} na *{{empresa}}*. Se precisar de qualquer ajuste ou suporte, é só responder aqui!',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
    ],
  },
  {
    key: 'loyalty_vip_club',
    name: 'Fidelização & Benefício VIP',
    category: 'LOYALTY',
    badge: 'Fidelização',
    description: 'Premia clientes recorrentes (2+ compras) com cupom exclusivo e tag VIP.',
    recommendedFor: 'Retenção de clientes recorrentes',
    triggerType: 'PAYMENT_CONFIRMED',
    triggerConfig: {},
    audienceSegment: { minPurchaseCount: 2 },
    defaultBudget: 300,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Pagamento confirmado', x: 60, y: 120, config: { triggerType: 'PAYMENT_CONFIRMED' } },
      {
        id: 'n2',
        type: 'CONDITION',
        label: 'Cliente recorrente (2+ compras)?',
        x: 320,
        y: 120,
        config: { operator: 'AND', rules: [{ field: 'purchaseCount', op: 'gte', value: 2 }] },
      },
      {
        id: 'n3',
        type: 'ACTION',
        label: 'Gerar cupom VIP 10%',
        x: 600,
        y: 60,
        config: { actionType: 'GENERATE_COUPON', type: 'PERCENT_DISCOUNT', value: 10, description: 'Cupom VIP Fidelidade 10%', validityDays: 30 },
      },
      {
        id: 'n4',
        type: 'ACTION',
        label: 'Enviar benefício WhatsApp',
        x: 860,
        y: 60,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Parabéns {{nome}}! 🌟 Você entrou para o grupo VIP da *{{empresa}}*. Use o cupom *{{codigo_cupom}}* para *{{desconto}}* válido até {{validade}}.',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'true', label: 'Sim' },
      { id: 'e3', source: 'n3', target: 'n4', branch: 'default' },
    ],
  },
  {
    key: 'inactive_customer_recovery',
    name: 'Recuperação de Clientes Inativos',
    category: 'REACTIVATION',
    badge: 'Retenção',
    description: 'Reativa clientes sem compras há mais de 60 dias com convite personalizado.',
    recommendedFor: 'Clínicas, óticas, salões e comércio',
    triggerType: 'CONTACT_INACTIVE',
    triggerConfig: { inactiveDays: 60 },
    audienceSegment: { marketingOptIn: true, inactiveDays: 60 },
    defaultBudget: 200,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Cliente inativo (60 dias)', x: 60, y: 120, config: { triggerType: 'CONTACT_INACTIVE', inactiveDays: 60 } },
      {
        id: 'n2',
        type: 'ACTION',
        label: 'Enviar convite de retorno',
        x: 340,
        y: 120,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Oi {{nome}}, faz um tempinho que não nos falamos! 😊 A equipe da *{{empresa}}* preparou uma condição especial para o seu retorno. Quer conferir?',
        },
      },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n2', branch: 'default' }],
  },
  {
    key: 'abandoned_deal_recovery',
    name: 'Recuperação de Negociações Abandonadas',
    category: 'ABANDONED_DEAL',
    badge: 'Conversão',
    description: 'Retoma propostas enviadas sem resposta após 24h e notifica o gestor se necessário.',
    recommendedFor: 'Vendas consultivas e CRM Kanban',
    triggerType: 'DEAL_ABANDONED',
    triggerConfig: { abandonedHours: 24 },
    audienceSegment: { stage: 'proposta_enviada' },
    defaultBudget: 0,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Negociação abandonada (24h)', x: 60, y: 120, config: { triggerType: 'DEAL_ABANDONED', abandonedHours: 24 } },
      {
        id: 'n2',
        type: 'ACTION',
        label: 'Enviar follow-up consultivo',
        x: 340,
        y: 120,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Oi {{nome}}! Vi que sua proposta na *{{empresa}}* ainda está em aberto. Ficou alguma dúvida sobre valores ou condições? Posso te ajudar agora!',
        },
      },
      { id: 'n3', type: 'ACTION', label: 'Criar tarefa para atendente', x: 620, y: 120, config: { actionType: 'CREATE_TASK', title: 'Acompanhar proposta em aberto de {{nome}}' } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
    ],
  },
  {
    key: 'customer_birthday',
    name: 'Aniversariantes do Dia',
    category: 'BIRTHDAY',
    badge: 'Relacionamento',
    description: 'Parabeniza automaticamente no aniversário e envia presente/cupom configurável.',
    recommendedFor: 'Todas as empresas',
    triggerType: 'CONTACT_BIRTHDAY',
    triggerConfig: {},
    audienceSegment: { marketingOptIn: true },
    defaultBudget: 150,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Aniversário do cliente', x: 60, y: 120, config: { triggerType: 'CONTACT_BIRTHDAY' } },
      {
        id: 'n2',
        type: 'ACTION',
        label: 'Gerar cupom de aniversário',
        x: 320,
        y: 120,
        config: { actionType: 'GENERATE_COUPON', type: 'PERCENT_DISCOUNT', value: 10, description: 'Presente de Aniversário 10%', validityDays: 15 },
      },
      {
        id: 'n3',
        type: 'ACTION',
        label: 'Enviar parabéns no WhatsApp',
        x: 600,
        y: 120,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Feliz aniversário, {{nome}}! 🎂🎉 A *{{empresa}}* deseja um novo ciclo incrível! Como presente, use o cupom *{{codigo_cupom}}* (válido até {{validade}}).',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
    ],
  },
  {
    key: 'nps_satisfaction_survey',
    name: 'Pesquisa de Satisfação (NPS)',
    category: 'NPS',
    badge: 'Qualidade',
    description: 'Coleta nota de 0 a 10 após atendimento ou entrega e alerta o gestor em caso de baixa avaliação.',
    recommendedFor: 'Clínicas, óticas e operações de serviço',
    triggerType: 'ORDER_COMPLETED',
    triggerConfig: {},
    audienceSegment: { lgpdConsent: true },
    defaultBudget: 0,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Pedido / Atendimento concluído', x: 60, y: 120, config: { triggerType: 'ORDER_COMPLETED' } },
      { id: 'n2', type: 'DELAY', label: 'Aguardar 2 horas', x: 300, y: 120, config: { amount: 2, unit: 'hours' } },
      {
        id: 'n3',
        type: 'ACTION',
        label: 'Enviar pesquisa NPS',
        x: 560,
        y: 120,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Olá {{nome}}! De 0 a 10, o quanto você recomendaria a *{{empresa}}* para um amigo? Sua opinião ajuda muito a melhorar nosso atendimento! ⭐',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
    ],
  },
  {
    key: 'seasonal_promotion',
    name: 'Promoções Sazonais Programadas',
    category: 'SEASONAL',
    badge: 'Sazonal',
    description: 'Disparo agendado para datas comemorativas (Dia das Mães, Black Friday, Volta às Aulas) respeitando opt-in.',
    recommendedFor: 'Campanhas de calendário comercial',
    triggerType: 'SCHEDULED_DATETIME',
    triggerConfig: {},
    audienceSegment: { marketingOptIn: true, lgpdConsent: true },
    defaultBudget: 400,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Data/Horário programado', x: 60, y: 120, config: { triggerType: 'SCHEDULED_DATETIME' } },
      {
        id: 'n2',
        type: 'CONDITION',
        label: 'Aceita comunicações?',
        x: 320,
        y: 120,
        config: { operator: 'AND', rules: [{ field: 'marketingOptIn', op: 'eq', value: true }] },
      },
      {
        id: 'n3',
        type: 'ACTION',
        label: 'Enviar campanha sazonal',
        x: 600,
        y: 60,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Oi {{nome}}! ✨ Começou a campanha especial da *{{empresa}}* com condições exclusivas por tempo limitado. Responda *QUERO* para receber os detalhes!',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'true', label: 'Sim' },
    ],
  },
  {
    key: 'cross_sell_upsell',
    name: 'Venda Complementar (Cross-sell)',
    category: 'CROSS_SELL',
    badge: 'Ticket Médio',
    description: 'Oferece item ou serviço complementar 7 dias após a compra principal.',
    recommendedFor: 'Aumento de ticket médio',
    triggerType: 'PURCHASE_COMPLETED',
    triggerConfig: {},
    audienceSegment: { marketingOptIn: true },
    defaultBudget: 0,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Compra realizada', x: 60, y: 120, config: { triggerType: 'PURCHASE_COMPLETED' } },
      { id: 'n2', type: 'DELAY', label: 'Aguardar 7 dias', x: 300, y: 120, config: { amount: 7, unit: 'days' } },
      {
        id: 'n3',
        type: 'ACTION',
        label: 'Oferecer item complementar',
        x: 560,
        y: 120,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Oi {{nome}}! Quem adquire {{produto}} na *{{empresa}}* costuma aproveitar também nossos itens complementares com condição especial para clientes. Quer ver as opções?',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
    ],
  },
  {
    key: 'service_renewal',
    name: 'Renovação de Produtos ou Serviços',
    category: 'RENEWAL',
    badge: 'Recorrência',
    description: 'Lembra o cliente no momento certo de renovar revisão, lentes, planos ou manutenções.',
    recommendedFor: 'Serviços periódicos e assinaturas',
    triggerType: 'CONTACT_INACTIVE',
    triggerConfig: { inactiveDays: 180 },
    audienceSegment: { marketingOptIn: true, inactiveDays: 180 },
    defaultBudget: 0,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Período de renovação (180 dias)', x: 60, y: 120, config: { triggerType: 'CONTACT_INACTIVE', inactiveDays: 180 } },
      {
        id: 'n2',
        type: 'ACTION',
        label: 'Enviar lembrete de renovação',
        x: 360,
        y: 120,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Olá {{nome}}! Já está no período ideal para sua revisão/renovação na *{{empresa}}*. Deseja que eu consulte os melhores horários para você?',
        },
      },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n2', branch: 'default' }],
  },
  {
    key: 'appointment_reminders',
    name: 'Lembretes Inteligentes de Agendamento',
    category: 'REMINDER',
    badge: 'Agenda',
    description: 'Confirma presença e reduz faltas após cada agendamento realizado.',
    recommendedFor: 'Clínicas, consultórios, salões e oficinas',
    triggerType: 'APPOINTMENT_CREATED',
    triggerConfig: {},
    audienceSegment: { lgpdConsent: true },
    defaultBudget: 0,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Agendamento realizado', x: 60, y: 120, config: { triggerType: 'APPOINTMENT_CREATED' } },
      {
        id: 'n2',
        type: 'ACTION',
        label: 'Enviar orientações pré-atendimento',
        x: 340,
        y: 120,
        config: {
          actionType: 'SEND_WHATSAPP_TEXT',
          message: 'Olá {{nome}}! Seu agendamento na *{{empresa}}* está registrado. Qualquer imprevisto ou dúvida antes da sua visita, pode responder por aqui! 😊',
        },
      },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n2', branch: 'default' }],
  },
  {
    key: 'lead_reactivation',
    name: 'Reativação de Leads com IA Consultiva',
    category: 'LEAD_REACTIVATION',
    badge: 'Aquisição',
    description: 'Reengaja novos leads que ainda não converteram e aciona a Clara IA dentro dos limites comerciais.',
    recommendedFor: 'Qualificação e conversão de leads',
    triggerType: 'LEAD_CREATED',
    triggerConfig: {},
    audienceSegment: { stage: 'novo_lead', marketingOptIn: true },
    defaultBudget: 100,
    nodes: [
      { id: 'n1', type: 'TRIGGER', label: 'Novo lead recebido', x: 60, y: 120, config: { triggerType: 'LEAD_CREATED' } },
      { id: 'n2', type: 'DELAY', label: 'Aguardar 12 horas', x: 300, y: 120, config: { amount: 12, unit: 'hours' } },
      {
        id: 'n3',
        type: 'CONDITION',
        label: 'Ainda está em Novo Lead?',
        x: 540,
        y: 120,
        config: { operator: 'AND', rules: [{ field: 'stage', op: 'eq', value: 'novo_lead' }] },
      },
      {
        id: 'n4',
        type: 'AI_AGENT',
        label: 'Acionar Clara IA (com Guardrails)',
        x: 820,
        y: 60,
        config: {
          promptHint: 'Retome o contato de forma acolhedora e pergunte como podemos ajudar o lead hoje.',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
      { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
      { id: 'e3', source: 'n3', target: 'n4', branch: 'true', label: 'Sim' },
    ],
  },
];

export function getCampaignTemplateByKey(key: string): CampaignTemplateDefinition | undefined {
  return CAMPAIGN_TEMPLATES.find((t) => t.key === key);
}
