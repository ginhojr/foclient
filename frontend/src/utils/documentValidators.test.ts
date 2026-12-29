import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePasswordStrength,
  formatCNPJ,
  formatCPF,
  validateCNPJ,
  validateCPF,
  validateEmail,
  validateProfessionalRegistry,
  validateRG,
} from './documentValidators';

test('validateCPF aceita CPF matematicamente válido e formata corretamente', () => {
  const res = validateCPF('52998224725');
  assert.equal(res.valid, true);
  assert.equal(res.formatted, '529.982.247-25');
  assert.equal(formatCPF('52998224725'), '529.982.247-25');
});

test('validateCPF rejeita sequências repetidas e dígito verificador incorreto', () => {
  assert.equal(validateCPF('111.111.111-11').valid, false);
  assert.equal(validateCPF('529.982.247-26').valid, false);
  assert.equal(validateCPF('1234567').valid, false);
});

test('validateCNPJ aceita CNPJ matematicamente válido e formata corretamente', () => {
  const res = validateCNPJ('11.222.333/0001-81');
  assert.equal(res.valid, true);
  assert.equal(res.formatted, '11.222.333/0001-81');
  assert.equal(formatCNPJ('11222333000181'), '11.222.333/0001-81');
});

test('validateCNPJ rejeita sequências repetidas e dígito verificador incorreto', () => {
  assert.equal(validateCNPJ('00.000.000/0000-00').valid, false);
  assert.equal(validateCNPJ('11.222.333/0001-82').valid, false);
  assert.equal(validateCNPJ('112223330001').valid, false);
});

test('validateRG aceita SP com X no final, MG com prefixo UF, CIN e rejeita inválidos', () => {
  assert.equal(validateRG('12.345.678-X').valid, true);
  assert.equal(validateRG('12.345.678-9').valid, true);
  assert.equal(validateRG('MG-12.345.678').valid, true);
  assert.equal(validateRG('529.982.247-25').valid, true);
  assert.equal(validateRG('12345678-1A').valid, true);

  assert.equal(validateRG('1234').valid, false);
  assert.equal(validateRG('000000000').valid, false);
  assert.equal(validateRG('ABC123456').valid, false);
});

test('validateProfessionalRegistry valida número + UF', () => {
  const ok = validateProfessionalRegistry('CRO-SP 12345');
  assert.equal(ok.valid, true);
  assert.equal(ok.formatted, '12345/SP');

  assert.equal(validateProfessionalRegistry('123456/RJ').valid, true);
  assert.equal(validateProfessionalRegistry('123456').valid, false);
  assert.equal(validateProfessionalRegistry('123/ZZ').valid, false);
});

test('validateEmail valida formato corporativo e rejeita formatos inválidos', () => {
  assert.equal(validateEmail('contato@sorrisopaulista.com.br').valid, true);
  assert.equal(validateEmail('admin@empresa.io').valid, true);

  assert.equal(validateEmail('qualquercoisa@email').valid, false);
  assert.equal(validateEmail('com espaco@empresa.com').valid, false);
  assert.equal(validateEmail('dois@@empresa.com').valid, false);
  assert.equal(validateEmail('semarroba.com.br').valid, false);
});

test('evaluatePasswordStrength exige maiúscula, minúscula, número, especial e 8+ chars', () => {
  const strong = evaluatePasswordStrength('Foclient@2026');
  assert.equal(strong.valid, true);
  assert.equal(strong.level, 'forte');
  assert.equal(strong.score, 5);

  const weak = evaluatePasswordStrength('123456');
  assert.equal(weak.valid, false);
  assert.equal(weak.level, 'fraca');
  assert.equal(weak.rules.minLength, false);
  assert.equal(weak.rules.hasUppercase, false);
  assert.equal(weak.rules.hasSpecial, false);

  const medium = evaluatePasswordStrength('Foclient2026');
  assert.equal(medium.valid, false);
  assert.equal(medium.level, 'media');
  assert.equal(medium.rules.hasSpecial, false);
});
