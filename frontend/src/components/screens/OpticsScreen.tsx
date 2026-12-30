import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardList,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Truck,
  XCircle,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';
import { formatCNPJ, formatCPF, validateCNPJ, validateCPF } from '../../utils/documentValidators';

interface StageMeta {
  stage: string;
  label: string;
  order: number;
}

interface SupplierItem {
  id: string;
  name: string;
  legalName?: string | null;
  cpf?: string | null;
  cnpj?: string | null;
  contactName: string;
  whatsapp: string;
  category: string;
  products: string;
  isActive: boolean;
}

interface OpticalOrderItem {
  id: string;
  clientName: string;
  clientPhone: string;
  stage: string;
  lensDetails: string;
  frameDetails: string;
  prescription: string;
  totalAmount: number;
  estimatedDelivery: string;
  supplier?: { name: string } | null;
  createdAt: string;
}

interface SupplierApprovalItem {
  id: string;
  supplierName: string;
  supplierWhatsapp: string;
  clientName: string;
  category: string;
  productSummary: string;
  preparedMessage: string;
  approvedMessage?: string | null;
  status: string;
  approvedByName?: string | null;
  errorMessage?: string | null;
  createdAt: string;
}

export function OpticsScreen() {
  const { activeTenant } = useFoclient();
  const [tab, setTab] = useState<'approvals' | 'pipeline' | 'suppliers'>('approvals');
  const [loading, setLoading] = useState(false);
  const [stages, setStages] = useState<StageMeta[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [orders, setOrders] = useState<OpticalOrderItem[]>([]);
  const [approvals, setApprovals] = useState<SupplierApprovalItem[]>([]);
  const [messageDrafts, setMessageDrafts] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);

  // New supplier form
  const [supName, setSupName] = useState('');
  const [supLegalName, setSupLegalName] = useState('');
  const [supCnpj, setSupCnpj] = useState('');
  const [supCpf, setSupCpf] = useState('');
  const [supDocErrors, setSupDocErrors] = useState<{ cpf?: string; cnpj?: string }>({});
  const [supContact, setSupContact] = useState('');
  const [supWhatsapp, setSupWhatsapp] = useState('');
  const [supCategory, setSupCategory] = useState('LABORATORIO');

  // New optical order form
  const [ordClient, setOrdClient] = useState('');
  const [ordPhone, setOrdPhone] = useState('');
  const [ordLens, setOrdLens] = useState('');
  const [ordFrame, setOrdFrame] = useState('');
  const [ordSupplierId, setOrdSupplierId] = useState('');
  const [ordCreateApproval, setOrdCreateApproval] = useState(true);

  const loadData = async () => {
    setLoading(true);
    try {
      const res = await api.getOpticsOverview();
      setStages(res.stages || []);
      setSuppliers(res.suppliers || []);
      setOrders(res.orders || []);
      setApprovals(res.approvals || []);
      const drafts: Record<string, string> = {};
      for (const a of res.approvals || []) {
        drafts[a.id] = a.preparedMessage;
      }
      setMessageDrafts(drafts);
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao carregar módulo Fornecedores.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [activeTenant.id]);

  const handleCreateSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supName.trim() || !supWhatsapp.trim()) return;
    const nextErrs: { cpf?: string; cnpj?: string } = {};
    if (supCnpj.trim()) {
      const r = validateCNPJ(supCnpj);
      if (!r.valid) nextErrs.cnpj = r.error;
    }
    if (supCpf.trim()) {
      const r = validateCPF(supCpf);
      if (!r.valid) nextErrs.cpf = r.error;
    }
    if (nextErrs.cpf || nextErrs.cnpj) {
      setSupDocErrors(nextErrs);
      setFeedback(nextErrs.cnpj || nextErrs.cpf || 'Verifique os documentos informados.');
      return;
    }
    try {
      await api.createSupplier({
        name: supName.trim(),
        legalName: supLegalName.trim() || undefined,
        cnpj: supCnpj.trim() || undefined,
        cpf: supCpf.trim() || undefined,
        contactName: supContact.trim(),
        whatsapp: supWhatsapp.trim(),
        category: supCategory,
      });
      setSupName('');
      setSupLegalName('');
      setSupCnpj('');
      setSupCpf('');
      setSupDocErrors({});
      setSupContact('');
      setSupWhatsapp('');
      setFeedback('Fornecedor cadastrado com sucesso!');
      await loadData();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao cadastrar fornecedor.');
    }
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ordClient.trim()) return;
    try {
      await api.createOpticalOrder({
        clientName: ordClient.trim(),
        clientPhone: ordPhone.trim(),
        lensDetails: ordLens.trim(),
        frameDetails: ordFrame.trim(),
        supplierId: ordSupplierId || null,
        stage: ordCreateApproval && ordSupplierId ? 'AGUARDANDO_APROVACAO_FORNECEDOR' : 'VENDA_REALIZADA',
        createSupplierApproval: ordCreateApproval && Boolean(ordSupplierId),
      });
      setOrdClient('');
      setOrdPhone('');
      setOrdLens('');
      setOrdFrame('');
      setFeedback('Ordem de serviço criada! Se marcada, foi enviada para a Central de Aprovação Humana.');
      await loadData();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao criar ordem.');
    }
  };

  const handleStageChange = async (orderId: string, nextStage: string) => {
    try {
      await api.updateOpticalOrderStage(orderId, {
        stage: nextStage,
        notifyClient: nextStage === 'PRONTO_RETIRADA',
      });
      setFeedback('Etapa atualizada na esteira de produção!');
      await loadData();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao atualizar etapa.');
    }
  };

  const handleApprove = async (id: string) => {
    try {
      const res = await api.approveSupplierOrder(id, messageDrafts[id]);
      setFeedback(
        res.isActuallySent
          ? 'Pedido aprovado e enviado via WhatsApp ao fornecedor!'
          : 'Pedido aprovado e auditado (WhatsApp desconectado no momento).'
      );
      await loadData();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao aprovar pedido.');
    }
  };

  const handleReject = async (id: string) => {
    try {
      await api.rejectSupplierOrder(id, 'Rejeitado pelo gestor na Central de Aprovação.');
      setFeedback('Rascunho de pedido rejeitado e registrado em auditoria.');
      await loadData();
    } catch (err: any) {
      setFeedback(err?.message || 'Erro ao rejeitar pedido.');
    }
  };

  const pendingApprovals = approvals.filter((a) => a.status === 'PENDING');

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
            <Truck className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Fornecedores &amp; Aprovação Humana
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Nenhum pedido é enviado ao fornecedor sem aprovação explícita na Central de Aprovação.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setTab('approvals')}
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 transition ${
              tab === 'approvals'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            Aprovação Humana
            {pendingApprovals.length > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-amber-400 text-slate-950 font-bold">
                {pendingApprovals.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setTab('pipeline')}
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 transition ${
              tab === 'pipeline'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <ClipboardList className="w-4 h-4" />
            Esteira ({orders.length})
          </button>
          <button
            onClick={() => setTab('suppliers')}
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 transition ${
              tab === 'suppliers'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <Building2 className="w-4 h-4" />
            Fornecedores ({suppliers.length})
          </button>
          <button
            onClick={loadData}
            className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
            title="Atualizar"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {feedback && (
        <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200 flex items-center justify-between">
          <span>{feedback}</span>
          <button onClick={() => setFeedback(null)} className="text-indigo-500 font-bold ml-3">
            ×
          </button>
        </div>
      )}

      {/* TAB 1: CENTRAL DE APROVAÇÃO HUMANA */}
      {tab === 'approvals' && (
        <div className="space-y-4">
          <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900 dark:text-amber-200">
              <strong>Trava de Segurança Operacional:</strong> Pedidos confirmados por clientes no WhatsApp ou criados manualmente ficam aqui como <em>PENDENTES</em>. Revise ou edite a mensagem abaixo e clique em <strong>Aprovar e Enviar WhatsApp</strong>. O sistema impede envio duplicado automaticamente.
            </div>
          </div>

          {approvals.length === 0 ? (
            <div className="p-10 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 text-sm text-slate-500">
              Nenhuma solicitação de pedido a fornecedor na fila ainda.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {approvals.map((item) => (
                <div
                  key={item.id}
                  className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                        {item.supplierName} ({item.supplierWhatsapp})
                      </span>
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                        Cliente: {item.clientName}
                      </h3>
                      <p className="text-xs text-slate-500">{item.productSummary}</p>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                        item.status === 'PENDING'
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                          : item.status === 'APPROVED_SENT'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300'
                            : 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-300'
                      }`}
                    >
                      {item.status === 'PENDING'
                        ? 'Pendente Aprovação'
                        : item.status === 'APPROVED_SENT'
                          ? 'Aprovado & Enviado'
                          : item.status}
                    </span>
                  </div>

                  <textarea
                    rows={5}
                    disabled={item.status !== 'PENDING'}
                    value={messageDrafts[item.id] ?? item.approvedMessage ?? item.preparedMessage}
                    onChange={(e) =>
                      setMessageDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 text-xs text-slate-800 dark:text-slate-200 font-mono"
                  />

                  {item.status === 'PENDING' ? (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        onClick={() => handleApprove(item.id)}
                        className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Aprovar e Enviar WhatsApp
                      </button>
                      <button
                        onClick={() => handleReject(item.id)}
                        className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/50 text-rose-600 dark:text-rose-300 text-xs font-semibold flex items-center gap-1"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Rejeitar
                      </button>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                      Processado por {item.approvedByName || 'Gestor'}
                      {item.errorMessage ? ` — ${item.errorMessage}` : ''}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ESTEIRA DE PRODUÇÃO (13 ETAPAS) */}
      {tab === 'pipeline' && (
        <div className="space-y-5">
          <form
            onSubmit={handleCreateOrder}
            className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-3"
          >
            <input
              value={ordClient}
              onChange={(e) => setOrdClient(e.target.value)}
              placeholder="Nome do cliente *"
              required
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <input
              value={ordPhone}
              onChange={(e) => setOrdPhone(e.target.value)}
              placeholder="WhatsApp do cliente"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <select
              value={ordSupplierId}
              onChange={(e) => setOrdSupplierId(e.target.value)}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="">Selecionar Fornecedor / Laboratório</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.category})
                </option>
              ))}
            </select>
            <input
              value={ordLens}
              onChange={(e) => setOrdLens(e.target.value)}
              placeholder="Detalhes da Lente (ex: Multifocal Digital AR)"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <input
              value={ordFrame}
              onChange={(e) => setOrdFrame(e.target.value)}
              placeholder="Detalhes da Armação"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={ordCreateApproval}
                  onChange={(e) => setOrdCreateApproval(e.target.checked)}
                />
                Gerar Aprovação Fornecedor
              </label>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Nova OS
              </button>
            </div>
          </form>

          <div className="space-y-3">
            {orders.map((ord) => (
              <div
                key={ord.id}
                className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4"
              >
                <div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white">
                    {ord.clientName}{' '}
                    <span className="text-xs font-normal text-slate-500">({ord.clientPhone})</span>
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                    Lente: {ord.lensDetails || '—'} | Armação: {ord.frameDetails || '—'}
                    {ord.supplier ? ` | Lab: ${ord.supplier.name}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={ord.stage}
                    onChange={(e) => handleStageChange(ord.id, e.target.value)}
                    className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/50 px-3 py-1.5 text-xs font-semibold text-indigo-800 dark:text-indigo-200"
                  >
                    {stages.map((st) => (
                      <option key={st.stage} value={st.stage}>
                        {st.order}. {st.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: FORNECEDORES */}
      {tab === 'suppliers' && (
        <div className="space-y-5">
          <form
            onSubmit={handleCreateSupplier}
            className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-4 gap-3"
          >
            <input
              value={supName}
              onChange={(e) => setSupName(e.target.value)}
              placeholder="Nome Fantasia / Fornecedor *"
              required
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <input
              value={supLegalName}
              onChange={(e) => setSupLegalName(e.target.value)}
              placeholder="Razão Social (se PJ)"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <input
              value={supCnpj}
              onChange={(e) => {
                setSupCnpj(formatCNPJ(e.target.value));
                if (supDocErrors.cnpj) setSupDocErrors((p) => ({ ...p, cnpj: undefined }));
              }}
              onBlur={() => {
                if (!supCnpj.trim()) {
                  setSupDocErrors((p) => ({ ...p, cnpj: undefined }));
                  return;
                }
                const r = validateCNPJ(supCnpj);
                setSupDocErrors((p) => ({ ...p, cnpj: r.valid ? undefined : r.error }));
              }}
              placeholder="CNPJ (00.000.000/0000-00)"
              className={`rounded-xl border bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs ${
                supDocErrors.cnpj ? 'border-rose-400' : 'border-slate-200 dark:border-slate-700'
              }`}
            />
            <input
              value={supCpf}
              onChange={(e) => {
                setSupCpf(formatCPF(e.target.value));
                if (supDocErrors.cpf) setSupDocErrors((p) => ({ ...p, cpf: undefined }));
              }}
              onBlur={() => {
                if (!supCpf.trim()) {
                  setSupDocErrors((p) => ({ ...p, cpf: undefined }));
                  return;
                }
                const r = validateCPF(supCpf);
                setSupDocErrors((p) => ({ ...p, cpf: r.valid ? undefined : r.error }));
              }}
              placeholder="CPF (se Pessoa Física)"
              className={`rounded-xl border bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs ${
                supDocErrors.cpf ? 'border-rose-400' : 'border-slate-200 dark:border-slate-700'
              }`}
            />
            <input
              value={supContact}
              onChange={(e) => setSupContact(e.target.value)}
              placeholder="Nome do Responsável (ex: João)"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <input
              value={supWhatsapp}
              onChange={(e) => setSupWhatsapp(e.target.value)}
              placeholder="WhatsApp (5511999998888) *"
              required
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <select
              value={supCategory}
              onChange={(e) => setSupCategory(e.target.value)}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="LABORATORIO">Laboratório</option>
              <option value="LENTES">Lentes</option>
              <option value="ARMACOES">Armações</option>
              <option value="ACESSORIOS">Acessórios</option>
            </select>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              Adicionar
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {suppliers.map((s) => (
              <div
                key={s.id}
                className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex items-start justify-between"
              >
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600">
                    {s.category}
                  </span>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">{s.name}</h4>
                  {s.legalName && (
                    <p className="text-[11px] text-slate-500">{s.legalName}</p>
                  )}
                  {(s.cnpj || s.cpf) && (
                    <p className="text-[11px] text-slate-500">
                      {s.cnpj ? `CNPJ: ${s.cnpj}` : `CPF: ${s.cpf}`}
                    </p>
                  )}
                  <p className="text-xs text-slate-500">WhatsApp: {s.whatsapp}</p>
                  {s.contactName && (
                    <p className="text-xs text-slate-400">Contato: {s.contactName}</p>
                  )}
                </div>
                <button
                  onClick={async () => {
                    await api.deleteSupplier(s.id);
                    loadData();
                  }}
                  className="p-1.5 text-slate-400 hover:text-rose-500"
                  title="Remover fornecedor"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
