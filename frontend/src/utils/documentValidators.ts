/**
 * Validadores e formatadores de documentos brasileiros (offline, sem custo de API externa).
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

/**
 * Formata CPF: 000.000.000-00
 */
export function formatCPF(value: string): string {
  const digits = onlyDigits(value).slice(0, 11);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

/**
 * Valida CPF com algoritmo matemático oficial (Módulo 11).
 */
export function validateCPF(value: string): DocumentValidationResult {
  const digits = onlyDigits(value);

  if (digits.length !== 11) {
    return {
      valid: false,
      normalized: digits,
      error: 'CPF deve conter exatamente 11 dígitos numéricos.',
    };
  }

  // Rejeita sequências repetidas (000.000.000-00 .. 999.999.999-99)
  if (/^(\d)\1{10}$/.test(digits)) {
    return {
      valid: false,
      normalized: digits,
      error: 'CPF inválido (sequência de dígitos repetidos).',
    };
  }

  // 1º dígito verificador
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(digits[i]) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  const firstCheck = remainder === 10 ? 0 : remainder;
  if (firstCheck !== Number(digits[9])) {
    return {
      valid: false,
      normalized: digits,
      error: 'CPF inválido (dígito verificador incorreto).',
    };
  }

  // 2º dígito verificador
  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  const secondCheck = remainder === 10 ? 0 : remainder;
  if (secondCheck !== Number(digits[10])) {
    return {
      valid: false,
      normalized: digits,
      error: 'CPF inválido (dígito verificador incorreto).',
    };
  }

  return {
    valid: true,
    normalized: digits,
    formatted: formatCPF(digits),
  };
}

/**
 * Formata CNPJ: 00.000.000/0000-00
 */
export function formatCNPJ(value: string): string {
  const digits = onlyDigits(value).slice(0, 14);
  if (digits.length <= 2) return digits;
  if (digits.length <= 5) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  if (digits.length <= 8) return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5)}`;
  if (digits.length <= 12) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8)}`;
  }
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
}

/**
 * Valida CNPJ com algoritmo matemático oficial (Módulo 11).
 */
export function validateCNPJ(value: string): DocumentValidationResult {
  const digits = onlyDigits(value);

  if (digits.length !== 14) {
    return {
      valid: false,
      normalized: digits,
      error: 'CNPJ deve conter exatamente 14 dígitos numéricos.',
    };
  }

  if (/^(\d)\1{13}$/.test(digits)) {
    return {
      valid: false,
      normalized: digits,
      error: 'CNPJ inválido (sequência de dígitos repetidos).',
    };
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
    return {
      valid: false,
      normalized: digits,
      error: 'CNPJ inválido (dígito verificador incorreto).',
    };
  }

  const secondCheck = calcDigit(digits.slice(0, 13), secondWeights);
  if (secondCheck !== Number(digits[13])) {
    return {
      valid: false,
      normalized: digits,
      error: 'CNPJ inválido (dígito verificador incorreto).',
    };
  }

  return {
    valid: true,
    normalized: digits,
    formatted: formatCNPJ(digits),
  };
}

/**
 * Valida RG de forma flexível para todo o Brasil (incluindo SP com 'X' no final,
 * estados com 7-10 dígitos, MG com prefixo de UF e a nova CIN de 11 dígitos):
 * - Tamanho entre 5 e 14 caracteres alfanuméricos (sem pontuação).
 * - Corpo principal obrigatoriamente numérico (pelo menos 5 dígitos).
 * - Permite dígito final alfanumérico (ex.: X ou 1-2 caracteres finais com letra)
 *   e opcionalmente prefixo de UF válido no início (ex.: MG-12.345.678).
 */
export function validateRG(value: string): DocumentValidationResult {
  const cleaned = (value || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

  if (cleaned.length < 5 || cleaned.length > 14) {
    return {
      valid: false,
      normalized: cleaned,
      error: 'RG deve conter entre 5 e 14 caracteres.',
    };
  }

  // Rejeita sequências repetidas (ex.: 000000000)
  if (/^([0-9A-Z])\1+$/.test(cleaned)) {
    return {
      valid: false,
      normalized: cleaned,
      error: 'RG inválido (caracteres repetidos).',
    };
  }

  // Permite prefixo opcional de UF válida (ex.: MG12345678) + corpo numérico (>= 5 dígitos) + sufixo opcional de até 2 caracteres alfanuméricos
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

  return {
    valid: true,
    normalized: cleaned,
    formatted: value.trim().toUpperCase(),
  };
}

/**
 * Valida formato local de registro profissional (CRM, CRO, CRBM, etc.):
 * Aceita formatos como "123456/SP", "CRO-SP 12345", "CRM 123456-RJ".
 */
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

  return {
    valid: true,
    normalized: `${digits}/${uf}`,
    formatted: `${digits}/${uf}`,
  };
}

/**
 * Valida formato de e-mail (exige usuário válido, um único @, domínio com ponto e TLD de 2+ letras, sem espaços).
 */
export function validateEmail(value: string): DocumentValidationResult {
  const normalized = (value || '').trim().toLowerCase();
  if (!normalized) {
    return { valid: false, normalized, error: 'Informe um e-mail válido.' };
  }
  if (/\s/.test(normalized)) {
    return { valid: false, normalized, error: 'O e-mail não pode conter espaços.' };
  }
  const emailRegex = /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
  if (!emailRegex.test(normalized) || normalized.includes('..')) {
    return {
      valid: false,
      normalized,
      error: 'Formato de e-mail inválido (ex.: contato@suaempresa.com.br).',
    };
  }
  return { valid: true, normalized, formatted: normalized };
}

export interface PasswordStrengthResult {
  valid: boolean;
  score: number; // 0 a 5
  level: 'fraca' | 'media' | 'forte';
  rules: {
    minLength: boolean;
    hasUppercase: boolean;
    hasLowercase: boolean;
    hasNumber: boolean;
    hasSpecial: boolean;
  };
}

/**
 * Avalia os requisitos de senha forte:
 * - Mínimo 8 caracteres
 * - Pelo menos 1 letra maiúscula
 * - Pelo menos 1 letra minúscula
 * - Pelo menos 1 número
 * - Pelo menos 1 caractere especial
 */
export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const value = password || '';
  const rules = {
    minLength: value.length >= 8,
    hasUppercase: /[A-Z]/.test(value),
    hasLowercase: /[a-z]/.test(value),
    hasNumber: /\d/.test(value),
    hasSpecial: /[^A-Za-z0-9\s]/.test(value),
  };

  const score = Object.values(rules).filter(Boolean).length;
  const valid = score === 5;
  const level: 'fraca' | 'media' | 'forte' =
    score <= 2 ? 'fraca' : score <= 4 ? 'media' : 'forte';

  return { valid, score, level, rules };
}

