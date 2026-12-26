import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env';
import { decryptSecret } from '../lib/crypto';
import { prisma } from '../lib/prisma';

export interface LLMGenerateRequest {
  tenantId: string;
  systemPrompt: string;
  userPrompt: string;
  provider?: string; // GEMINI | OPENROUTER | COARENA
  model?: string;
  fallbackProvider?: string | null;
  fallbackModel?: string | null;
  geminiApiKey?: string | null;
  openRouterApiKey?: string | null;
  coArenaApiKey?: string | null;
}

export interface LLMGenerateResponse {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
  usedFallback: boolean;
}

export interface OpenRouterModelInfo {
  id: string;
  name: string;
  isFree: boolean;
  contextLength: number;
  promptPrice: string;
  completionPrice: string;
  recommendedForWhatsApp: boolean;
}

const DEFAULT_OPENROUTER_MODELS: OpenRouterModelInfo[] = [
  {
    id: 'openai/gpt-4o-mini',
    name: 'OpenAI GPT-4o Mini',
    isFree: false,
    contextLength: 128000,
    promptPrice: '0.00000015',
    completionPrice: '0.0000006',
    recommendedForWhatsApp: true,
  },
  {
    id: 'google/gemini-2.0-flash-001',
    name: 'Google Gemini 2.0 Flash',
    isFree: false,
    contextLength: 1000000,
    promptPrice: '0.0000001',
    completionPrice: '0.0000004',
    recommendedForWhatsApp: true,
  },
  {
    id: 'meta-llama/llama-3.3-70b-instruct',
    name: 'Meta Llama 3.3 70B Instruct',
    isFree: false,
    contextLength: 131072,
    promptPrice: '0.00000012',
    completionPrice: '0.0000003',
    recommendedForWhatsApp: true,
  },
  {
    id: 'anthropic/claude-3.5-haiku',
    name: 'Anthropic Claude 3.5 Haiku',
    isFree: false,
    contextLength: 200000,
    promptPrice: '0.0000008',
    completionPrice: '0.000004',
    recommendedForWhatsApp: true,
  },
];

// Short-lived in-memory circuit breaker for providers returning 503/maintenance or hard outages
const providerCooldownUntil = new Map<string, { until: number; reason: string }>();
const CIRCUIT_BREAKER_MS = 5 * 60 * 1000;

let cachedOpenRouterCatalog: { models: OpenRouterModelInfo[]; fetchedAt: number } | null = null;

/**
 * Dynamically fetches the live OpenRouter model catalog (free & paid).
 * Caches for 30 minutes to avoid redundant external calls.
 */
export async function fetchOpenRouterCatalog(freeOnly = false): Promise<OpenRouterModelInfo[]> {
  if (cachedOpenRouterCatalog && Date.now() - cachedOpenRouterCatalog.fetchedAt < 30 * 60 * 1000) {
    return freeOnly
      ? cachedOpenRouterCatalog.models.filter((m) => m.isFree)
      : cachedOpenRouterCatalog.models;
  }

  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: any[] };
      if (Array.isArray(json.data) && json.data.length > 0) {
        const models: OpenRouterModelInfo[] = json.data
          .slice(0, 120)
          .map((m) => {
            const pPrice = String(m.pricing?.prompt ?? '0');
            const cPrice = String(m.pricing?.completion ?? '0');
            const isFree =
              m.id.endsWith(':free') || (Number(pPrice) === 0 && Number(cPrice) === 0);
            const idLower = String(m.id).toLowerCase();
            const recommended =
              idLower.includes('gemini') ||
              idLower.includes('llama-3.3') ||
              idLower.includes('gpt-4o-mini') ||
              idLower.includes('claude-3.5-haiku') ||
              idLower.includes('qwen-2.5');
            return {
              id: m.id,
              name: m.name || m.id,
              isFree,
              contextLength: Number(m.context_length ?? 32768),
              promptPrice: pPrice,
              completionPrice: cPrice,
              recommendedForWhatsApp: recommended,
            };
          })
          .sort((a, b) => Number(b.recommendedForWhatsApp) - Number(a.recommendedForWhatsApp));

        cachedOpenRouterCatalog = { models, fetchedAt: Date.now() };
        return freeOnly ? models.filter((m) => m.isFree) : models;
      }
    }
  } catch {
    // Fallback to curated default list if offline
  }

  return freeOnly ? DEFAULT_OPENROUTER_MODELS.filter((m) => m.isFree) : DEFAULT_OPENROUTER_MODELS;
}

