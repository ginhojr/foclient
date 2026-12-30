import React, { useMemo, useState } from 'react';
import {
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';
import { Contact, CrmStage, ServiceProtocol } from '../../types/foclient';
import {
  formatCNPJ,
  formatCPF,
  validateCNPJ,
  validateCPF,
  validateRG,
} from '../../utils/documentValidators';
import {
  exportContactsToCSV,
  filterContacts,
  formatBRL,
  getStageLabel,
} from '../../utils/foclientLogic';
import { ProtocolEditModal } from './ProtocolEditModal';

const SAMPLE_CSV_IMPORT = [
  {
    name: 'Larissa Carvalho',
    phone: '+55 (11) 97214-8890',
    email: 'larissa.carvalho@exemplo.com.br',
    tag: 'Campanha Novembro',
  },
  {
    name: 'Felipe Augusto Rocha',
    phone: '+55 (11) 98650-4412',
    email: 'felipe.rocha@empresa.com.br',
    tag: 'Campanha Novembro',
  },
  {
    name: 'Aline Moreira',
    phone: '+55 (11) 99321-7750',
    email: 'aline.moreira@gmail.com',
    tag: 'VIP',
  },
];

export function ContactsScreen() {
  const {
    activeTenant,
    openContactInChat,
    anonymizeContact,
    importSimulatedCsvContacts,
    createContact,
  } = useFoclient();

  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState('todas');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [newContactModalOpen, setNewContactModalOpen] = useState(false);
  const [anonymizeTarget, setAnonymizeTarget] = useState<Contact | null>(null);
  const [csvFileName, setCsvFileName] = useState('leads_novembro_2026.csv');

  // Ficha do Cliente & Protocolos
  const [profileContact, setProfileContact] = useState<Contact | null>(null);
  const [contactProtocols, setContactProtocols] = useState<ServiceProtocol[]>([]);
  const [loadingProtocols, setLoadingProtocols] = useState(false);
  const [editingProtocol, setEditingProtocol] = useState<ServiceProtocol | null>(null);
  const [newProtoServiceName, setNewProtoServiceName] = useState('');
  const [newProtoInPerson, setNewProtoInPerson] = useState(true);
  const [newProtoAmount, setNewProtoAmount] = useState('');
  const [creatingProtocol, setCreatingProtocol] = useState(false);

  const openContactProfile = async (contact: Contact) => {
    setProfileContact(contact);
    setLoadingProtocols(true);
    try {
      const res = await api.getProtocols({ contactId: contact.id });
      setContactProtocols(res.protocols || []);
    } catch {
      setContactProtocols([]);
    } finally {
      setLoadingProtocols(false);
    }
  };

  const handleCreateProtocolForContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileContact || creatingProtocol || !newProtoServiceName.trim()) return;
    setCreatingProtocol(true);
    try {
      const res = await api.createProtocol({
        contactId: profileContact.id,
        serviceName: newProtoServiceName.trim(),
        isInPersonQuote: newProtoInPerson,
        quotedAmount: newProtoInPerson ? 0 : Number(newProtoAmount) || 0,
      });
      if (res.protocol) {
        setContactProtocols((prev) => [res.protocol, ...prev]);
      }
      setNewProtoServiceName('');
      setNewProtoAmount('');
    } finally {
      setCreatingProtocol(false);
    }
  };

  // Form state para novo cliente
  const [newName, setNewName] = useState('');
  const [newLegalName, setNewLegalName] = useState('');
  const [newCpf, setNewCpf] = useState('');
  const [newCnpj, setNewCnpj] = useState('');
  const [newRg, setNewRg] = useState('');
  const [contactDocErrors, setContactDocErrors] = useState<{
    cpf?: string;
    cnpj?: string;
    rg?: string;
  }>({});
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newStage, setNewStage] = useState<CrmStage>('novo_lead');
  const [newTagInput, setNewTagInput] = useState('');
  const [newOrigin, setNewOrigin] = useState('Cadastro Manual');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const resetNewContactForm = () => {
    setNewName('');
    setNewLegalName('');
    setNewCpf('');
    setNewCnpj('');
    setNewRg('');
    setContactDocErrors({});
    setNewPhone('');
    setNewEmail('');
    setNewStage('novo_lead');
    setNewTagInput('');
    setNewOrigin('Cadastro Manual');
    setIsSubmitting(false);
  };

  const handleOpenNewContactModal = () => {
    resetNewContactForm();
    setNewContactModalOpen(true);
  };

  const handleCloseNewContactModal = () => {
    resetNewContactForm();
    setNewContactModalOpen(false);
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newPhone.trim()) return;

    const nextErrs: { cpf?: string; cnpj?: string; rg?: string } = {};
    if (newCpf.trim()) {
      const r = validateCPF(newCpf);
      if (!r.valid) nextErrs.cpf = r.error;
    }
    if (newCnpj.trim()) {
      const r = validateCNPJ(newCnpj);
      if (!r.valid) nextErrs.cnpj = r.error;
    }
    if (newRg.trim()) {
      const r = validateRG(newRg);
      if (!r.valid) nextErrs.rg = r.error;
    }
    if (nextErrs.cpf || nextErrs.cnpj || nextErrs.rg) {
      setContactDocErrors(nextErrs);
      return;
    }

    try {
      setIsSubmitting(true);
      const tags = newTagInput
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0);

      await createContact({
        name: newName.trim(),
        legalName: newLegalName.trim() || undefined,
        cpf: newCpf.trim() || undefined,
        cnpj: newCnpj.trim() || undefined,
        rg: newRg.trim() || undefined,
        phone: newPhone.trim(),
        email: newEmail.trim() || undefined,
        stage: newStage,
        tags,
        origin: newOrigin || 'Cadastro Manual',
        lgpdConsent: true,
      });

      handleCloseNewContactModal();
    } catch {
      setIsSubmitting(false);
    }
  };

  const allTags = useMemo(() => {
    const set = new Set<string>();
    activeTenant.contacts.forEach((c) => c.tags.forEach((t) => set.add(t)));
    return Array.from(set).sort();
  }, [activeTenant.contacts]);

  const filteredContacts = useMemo(
    () => filterContacts(activeTenant.contacts, query, tagFilter),
    [activeTenant.contacts, query, tagFilter]
  );

  const handleExportCSV = () => {
    api.exportContactsCsv().catch(() => {});
    const csv = exportContactsToCSV(filteredContacts);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `contatos-${activeTenant.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleConfirmImport = () => {
    importSimulatedCsvContacts(SAMPLE_CSV_IMPORT);
    setImportModalOpen(false);
  };

  const handleConfirmAnonymize = () => {
    if (!anonymizeTarget) return;
    anonymizeContact(anonymizeTarget.id);
    setAnonymizeTarget(null);
  };

  return (
    <div className="p-4 lg:p-6 max-w-[1440px] mx-auto space-y-5">
      {/* Header + Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            Base de Contatos & Conformidade LGPD
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {activeTenant.contacts.length}{' '}
            {activeTenant.contacts.length === 1 ? 'contato cadastrado' : 'contatos cadastrados'} em {activeTenant.name} · Gestão
            auditável de opt-in e anonimização
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleOpenNewContactModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition-colors whitespace-nowrap"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Cadastrar Cliente</span>
          </button>
          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Importar CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportCSV}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar Lista</span>
          </button>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Buscar contatos por nome, WhatsApp ou e-mail"
              placeholder="Buscar por nome, WhatsApp ou e-mail..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="tag-filter-select" className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
              Filtrar por tag:
            </label>
            <select
              id="tag-filter-select"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
            >
              <option value="todas">Todas as tags</option>
              {allTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Nome</th>
                <th className="py-3 px-4">WhatsApp</th>
                <th className="py-3 px-4">E-mail</th>
                <th className="py-3 px-4">Etapa CRM</th>
                <th className="py-3 px-4">Status LGPD</th>
                <th className="py-3 px-4 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {filteredContacts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    Nenhum contato encontrado com os filtros atuais.
                  </td>
                </tr>
              ) : (
                filteredContacts.map((contact) => (
                  <tr
                    key={contact.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 flex items-center justify-center text-[11px] font-semibold shrink-0">
                          {contact.avatarInitials}
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {contact.name}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {contact.tags.join(' · ')}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {contact.phone}
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                      {contact.email}
                    </td>
                    <td className="py-3 px-4 text-slate-800 dark:text-slate-200 font-medium whitespace-nowrap">
                      {getStageLabel(contact.stage)}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {contact.lgpdStatus === 'ativo' ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Consentimento Ativo
                        </span>
                      ) : contact.lgpdStatus === 'opt_out' ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-medium">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Opt-out
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400 font-medium">
                          <UserX className="w-3.5 h-3.5" />
                          Anonimizado LGPD
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openContactProfile(contact)}
                          aria-label={`Abrir ficha e protocolos de ${contact.name}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition-colors"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>Protocolos</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openContactInChat(contact.id)}
                          aria-label={`Abrir ${contact.name} no chat`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-700 dark:hover:text-indigo-300 hover:border-indigo-200 dark:hover:border-indigo-800 transition-colors"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          <span>Abrir no chat</span>
                        </button>
                        <button
                          type="button"
                          disabled={contact.lgpdStatus === 'anonimizado'}
                          onClick={() => setAnonymizeTarget(contact)}
                          aria-label={`Anonimizar dados LGPD de ${contact.name}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/70 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          <span>Anonimizar</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Simulated CSV Import Modal */}
      {importModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Importar contatos via CSV"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[1px]"
          onClick={() => setImportModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Importar Base CSV (com validação LGPD)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                aria-label="Fechar modal de importação CSV"
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-4 text-center mb-4">
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Arquivo selecionado: <span className="font-mono">{csvFileName}</span>
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                3 registros prontos para importação em {activeTenant.name} com opt-in verificado.
              </p>
              <label className="mt-2.5 inline-block px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                Escolher outro arquivo .csv
                <input
                  type="file"
                  accept=".csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) setCsvFileName(file.name);
                  }}
                />
              </label>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden mb-4">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2 px-3">Nome</th>
                    <th className="py-2 px-3">WhatsApp</th>
                    <th className="py-2 px-3">Tag</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {SAMPLE_CSV_IMPORT.map((row) => (
                    <tr key={row.email}>
                      <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                        {row.name}
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300">
                        {row.phone}
                      </td>
                      <td className="py-2 px-3 text-indigo-600 dark:text-indigo-400">{row.tag}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmImport}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
              >
                Confirmar Importação (3 contatos)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LGPD Anonymize Confirmation Dialog */}
      {anonymizeTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar anonimização LGPD"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[1px]"
          onClick={() => setAnonymizeTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-2">
              Anonimizar dados pessoais (LGPD)?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-4">
              Esta ação substituirá o nome, telefone e e-mail de{' '}
              <strong>{anonymizeTarget.name}</strong> por identificadores anônimos conforme o Art.
              18 da LGPD, preservando apenas o histórico estatístico da empresa.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAnonymizeTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmAnonymize}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors"
              >
                Confirmar Anonimização
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal / Formulário Cadastrar Cliente */}
      {newContactModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Cadastrar Novo Cliente"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[1px]"
          onClick={handleCloseNewContactModal}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <UserPlus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Cadastrar Novo Cliente
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Preencha as informações do cliente para cadastrar na base da empresa
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseNewContactModal}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveContact} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Nome Completo <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex: João da Silva"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    WhatsApp / Telefone <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    placeholder="Ex: +55 (11) 99876-5432"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    E-mail
                  </label>
                  <input
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="Ex: cliente@email.com"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    CPF (Pessoa Física)
                  </label>
                  <input
                    type="text"
                    value={newCpf}
                    onChange={(e) => {
                      setNewCpf(formatCPF(e.target.value));
                      if (contactDocErrors.cpf) {
                        setContactDocErrors((prev) => ({ ...prev, cpf: undefined }));
                      }
                    }}
                    onBlur={() => {
                      if (!newCpf.trim()) {
                        setContactDocErrors((prev) => ({ ...prev, cpf: undefined }));
                        return;
                      }
                      const r = validateCPF(newCpf);
                      setContactDocErrors((prev) => ({ ...prev, cpf: r.valid ? undefined : r.error }));
                    }}
                    placeholder="000.000.000-00"
                    className={`w-full px-3 py-2 text-xs rounded-lg border bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none ${
                      contactDocErrors.cpf
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700 focus:border-emerald-500'
                    }`}
                  />
                  {contactDocErrors.cpf && (
                    <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                      {contactDocErrors.cpf}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    RG (opcional)
                  </label>
                  <input
                    type="text"
                    value={newRg}
                    onChange={(e) => {
                      setNewRg(e.target.value.toUpperCase());
                      if (contactDocErrors.rg) {
                        setContactDocErrors((prev) => ({ ...prev, rg: undefined }));
                      }
                    }}
                    onBlur={() => {
                      if (!newRg.trim()) {
                        setContactDocErrors((prev) => ({ ...prev, rg: undefined }));
                        return;
                      }
                      const r = validateRG(newRg);
                      setContactDocErrors((prev) => ({ ...prev, rg: r.valid ? undefined : r.error }));
                    }}
                    placeholder="Ex: 12.345.678-X"
                    className={`w-full px-3 py-2 text-xs rounded-lg border bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none ${
                      contactDocErrors.rg
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700 focus:border-emerald-500'
                    }`}
                  />
                  {contactDocErrors.rg && (
                    <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                      {contactDocErrors.rg}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    CNPJ (se Pessoa Jurídica)
                  </label>
                  <input
                    type="text"
                    value={newCnpj}
                    onChange={(e) => {
                      setNewCnpj(formatCNPJ(e.target.value));
                      if (contactDocErrors.cnpj) {
                        setContactDocErrors((prev) => ({ ...prev, cnpj: undefined }));
                      }
                    }}
                    onBlur={() => {
                      if (!newCnpj.trim()) {
                        setContactDocErrors((prev) => ({ ...prev, cnpj: undefined }));
                        return;
                      }
                      const r = validateCNPJ(newCnpj);
                      setContactDocErrors((prev) => ({ ...prev, cnpj: r.valid ? undefined : r.error }));
                    }}
                    placeholder="00.000.000/0000-00"
                    className={`w-full px-3 py-2 text-xs rounded-lg border bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none ${
                      contactDocErrors.cnpj
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700 focus:border-emerald-500'
                    }`}
                  />
                  {contactDocErrors.cnpj && (
                    <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                      {contactDocErrors.cnpj}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Razão Social (se PJ)
                  </label>
                  <input
                    type="text"
                    value={newLegalName}
                    onChange={(e) => setNewLegalName(e.target.value)}
                    placeholder="Ex: Empresa Cliente Ltda"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Etapa Inicial no Funil CRM
                  </label>
                  <select
                    value={newStage}
                    onChange={(e) => setNewStage(e.target.value as CrmStage)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                  >
                    <option value="novo_lead">Novo Lead</option>
                    <option value="qualificado_ia">Qualificado pela IA</option>
                    <option value="proposta_enviada">Proposta Enviada</option>
                    <option value="aguardando_pagamento">Aguardando Pagamento</option>
                    <option value="ganho">Ganho</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Origem
                  </label>
                  <input
                    type="text"
                    value={newOrigin}
                    onChange={(e) => setNewOrigin(e.target.value)}
                    placeholder="Ex: Indicação, WhatsApp Direto, Site"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Tags (separadas por vírgula)
                </label>
                <input
                  type="text"
                  value={newTagInput}
                  onChange={(e) => setNewTagInput(e.target.value)}
                  placeholder="Ex: VIP, Implante, Campanha"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                />
              </div>

              {/* Botões Salvar e Cancelar */}
              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={handleCloseNewContactModal}
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition-colors"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{isSubmitting ? 'Salvando...' : 'Salvar'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Ficha do Cliente & Protocolos */}
      {profileContact && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
          onClick={() => setProfileContact(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-5 space-y-4 text-xs"
          >
            <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Ficha do Cliente — {profileContact.name}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {profileContact.phone} {profileContact.email ? `· ${profileContact.email}` : ''} · Etapa:{' '}
                  <strong>{getStageLabel(profileContact.stage)}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProfileContact(null)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleCreateProtocolForContact}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2.5"
            >
              <p className="font-bold text-slate-800 dark:text-slate-200">
                Abrir Novo Protocolo de Atendimento / Orçamento
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="text"
                  required
                  value={newProtoServiceName}
                  onChange={(e) => setNewProtoServiceName(e.target.value)}
                  placeholder="Serviço ou avaliação (ex.: Revisão de Freios)"
                  className="sm:col-span-6 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={newProtoInPerson}
                  value={newProtoInPerson ? '' : newProtoAmount}
                  onChange={(e) => setNewProtoAmount(e.target.value)}
                  placeholder={newProtoInPerson ? 'Sob consulta' : 'Valor R$'}
                  className="sm:col-span-3 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={creatingProtocol}
                  className="sm:col-span-3 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold"
                >
                  {creatingProtocol ? 'Gerando...' : '+ Novo Protocolo'}
                </button>
              </div>
              <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newProtoInPerson}
                  onChange={(e) => setNewProtoInPerson(e.target.checked)}
                />
                Orçamento presencial (definir valor final após avaliação)
              </label>
            </form>

            <div className="space-y-2.5">
              <p className="font-bold text-slate-900 dark:text-white">
                Protocolos Vinculados ({contactProtocols.length})
              </p>
              {loadingProtocols ? (
                <div className="py-6 flex items-center justify-center gap-2 text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                  <span>Carregando protocolos...</span>
                </div>
              ) : contactProtocols.length === 0 ? (
                <p className="p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-slate-500">
                  Nenhum protocolo registrado para este cliente ainda. Agendamentos geram protocolo automaticamente.
                </p>
              ) : (
                contactProtocols.map((proto) => (
                  <div
                    key={proto.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                          {proto.code}
                        </span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {proto.serviceName}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            proto.quoteStatus === 'APPROVED'
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                              : proto.quoteStatus === 'REJECTED'
                                ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                          }`}
                        >
                          Orçamento:{' '}
                          {proto.quoteStatus === 'APPROVED'
                            ? 'Aprovado'
                            : proto.quoteStatus === 'REJECTED'
                              ? 'Recusado'
                              : 'Pendente'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Negociado:{' '}
                        <strong className="text-slate-800 dark:text-slate-200">
                          {proto.negotiatedAmount > 0
                            ? formatBRL(proto.negotiatedAmount)
                            : proto.isInPersonQuote
                              ? 'Sob consulta'
                              : formatBRL(proto.quotedAmount)}
                        </strong>{' '}
                        · Recebido:{' '}
                        <strong className="text-emerald-600 dark:text-emerald-400">
                          {formatBRL(proto.amountReceived)}
                        </strong>
                        {proto.professionalName ? ` · Prof.: ${proto.professionalName}` : ''}
                      </p>
                      {proto.notes && (
                        <p className="text-[11px] text-slate-500 italic">{proto.notes}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditingProtocol(proto)}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold shrink-0"
                    >
                      Atualizar Orçamento / Recebimento
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {editingProtocol && (
        <ProtocolEditModal
          protocol={editingProtocol}
          onClose={() => setEditingProtocol(null)}
          onSaved={(updated) => {
            setContactProtocols((prev) =>
              prev.map((p) => (p.id === updated.id ? updated : p))
            );
          }}
        />
      )}
    </div>
  );
}
