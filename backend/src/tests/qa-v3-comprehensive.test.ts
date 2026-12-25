import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { getOrCreateAIPolicy } from '../services/ai-policy-guard.service';
import {
  emitAutomationEvent,
  executeCampaignControlled,
  resolveCampaignAudience,
} from '../services/automation-engine.service';
import { resolveBusinessNiche } from '../services/onboarding.service';
import { assignConversationRoundRobin, reassignConversations } from '../services/queue-routing.service';
import { ensureTenantScheduleDefaults } from '../services/schedule.service';

const RUN = `qav3_${Date.now().toString(36)}`;

test('QA-V3: Niche resolution supports IMOBILIARIA and OUTROS without falling back to ODONTOLOGIA', () => {
  assert.equal(resolveBusinessNiche('Imobiliária Alto Padrão'), 'IMOBILIARIA');
  assert.equal(resolveBusinessNiche('IMOBILIARIA'), 'IMOBILIARIA');
  assert.equal(resolveBusinessNiche('Serviços Comerciais B2B'), 'OUTROS');
  assert.equal(resolveBusinessNiche('Clínica Odontológica'), 'ODONTOLOGIA');
});

test('QA-V3: Atomic upserts (AIPolicyConfig + ScheduleConfig), Audience Segmentation, Controlled Campaigns (WA+Email), 9-lead Round Robin (5/4), Triggers & Cleanup', async () => {
  const tenant = await prisma.tenant.create({
    data: {
      slug: `qa-v3-tenant-${RUN}`,
      name: `QA Imobiliária & Clínica ${RUN}`,
      segment: 'Imobiliária',
      businessNiche: 'IMOBILIARIA',
      onboardingCompleted: true,
    },
  });

  try {
    // 1. Concurrent getOrCreateAIPolicy + ensureTenantScheduleDefaults MUST NOT fail with P2002
    const [polA, polB, schedA, schedB] = await Promise.all([
      getOrCreateAIPolicy(tenant.id),
      getOrCreateAIPolicy(tenant.id),
      ensureTenantScheduleDefaults(tenant.id),
      ensureTenantScheduleDefaults(tenant.id),
    ]);
    assert.equal(polA.maxDiscountPct, polB.maxDiscountPct);
    assert.equal(schedA.config.id, schedB.config.id);

    // 2. Create 5 synthetic QA contacts with mixed LGPD, marketingOptIn, tags, stages, emails
    const c1 = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: `QA_Lead_VIP_1_${RUN}`,
        phone: '+55 (11) 90001-0001',
        phoneNormalized: '5511900010001',
        email: `qa1.${RUN}@example.com`,
        stage: 'novo_lead',
        tags: ['QA', 'VIP'],
        lgpdConsent: true,
        lgpdStatus: 'ativo',
        marketingOptIn: true,
      },
    });
    const c2 = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: `QA_Lead_VIP_SemEmail_2_${RUN}`,
        phone: '+55 (11) 90001-0002',
        phoneNormalized: '5511900010002',
        email: '',
        stage: 'qualificado_ia',
        tags: ['QA', 'VIP'],
        lgpdConsent: true,
        lgpdStatus: 'ativo',
        marketingOptIn: true,
      },
    });
    const c3 = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: `QA_Lead_SemOptIn_3_${RUN}`,
        phone: '+55 (11) 90001-0003',
        phoneNormalized: '5511900010003',
        email: `qa3.${RUN}@example.com`,
        stage: 'novo_lead',
        tags: ['QA', 'VIP'],
        lgpdConsent: true,
        lgpdStatus: 'ativo',
        marketingOptIn: false,
      },
    });
    const c4 = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: `QA_Lead_OptOutLGPD_4_${RUN}`,
        phone: '+55 (11) 90001-0004',
        phoneNormalized: '5511900010004',
        email: `qa4.${RUN}@example.com`,
        stage: 'novo_lead',
        tags: ['QA', 'VIP'],
        lgpdConsent: false,
        lgpdStatus: 'opt_out',
        marketingOptIn: false,
      },
    });
    const c5 = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: `QA_Lead_BloqueadoTag_5_${RUN}`,
        phone: '+55 (11) 90001-0005',
        phoneNormalized: '5511900010005',
        email: `qa5.${RUN}@example.com`,
        stage: 'proposta_enviada',
        tags: ['QA', 'VIP', 'NAO_PERTURBE'],
        lgpdConsent: true,
        lgpdStatus: 'ativo',
        marketingOptIn: true,
      },
    });

    // 3. Validate Audience Segmentation Preview (WhatsApp vs Email vs ExcludeTags)
    const waAudience = await resolveCampaignAudience({
      tenantId: tenant.id,
      audienceSegment: { tags: ['VIP'], excludeTags: ['NAO_PERTURBE'], channel: 'WHATSAPP', requireMarketingOptIn: true },
    });
    assert.equal(waAudience.eligible.length, 2, 'Only c1 and c2 should be eligible for WhatsApp promo');
    assert.equal(waAudience.excluded.length, 3, 'c3 (no opt-in), c4 (LGPD opt-out), c5 (excluded tag) must be excluded');

    const emailAudience = await resolveCampaignAudience({
      tenantId: tenant.id,
      audienceSegment: { tags: ['VIP'], excludeTags: ['NAO_PERTURBE'], channel: 'EMAIL', requireMarketingOptIn: true },
    });
    assert.equal(emailAudience.eligible.length, 1, 'Only c1 has valid email + opt-in + not excluded');
    assert.equal(emailAudience.eligible[0].id, c1.id);

    // 4. Create Campaign with WhatsApp + Email actions, execute controlled, check dedupe & conversation history
    const camp = await prisma.campaign.create({
      data: {
        tenantId: tenant.id,
        name: `QA_Campanha_Multicanal_${RUN}`,
        mode: 'SIMPLE',
        status: 'ACTIVE',
        category: 'CUSTOM',
        frequencyCapPerContact: 1,
        frequencyWindowHours: 24,
        audienceSegment: { tags: ['VIP'], excludeTags: ['NAO_PERTURBE'], channel: 'BOTH', requireMarketingOptIn: true } as any,
        flows: {
          create: {
            tenantId: tenant.id,
            name: `QA_Campanha_Multicanal_${RUN} — v1`,
            version: 1,
            isActive: true,
            triggerType: 'SCHEDULED_DATETIME',
            nodes: [
              { id: 'n1', type: 'TRIGGER', label: 'Início', x: 0, y: 0, config: { triggerType: 'SCHEDULED_DATETIME' } },
              {
                id: 'n2',
                type: 'ACTION',
                label: 'WA',
                x: 200,
                y: 0,
                config: { actionType: 'SEND_WHATSAPP_TEXT', message: 'Oi {{nome}}, teste QA da {{empresa}}!' },
              },
              {
                id: 'n3',
                type: 'ACTION',
                label: 'Email',
                x: 400,
                y: 0,
                config: {
                  actionType: 'SEND_EMAIL',
                  subject: 'QA Assunto para {{nome}}',
                  message: 'Corpo do e-mail QA para {{nome}}.',
                },
              },
            ] as any,
            edges: [
              { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
              { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
            ] as any,
          },
        },
      },
    });

    const dry = await executeCampaignControlled({
      tenantId: tenant.id,
      campaignId: camp.id,
      contactIds: [c1.id],
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.eligibleCount, 1);

    const exec1: any = await executeCampaignControlled({
      tenantId: tenant.id,
      campaignId: camp.id,
      contactIds: [c1.id],
      dryRun: false,
      batchKey: `qa-batch-1-${RUN}`,
    });
    assert.equal(exec1.runsCreated, 1);
    assert.equal(exec1.completed, 1);
    assert.equal(exec1.whatsappLocalOnly + exec1.whatsappDeliveredProvider, 1);
    assert.equal(exec1.emailSandbox + exec1.emailSentReal, 1);

    // Outbound campaign message must be persisted in Inbox Conversation/Message history
    const savedMsg = await prisma.message.findFirst({
      where: { tenantId: tenant.id, content: { contains: `teste QA da ${tenant.name}` } },
    });
    assert.ok(savedMsg, 'Campaign outbound WhatsApp message must be persisted in Inbox history');

    // Re-running within frequency cap MUST skip duplicate
    const exec2: any = await executeCampaignControlled({
      tenantId: tenant.id,
      campaignId: camp.id,
      contactIds: [c1.id],
      dryRun: false,
      batchKey: `qa-batch-2-${RUN}`,
    });
    assert.equal(exec2.runsCreated, 0);
    assert.equal(exec2.skippedDedupeOrCap, 1);

    // 5. Automation trigger event (positive vs negative condition branch)
    await prisma.campaign.create({
      data: {
        tenantId: tenant.id,
        name: `QA_Auto_TagVIP_${RUN}`,
        mode: 'VISUAL',
        status: 'ACTIVE',
        category: 'CUSTOM',
        flows: {
          create: {
            tenantId: tenant.id,
            name: `QA_Auto_TagVIP_${RUN} — v1`,
            version: 1,
            isActive: true,
            triggerType: 'CRM_STAGE_CHANGED',
            nodes: [
              { id: 't1', type: 'TRIGGER', label: 'Etapa CRM', x: 0, y: 0, config: { triggerType: 'CRM_STAGE_CHANGED' } },
              {
                id: 'c1',
                type: 'CONDITION',
                label: 'É proposta?',
                x: 200,
                y: 0,
                config: { operator: 'AND', rules: [{ field: 'stage', op: 'eq', value: 'proposta_enviada' }] },
              },
              {
                id: 'a1',
                type: 'ACTION',
                label: 'Adicionar Tag QA_AUTO_OK',
                x: 400,
                y: 0,
                config: { actionType: 'ADD_REMOVE_TAG', mode: 'add', tag: 'QA_AUTO_OK' },
              },
            ] as any,
            edges: [
              { id: 'e1', source: 't1', target: 'c1', branch: 'default' },
              { id: 'e2', source: 'c1', target: 'a1', branch: 'true' },
            ] as any,
          },
        },
      },
    });

    // Negative case (c1 is novo_lead, not proposta_enviada) -> should NOT add QA_AUTO_OK
    await emitAutomationEvent({
      tenantId: tenant.id,
      triggerType: 'CRM_STAGE_CHANGED',
      contactId: c1.id,
      eventId: `neg-${RUN}`,
    });
    const c1AfterNeg = await prisma.contact.findUniqueOrThrow({ where: { id: c1.id } });
    assert.equal(c1AfterNeg.tags.includes('QA_AUTO_OK'), false);

    // Positive case (c5 is proposta_enviada) -> MUST add QA_AUTO_OK
    await emitAutomationEvent({
      tenantId: tenant.id,
      triggerType: 'CRM_STAGE_CHANGED',
      contactId: c5.id,
      eventId: `pos-${RUN}`,
    });
    const c5AfterPos = await prisma.contact.findUniqueOrThrow({ where: { id: c5.id } });
    assert.equal(c5AfterPos.tags.includes('QA_AUTO_OK'), true);

    // 6. Round Robin with 2 active attendants across 9 conversations -> exact 5 vs 4 distribution!
    const hash = await bcrypt.hash('QaPass123', 6);
    const att1 = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        name: 'QA_Renato',
        email: `qa.renato.${RUN}@example.com`,
        passwordHash: hash,
        role: 'TENANT_ADMIN',
        emailVerified: true,
        isAvailableForQueue: true,
      },
    });
    const att2 = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        name: 'QA_Natan',
        email: `qa.natan.${RUN}@example.com`,
        passwordHash: hash,
        role: 'AGENT',
        emailVerified: true,
        isAvailableForQueue: true,
      },
    });

    let count1 = 0;
    let count2 = 0;
    const rrConvs: string[] = [];
    for (let i = 1; i <= 9; i++) {
      const lead = await prisma.contact.create({
        data: {
          tenantId: tenant.id,
          name: `QA_RR_Lead_${i}`,
          phone: `+55 (11) 90002-000${i}`,
          phoneNormalized: `551190002000${i}`,
        },
      });
      const conv = await prisma.conversation.create({
        data: { tenantId: tenant.id, contactId: lead.id, status: 'BOT' },
      });
      rrConvs.push(conv.id);
      const res = await assignConversationRoundRobin({ tenantId: tenant.id, conversationId: conv.id });
      if (res.assignedUser?.id === att1.id) count1++;
      if (res.assignedUser?.id === att2.id) count2++;
    }
    assert.equal(count1, 5, 'First attendant must receive exactly 5 of 9 leads');
    assert.equal(count2, 4, 'Second attendant must receive exactly 4 of 9 leads');

    // Batch reassign from att2 on vacation to att1
    await prisma.user.update({ where: { id: att2.id }, data: { isOnVacation: true, isAvailableForQueue: false } });
    const moved = await reassignConversations({
      tenantId: tenant.id,
      fromUserId: att2.id,
      targetUserId: att1.id,
      reason: 'QA Férias Natan',
      actorUserId: att1.id,
      actorName: att1.name,
    });
    assert.equal(moved.transferredCount, 4);
  } finally {
    await prisma.tenant.deleteMany({
      where: { OR: [{ id: tenant.id }, { slug: { startsWith: 'qa-v3-tenant-' } }] },
    });
  }
});

after(async () => {
  await prisma.$disconnect();
});
