import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Palmtree,
  Shield,
  UserCheck,
  UserPlus,
  UserX,
  Users,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';
import { TeamMember } from '../../types/foclient';

const ROLE_OPTIONS = [
  { id: 'AGENT', label: 'Atendente (vê sua própria fila e agendamentos)' },
  { id: 'MANAGER', label: 'Gestor (vê toda a equipe e agenda da empresa)' },
  { id: 'TENANT_ADMIN', label: 'Administrador (acesso total da empresa)' },
] as const;

const PERMISSION_FLAGS = [
  { key: 'canManageSchedule', label: 'Gerenciar Agenda' },
  { key: 'canManageProtocols', label: 'Editar Orçamentos/Protocolos' },
  { key: 'canSendPix', label: 'Gerar Cobrança Pix' },
  { key: 'canViewFinancial', label: 'Ver Painel Financeiro' },
] as const;

export function TeamAccountsPanel({
  professionals,
}: {
  professionals: { id?: string; name: string; specialty: string }[];
}) {
  const { user, activeTenant, showToast, refreshWorkspace } = useFoclient();
  const canManage =
    user?.role === 'SUPER_ADMIN' || user?.role === 'TENANT_ADMIN' || user?.role === 'MANAGER';

  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [unassignedQueueCount, setUnassignedQueueCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // New account form
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<'TENANT_ADMIN' | 'MANAGER' | 'AGENT'>('AGENT');
  const [newProfId, setNewProfId] = useState('');
  const [newQueueActive, setNewQueueActive] = useState(true);
  const [newPerms, setNewPerms] = useState<Record<string, boolean>>({
    canManageSchedule: true,
    canManageProtocols: true,
    canSendPix: false,
    canViewFinancial: false,
  });
  const [generatedInvite, setGeneratedInvite] = useState<{
    name: string;
    url: string;
    message: string;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Reassign modal state
  const [reassignMember, setReassignMember] = useState<TeamMember | null>(null);
  const [reassignTargetId, setReassignTargetId] = useState<string>(''); // '' => Round Robin
  const [reassignReason, setReassignReason] = useState('Férias / Ausência temporária');
  const [reassignSubmitting, setReassignSubmitting] = useState(false);

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getTeamMembers();
      setMembers(res.members || []);
      setUnassignedQueueCount(res.unassignedQueueCount || 0);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar contas da equipe.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMembers();
  }, [activeTenant.id, loadMembers]);

  const handleCreateMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setError(null);

    if (newName.trim().length < 2) {
      setError('Informe o nome completo do colaborador.');
      return;
    }
    const cleanEmail = newEmail.trim().toLowerCase();
    if (/\s/.test(cleanEmail) || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setError('Informe um e-mail válido sem espaços.');
      return;
    }

    setCreating(true);
    try {
      const res = await api.createTeamMember({
        name: newName.trim(),
        email: cleanEmail,
        role: newRole,
        professionalId: newProfId || null,
        isAvailableForQueue: newQueueActive,
        permissions: newPerms,
        sendInvite: true,
      });

      if (res.inviteUrl) {
        setGeneratedInvite({
          name: newName.trim(),
          url: res.inviteUrl,
          message: res.inviteDelivery?.message || 'Link de convite gerado com validade de 72h.',
        });
      }
      setNewName('');
      setNewEmail('');
      setNewProfId('');
      showToast(`Conta individual criada para ${res.member?.name || newName}!`);
      await loadMembers();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível criar a conta.');
    } finally {
      setCreating(false);
    }
  };

  const handlePatchMember = async (member: TeamMember, patch: Record<string, unknown>, msg: string) => {
    if (busyId) return;
    setBusyId(member.id);
    setError(null);
    try {
      await api.updateTeamMember(member.id, patch);
      showToast(msg);
      await loadMembers();
    } catch (err: any) {
      setError(err?.message || 'Erro ao atualizar colaborador.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRegenerateInvite = async (member: TeamMember) => {
    if (busyId) return;
    setBusyId(member.id);
    setError(null);
    try {
      const res = await api.inviteTeamMember(member.id);
      if (res.inviteUrl) {
        setGeneratedInvite({
          name: member.name,
          url: res.inviteUrl,
          message: res.inviteDelivery?.message || 'Novo link de convite gerado (72h).',
        });
      }
      showToast(`Novo convite gerado para ${member.name}.`);
      await loadMembers();
    } catch (err: any) {
      setError(err?.message || 'Erro ao gerar convite.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReassign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reassignMember || reassignSubmitting) return;
    setReassignSubmitting(true);
    setError(null);
    try {
      const res = await api.reassignMemberWorkload(reassignMember.id, {
        targetUserId: reassignTargetId || null,
        reason: reassignReason.trim() || `Remanejamento de ${reassignMember.name}`,
      });
      showToast(
        res.transferredCount > 0
          ? `${res.transferredCount} atendimento(s) remanejado(s) preservando histórico e protocolos!`
          : 'Nenhum atendimento pendente encontrado para remanejar.'
      );
      setReassignMember(null);
      await Promise.all([loadMembers(), refreshWorkspace(activeTenant.id)]);
    } catch (err: any) {
      setError(err?.message || 'Falha ao remanejar atendimentos.');
    } finally {
      setReassignSubmitting(false);
    }
  };

  const copyInviteUrl = (url: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).catch(() => {});
    }
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const persistedProfs = professionals.filter((p) => Boolean(p.id));

  return (
    <div className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 bg-indigo-50/30 dark:bg-indigo-950/15 p-5 space-y-5 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
            <Shield className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Contas de Acesso, Permissões, Fila Round Robin & Férias
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
              Crie contas individuais para cada profissional/atendente por convite seguro. Administradores podem participar da fila ativa usando a própria conta (sem conta duplicada).
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-[11px]">
          <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold">
            {members.filter((m) => m.isActive).length} contas ativas
          </span>
          {unassignedQueueCount > 0 && (
            <span className="px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold">
              {unassignedQueueCount} na fila aguardando
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 flex items-center gap-2 font-medium">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {generatedInvite && (
        <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              Convite seguro pronto para {generatedInvite.name}
            </span>
            <button
              type="button"
              onClick={() => copyInviteUrl(generatedInvite.url)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
            >
              {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedUrl ? 'Link copiado!' : 'Copiar link de convite'}
            </button>
          </div>
          <p className="text-[11px] text-emerald-700 dark:text-emerald-300">{generatedInvite.message}</p>
          <p className="font-mono text-[11px] break-all bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded border border-emerald-200 dark:border-emerald-900 text-slate-700 dark:text-slate-200">
            {generatedInvite.url}
          </p>
        </div>
      )}

      {/* Existing Team Accounts */}
      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
          <span>Carregando contas da empresa...</span>
        </div>
      ) : (
        <div className="space-y-2.5">
          {members.map((m) => {
            const isSelf = m.id === user?.id;
            const isBusy = busyId === m.id;
            return (
              <div
                key={m.id}
                className={`rounded-xl border p-3.5 bg-white dark:bg-slate-900 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                  !m.isActive
                    ? 'border-slate-200 dark:border-slate-800 opacity-60'
                    : m.isOnVacation
                      ? 'border-amber-300 dark:border-amber-800'
                      : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900 dark:text-white">{m.name}</span>
                    {isSelf && (
                      <span className="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold">
                        Você
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-mono font-semibold">
                      {m.role}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold">
                      {m.activeConversationsCount} atendimento(s) na fila
                    </span>
                    {m.isOnVacation && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                        <Palmtree className="w-3 h-3" />
                        Férias / Ausente
                      </span>
                    )}
                    {m.invitePending && (
                      <span className="px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300 text-[10px] font-semibold">
                        Convite pendente
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {m.email}
                    {m.professionalName
                      ? ` · Profissional vinculado: ${m.professionalName} (${m.professionalSpecialty})`
                      : ' · Sem vínculo com especialista da agenda'}
                  </p>
                </div>

                {canManage && m.role !== 'SUPER_ADMIN' && (
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {/* Queue participation toggle (works for Admin too without duplicate account!) */}
                    <button
                      type="button"
                      disabled={isBusy || !m.isActive}
                      onClick={() =>
                        handlePatchMember(
                          m,
                          { isAvailableForQueue: !m.isAvailableForQueue },
                          !m.isAvailableForQueue
                            ? `${m.name} ativado(a) na fila Round Robin.`
                            : `${m.name} removido(a) temporariamente da fila Round Robin.`
                        )
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                        m.isAvailableForQueue && !m.isOnVacation
                          ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      {m.isAvailableForQueue ? 'Na fila: SIM' : 'Na fila: NÃO'}
                    </button>

                    {/* Vacation / Absence toggle */}
                    <button
                      type="button"
                      disabled={isBusy || !m.isActive}
                      onClick={() =>
                        handlePatchMember(
                          m,
                          {
                            isOnVacation: !m.isOnVacation,
                            isAvailableForQueue: m.isOnVacation ? true : false,
                          },
                          !m.isOnVacation
                            ? `${m.name} marcado(a) em férias/ausência e pausado(a) da distribuição.`
                            : `${m.name} retornou das férias e voltou à fila.`
                        )
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                        m.isOnVacation
                          ? 'border-amber-400 bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-amber-50 dark:hover:bg-amber-950/20'
                      }`}
                    >
                      <Palmtree className="w-3.5 h-3.5" />
                      {m.isOnVacation ? 'Encerrar Férias' : 'Marcar Férias'}
                    </button>

                    {/* Reassign pending conversations */}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setReassignMember(m);
                        setReassignTargetId('');
                        setReassignReason(
                          m.isOnVacation ? 'Férias / Ausência temporária' : 'Redistribuição de fila'
                        );
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-[11px] font-semibold"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      Remanejar ({m.activeConversationsCount})
                    </button>

                    {/* Invite link */}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleRegenerateInvite(m)}
                      title="Gerar link seguro para definição/troca de senha"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      Convite
                    </button>

                    {/* Active / Inactive toggle */}
                    {!isSelf && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          handlePatchMember(
                            m,
                            { isActive: !m.isActive },
                            m.isActive
                              ? `Conta de ${m.name} desativada.`
                              : `Conta de ${m.name} reativada.`
                          )
                        }
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold ${
                          m.isActive
                            ? 'border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50'
                            : 'border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        <UserX className="w-3.5 h-3.5" />
                        {m.isActive ? 'Desativar' : 'Ativar'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Create New Individual Account Form */}
      {canManage && (
        <form
          onSubmit={handleCreateMember}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <UserPlus className="w-4 h-4 text-indigo-600" />
            <span>Criar Conta Individual de Profissional / Atendente (via convite seguro)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Nome Completo *
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ex.: Renato Silva"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                E-mail de Acesso *
              </label>
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value.replace(/\s+/g, ''))}
                placeholder="renato@email.com"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Função / Perfil *
              </label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as any)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
              >
                {ROLE_OPTIONS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Vincular a Especialista (opcional)
              </label>
              <select
                value={newProfId}
                onChange={(e) => setNewProfId(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
              >
                <option value="">Apenas conta de atendimento</option>
                {persistedProfs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.specialty})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newQueueActive}
                  onChange={(e) => setNewQueueActive(e.target.checked)}
                />
                Participar da fila circular (Round Robin)
              </label>
              {PERMISSION_FLAGS.map((perm) => (
                <label
                  key={perm.key}
                  className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(newPerms[perm.key])}
                    onChange={(e) =>
                      setNewPerms((prev) => ({ ...prev, [perm.key]: e.target.checked }))
                    }
                  />
                  {perm.label}
                </label>
              ))}
            </div>

            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-semibold"
            >
              {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Users className="w-3.5 h-3.5" />}
              {creating ? 'Criando e gerando convite...' : 'Criar Conta & Gerar Convite'}
            </button>
          </div>
        </form>
      )}

      {/* Reassign Workload Modal */}
      {reassignMember && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
          onClick={() => setReassignMember(null)}
        >
          <form
            onSubmit={handleConfirmReassign}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl"
          >
            <div>
              <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                Remanejar Atendimentos de {reassignMember.name}
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Os clientes pendentes serão transferidos preservando protocolo único, histórico de mensagens e registro de auditoria.
              </p>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Destino do remanejamento
              </label>
              <select
                value={reassignTargetId}
                onChange={(e) => setReassignTargetId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
              >
                <option value="">Distribuir automaticamente via Round Robin</option>
                {members
                  .filter((m) => m.id !== reassignMember.id && m.isActive)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.role} · {m.activeConversationsCount} ativos)
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Motivo registrado no histórico
              </label>
              <input
                type="text"
                value={reassignReason}
                onChange={(e) => setReassignReason(e.target.value)}
                placeholder="Ex.: Férias do atendente"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={reassignSubmitting}
                onClick={() => setReassignMember(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={reassignSubmitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-semibold"
              >
                {reassignSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Confirmar Remanejamento
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
