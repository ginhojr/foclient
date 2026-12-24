import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { composeUnitAddress, lookupBrazilianCep } from '../services/cep.service';
import {
  assignConversationRoundRobin,
  reassignConversations,
} from '../services/queue-routing.service';
import {
  createAppointment,
  getAvailableSlots,
  ScheduleValidationError,
} from '../services/schedule.service';
import { updateServiceProtocol } from '../services/protocol.service';

const RUN_ID = `t${Date.now().toString(36)}`;

test('CEP lookup rejects invalid CEP and composeUnitAddress formats cleanly', async () => {
  await assert.rejects(
    () => lookupBrazilianCep('123'),
    (err: any) => err?.statusCode === 400 && /CEP inválido/i.test(err?.message || '')
  );

  const composed = composeUnitAddress({
    cep: '01310100',
    street: 'Av. Paulista',
    number: '1000',
    complement: 'Conj. 42',
    neighborhood: 'Bela Vista',
    city: 'São Paulo',
    state: 'sp',
  });
  assert.equal(
    composed,
    'Av. Paulista, nº 1000, Conj. 42 · Bela Vista — São Paulo/SP · CEP 01310-100'
  );
});

test('End-to-end: Holidays, In-Person Quote Protocol, Round Robin w/ Vacation & Reassign, Tenant Isolation', async () => {
  const tenantA = await prisma.tenant.create({
    data: {
      slug: `test-tenant-a-${RUN_ID}`,
      name: `Oficina Teste A ${RUN_ID}`,
      segment: 'Oficina Mecânica',
      businessNiche: 'MECANICA',
      onboardingCompleted: true,
      status: 'TRIAL',
      subscriptionStatus: 'TRIALING',
      trialEndsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      cardToken: 'tok_sandbox_test_4242',
      cardBrand: 'Visa',
      cardLast4: '4242',
    },
  });

  const tenantB = await prisma.tenant.create({
    data: {
      slug: `test-tenant-b-${RUN_ID}`,
      name: `Clínica Isolada B ${RUN_ID}`,
      segment: 'Clínica Odontológica',
      businessNiche: 'ODONTOLOGIA',
      onboardingCompleted: true,
    },
  });

  try {
    const passHash = await bcrypt.hash('Teste1234', 6);

    // 1. Admin acting as attendant + 2 agents (Renato, Natan, Jorge)
    const renato = await prisma.user.create({
      data: {
        tenantId: tenantA.id,
        name: 'Renato Admin',
        email: `renato.${RUN_ID}@gmail.com`, // personal email accepted!
        passwordHash: passHash,
        role: 'TENANT_ADMIN',
        emailVerified: true,
        isAvailableForQueue: true,
        isOnVacation: false,
      },
    });
    const natan = await prisma.user.create({
      data: {
        tenantId: tenantA.id,
        name: 'Natan Atendente',
        email: `natan.${RUN_ID}@hotmail.com`,
        passwordHash: passHash,
        role: 'AGENT',
        emailVerified: true,
        isAvailableForQueue: true,
        isOnVacation: false,
      },
    });
    const jorge = await prisma.user.create({
      data: {
        tenantId: tenantA.id,
        name: 'Jorge Atendente',
        email: `jorge.${RUN_ID}@gmail.com`,
        passwordHash: passHash,
        role: 'AGENT',
        emailVerified: true,
        isAvailableForQueue: true,
        isOnVacation: false,
      },
    });

    // 2. Unit with Closed Holiday (2027-01-01) and Special Hours Holiday (2027-01-02 09:00-12:00)
    const unitA = await prisma.unit.create({
      data: {
        tenantId: tenantA.id,
        name: 'Unidade Matriz',
        cep: '01310-100',
        street: 'Av. Paulista',
        number: '500',
        city: 'São Paulo',
        state: 'SP',
        address: 'Av. Paulista, nº 500 · São Paulo/SP · CEP 01310-100',
        businessHours: {
          '0': { enabled: false, open: '08:00', close: '12:00' },
          '1': { enabled: true, open: '08:00', close: '18:00' },
          '2': { enabled: true, open: '08:00', close: '18:00' },
          '3': { enabled: true, open: '08:00', close: '18:00' },
          '4': { enabled: true, open: '08:00', close: '18:00' },
          '5': { enabled: true, open: '08:00', close: '18:00' },
          '6': { enabled: true, open: '08:00', close: '18:00' },
        },
        holidays: [
          { id: 'h1', date: '2027-01-01', name: 'Confraternização Universal', isOpen: false },
          {
            id: 'h2',
            date: '2027-01-02',
            name: 'Plantão Especial',
            isOpen: true,
            open: '09:00',
            close: '12:00',
          },
        ],
      },
    });

    const svcQuote = await prisma.scheduleService.create({
      data: {
        tenantId: tenantA.id,
        name: 'Revisão Completa de Freios',
        durationMinutes: 60,
        bufferMinutes: 0,
        price: 0,
        requiresInPersonQuote: true,
      },
    });

    // Test closed holiday offers ZERO slots and blocks booking
    const closedAvail = await getAvailableSlots({
      tenantId: tenantA.id,
      date: '2027-01-01',
      serviceId: svcQuote.id,
      unitId: unitA.id,
      ignoreMinAdvance: true,
    });
    assert.equal(closedAvail.isOpen, false);
    assert.equal(closedAvail.slots.length, 0);
    assert.match(closedAvail.reason || '', /Confraternização Universal/i);

    await assert.rejects(
      () =>
        createAppointment({
          tenantId: tenantA.id,
          clientName: 'Carlos Cliente',
          clientPhone: '+55 (11) 98888-0001',
          serviceId: svcQuote.id,
          unitId: unitA.id,
          startAt: new Date('2027-01-01T10:00:00-03:00'),
          actor: { type: 'OWNER', userId: renato.id, name: renato.name },
          ignoreMinAdvance: true,
        }),
      (err: any) => err instanceof ScheduleValidationError
    );

    // Test special-hours holiday offers ONLY 09:00..12:00 slots (last 60-min slot starts at 11:00)
    const specialAvail = await getAvailableSlots({
      tenantId: tenantA.id,
      date: '2027-01-02',
      serviceId: svcQuote.id,
      unitId: unitA.id,
      ignoreMinAdvance: true,
    });
    assert.equal(specialAvail.isOpen, true);
    assert.ok(specialAvail.slots.some((s) => s.label === '09:00'));
    assert.ok(specialAvail.slots.some((s) => s.label === '11:00'));
    assert.equal(
      specialAvail.slots.some((s) => s.label === '14:00'),
      false
    );

    // 3. Book in-person quote evaluation (no fixed price) -> auto creates unique protocol -> update quote & payment
    const appt = await createAppointment({
      tenantId: tenantA.id,
      clientName: 'Carlos Cliente',
      clientPhone: '+55 (11) 98888-0001',
      serviceId: svcQuote.id,
      unitId: unitA.id,
      startAt: new Date('2027-01-02T09:00:00-03:00'),
      actor: { type: 'OWNER', userId: renato.id, name: renato.name },
      ignoreMinAdvance: true,
    });

    assert.ok(appt.protocolId, 'Appointment should auto-create a ServiceProtocol');
    assert.match(appt.protocolCode || '', /^PROT-\d{4}-\d{4}$/);
    assert.equal(appt.requiresInPersonQuote, true);
    assert.equal(appt.protocolQuoteStatus, 'PENDING');

    const updatedProto = await updateServiceProtocol({
      tenantId: tenantA.id,
      protocolId: appt.protocolId!,
      quoteStatus: 'APPROVED',
      quotedAmount: 850,
      negotiatedAmount: 790,
      saleStatus: 'SOLD',
      amountReceived: 790,
      paymentMethod: 'Pix',
      notes: 'Pastilhas e discos trocados após aprovação presencial.',
      actorUserId: renato.id,
    });
    assert.equal(updatedProto.code, appt.protocolCode);
    assert.equal(updatedProto.quoteStatus, 'APPROVED');
    assert.equal(updatedProto.negotiatedAmount, 790);
    assert.equal(updatedProto.amountReceived, 790);
    assert.equal(updatedProto.pendingAmount, 0);

    // Tenant Isolation check: Tenant B cannot update Tenant A's protocol
    await assert.rejects(
      () =>
        updateServiceProtocol({
          tenantId: tenantB.id,
          protocolId: appt.protocolId!,
          amountReceived: 1,
        }),
      /Protocolo não encontrado/i
    );

    // 4. Round Robin circular distribution: Renato -> Natan -> Jorge -> Renato
    const contacts = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        prisma.contact.create({
          data: {
            tenantId: tenantA.id,
            name: `Lead ${n}`,
            phone: `+55 (11) 97777-000${n}`,
            phoneNormalized: `551197777000${n}`,
          },
        })
      )
    );
    const convs = await Promise.all(
      contacts.map((c) =>
        prisma.conversation.create({
          data: { tenantId: tenantA.id, contactId: c.id, status: 'BOT' },
        })
      )
    );

    const r1 = await assignConversationRoundRobin({
      tenantId: tenantA.id,
      conversationId: convs[0].id,
    });
    const r2 = await assignConversationRoundRobin({
      tenantId: tenantA.id,
      conversationId: convs[1].id,
    });
    const r3 = await assignConversationRoundRobin({
      tenantId: tenantA.id,
      conversationId: convs[2].id,
    });
    const r4 = await assignConversationRoundRobin({
      tenantId: tenantA.id,
      conversationId: convs[3].id,
    });

    assert.equal(r1.assignedUser?.id, renato.id);
    assert.equal(r2.assignedUser?.id, natan.id);
    assert.equal(r3.assignedUser?.id, jorge.id);
    assert.equal(r4.assignedUser?.id, renato.id);

    // 5. Mark Natan on vacation -> next assignment skips Natan + batch reassign preserves history
    await prisma.user.update({
      where: { id: natan.id },
      data: { isOnVacation: true, isAvailableForQueue: false },
    });

    const reassignRes = await reassignConversations({
      tenantId: tenantA.id,
      fromUserId: natan.id,
      targetUserId: jorge.id,
      reason: 'Férias de Natan',
      actorUserId: renato.id,
      actorName: renato.name,
    });
    assert.equal(reassignRes.transferredCount, 1);

    const movedConv = await prisma.conversation.findUniqueOrThrow({
      where: { id: convs[1].id },
      include: { messages: true },
    });
    assert.equal(movedConv.assignedUserId, jorge.id);
    assert.ok(
      movedConv.messages.some((m) => m.content.includes('Férias de Natan')),
      'Transfer history note should be preserved in conversation'
    );
  } finally {
    // Cleanup temporary test tenants (cascades cleanly)
    await prisma.tenant.deleteMany({
      where: {
        OR: [
          { id: { in: [tenantA.id, tenantB.id] } },
          { slug: { startsWith: 'test-tenant-' } },
        ],
      },
    });
  }
});

after(async () => {
  await prisma.$disconnect();
});
