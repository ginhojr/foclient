import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_AI_POLICY,
  mergeCampaignPolicy,
  sanitizeAndValidateAIReply,
  validateCommercialAction,
} from './ai-policy-guard.service';
import {
  detectFlowCycles,
  evaluateConditionGroup,
  renderMessageVariables,
} from './automation-engine.service';
import { CAMPAIGN_TEMPLATES, getCampaignTemplateByKey } from './campaign-templates.service';

test('evaluateConditionGroup evaluates nested AND/OR rules deterministically', () => {
  const contact = {
    lgpdConsent: true,
    marketingOptIn: true,
    purchaseCount: 3,
    totalSpent: 1200,
    stage: 'ganho',
    tags: ['VIP', 'Ótica'],
    customFields: { cidade: 'São Paulo' },
  };

  assert.equal(
    evaluateConditionGroup(
      {
        operator: 'AND',
        rules: [
          { field: 'lgpdConsent', op: 'eq', value: true },
          { field: 'isRecurringCustomer', op: 'eq', value: true },
          { field: 'tags', op: 'contains', value: 'vip' },
          { field: 'customFields.cidade', op: 'eq', value: 'São Paulo' },
        ],
      },
      contact
    ),
    true
  );

  assert.equal(
    evaluateConditionGroup(
      {
        operator: 'AND',
        rules: [
          { field: 'marketingOptIn', op: 'eq', value: true },
          { field: 'totalSpent', op: 'gte', value: 5000 },
        ],
      },
      contact
    ),
    false
  );
});

test('detectFlowCycles blocks infinite loops and accepts valid DAG flows', () => {
  const cyclic = detectFlowCycles(
    [
      { id: 'a', type: 'TRIGGER', label: 'A', x: 0, y: 0, config: {} },
      { id: 'b', type: 'ACTION', label: 'B', x: 100, y: 0, config: {} },
    ],
    [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'b', target: 'a' },
    ]
  );
  assert.equal(cyclic.hasCycle, true);

  for (const tpl of CAMPAIGN_TEMPLATES) {
    const check = detectFlowCycles(tpl.nodes, tpl.edges);
    assert.equal(check.hasCycle, false, `Template ${tpl.key} must not have cycles`);
  }
});

test('all 12 starter templates exist including the practical Optical referral example', () => {
  assert.equal(CAMPAIGN_TEMPLATES.length, 12);
  const optics = getCampaignTemplateByKey('referral_optics_free_frame');
  assert.ok(optics, 'Optical referral template must exist');
  assert.equal(optics.triggerType, 'PURCHASE_COMPLETED');
  assert.ok(optics.nodes.some((n) => n.type === 'DELAY' && n.config.amount === 24));
  assert.ok(optics.nodes.some((n) => n.config?.actionType === 'GENERATE_REFERRAL_LINK'));
});

test('AI policy guardrails enforce commercial limits in the backend (not prompt-only)', () => {
  const policy = mergeCampaignPolicy(DEFAULT_AI_POLICY, {
    maxDiscountPct: 10,
    maxDiscountAmount: 100,
    allowedBenefitTypes: ['PERCENT_DISCOUNT', 'COUPON'],
  });

  // Action validation
  assert.equal(validateCommercialAction(policy, { discountPct: 8 }).allowed, true);
  assert.equal(validateCommercialAction(policy, { discountPct: 25 }).allowed, false);
  assert.equal(validateCommercialAction(policy, { discountAmount: 250 }).allowed, false);
  assert.equal(validateCommercialAction(policy, { benefitType: 'FREE_PRODUCT' }).allowed, false);

  // Reply sanitization
  const safe = sanitizeAndValidateAIReply(policy, 'Posso oferecer 5% de desconto no pagamento à vista.');
  assert.equal(safe.wasModified, false);

  const blocked = sanitizeAndValidateAIReply(
    policy,
    'Fechado! Te dou 30% de desconto e uma armação gratuita hoje!'
  );
  assert.equal(blocked.wasModified, true);
  assert.equal(blocked.requiresHumanApproval, true);
  assert.ok(blocked.violations.length >= 2);
});

test('renderMessageVariables interpolates dynamic variables cleanly', () => {
  const out = renderMessageVariables('Oi {{nome}}! Use {{codigo_cupom}} na {{empresa}}.', {
    nome: 'Ana',
    codigo_cupom: 'FC-1234',
    empresa: 'Ótica Prime',
  });
  assert.equal(out, 'Oi Ana! Use FC-1234 na Ótica Prime.');
});
