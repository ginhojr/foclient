import React, { useEffect, useState } from 'react';
import { Clock, Plus, RefreshCw, Trash2, TrendingUp, Users } from 'lucide-react';
import { api } from '../../services/api';

interface WaitlistEntryItem {
  id: string;
  clientName: string;
  clientPhone: string;
  serviceName: string;
  preferredDate?: string | null;
  preferredPeriod: string;
  notifyUntilTime?: string | null;
  priority: number;
  status: string;
  notes: string;
  createdAt: string;
}

interface WaitlistMetricsData {
  waitingCount: number;
  totalOffersSent: number;
  recoveredSlots: number;
  declinedOffers: number;
  expiredOffers: number;
  pendingOffers: number;
  recoveryRatePercent: number;
}

export function WaitlistPanel({
  services,
}: {
  services: Array<{ id: string; name: string }>;
}) {
  const [entries, setEntries] = useState<WaitlistEntryItem[]>([]);
  const [metrics, setMetrics] = useState<WaitlistMetricsData | null>(null);
  const [loading, setLoading] = useState(false);

  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [preferredPeriod, setPreferredPeriod] = useState('QUALQUER');
  const [notifyUntilTime, setNotifyUntilTime] = useState('');
  const [priority, setPriority] = useState(1);

  const loadWaitlist = async () => {
    setLoading(true);
    try {
      const res = await api.getWaitlist();
      setEntries(res.entries || []);
      setMetrics(res.metrics || null);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadWaitlist();
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientName.trim() || !clientPhone.trim()) return;
    const svc = services.find((s) => s.id === serviceId);
    await api.addToWaitlist({
      clientName: clientName.trim(),
      clientPhone: clientPhone.trim(),
      serviceId: svc?.id || null,
      serviceName: svc?.name || 'Atendimento Geral',
      preferredPeriod,
      notifyUntilTime: notifyUntilTime.trim() || null,
      priority,
    });
    setClientName('');
    setClientPhone('');
    setNotifyUntilTime('');
    await loadWaitlist();
  };

  return (
    <div className="space-y-5">
      {/* KPIs */}
      {metrics && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-500 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-indigo-500" /> Na Fila de Espera
            </div>
            <div className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
              {metrics.waitingCount}
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-500 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-amber-500" /> Ofertas Enviadas
            </div>
            <div className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
              {metrics.totalOffersSent}
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-500 flex items-center gap-1.5">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-500" /> Horários Recuperados
            </div>
            <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
              {metrics.recoveredSlots}
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-500">Taxa de Recuperação</div>
            <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
              {metrics.recoveryRatePercent}%
            </div>
          </div>
        </div>
      )}

      {/* Add Form */}
      <form
        onSubmit={handleAdd}
        className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-7 gap-3"
      >
        <input
          value={clientName}
          onChange={(e) => setClientName(e.target.value)}
          placeholder="Nome do cliente *"
          required
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
        />
        <input
          value={clientPhone}
          onChange={(e) => setClientPhone(e.target.value)}
          placeholder="WhatsApp *"
          required
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
        />
        <select
          value={serviceId}
          onChange={(e) => setServiceId(e.target.value)}
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
        >
          <option value="">Qualquer Serviço</option>
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <select
          value={preferredPeriod}
          onChange={(e) => setPreferredPeriod(e.target.value)}
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
        >
          <option value="QUALQUER">Qualquer Período</option>
          <option value="MANHA">Manhã</option>
          <option value="TARDE">Tarde</option>
        </select>
        <input
          type="time"
          value={notifyUntilTime}
          onChange={(e) => setNotifyUntilTime(e.target.value)}
          title="Horário limite para receber avisos de encaixe (vazio = até 22h)"
          aria-label="Avisar até"
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
        />
        <input
          type="number"
          min={0}
          max={10}
          value={priority}
          onChange={(e) => setPriority(Number(e.target.value))}
          title="Prioridade (0 a 10)"
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
        />
        <div className="flex gap-2">
          <button
            type="submit"
            className="flex-1 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center justify-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            Entrar na Fila
          </button>
          <button
            type="button"
            onClick={loadWaitlist}
            className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </form>

      {/* List */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
        {entries.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Nenhum cliente na fila de espera inteligente. Quando um agendamento for cancelado, a IA dispara automaticamente ofertas de encaixe pelo WhatsApp!
          </div>
        ) : (
          entries.map((entry) => (
            <div key={entry.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-white">
                  {entry.clientName}{' '}
                  <span className="text-xs font-normal text-slate-500">({entry.clientPhone})</span>
                </div>
                <div className="text-xs text-slate-500">
                  Serviço: <strong>{entry.serviceName}</strong> · Período: {entry.preferredPeriod} ·
                  Avisar até: <strong>{entry.notifyUntilTime || '22:00'}</strong> · Prioridade:{' '}
                  {entry.priority}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                    entry.status === 'BOOKED'
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                      : entry.status === 'OFFERED'
                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                        : entry.status === 'WAITING'
                          ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                          : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {entry.status}
                </span>
                {entry.status !== 'CANCELLED' && entry.status !== 'BOOKED' && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.cancelWaitlistEntry(entry.id);
                      loadWaitlist();
                    }}
                    className="p-1.5 text-slate-400 hover:text-rose-500"
                    title="Remover da fila"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