async function callGemini(apiKey: string, model: string, systemPrompt: string, userPrompt: string) {
  const ai = new GoogleGenAI({ apiKey });
  const rawModel = model || env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
  const deprecatedSet = new Set(['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']);
  const primaryModel = deprecatedSet.has(rawModel) ? 'gemini-3.1-flash-lite' : rawModel;
  const candidates = Array.from(
    new Set([primaryModel, 'gemini-3.1-flash-lite', 'gemini-flash-latest', 'gemini-3-flash-preview'])
  );

  const GEMINI_TIMEOUT_MS = 10000;
  let lastErr: unknown = null;
  for (const candidate of candidates) {
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: candidate,
          contents: userPrompt,
          config: {
            systemInstruction: systemPrompt,
            temperature: 0.35,
            maxOutputTokens: 520,
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Gemini timeout (${GEMINI_TIMEOUT_MS}ms) on ${candidate}`)), GEMINI_TIMEOUT_MS)
        ),
      ]);
      const text = response.text?.trim();
      if (text) {
        const usage = (response as any).usageMetadata;
        return {
          text,
          promptTokens: Number(usage?.promptTokenCount ?? 0),
          outputTokens: Number(usage?.candidatesTokenCount ?? 0),
        };
      }
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || err || '');
      // On hard quota/auth/timeout errors, fail fast to next provider (e.g. OpenRouter) instead of stacking 3x timeouts on WhatsApp!
      if (/\b(429|RESOURCE_EXHAUSTED|quota|API_KEY_INVALID|401|403|timeout)\b/i.test(msg)) {
        break;
      }
    }
  }
  throw lastErr ?? new Error('Gemini returned empty response');
}

async function callOpenRouter(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string
) {
  const TIMEOUT_MS = 14000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await Promise.race([
      fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://foclient.local',
          'X-Title': 'FOCLIENT Clara IA',
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.4,
          max_tokens: 480,
        }),
        signal: controller.signal,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`OpenRouter timeout (${TIMEOUT_MS}ms)`)), TIMEOUT_MS)
      ),
    ]);

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OpenRouter HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = (await Promise.race([
      res.json(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`OpenRouter body timeout (${TIMEOUT_MS}ms)`)), TIMEOUT_MS)
      ),
    ])) as any;
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('OpenRouter returned empty completion');
    return {
      text,
      promptTokens: Number(data.usage?.prompt_tokens ?? 0),
      outputTokens: Number(data.usage?.completion_tokens ?? 0),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface CoArenaModelInfo {
  id: string;
  name: string;
  provider: 'COARENA';
  isFree: boolean;
  contextLength: number;
}

const DEFAULT_COARENA_MODELS: CoArenaModelInfo[] = [
  {
    id: 'ergo-1-0',
    name: 'Amazon Ergo 1.0 (Open-Weights — 1M contexto)',
    provider: 'COARENA',
    isFree: false,
    contextLength: 1000000,
  },
];

let cachedCoArenaCatalog: { models: CoArenaModelInfo[]; fetchedAt: number } | null = null;

/**
 * Fetches available models from CoArena (OpenAI-compatible /models) with 30-minute cache.
 * Always ensures Amazon Ergo 1.0 (ergo-1-0) is present as the featured default.
 */
export async function fetchCoArenaCatalog(): Promise<CoArenaModelInfo[]> {
  if (cachedCoArenaCatalog && Date.now() - cachedCoArenaCatalog.fetchedAt < 30 * 60 * 1000) {
    return cachedCoArenaCatalog.models;
  }

  const baseUrl = (env.COARENA_BASE_URL || 'https://coarena.ai/api/v1').replace(/\/+$/, '');
  const apiKey = env.COARENA_API_KEY?.trim() || process.env.COARENA_API_KEY?.trim() || '';

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const res = await fetch(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: any[] };
      if (Array.isArray(json.data) && json.data.length > 0) {
        const fetched: CoArenaModelInfo[] = json.data
          .filter((m) => typeof m?.id === 'string' && m.id.trim().length > 0)
          .slice(0, 80)
          .map((m) => ({
            id: String(m.id),
            name: String(m.name || m.id),
            provider: 'COARENA' as const,
            isFree: false,
            contextLength: Number(m.context_length ?? 128000),
          }));

        const hasErgo = fetched.some((m) => m.id === 'ergo-1-0');
        const models = hasErgo
          ? [
              ...fetched.filter((m) => m.id === 'ergo-1-0'),
              ...fetched.filter((m) => m.id !== 'ergo-1-0'),
            ]
          : [...DEFAULT_COARENA_MODELS, ...fetched];

        cachedCoArenaCatalog = { models, fetchedAt: Date.now() };
        return models;
      }
    }
  } catch {
    // Fallback to curated default list (Amazon Ergo 1.0)
  }

  return DEFAULT_COARENA_MODELS;
}

async function callCoArena(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string
) {
  const baseUrl = (env.COARENA_BASE_URL || 'https://coarena.ai/api/v1').replace(/\/+$/, '');
  const TIMEOUT_MS = 12000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await Promise.race([
      fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: model || 'ergo-1-0',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.4,
          max_tokens: 1024,
        }),
        signal: controller.signal,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`CoArena timeout (${TIMEOUT_MS}ms)`)), TIMEOUT_MS)
      ),
    ]);

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`CoArena HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = (await Promise.race([
      res.json(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`CoArena body timeout (${TIMEOUT_MS}ms)`)), TIMEOUT_MS)
      ),
    ])) as any;
    const rawContent = data.choices?.[0]?.message?.content;
    const text = (
      typeof rawContent === 'string'
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent
              .map((part: any) => (typeof part === 'string' ? part : part?.text || ''))
              .join('')
          : ''
    ).trim();
    if (!text) throw new Error('CoArena returned empty completion');
    return {
      text,
      promptTokens: Number(data.usage?.prompt_tokens ?? 0),
      outputTokens: Number(data.usage?.completion_tokens ?? 0),
    };
  } finally {
    clearTimeout(timer);
  }
}

