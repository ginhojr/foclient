import React, { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Cpu,
  HeartPulse,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';

interface InsuranceItem {
  id: string;
  name: string;
  category: string;
  isAccepted: boolean;
  coveredServices: string[];
  privateOnlyServices: string[];
  conditions: string;
}

interface LLMModelOption {
  id: string;
  name: string;
  provider?: string;
  isFree?: boolean;
  contextLength?: number;
}

interface SkillModuleItem {
  name: string;
  version: string;
  content: string;
}

export function AIPhase2Panels() {
  const { activeTenant } = useFoclient();
  const [activePanel, setActivePanel] = useState<'insurances' | 'llm' | 'skills'>('llm');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Insurances state
  const [insurances, setInsurances] = useState<InsuranceItem[]>([]);
  const [insName, setInsName] = useState('');
  const [insAccepted, setInsAccepted] = useState(true);
  const [insCovered, setInsCovered] = useState('');
  const [insPrivate, setInsPrivate] = useState('');
  const [insConditions, setInsConditions] = useState('');

  // LLM Provider state
  const [llmProvider, setLlmProvider] = useState<'GEMINI' | 'OPENROUTER' | 'COARENA'>('GEMINI');
  const [llmModel, setLlmModel] = useState('gemini-3.1-flash-lite');
  const [fallbackProvider, setFallbackProvider] = useState<'GEMINI' | 'OPENROUTER' | 'COARENA' | ''>('');
  const [fallbackModel, setFallbackModel] = useState('');
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [openRouterApiKey, setOpenRouterApiKey] = useState('');
  const [coArenaApiKey, setCoArenaApiKey] = useState('');
  const [freeOnly, setFreeOnly] = useState(true);
  const [modelSearch, setModelSearch] = useState('');
  const [geminiModels, setGeminiModels] = useState<LLMModelOption[]>([
    { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite (Recomendado — Ativo)', provider: 'GEMINI' },
    { id: 'gemini-flash-latest', name: 'Gemini Flash Latest (Sempre Atualizado)', provider: 'GEMINI' },
    { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash Preview', provider: 'GEMINI' },
    { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview (Alta Complexidade)', provider: 'GEMINI' },
  ]);
  const [openRouterModels, setOpenRouterModels] = useState<LLMModelOption[]>([]);
  const [coArenaModels, setCoArenaModels] = useState<LLMModelOption[]>([
    { id: 'ergo-1-0', name: 'Amazon Ergo 1.0 (CoArena)', provider: 'COARENA' },
  ]);
  const [llmUsageSummary, setLlmUsageSummary] = useState<any>(null);
  const [loadingModels, setLoadingModels] = useState(false);

  // Skills state
  const [skills, setSkills] = useState<SkillModuleItem[]>([]);
  const [selectedSkill, setSelectedSkill] = useState<string>('FOCLI_SKILL.md');
  const [skillDraft, setSkillDraft] = useState('');

  const loadInsurances = async () => {
    try {
      const res = await api.getInsurances();
      setInsurances(res.insurances || []);
    } catch {
      // ignore
    }
  };

  const loadLLMData = async (onlyFree = freeOnly, search = modelSearch) => {
    setLoadingModels(true);
    try {
      const [agentSettled, modelsSettled, usageSettled] = await Promise.allSettled([
        api.getAIAgent(),
        api.getLLMModels({ freeOnly: onlyFree, search }),
        api.getLLMUsage(),
      ]);
      if (agentSettled.status === 'fulfilled') {
        const ag = agentSettled.value.agentConfig;
        if (ag?.llmProvider) setLlmProvider(ag.llmProvider);
        if (ag?.llmModel) setLlmModel(ag.llmModel);
        if (ag?.llmFallbackProvider) setFallbackProvider(ag.llmFallbackProvider);
        if (ag?.llmFallbackModel) setFallbackModel(ag.llmFallbackModel);
      }
      if (modelsSettled.status === 'fulfilled') {
        const modelsRes = modelsSettled.value;
        if (Array.isArray(modelsRes.geminiModels) && modelsRes.geminiModels.length > 0) {
          setGeminiModels(modelsRes.geminiModels);
        }
        setOpenRouterModels(modelsRes.openRouterModels || []);
        if (Array.isArray(modelsRes.coArenaModels) && modelsRes.coArenaModels.length > 0) {
          setCoArenaModels(modelsRes.coArenaModels);
        }
      }
      if (usageSettled.status === 'fulfilled') {
        setLlmUsageSummary(usageSettled.value.summary || null);
      }
    } finally {
      setLoadingModels(false);
    }
  };

  const loadSkills = async () => {
    try {
      const res = await api.getSkillModules();
      const mods: SkillModuleItem[] = res.modules || [];
      setSkills(mods);
      if (mods.length > 0) {
        const current = mods.find((m) => m.name === selectedSkill) || mods[0];
        setSelectedSkill(current.name);
        setSkillDraft(current.content);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadInsurances();
    loadLLMData();
    loadSkills();
  }, [activeTenant.id]);

  const handleCreateInsurance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!insName.trim()) return;
    try {
      await api.createInsurance({
        name: insName.trim(),
        isAccepted: insAccepted,
        coveredServices: insCovered
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        privateOnlyServices: insPrivate
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        conditions: insConditions.trim(),
      });
      setInsName('');
      setInsCovered('');
      setInsPrivate('');
      setInsConditions('');
      setStatusMsg('Convênio salvo com sucesso! A Clara IA já consulta esta base em tempo real.');
      await loadInsurances();
    } catch (err: any) {
      setStatusMsg(err?.message || 'Erro ao salvar convênio.');
    }
  };

  const handleSaveLLMConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.updateLLMConfig({
        llmProvider,
        llmModel,
        llmFallbackProvider: fallbackProvider || null,
        llmFallbackModel: fallbackModel || null,
        geminiApiKey: geminiApiKey || undefined,
        openRouterApiKey: openRouterApiKey || undefined,
        coArenaApiKey: coArenaApiKey || undefined,
      });
      setGeminiApiKey('');
      setOpenRouterApiKey('');
      setCoArenaApiKey('');
      setStatusMsg(
        `Modelo de IA atualizado para ${llmProvider} (${llmModel})! Chaves criptografadas com AES-256 no servidor.`
      );
      await loadLLMData();
    } catch (err: any) {
      setStatusMsg(err?.message || 'Erro ao salvar configuração de LLM.');
    }
  };

  const handleSaveSkill = async () => {
    try {
      await api.updateSkillModule(selectedSkill, skillDraft);
      setStatusMsg(`Módulo ${selectedSkill} atualizado em runtime!`);
      await loadSkills();
    } catch (err: any) {
      setStatusMsg(err?.message || 'Erro ao atualizar módulo da Skill.');
    }
  };

  const activeModelsList =
    llmProvider === 'GEMINI'
      ? geminiModels
      : llmProvider === 'OPENROUTER'
        ? openRouterModels
        : coArenaModels;

  return (
    <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-white">
            Inteligência Avançada: Convênios, Provedor LLM &amp; Skill Modular
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Configure convênios aceitos, alterne entre Gemini e OpenRouter (incluindo modelos gratuitos) e edite a Skill Central.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActivePanel('insurances')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
              activePanel === 'insurances'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <HeartPulse className="w-3.5 h-3.5" />
            Convênios ({insurances.length})
          </button>
          <button
            type="button"
            onClick={() => setActivePanel('llm')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
              activePanel === 'llm'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            Modelo de IA ({llmProvider})
          </button>
          <button
            type="button"
            onClick={() => setActivePanel('skills')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
              activePanel === 'skills'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            Skill Central ({skills.length})
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg(null)} className="font-bold ml-2">
            ×
          </button>
        </div>
      )}

      {/* PANEL 1: CONVÊNIOS */}
      {activePanel === 'insurances' && (
        <div className="space-y-4">
          <form
            onSubmit={handleCreateInsurance}
            className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800"
          >
            <input
              value={insName}
              onChange={(e) => setInsName(e.target.value)}
              placeholder="Nome do convênio (ex: Bradesco Dental) *"
              required
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
            />
            <input
              value={insCovered}
              onChange={(e) => setInsCovered(e.target.value)}
              placeholder="Cobertos (separados por vírgula)"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
            />
            <input
              value={insPrivate}
              onChange={(e) => setInsPrivate(e.target.value)}
              placeholder="Somente particulares (separados por vírgula)"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
            />
            <input
              value={insConditions}
              onChange={(e) => setInsConditions(e.target.value)}
              placeholder="Regras / Condições (ex: exigir carteirinha)"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs md:col-span-2"
            />
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={insAccepted}
                  onChange={(e) => setInsAccepted(e.target.checked)}
                />
                Aceito na empresa
              </label>
              <button
                type="submit"
                className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Salvar
              </button>
            </div>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {insurances.map((ins) => (
              <div
                key={ins.id}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3"
              >
                <div className="space-y-1 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900 dark:text-white">{ins.name}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        ins.isAccepted
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                      }`}
                    >
                      {ins.isAccepted ? 'ACEITO' : 'NÃO ACEITO'}
                    </span>
                  </div>
                  {ins.coveredServices.length > 0 && (
                    <p className="text-slate-600 dark:text-slate-300">
                      <strong>Cobertos:</strong> {ins.coveredServices.join(', ')}
                    </p>
                  )}
                  {ins.privateOnlyServices.length > 0 && (
                    <p className="text-slate-500">
                      <strong>Particulares:</strong> {ins.privateOnlyServices.join(', ')}
                    </p>
                  )}
                  {ins.conditions && <p className="text-slate-400 italic">{ins.conditions}</p>}
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.deleteInsurance(ins.id);
                    loadInsurances();
                  }}
                  className="p-1.5 text-slate-400 hover:text-rose-500"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* PANEL 2: MULTI-PROVIDER LLM (GEMINI + OPENROUTER) */}
      {activePanel === 'llm' && (
        <form onSubmit={handleSaveLLMConfig} className="space-y-4">
          {llmUsageSummary && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500 flex items-center gap-1">
                  <Activity className="w-3 h-3" /> Chamadas LLM
                </div>
                <div className="text-lg font-bold text-slate-900 dark:text-white">
                  {llmUsageSummary.totalCalls}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">Tokens Totais</div>
                <div className="text-lg font-bold text-indigo-600 dark:text-indigo-400">
                  {llmUsageSummary.totalTokens}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">Latência Média</div>
                <div className="text-lg font-bold text-slate-900 dark:text-white">
                  {llmUsageSummary.avgLatencyMs} ms
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">Fallbacks Acionados</div>
                <div className="text-lg font-bold text-amber-600">
                  {llmUsageSummary.fallbackCalls}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Provedor Principal
              </label>
              <select
                value={llmProvider}
                onChange={(e) => {
                  const next = e.target.value as 'GEMINI' | 'OPENROUTER' | 'COARENA';
                  setLlmProvider(next);
                  if (next === 'GEMINI') setLlmModel(geminiModels[0]?.id || 'gemini-3.1-flash-lite');
                  else if (next === 'OPENROUTER' && openRouterModels[0])
                    setLlmModel(openRouterModels[0].id);
                  else if (next === 'COARENA') setLlmModel(coArenaModels[0]?.id || 'ergo-1-0');
                }}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="GEMINI">Google Gemini (Nativo)</option>
                <option value="OPENROUTER">OpenRouter (Catálogo Dinâmico — Gratuitos &amp; Pagos)</option>
                <option value="COARENA">CoArena (Amazon Ergo 1.0 &amp; OpenAI-Compatible)</option>
              </select>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Modelo Ativo ({activeModelsList.length} disponíveis)
                </label>
                {llmProvider === 'OPENROUTER' && (
                  <label className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                    <input
                      type="checkbox"
                      checked={freeOnly}
                      onChange={(e) => {
                        setFreeOnly(e.target.checked);
                        loadLLMData(e.target.checked, modelSearch);
                      }}
                    />
                    Somente Gratuitos (:free)
                  </label>
                )}
              </div>
              {llmProvider === 'OPENROUTER' && (
                <div className="flex gap-2 mb-1">
                  <input
                    value={modelSearch}
                    onChange={(e) => setModelSearch(e.target.value)}
                    placeholder="Buscar modelo OpenRouter (ex: llama, qwen, deepseek)..."
                    className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => loadLLMData(freeOnly, modelSearch)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
                    Filtrar
                  </button>
                </div>
              )}
              <select
                value={llmModel}
                onChange={(e) => setLlmModel(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                {activeModelsList.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} {m.isFree ? ' [GRATUITO]' : ''} ({m.id})
                  </option>
                ))}
                {!activeModelsList.some((m) => m.id === llmModel) && (
                  <option value={llmModel}>{llmModel}</option>
                )}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                Chave API Gemini (criptografada AES-256 no servidor)
              </label>
              <input
                type="password"
                value={geminiApiKey}
                onChange={(e) => setGeminiApiKey(e.target.value)}
                placeholder="Deixe em branco para manter a chave atual"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-500" />
                Chave API OpenRouter (criptografada AES-256 no servidor)
              </label>
              <input
                type="password"
                value={openRouterApiKey}
                onChange={(e) => setOpenRouterApiKey(e.target.value)}
                placeholder="sk-or-v1-... (deixe em branco para manter)"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                Chave API CoArena (criptografada AES-256 no servidor)
              </label>
              <input
                type="password"
                value={coArenaApiKey}
                onChange={(e) => setCoArenaApiKey(e.target.value)}
                placeholder="Chave CoArena para Amazon Ergo 1.0 (deixe em branco para manter)"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Provedor de Fallback Automático (Opcional)
              </label>
              <select
                value={fallbackProvider}
                onChange={(e) => setFallbackProvider(e.target.value as any)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="">Sem fallback externo (usa Motor Conversacional Local)</option>
                <option value="GEMINI">Google Gemini</option>
                <option value="OPENROUTER">OpenRouter</option>
                <option value="COARENA">CoArena (Amazon Ergo 1.0)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Modelo de Fallback (Opcional)
              </label>
              <input
                value={fallbackModel}
                onChange={(e) => setFallbackModel(e.target.value)}
                placeholder="ex: gemini-3.1-flash-lite, ergo-1-0 ou meta-llama/llama-3.3-70b-instruct:free"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
          </div>

          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            Salvar Configuração de Modelo &amp; Provedor
          </button>
        </form>
      )}

      {/* PANEL 3: CENTRAL MODULAR SKILL */}
      {activePanel === 'skills' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {skills.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => {
                  setSelectedSkill(s.name);
                  setSkillDraft(s.content);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold ${
                  selectedSkill === s.name
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
          <textarea
            rows={12}
            value={skillDraft}
            onChange={(e) => setSkillDraft(e.target.value)}
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 text-xs font-mono text-slate-800 dark:text-slate-200"
          />
          <button
            type="button"
            onClick={handleSaveSkill}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            Atualizar Módulo da Skill em Runtime
          </button>
        </div>
      )}
    </section>
  );
}
