export interface CepAddressResult {
  cep: string;
  street: string;
  neighborhood: string;
  city: string;
  state: string;
  provider: 'viacep' | 'brasilapi';
}

export function normalizeCep(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 8);
}

export function formatCep(digits: string): string {
  const clean = normalizeCep(digits);
  if (clean.length === 8) {
    return `${clean.slice(0, 5)}-${clean.slice(5)}`;
  }
  return clean;
}

export function composeUnitAddress(parts: {
  address?: string;
  cep?: string;
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
}): string {
  const street = (parts.street || '').trim();
  const number = (parts.number || '').trim();
  const complement = (parts.complement || '').trim();
  const neighborhood = (parts.neighborhood || '').trim();
  const city = (parts.city || '').trim();
  const state = (parts.state || '').trim().toUpperCase();
  const cep = formatCep(parts.cep || '');

  if (street || city || neighborhood) {
    const line1 = [street, number ? `nº ${number}` : '', complement].filter(Boolean).join(', ');
    const line2 = [neighborhood, city && state ? `${city}/${state}` : city || state]
      .filter(Boolean)
      .join(' — ');
    return [line1, line2, cep ? `CEP ${cep}` : ''].filter(Boolean).join(' · ');
  }

  return (parts.address || '').trim();
}

async function fetchWithTimeout(url: string, timeoutMs = 4500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupBrazilianCep(rawCep: string): Promise<CepAddressResult> {
  const digits = normalizeCep(rawCep);
  if (digits.length !== 8 || /^(\d)\1{7}$/.test(digits)) {
    const err = new Error('CEP inválido. Informe 8 dígitos numéricos (ex.: 01310-100).') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  let providerUnavailable = false;

  // 1. Primary: ViaCEP
  try {
    const res = await fetchWithTimeout(`https://viacep.com.br/ws/${digits}/json/`, 4500);
    if (res.ok) {
      const data = (await res.json()) as Record<string, any>;
      if (data.erro === true || data.erro === 'true') {
        const err = new Error(`CEP ${formatCep(digits)} não encontrado. Você pode preencher o endereço manualmente.`) as Error & {
          statusCode?: number;
        };
        err.statusCode = 404;
        throw err;
      }
      if (data.localidade || data.logradouro) {
        return {
          cep: formatCep(digits),
          street: String(data.logradouro || '').trim(),
          neighborhood: String(data.bairro || '').trim(),
          city: String(data.localidade || '').trim(),
          state: String(data.uf || '').trim().toUpperCase(),
          provider: 'viacep',
        };
      }
    } else {
      providerUnavailable = true;
    }
  } catch (err: any) {
    if (err?.statusCode === 404) throw err;
    providerUnavailable = true;
  }

  // 2. Fallback: BrasilAPI
  try {
    const res = await fetchWithTimeout(`https://brasilapi.com.br/api/cep/v1/${digits}`, 4500);
    if (res.status === 404) {
      const err = new Error(`CEP ${formatCep(digits)} não encontrado. Você pode preencher o endereço manualmente.`) as Error & {
        statusCode?: number;
      };
      err.statusCode = 404;
      throw err;
    }
    if (res.ok) {
      const data = (await res.json()) as Record<string, any>;
      return {
        cep: formatCep(digits),
        street: String(data.street || '').trim(),
        neighborhood: String(data.neighborhood || '').trim(),
        city: String(data.city || '').trim(),
        state: String(data.state || '').trim().toUpperCase(),
        provider: 'brasilapi',
      };
    }
    providerUnavailable = true;
  } catch (err: any) {
    if (err?.statusCode === 404) throw err;
    providerUnavailable = true;
  }

  const err = new Error(
    providerUnavailable
      ? 'Serviço de consulta de CEP temporariamente indisponível. Preencha o endereço manualmente.'
      : 'Não foi possível consultar o CEP. Preencha o endereço manualmente.'
  ) as Error & { statusCode?: number };
  err.statusCode = 503;
  throw err;
}
