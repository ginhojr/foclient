/**
 * Validadores de documentos brasileiros para o back-end (Fastify / Zod).
 * - CPF e CNPJ: cálculo matemático oficial (Módulo 11 — 2 dígitos verificadores).
 * - RG: validação estrutural flexível (números obrigatórios no corpo + dígito final alfanumérico opcional).
 * - Registro profissional (CRM/CRO/CRBM): validação local de formato (número + UF).
 */

export interface DocumentValidationResult {
  valid: boolean;
  normalized: string;
  formatted?: string;
  error?: string;
}

const VALID_UFS = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO',
  'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI',
  'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

export function onlyDigits(value: string): string {
  return (value || '').replace(/\D/g, '');
}

export function formatCPF(value: string): string {
  const digits = onlyDigits(value).slice(0, 11);
  if (digits.length !== 11) return digits;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

export function validateCPF(value: string): DocumentValidationResult {
  const digits = onlyDigits(value);

  if (digits.length !== 11) {
    return { valid: false, normalized: digits, error: 'CPF deve conter exatamente 11 dígitos numéricos.' };
  }

  if (/^(\d)\1{10}$/.test(digits)) {
    return { valid: false, normalized: digits, error: 'CPF inválido (sequência de dígitos repetidos).' };
  }

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(digits[i]) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  const firstCheck = remainder === 10 ? 0 : remainder;
  if (firstCheck !== Number(digits[9])) {
    return { valid: false, normalized: digits, error: 'CPF inválido (dígito verificador incorreto).' };
  }

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  const secondCheck = remainder === 10 ? 0 : remainder;
  if (secondCheck !== Number(digits[10])) {
    return { valid: false, normalized: digits, error: 'CPF inválido (dígito verificador incorreto).' };
  }

  return { valid: true, normalized: digits, formatted: formatCPF(digits) };
}

export function formatCNPJ(value: string): string {
  const digits = onlyDigits(value).slice(0, 14);
  if (digits.length !== 14) return digits;
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
}

export function validateCNPJ(value: string): DocumentValidationResult {
  const digits = onlyDigits(value);

  if (digits.length !== 14) {
    return { valid: false, normalized: digits, error: 'CNPJ deve conter exatamente 14 dígitos numéricos.' };
  }

  if (/^(\d)\1{13}$/.test(digits)) {
    return { valid: false, normalized: digits, error: 'CNPJ inválido (sequência de dígitos repetidos).' };
  }

  const calcDigit = (base: string, weights: number[]): number => {
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      sum += Number(base[i]) * weights[i];
    }
    const rem = sum % 11;
    return rem < 2 ? 0 : 11 - rem;
  };

  const firstWeights = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const secondWeights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

  const firstCheck = calcDigit(digits.slice(0, 12), firstWeights);
  if (firstCheck !== Number(digits[12])) {
    return { valid: false, normalized: digits, error: 'CNPJ inválido (dígito verificador incorreto).' };
  }

  const secondCheck = calcDigit(digits.slice(0, 13), secondWeights);
  if (secondCheck !== Number(digits[13])) {
    return { valid: false, normalized: digits, error: 'CNPJ inválido (dígito verificador incorreto).' };
  }

  return { valid: true, normalized: digits, formatted: formatCNPJ(digits) };
}

export function validateRG(value: string): DocumentValidationResult {
  const cleaned = (value || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

  if (cleaned.length < 5 || cleaned.length > 14) {
    return { valid: false, normalized: cleaned, error: 'RG deve conter entre 5 e 14 caracteres.' };
  }

  if (/^([0-9A-Z])\1+$/.test(cleaned)) {
    return { valid: false, normalized: cleaned, error: 'RG inválido (caracteres repetidos).' };
  }

  let body = cleaned;
  const maybeUf = cleaned.slice(0, 2);
  if (VALID_UFS.has(maybeUf) && /^\d/.test(cleaned.slice(2))) {
    body = cleaned.slice(2);
  }

  const match = /^(\d{5,12})([0-9A-Z]{0,2})$/.exec(body);
  if (!match) {
    return {
      valid: false,
      normalized: cleaned,
      error: 'RG deve começar com números (mínimo 5 dígitos), podendo ter letra apenas no dígito final.',
    };
  }

  return { valid: true, normalized: cleaned, formatted: value.trim().toUpperCase() };
}

export function validateProfessionalRegistry(value: string): DocumentValidationResult {
  const raw = (value || '').trim().toUpperCase();
  if (!raw) {
    return { valid: false, normalized: '', error: 'Informe o número do registro e a UF.' };
  }

  const digits = onlyDigits(raw);
  const ufMatches = raw.match(/\b([A-Z]{2})\b/g) || [];
  const uf = ufMatches.find((token) => VALID_UFS.has(token));

  if (digits.length < 4 || digits.length > 8 || !uf) {
    return {
      valid: false,
      normalized: raw,
      error: 'Informe o registro com 4 a 8 números e a UF válida (ex.: 123456/SP).',
    };
  }

  return { valid: true, normalized: `${digits}/${uf}`, formatted: `${digits}/${uf}` };
}
