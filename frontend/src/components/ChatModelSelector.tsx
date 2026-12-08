import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Cpu, Sparkles } from 'lucide-react';
import { useFoclient } from '../context/FoclientContext';
import { api } from '../services/api';

interface LLMModelOption {
  id: string;
  name: string;
  isFree?: boolean;
}

type LLMProviderType = 'GEMINI' | 'OPENROUTER' | 'COARENA';

export function ChatModelSelector() {
  const { activeTenant } = useFoclient();
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<LLMProviderType>('GEMINI');
  const [model, setModel] = useState('gemini-3.1-flash-lite');
  const [freeOnly, setFreeOnly] = useState(true);
  const [geminiModels, setGeminiModels] = useState<LLMModelOption[]>([]);
  const [openRouterModels, setOpenRouterModels] = useState<LLMModelOption[]>([]);
  const [coArenaModels, setCoArenaModels] = useState<LLMModelOption[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  const loadConfigAndModels = async (onlyFree = freeOnly) => {
    try {
      const [agentRes, modelsRes] = await Promise.all([
        api.getAIAgent(),
        api.getLLMModels({ freeOnly: onlyFree }),
      ]);
      if (agentRes?.agentConfig?.llmProvider) {
        setProvider(agentRes.agentConfig.llmProvider);
      }
      if (agentRes?.agentConfig?.llmModel) {
        setModel(agentRes.agentConfig.llmModel);
      }
      setGeminiModels(modelsRes?.geminiModels || []);
      setOpenRouterModels(modelsRes?.openRouterModels || []);
      setCoArenaModels(modelsRes?.coArenaModels || []);
    } catch {
      // ignore silently
    }
  };

  useEffect(() => {
    loadConfigAndModels();
  }, [activeTenant.id]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    if (open) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const handleSelectModel = async (nextProvider: LLMProviderType, nextModel: string) => {
    setProvider(nextProvider);
    setModel(nextModel);
    setSaving(true);
    try {
      await api.updateLLMConfig({
        llmProvider: nextProvider,
        llmModel: nextModel,
      });
      setSavedFeedback(true);
      setTimeout(() => setSavedFeedback(false), 1800);
      setOpen(false);
    } catch {
      // ignore
    } finally {
      setSaving(false);
    }
  };

  const shortModelLabel = model.includes('/') ? model.split('/').pop() || model : model;
  const activeList =
    provider === 'GEMINI'
      ? geminiModels
      : provider === 'OPENROUTER'
        ? openRouterModels
        : coArenaModels;
  const providerLabel =
    provider === 'GEMINI' ? 'Gemini' : provider === 'OPENROUTER' ? 'OpenRouter' : 'CoArena';

  return (
    <div ref={wrapperRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Trocar provedor e modelo de IA em tempo real"
        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors max-w-[230px]"
      >
        <Cpu className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
        <span className="truncate">
          {providerLabel}:{' '}
          <strong className="font-semibold">{shortModelLabel}</strong>
        </span>
        {savedFeedback ? (
          <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl z-50 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
              Modelo da Clara IA
            </span>
            {saving && <span className="text-[10px] text-indigo-500 font-semibold">Salvando...</span>}
          </div>

          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setProvider('GEMINI')}
              className={`py-1.5 rounded-md text-xs font-semibold transition ${
                provider === 'GEMINI'
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Gemini
            </button>
            <button
              type="button"
              onClick={() => setProvider('OPENROUTER')}
              className={`py-1.5 rounded-md text-xs font-semibold transition ${
                provider === 'OPENROUTER'
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              OpenRouter
            </button>
            <button
              type="button"
              onClick={() => setProvider('COARENA')}
              className={`py-1.5 rounded-md text-xs font-semibold transition ${
                provider === 'COARENA'
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              CoArena
            </button>
          </div>

          {provider === 'OPENROUTER' && (
            <label className="flex items-center gap-2 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 cursor-pointer">
              <input
                type="checkbox"
                checked={freeOnly}
                onChange={(e) => {
                  setFreeOnly(e.target.checked);
                  loadConfigAndModels(e.target.checked);
                }}
              />
              Mostrar apenas modelos gratuitos (:free)
            </label>
          )}

          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-100 dark:border-slate-800 rounded-lg">
            {activeList.length === 0 ? (
              <div className="p-3 text-xs text-slate-500 text-center">
                Carregando modelos...
              </div>
            ) : (
              activeList.map((m) => {
                const isSelected = model === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleSelectModel(provider, m.id)}
                    className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition ${
                      isSelected ? 'bg-indigo-50/70 dark:bg-indigo-950/40' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {m.name}
                      </div>
                      <div className="text-[10px] text-slate-500 font-mono truncate">{m.id}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {m.isFree && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 text-[9px] font-bold">
                          GRÁTIS
                        </span>
                      )}
                      {isSelected && <Check className="w-3.5 h-3.5 text-indigo-600" />}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
