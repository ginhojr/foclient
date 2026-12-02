import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const tenant = await prisma.tenant.findFirst({
    where: { slug: 'clinica-sorriso-prime' },
    include: { units: true, professionals: true, scheduleServices: true, aiAgent: true },
  });

  if (!tenant) {
    console.log('Tenant clinica-sorriso-prime não encontrado.');
    return;
  }

  console.log(`🦷 Enriquecendo base completa de "${tenant.name}" no Neon...`);

  // 1. Units (ensure rich address & phone)
  let unitJardins = tenant.units.find((u) => u.name.toLowerCase().includes('jardins'));
  if (!unitJardins) {
    unitJardins = await prisma.unit.create({
      data: {
        tenantId: tenant.id,
        name: 'Unidade Jardins',
        address: 'Av. Paulista, 1840 — Jardins, São Paulo/SP (Estacionamento com manobrista cortesia)',
        phone: '+55 (11) 94002-8922',
      },
    });
  } else {
    unitJardins = await prisma.unit.update({
      where: { id: unitJardins.id },
      data: {
        address: 'Av. Paulista, 1840 — Jardins, São Paulo/SP (Estacionamento com manobrista cortesia)',
        phone: '+55 (11) 94002-8922',
      },
    });
  }

  let unitMoema = tenant.units.find((u) => u.name.toLowerCase().includes('moema'));
  if (!unitMoema) {
    unitMoema = await prisma.unit.create({
      data: {
        tenantId: tenant.id,
        name: 'Unidade Moema',
        address: 'Al. dos Nhambiquaras, 620 — Moema, São Paulo/SP (Próximo ao Metrô Moema)',
        phone: '+55 (11) 94002-8923',
      },
    });
  } else {
    unitMoema = await prisma.unit.update({
      where: { id: unitMoema.id },
      data: {
        address: 'Al. dos Nhambiquaras, 620 — Moema, São Paulo/SP (Próximo ao Metrô Moema)',
        phone: '+55 (11) 94002-8923',
      },
    });
  }

  // 2. Complete Services Catalog (priced + in-person quote only)
  const servicesCatalog = [
    {
      name: 'Avaliação Digital 3D',
      category: 'Diagnóstico',
      description: 'Escaneamento intraoral 3D digital e plano de tratamento completo (valor abatido no tratamento).',
      durationMinutes: 30,
      bufferMinutes: 10,
      price: 250,
      requiresInPersonQuote: false,
      color: '#4f46e5',
    },
    {
      name: 'Limpeza e Profilaxia Completa',
      category: 'Prevenção',
      description: 'Remoção de tártaro com ultrassom, jato de bicarbonato e aplicação de flúor.',
      durationMinutes: 45,
      bufferMinutes: 10,
      price: 320,
      requiresInPersonQuote: false,
      color: '#10b981',
    },
    {
      name: 'Clareamento a Laser',
      category: 'Estética',
      description: 'Protocolo em 2 sessões a laser de alta performance com 10% de desconto à vista no Pix.',
      durationMinutes: 60,
      bufferMinutes: 15,
      price: 1290,
      requiresInPersonQuote: false,
      color: '#0ea5e9',
    },
    {
      name: 'Restauração Estética em Resina',
      category: 'Dentística',
      description: 'Restauração de alta estética com resina composta importada.',
      durationMinutes: 45,
      bufferMinutes: 10,
      price: 380,
      requiresInPersonQuote: false,
      color: '#14b8a6',
    },
    {
      name: 'Consulta Lentes de Porcelana',
      category: 'Estética',
      description: 'Planejamento digital do sorriso (DSD) e mock-up para lentes de contato dental.',
      durationMinutes: 45,
      bufferMinutes: 15,
      price: 350,
      requiresInPersonQuote: false,
      color: '#8b5cf6',
    },
    {
      name: 'Extração Dentária / Siso',
      category: 'Cirurgia',
      description: 'Extração simples ou de siso incluso realizada por cirurgião bucomaxilofacial. Orçamento definido presencialmente após avaliação clínica e radiografia.',
      durationMinutes: 60,
      bufferMinutes: 15,
      price: 0,
      requiresInPersonQuote: true,
      color: '#ef4444',
    },
    {
      name: 'Implante Dentário',
      category: 'Implantodontia',
      description: 'Implante unitário ou carga imediata com planejamento 3D. Orçamento somente presencial após avaliação e tomografia.',
      durationMinutes: 60,
      bufferMinutes: 15,
      price: 0,
      requiresInPersonQuote: true,
      color: '#f59e0b',
    },
    {
      name: 'Aparelho Ortodôntico / Invisalign',
      category: 'Ortodontia',
      description: 'Alinhadores invisíveis Invisalign ou aparelho autoligado. Orçamento fechado presencialmente após escaneamento 3D.',
      durationMinutes: 45,
      bufferMinutes: 10,
      price: 0,
      requiresInPersonQuote: true,
      color: '#6366f1',
    },
    {
      name: 'Prótese Dentária / Protocolo',
      category: 'Reabilitação',
      description: 'Reabilitação oral com próteses fixas ou protocolo sobre implantes. Orçamento somente presencial.',
      durationMinutes: 60,
      bufferMinutes: 15,
      price: 0,
      requiresInPersonQuote: true,
      color: '#ec4899',
    },
  ];

  const serviceByName = new Map<string, string>();
  for (const svc of servicesCatalog) {
    const existing = await prisma.scheduleService.findFirst({
      where: { tenantId: tenant.id, name: svc.name },
    });
    if (existing) {
      const upd = await prisma.scheduleService.update({
        where: { id: existing.id },
        data: svc,
      });
      serviceByName.set(upd.name, upd.id);
    } else {
      const created = await prisma.scheduleService.create({
        data: { tenantId: tenant.id, ...svc },
      });
      serviceByName.set(created.name, created.id);
    }
  }

  // 3. Professionals with explicit procedure compatibility (serviceIds)
  const renataServices = [
    'Avaliação Digital 3D',
    'Limpeza e Profilaxia Completa',
    'Clareamento a Laser',
    'Restauração Estética em Resina',
    'Consulta Lentes de Porcelana',
  ]
    .map((n) => serviceByName.get(n))
    .filter(Boolean) as string[];

  const brunoServices = [
    'Avaliação Digital 3D',
    'Extração Dentária / Siso',
    'Implante Dentário',
    'Aparelho Ortodôntico / Invisalign',
    'Prótese Dentária / Protocolo',
  ]
    .map((n) => serviceByName.get(n))
    .filter(Boolean) as string[];

  const camilaServices = [
    'Avaliação Digital 3D',
    'Limpeza e Profilaxia Completa',
    'Restauração Estética em Resina',
    'Clareamento a Laser',
  ]
    .map((n) => serviceByName.get(n))
    .filter(Boolean) as string[];

  const profSpecs = [
    {
      name: 'Dra. Renata Almeida',
      specialty: 'Odontologia Estética, Clareamento & Lentes de Porcelana',
      unitId: unitJardins.id,
      color: '#4f46e5',
      serviceIds: renataServices,
    },
    {
      name: 'Dr. Bruno Cavalcanti',
      specialty: 'Cirurgia, Extração de Siso, Implantodontia & Ortodontia',
      unitId: unitMoema.id,
      color: '#0ea5e9',
      serviceIds: brunoServices,
    },
    {
      name: 'Dra. Camila Ferreira',
      specialty: 'Clínica Geral, Profilaxia & Restaurações Estéticas',
      unitId: unitJardins.id,
      color: '#10b981',
      serviceIds: camilaServices,
    },
  ];

  for (const prof of profSpecs) {
    const existing = await prisma.professional.findFirst({
      where: { tenantId: tenant.id, name: prof.name },
    });
    if (existing) {
      await prisma.professional.update({ where: { id: existing.id }, data: prof });
    } else {
      await prisma.professional.create({ data: { tenantId: tenant.id, ...prof } });
    }
  }

  // 4. Health Insurances (Convênios Odontológicos completos)
  await prisma.healthInsurance.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.healthInsurance.createMany({
    data: [
      {
        tenantId: tenant.id,
        name: 'Bradesco Dental',
        category: 'ODONTOLOGICO',
        isAccepted: true,
        coveredServices: [
          'Avaliação Digital 3D',
          'Limpeza e Profilaxia Completa',
          'Restauração Estética em Resina',
          'Extração Dentária / Siso',
        ],
        uncoveredServices: ['Implante Dentário', 'Prótese Dentária / Protocolo'],
        privateOnlyServices: ['Clareamento a Laser', 'Consulta Lentes de Porcelana', 'Aparelho Ortodôntico / Invisalign'],
        restrictions: 'Necessário apresentar carteirinha ativa e documento com foto.',
        waitingPeriod: 'Conforme plano contratado (urgências geralmente sem carência).',
        acceptedUnits: ['Unidade Jardins', 'Unidade Moema'],
        acceptedProfessionals: ['Dra. Renata Almeida', 'Dr. Bruno Cavalcanti', 'Dra. Camila Ferreira'],
        conditions: 'Procedimentos estéticos (Clareamento, Lentes e Invisalign) são exclusivamente particulares.',
      },
      {
        tenantId: tenant.id,
        name: 'SulAmérica Odonto',
        category: 'ODONTOLOGICO',
        isAccepted: true,
        coveredServices: [
          'Avaliação Digital 3D',
          'Limpeza e Profilaxia Completa',
          'Restauração Estética em Resina',
          'Extração Dentária / Siso',
        ],
        uncoveredServices: ['Implante Dentário'],
        privateOnlyServices: ['Clareamento a Laser', 'Consulta Lentes de Porcelana', 'Aparelho Ortodôntico / Invisalign'],
        restrictions: 'Sujeito à aprovação de guia no ato do atendimento.',
        waitingPeriod: 'Consulte a carência do seu plano no app SulAmérica.',
        acceptedUnits: ['Unidade Jardins', 'Unidade Moema'],
        acceptedProfessionals: ['Dra. Renata Almeida', 'Dr. Bruno Cavalcanti', 'Dra. Camila Ferreira'],
        conditions: 'Cobertura clínica e preventiva; estética e implantes são particulares.',
      },
      {
        tenantId: tenant.id,
        name: 'Amil Dental',
        category: 'ODONTOLOGICO',
        isAccepted: true,
        coveredServices: ['Limpeza e Profilaxia Completa', 'Restauração Estética em Resina', 'Avaliação Digital 3D'],
        uncoveredServices: ['Implante Dentário', 'Prótese Dentária / Protocolo'],
        privateOnlyServices: ['Clareamento a Laser', 'Consulta Lentes de Porcelana', 'Aparelho Ortodôntico / Invisalign'],
        restrictions: 'Atendimento pelo plano Amil Dental somente na Unidade Moema.',
        waitingPeriod: 'Conforme regra do plano Amil.',
        acceptedUnits: ['Unidade Moema'],
        acceptedProfessionals: ['Dr. Bruno Cavalcanti', 'Dra. Camila Ferreira'],
        conditions: 'Estética e ortodontia invisível disponíveis apenas no particular.',
      },
      {
        tenantId: tenant.id,
        name: 'Unimed Odonto',
        category: 'ODONTOLOGICO',
        isAccepted: false,
        coveredServices: [],
        uncoveredServices: ['Todos os procedimentos'],
        privateOnlyServices: ['Todos os procedimentos'],
        restrictions: 'Não atendemos Unimed Odonto diretamente, mas emitimos nota fiscal para reembolso caso o plano possua livre escolha.',
        waitingPeriod: '',
        acceptedUnits: [],
        acceptedProfessionals: [],
        conditions: 'Atendimento particular com emissão de recibo/NF para reembolso.',
      },
    ],
  });

  // 5. Enrich AI Agent RAG & Business Profile
  const richDocs = [
    {
      id: 'kb-sp-1',
      type: 'pdf',
      title: 'Tabela_Precos_SorrisoPrime_2026.pdf',
      sizeOrUrl: '2.1 MB',
      addedAt: '01/12/2026',
      snippet:
        'Avaliação Digital 3D: R$ 250,00 (abatido se fechar tratamento). Limpeza e Profilaxia Completa: R$ 320,00. Restauração Estética em Resina: R$ 380,00. Clareamento a Laser (2 sessões): R$ 1.290,00 com 10% de desconto à vista no Pix. Consulta Lentes de Porcelana: R$ 350,00.',
    },
    {
      id: 'kb-sp-2',
      type: 'pdf',
      title: 'Procedimentos_Orcamento_Presencial.pdf',
      sizeOrUrl: '1.4 MB',
      addedAt: '01/12/2026',
      snippet:
        'Extração Dentária / Siso, Implante Dentário, Aparelho Ortodôntico / Invisalign e Prótese / Protocolo exigem avaliação clínica presencial (e radiografia/tomografia quando necessário) para orçamento exato. Atendemos na Unidade Jardins (Av. Paulista, 1840) e Unidade Moema (Al. dos Nhambiquaras, 620), de segunda a sexta das 08h às 18h e sábados das 08h às 13h.',
    },
    {
      id: 'kb-sp-3',
      type: 'url',
      title: 'Formas de Pagamento e Parcelamento',
      sizeOrUrl: 'https://sorrisoprime.com.br/pagamento',
      addedAt: '01/12/2026',
      snippet:
        'Aceitamos Pix (com 10% de desconto à vista em tratamentos particulares), cartão de crédito em até 12x sem juros e débito. Emitimos nota fiscal para reembolso em planos com livre escolha.',
    },
    {
      id: 'kb-sp-4',
      type: 'url',
      title: 'Unidades, Endereços e Horários',
      sizeOrUrl: 'https://sorrisoprime.com.br/unidades',
      addedAt: '01/12/2026',
      snippet:
        'Unidade Jardins: Av. Paulista, 1840 — SP (manobrista cortesia). Unidade Moema: Al. dos Nhambiquaras, 620 — SP (próximo ao Metrô Moema). Funcionamento: Segunda a Sexta das 08h às 18h (intervalo 12h às 13h) e Sábados das 08h às 13h.',
    },
  ];

  await prisma.aIAgent.upsert({
    where: { tenantId: tenant.id },
    update: {
      knowledgeDocuments: richDocs as unknown as Prisma.InputJsonValue,
      businessProfile: {
        description: 'Clínica odontológica completa especializada em estética, implantes, cirurgia, ortodontia e prevenção.',
        paymentMethods: 'Pix (10% off à vista no particular), Cartão de Crédito até 12x sem juros, Débito e Convênios Odontológicos cadastrados.',
        commercialPolicies: 'Serviços complexos (Implante, Extração/Siso, Aparelho/Invisalign e Prótese) possuem orçamento definido somente em avaliação presencial.',
        attendanceHours: 'Segunda a Sexta das 08h às 18h (almoço 12h–13h) e Sábados das 08h às 13h.',
      } as Prisma.InputJsonValue,
    },
    create: {
      tenantId: tenant.id,
      name: 'Clara IA',
      tone: 'Consultivo',
      systemPrompt: 'Atue como atendente consultiva, calorosa e objetiva da Clínica Sorriso Prime.',
      knowledgeDocuments: richDocs as unknown as Prisma.InputJsonValue,
    },
  });

  console.log('✅ Clínica Sorriso Prime enriquecida com 9 serviços, 3 profissionais compatíveis, 2 unidades, 4 convênios e base RAG completa!');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
