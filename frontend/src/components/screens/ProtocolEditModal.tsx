import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, FileText, Loader2, X } from 'lucide-react';
import { api } from '../../services/api';
import { ServiceProtocol } from '../../types/foclient';
import { formatBRL } from '../../utils/foclientLogic';

export function ProtocolEditModal({
  protocol,
  onClose,
  onSaved,
}: {
  protocol: ServiceProtocol;
  onClose: () => void;
  onSaved: (updated: ServiceProtocol) => void;
}) {
  const [quoteStatus, setQuoteStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>(
    protocol.quoteStatus
  );
  const [quotedAmount, setQuotedAmount] = useState(String(protocol.quotedAmount || 0));
  const [negotiatedAmount, setNegotiatedAmount] = useState(
    String(protocol.negotiatedAmount || protocol.quotedAmount || 0)
  );
  const [saleStatus, setSaleStatus] = useState<'OPEN' | 'SOLD' | 'LOST'>(protocol.saleStatus);
  const [amountReceived, setAmountReceived] = useState(String(protocol.amountReceived || 0));
  const [paymentMethod, setPaymentMethod] = useState(protocol.paymentMethod || '');
  const [notes, setNotes] = useState(protocol.notes || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      const res = await api.updateProtocol(protocol.id, {
        quoteStatus,
        quotedAmount: Math.max(0, Number(quotedAmount) || 0),
        negotiatedAmount: Math.max(0, Number(negotiatedAmount) || 0),
        saleStatus,
        amountReceived: Math.max(0, Number(amountReceived) || 0),
        paymentMethod: paymentMethod.trim(),
        notes: notes.trim(),
      });
      if (res.protocol) {
        onSaved(res.protocol);
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Erro ao atualizar protocolo.');
    } finally {
      setSaving(false);
    }
  };

  const negVal = Math.max(0, Number(negotiatedAmount) || 0);
  const recVal = Math.max(0, Number(amountReceived) || 0);
  const pendingVal = Math.max(0, (saleStatus === 'SOLD' ? negVal : 0) - recVal);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-5 space-y-4 text-xs"
      >
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <FileText className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Protocolo {protocol.code}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {protocol.contactName} · {protocol.serviceName}
                {protocol.isInPersonQuote ? ' · Orçamento Presencial' : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Status do Orçamento
              </label>
              <select
                value={quoteStatus}
                onChange={(e) => {
                  const next = e.target.value as 'PENDING' | 'APPROVED' | 'REJECTED';
                  setQuoteStatus(next);
                  if (next === 'REJECTED') setSaleStatus('LOST');
                  if (next === 'APPROVED' && saleStatus === 'LOST') setSaleStatus('SOLD');
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
              >
                <option value="PENDING">Pendente (aguardando avaliação/cliente)</option>
                <option value="APPROVED">Aprovado pelo cliente</option>
                <option value="REJECTED">Recusado</option>
              </select>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Status da Venda / Fechamento
              </label>
              <select
                value={saleStatus}
                onChange={(e) => setSaleStatus(e.target.value as 'OPEN' | 'SOLD' | 'LOST')}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
              >
                <option value="OPEN">Em aberto / Em negociação</option>
                <option value="SOLD">Venda Fechada</option>
                <option value="LOST">Não fechada / Perdida</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Valor Orçado (R$)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={quotedAmount}
                onChange={(e) => setQuotedAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Valor Final Negociado (R$)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={negotiatedAmount}
                onChange={(e) => setNegotiatedAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Efetivamente Recebido (R$)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={amountReceived}
                onChange={(e) => {
                  setAmountReceived(e.target.value);
                  if (Number(e.target.value) > 0) {
                    setQuoteStatus('APPROVED');
                    setSaleStatus('SOLD');
                  }
                }}
                className="w-full px-3 py-2 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/30 font-mono font-semibold"
              />
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 px-3 py-2 flex items-center justify-between text-[11px]">
            <span className="text-slate-500 dark:text-slate-400">
              Saldo pendente a receber neste protocolo:
            </span>
            <span className="font-mono font-bold text-slate-900 dark:text-white">
              {formatBRL(pendingVal)}
            </span>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Forma de Pagamento
            </label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
            >
              <option value="">-- Selecione --</option>
              <option value="Pix">Pix</option>
              <option value="Cartão de Crédito">Cartão de Crédito</option>
              <option value="Cartão de Débito">Cartão de Débito</option>
              <option value="Dinheiro">Dinheiro</option>
              <option value="Boleto / Transferência">Boleto / Transferência</option>
            </select>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Observações da Avaliação Presencial / Fechamento
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ex.: Avaliação presencial concluída. Peças + mão de obra aprovadas pelo cliente."
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              {saving ? 'Salvando...' : 'Salvar Protocolo'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