function decryptSafe(encrypted?: string | null): string {
  if (!encrypted) return '';
  try {
    return decryptSecret(encrypted);
  } catch {
    return '';
  }
}

/**
 * Provider-agnostic LLM execution with automatic fallback & usage/error logging per tenant.
 * Returns null if no external API key is configured (allowing deterministic engine fallback).
 */
export async function generateWithConfiguredLLM(
  req: LLMGenerateRequest
): Promise<LLMGenerateResponse | null> {
  const primaryProvider = (req.provider || 'GEMINI').toUpperCase();
  const primaryModel =
    req.model ||
    (primaryProvider === 'OPENROUTER'
      ? 'openai/gpt-4o-mini'
      : primaryProvider === 'COARENA'
        ? 'ergo-1-0'
        : env.GEMINI_MODEL || 'gemini-3.1-flash-lite');

  const geminiKey = decryptSafe(req.geminiApiKey) || env.GEMINI_API_KEY?.trim() || '';
  const openRouterKey = decryptSafe(req.openRouterApiKey) || process.env.OPENROUTER_API_KEY?.trim() || '';
  const coArenaKey =
    decryptSafe(req.coArenaApiKey) ||
    env.COARENA_API_KEY?.trim() ||
    process.env.COARENA_API_KEY?.trim() ||
    '';

  const attempt = async (provider: string, model: string, usedFallback: boolean) => {
    const cooldown = providerCooldownUntil.get(provider);
    if (cooldown && Date.now() < cooldown.until) {
      return null;
    }

    const t0 = Date.now();
    try {
      let res: { text: string; promptTokens: number; outputTokens: number };
      if (provider === 'OPENROUTER') {
        if (!openRouterKey) return null;
        res = await callOpenRouter(openRouterKey, model, req.systemPrompt, req.userPrompt);
      } else if (provider === 'COARENA') {
        if (!coArenaKey) return null;
        res = await callCoArena(coArenaKey, model, req.systemPrompt, req.userPrompt);
      } else {
        if (!geminiKey) return null;
        res = await callGemini(geminiKey, model, req.systemPrompt, req.userPrompt);
      }

      providerCooldownUntil.delete(provider);
      const latencyMs = Date.now() - t0;
      await prisma.lLMUsageLog
        .create({
          data: {
            tenantId: req.tenantId,
            provider,
            model,
            promptTokens: res.promptTokens,
            outputTokens: res.outputTokens,
            latencyMs,
            success: true,
            usedFallback,
          },
        })
        .catch(() => {});

      return { text: res.text, provider, model, latencyMs, usedFallback };
    } catch (err: any) {
      const errMsg = String(err?.message || 'LLM error');
      if (/\b(503|maintenance_mode|502|504|service unavailable|429|RESOURCE_EXHAUSTED|quota)\b/i.test(errMsg)) {
        const cooldownMs = /\b(429|RESOURCE_EXHAUSTED|quota)\b/i.test(errMsg)
          ? 90 * 1000
          : CIRCUIT_BREAKER_MS;
        providerCooldownUntil.set(provider, {
          until: Date.now() + cooldownMs,
          reason: errMsg.slice(0, 140),
        });
      }
      await prisma.lLMUsageLog
        .create({
          data: {
            tenantId: req.tenantId,
            provider,
            model,
            latencyMs: Date.now() - t0,
            success: false,
            errorMessage: errMsg.slice(0, 300),
            usedFallback,
          },
        })
        .catch(() => {});
      throw err;
    }
  };

  // Build ordered resilient cascade: primary -> explicit fallback -> any other configured provider key
  const candidates: { provider: string; model: string; usedFallback: boolean }[] = [
    { provider: primaryProvider, model: primaryModel, usedFallback: false },
  ];

  if (req.fallbackProvider && req.fallbackModel) {
    candidates.push({
      provider: req.fallbackProvider.toUpperCase(),
      model: req.fallbackModel,
      usedFallback: true,
    });
  }

  const autoResilienceOrder: { provider: string; model: string; hasKey: boolean }[] = [
    { provider: 'GEMINI', model: 'gemini-3.1-flash-lite', hasKey: Boolean(geminiKey) },
    { provider: 'OPENROUTER', model: 'openai/gpt-4o-mini', hasKey: Boolean(openRouterKey) },
    { provider: 'COARENA', model: 'ergo-1-0', hasKey: Boolean(coArenaKey) },
  ];

  for (const alt of autoResilienceOrder) {
    if (!alt.hasKey) continue;
    if (!candidates.some((c) => c.provider === alt.provider)) {
      candidates.push({ provider: alt.provider, model: alt.model, usedFallback: true });
    }
  }

  for (const cand of candidates) {
    try {
      const res = await attempt(cand.provider, cand.model, cand.usedFallback);
      if (res) return res;
    } catch (err) {
      console.warn(
        `[LLMProvider] ${cand.usedFallback ? 'Fallback' : 'Primary'} ${cand.provider}/${cand.model} failed:`,
        (err as any)?.message || err
      );
    }
  }

  return null;
}
