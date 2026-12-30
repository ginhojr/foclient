import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bot,
  Building2,
  Calendar as CalendarIcon,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  History,
  List,
  MapPin,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { useFoclient } from '../../context/FoclientContext';
import { api } from '../../services/api';
import { WaitlistPanel } from './WaitlistPanel';
import { getSocket } from '../../services/socket';
import {
  AppointmentAuditRecord,
  AppointmentNotificationRecord,
  AppointmentOrigin,
  AppointmentRecord,
  AppointmentStatus,
  AvailabilitySlot,
  DayHoursConfig,
  ScheduleBlock,
  ScheduleConfig,
  ScheduleProfessional,
  ScheduleServiceItem,
  ScheduleUnit,
} from '../../types/foclient';
import { formatBRL, formatServicePrice } from '../../utils/foclientLogic';

type CalendarView = 'day' | 'week' | 'month' | 'list';
type MainTab = 'calendar' | 'waitlist' | 'ai-actions' | 'settings' | 'audit';

const STATUS_META: Record<
  AppointmentStatus,
  { label: string; badgeClass: string; dotClass: string }
> = {
  SCHEDULED: {
    label: 'Agendado',
    badgeClass: 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800/80',
    dotClass: 'bg-amber-400',
  },
  CONFIRMED: {
    label: 'Confirmado',
    badgeClass: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    dotClass: 'bg-emerald-500',
  },
  IN_PROGRESS: {
    label: 'Em Atendimento',
    badgeClass: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300 border-sky-200 dark:border-sky-800',
    dotClass: 'bg-sky-500',
  },
  COMPLETED: {
    label: 'Concluído',
    badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700',
    dotClass: 'bg-slate-500',
  },
  CANCELLED: {
    label: 'Cancelado',
    badgeClass: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 border-rose-200 dark:border-rose-800',
    dotClass: 'bg-rose-500',
  },
  NO_SHOW: {
    label: 'Não Compareceu',
    badgeClass: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    dotClass: 'bg-amber-500',
  },
};

const ORIGIN_META: Record<AppointmentOrigin, { label: string; className: string }> = {
  AI: { label: 'IA (WhatsApp)', className: 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300' },
  WHATSAPP: { label: 'WhatsApp', className: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' },
  MANUAL: { label: 'Manual', className: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
  WEBSITE: { label: 'Site', className: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300' },
};

function getConfirmationMeta(appt: AppointmentRecord) {
  const isConfirmed = appt.status === 'CONFIRMED';
  const isAwaiting = appt.status === 'SCHEDULED';
  const waMatch = appt.internalNotes?.match(
    /Confirmou presen[cç]a via WhatsApp(?: em (\d{2}\/\d{2}))? [àa]s (\d{2}:\d{2})/i
  );
  const confirmedViaWhatsapp = isConfirmed && Boolean(waMatch);
  const confirmedTime = waMatch?.[2] ?? null;
  const confirmedDate = waMatch?.[1] ?? null;
  const label = isConfirmed
    ? confirmedViaWhatsapp && confirmedTime
      ? `Confirmou via WhatsApp · ${confirmedTime}`
      : 'Confirmado'
    : isAwaiting
      ? 'Aguardando confirmação'
      : STATUS_META[appt.status].label;
  const tooltip = isConfirmed
    ? confirmedViaWhatsapp && confirmedTime
      ? `Cliente confirmou presença via WhatsApp${confirmedDate ? ` em ${confirmedDate}` : ''} às ${confirmedTime}`
      : 'Presença confirmada'
    : isAwaiting
      ? 'Agendado — aguardando confirmação de presença'
      : STATUS_META[appt.status].label;

  return {
    isConfirmed,
    isAwaiting,
    confirmedViaWhatsapp,
    confirmedTime,
    label,
    tooltip,
  };
}

const WEEKDAY_NAMES = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const WEEKDAY_FULL = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado',
];

function toDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
}

function addDays(dateStr: string, days: number): string {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + days);
  return toDateStr(d);
}

function formatDateBr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

function buildIsoBrazil(dateStr: string, hhmm: string): string {
  return `${dateStr}T${hhmm}:00-03:00`;
}

function summarizeHoursCompact(hours?: Record<string, DayHoursConfig> | null): string {
  if (!hours || typeof hours !== 'object') return '';
  const days = [
    ['1', 'Seg'],
    ['2', 'Ter'],
    ['3', 'Qua'],
    ['4', 'Qui'],
    ['5', 'Sex'],
    ['6', 'Sáb'],
    ['0', 'Dom'],
  ] as const;
  return days
    .filter(([k]) => hours[k]?.enabled)
    .map(([k, lbl]) => `${lbl} ${hours[k].open}–${hours[k].close}`)
    .join(' · ');
}

export function ScheduleScreen() {
  const { user, activeTenant, openContactInChat, setActiveScreen } = useFoclient();
  const canManageConfig =
    user?.role === 'SUPER_ADMIN' || user?.role === 'TENANT_ADMIN' || user?.role === 'MANAGER';

  const [mainTab, setMainTab] = useState<MainTab>('calendar');
  const [view, setView] = useState<CalendarView>('week');
  const [anchorDate, setAnchorDate] = useState<string>(() => toDateStr(new Date()));

  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [config, setConfig] = useState<ScheduleConfig | null>(null);
  const [units, setUnits] = useState<ScheduleUnit[]>([]);
  const [professionals, setProfessionals] = useState<ScheduleProfessional[]>([]);
  const [services, setServices] = useState<ScheduleServiceItem[]>([]);
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([]);
  const [appointments, setAppointments] = useState<AppointmentRecord[]>([]);

  // Audit & Notifications
  const [audits, setAudits] = useState<AppointmentAuditRecord[]>([]);
  const [notifications, setNotifications] = useState<AppointmentNotificationRecord[]>([]);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterProf, setFilterProf] = useState('all');
  const [filterUnit, setFilterUnit] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterOrigin, setFilterOrigin] = useState('all');

  // Modals
  const [formOpen, setFormOpen] = useState(false);
  const [editingAppt, setEditingAppt] = useState<AppointmentRecord | null>(null);
  const [selectedAppt, setSelectedAppt] = useState<AppointmentRecord | null>(null);
  const [deleteConfirmAppt, setDeleteConfirmAppt] = useState<AppointmentRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Form state
  const [formContactId, setFormContactId] = useState('');
  const [formClientName, setFormClientName] = useState('');
  const [formClientPhone, setFormClientPhone] = useState('');
  const [formServiceId, setFormServiceId] = useState('');
  const [formProfId, setFormProfId] = useState('');
  const [formUnitId, setFormUnitId] = useState('');
  const [formDate, setFormDate] = useState(() => toDateStr(new Date()));
  const [formTime, setFormTime] = useState('09:00');
  const [formStatus, setFormStatus] = useState<AppointmentStatus>('SCHEDULED');
  const [formNotes, setFormNotes] = useState('');
  const [formInternalNotes, setFormInternalNotes] = useState('');
  const [availableSlots, setAvailableSlots] = useState<AvailabilitySlot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictAlts, setConflictAlts] = useState<AvailabilitySlot[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Settings quick-add forms
  const [newSvcName, setNewSvcName] = useState('');
  const [newSvcDuration, setNewSvcDuration] = useState('45');
  const [newSvcBuffer, setNewSvcBuffer] = useState('10');
  const [newSvcPrice, setNewSvcPrice] = useState('0');
  const [newSvcInPersonQuote, setNewSvcInPersonQuote] = useState(false);
  const [newProfName, setNewProfName] = useState('');
  const [newProfSpec, setNewProfSpec] = useState('');
  const [newProfUnitId, setNewProfUnitId] = useState('');
  const [newUnitName, setNewUnitName] = useState('');
  const [newUnitAddress, setNewUnitAddress] = useState('');
  const [newBlockTitle, setNewBlockTitle] = useState('');
  const [newBlockDate, setNewBlockDate] = useState(() => toDateStr(new Date()));
  const [newBlockStart, setNewBlockStart] = useState('08:00');
  const [newBlockEnd, setNewBlockEnd] = useState('18:00');
  const [blockPreview, setBlockPreview] = useState<{
    title: string;
    startAt: string;
    endAt: string;
    affected: AppointmentRecord[];
    createdBlockId?: string;
  } | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [quickBusy, setQuickBusy] = useState<'svc' | 'prof' | 'unit' | 'block' | null>(null);
  const [highlightedScheduleId, setHighlightedScheduleId] = useState<string | null>(null);

  const highlightScheduleItem = useCallback((id: string | undefined | null) => {
    if (!id) return;
    setHighlightedScheduleId(id);
    window.setTimeout(() => {
      document
        .querySelector(`[data-schedule-item-id="${id}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    window.setTimeout(() => {
      setHighlightedScheduleId((curr) => (curr === id ? null : curr));
    }, 2600);
  }, []);

  const notify = useCallback((type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
    setTimeout(() => setFeedback(null), 4000);
  }, []);

  const loadBootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getScheduleBootstrap();
      setConfig(data.config);
      setUnits(data.units || []);
      setProfessionals(data.professionals || []);
      setServices(data.services || []);
      setBlocks(data.blocks || []);
      setAppointments(data.appointments || []);
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao carregar agenda do servidor.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const loadAuditAndNotifs = useCallback(async () => {
    try {
      const [auditRes, notifRes] = await Promise.all([
        api.getScheduleAudit(),
        api.getScheduleNotifications(),
      ]);
      setAudits(auditRes.audits || []);
      setNotifications(notifRes.notifications || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [activeTenant.id, loadBootstrap]);

  useEffect(() => {
    if (mainTab === 'audit') {
      loadAuditAndNotifs();
    }
  }, [mainTab, loadAuditAndNotifs]);

  // Real-time Socket.io sync (IA <-> Painel <-> WhatsApp)
  useEffect(() => {
    const sock = getSocket();
    if (!sock) return;

    const onScheduleUpdated = (payload: any) => {
      if (payload.tenantId && payload.tenantId !== activeTenant.id) return;
      loadBootstrap();
      if (mainTab === 'audit') loadAuditAndNotifs();
    };

    const onConfigUpdated = (payload: any) => {
      if (payload.tenantId && payload.tenantId !== activeTenant.id) return;
      if (payload.config) setConfig(payload.config);
    };

    sock.on('schedule:updated', onScheduleUpdated);
    sock.on('schedule:config_updated', onConfigUpdated);
    return () => {
      sock.off('schedule:updated', onScheduleUpdated);
      sock.off('schedule:config_updated', onConfigUpdated);
    };
  }, [activeTenant.id, loadBootstrap, loadAuditAndNotifs, mainTab]);

  // Load real-time available slots whenever form date/service/prof/unit changes
  useEffect(() => {
    if (!formOpen || !formDate) return;
    let cancelled = false;
    setSlotsLoading(true);
    api
      .getScheduleAvailability({
        date: formDate,
        serviceId: formServiceId || undefined,
        professionalId: formProfId || undefined,
        unitId: formUnitId || undefined,
        excludeAppointmentId: editingAppt?.id,
        ignoreMinAdvance: true,
      })
      .then((res) => {
        if (cancelled) return;
        setAvailableSlots(res.slots || []);
      })
      .catch(() => {
        if (!cancelled) setAvailableSlots([]);
      })
      .finally(() => {
        if (!cancelled) setSlotsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [formOpen, formDate, formServiceId, formProfId, formUnitId, editingAppt?.id]);

  // Filtered appointments
  const filteredAppointments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return appointments.filter((a) => {
      if (filterProf !== 'all' && a.professionalId !== filterProf) return false;
      if (filterUnit !== 'all' && a.unitId !== filterUnit) return false;
      if (filterStatus !== 'all' && a.status !== filterStatus) return false;
      if (filterOrigin !== 'all' && a.origin !== filterOrigin) return false;
      if (!q) return true;
      return (
        a.clientName.toLowerCase().includes(q) ||
        a.clientPhone.toLowerCase().includes(q) ||
        a.serviceName.toLowerCase().includes(q) ||
        (a.professionalName ?? '').toLowerCase().includes(q)
      );
    });
  }, [appointments, searchQuery, filterProf, filterUnit, filterStatus, filterOrigin]);

  // Date ranges for Week & Month views
  const weekDays = useMemo(() => {
    const d = parseLocalDate(anchorDate);
    const dow = d.getDay();
    const startOfWeek = new Date(d);
    startOfWeek.setDate(d.getDate() - dow);
    return Array.from({ length: 7 }, (_, i) => {
      const cur = new Date(startOfWeek);
      cur.setDate(startOfWeek.getDate() + i);
      return toDateStr(cur);
    });
  }, [anchorDate]);

  const monthGrid = useMemo(() => {
    const d = parseLocalDate(anchorDate);
    const first = new Date(d.getFullYear(), d.getMonth(), 1, 12, 0, 0);
    const startOffset = first.getDay();
    const gridStart = new Date(first);
    gridStart.setDate(first.getDate() - startOffset);
    return Array.from({ length: 42 }, (_, i) => {
      const cur = new Date(gridStart);
      cur.setDate(gridStart.getDate() + i);
      return {
        dateStr: toDateStr(cur),
        dayNum: cur.getDate(),
        inCurrentMonth: cur.getMonth() === d.getMonth(),
      };
    });
  }, [anchorDate]);

  const openCreateModal = (presetDate?: string, presetTime?: string) => {
    setEditingAppt(null);
    setFormContactId('');
    setFormClientName('');
    setFormClientPhone('');
    setFormServiceId(services[0]?.id ?? '');
    setFormProfId(professionals[0]?.id ?? '');
    setFormUnitId(professionals[0]?.unitId ?? units[0]?.id ?? '');
    setFormDate(presetDate || anchorDate);
    setFormTime(presetTime || '09:00');
    setFormStatus('SCHEDULED');
    setFormNotes('');
    setFormInternalNotes('');
    setFormError(null);
    setConflictAlts([]);
    setFormOpen(true);
  };

  const openEditModal = (appt: AppointmentRecord) => {
    setEditingAppt(appt);
    setFormContactId(appt.contactId ?? '');
    setFormClientName(appt.clientName);
    setFormClientPhone(appt.clientPhone);
    setFormServiceId(appt.serviceId ?? '');
    setFormProfId(appt.professionalId ?? '');
    setFormUnitId(appt.unitId ?? '');
    setFormDate(appt.date);
    setFormTime(appt.startTime);
    setFormStatus(appt.status);
    setFormNotes(appt.notes ?? '');
    setFormInternalNotes(appt.internalNotes ?? '');
    setFormError(null);
    setConflictAlts([]);
    setSelectedAppt(null);
    setFormOpen(true);
  };

  const handleSelectExistingContact = (contactId: string) => {
    setFormContactId(contactId);
    const found = activeTenant.contacts.find((c) => c.id === contactId);
    if (found) {
      setFormClientName(found.name);
      setFormClientPhone(found.phone);
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setConflictAlts([]);
    setSubmitting(true);

    const startAt = buildIsoBrazil(formDate, formTime);
    const selectedSvc = services.find((s) => s.id === formServiceId);

    const payload = {
      contactId: formContactId || null,
      clientName: formClientName.trim(),
      clientPhone: formClientPhone.trim(),
      serviceId: formServiceId || null,
      serviceName: selectedSvc?.name || 'Atendimento',
      professionalId: formProfId || null,
      unitId: formUnitId || null,
      startAt,
      status: formStatus,
      notes: formNotes.trim(),
      internalNotes: formInternalNotes.trim(),
    };

    try {
      if (editingAppt) {
        await api.updateAppointment(editingAppt.id, payload);
        notify('ok', 'Compromisso atualizado e sincronizado em tempo real!');
      } else {
        await api.createAppointment({ ...payload, origin: 'MANUAL' });
        notify('ok', 'Compromisso criado e confirmado na agenda compartilhada!');
      }
      setFormOpen(false);
      await loadBootstrap();
    } catch (err: any) {
      setFormError(err?.message || 'Erro ao salvar compromisso.');
      if (Array.isArray(err?.alternatives)) {
        setConflictAlts(err.alternatives);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickStatus = async (appt: AppointmentRecord, status: AppointmentStatus) => {
    try {
      const res = await api.updateAppointmentStatus(appt.id, status);
      setAppointments((prev) => prev.map((a) => (a.id === appt.id ? res.appointment : a)));
      setSelectedAppt(res.appointment);
      notify('ok', `Status alterado para ${STATUS_META[status].label}`);
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao alterar status.');
    }
  };

  const handleCancelAppt = async (appt: AppointmentRecord) => {
    try {
      const res = await api.cancelAppointment(appt.id, cancelReason.trim() || undefined);
      setAppointments((prev) => prev.map((a) => (a.id === appt.id ? res.appointment : a)));
      setSelectedAppt(res.appointment);
      setCancelReason('');
      notify('ok', 'Compromisso cancelado! Horário liberado imediatamente para a IA.');
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao cancelar compromisso.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteConfirmAppt) return;
    try {
      await api.deleteAppointment(deleteConfirmAppt.id, 'Exclusão manual pelo painel');
      setAppointments((prev) => prev.filter((a) => a.id !== deleteConfirmAppt.id));
      setDeleteConfirmAppt(null);
      setSelectedAppt(null);
      notify('ok', 'Compromisso excluído e registrado na auditoria.');
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao excluir compromisso.');
    }
  };

  const handleSaveConfig = async () => {
    if (!config) return;
    setSavingConfig(true);
    try {
      const res = await api.updateScheduleConfig({
        businessHours: config.businessHours,
        minAdvanceMinutes: config.minAdvanceMinutes,
        slotIntervalMinutes: config.slotIntervalMinutes,
        bufferMinutes: config.bufferMinutes,
        maxConcurrentPerSlot: config.maxConcurrentPerSlot,
        allowAiBooking: config.allowAiBooking,
        allowAiReschedule: config.allowAiReschedule,
        allowAiCancel: config.allowAiCancel,
        requireCancelAdvanceMinutes: config.requireCancelAdvanceMinutes,
        reminderHoursBefore: config.reminderHoursBefore,
        sendConfirmationWhatsapp: config.sendConfirmationWhatsapp,
        sendRescheduleWhatsapp: config.sendRescheduleWhatsapp,
        sendCancelWhatsapp: config.sendCancelWhatsapp,
      });
      setConfig(res.config);
      notify('ok', 'Configurações da agenda salvas! A IA já está usando as novas regras.');
    } catch (err: any) {
      notify('err', err?.message || 'Erro ao salvar configurações.');
    } finally {
      setSavingConfig(false);
    }
  };

  const navigateCalendar = (dir: -1 | 1) => {
    if (view === 'day') setAnchorDate(addDays(anchorDate, dir));
    else if (view === 'week') setAnchorDate(addDays(anchorDate, dir * 7));
    else if (view === 'month') {
      const d = parseLocalDate(anchorDate);
      d.setMonth(d.getMonth() + dir);
      setAnchorDate(toDateStr(d));
    }
  };

  const todayStr = toDateStr(new Date());
  const activeCountToday = appointments.filter(
    (a) => a.date === todayStr && a.status !== 'CANCELLED'
  ).length;
  const aiBookingsCount = appointments.filter((a) => a.origin === 'AI' && a.status !== 'CANCELLED').length;

  // Confirmation summary for the currently visible period (ignores filterStatus so quick-filter pills stay accurate)
  const periodConfirmationStats = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const weekSet = new Set(weekDays);
    const monthPrefix = anchorDate.slice(0, 7);

    const inScope = appointments.filter((a) => {
      if (a.status === 'CANCELLED') return false;
      if (filterProf !== 'all' && a.professionalId !== filterProf) return false;
      if (filterUnit !== 'all' && a.unitId !== filterUnit) return false;
      if (filterOrigin !== 'all' && a.origin !== filterOrigin) return false;
      if (
        q &&
        !(
          a.clientName.toLowerCase().includes(q) ||
          a.clientPhone.toLowerCase().includes(q) ||
          a.serviceName.toLowerCase().includes(q) ||
          (a.professionalName ?? '').toLowerCase().includes(q)
        )
      ) {
        return false;
      }

      if (view === 'day') return a.date === anchorDate;
      if (view === 'week') return weekSet.has(a.date);
      if (view === 'month') return a.date.startsWith(monthPrefix);
      return true;
    });

    const confirmed = inScope.filter((a) => a.status === 'CONFIRMED').length;
    const awaiting = inScope.filter((a) => a.status === 'SCHEDULED').length;
    return {
      total: inScope.length,
      confirmed,
      awaiting,
    };
  }, [appointments, view, anchorDate, weekDays, searchQuery, filterProf, filterUnit, filterOrigin]);

  return (
    <div className="p-4 lg:p-6 max-w-[1440px] mx-auto space-y-5">
      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Top Header + Mode Tabs */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 lg:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <CalendarIcon className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              Agenda Inteligente Compartilhada
            </h2>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              <Sparkles className="w-3 h-3" />
              IA + Painel Sincronizados
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            <strong>{activeTenant.name}</strong> · {activeCountToday} compromisso(s) hoje ·{' '}
            {aiBookingsCount} agendado(s) pela IA · {professionals.length} profissional(is) ·{' '}
            {units.length} unidade(s)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setMainTab('calendar')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                mainTab === 'calendar'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Calendário
            </button>
            <button
              type="button"
              onClick={() => setMainTab('waitlist')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                mainTab === 'waitlist'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Fila de Encaixes
            </button>
            {canManageConfig && (
              <button
                type="button"
                onClick={() => setMainTab('ai-actions')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                  mainTab === 'ai-actions'
                    ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Bot className="w-3.5 h-3.5" />
                Ações da IA
              </button>
            )}
            {canManageConfig && (
              <button
                type="button"
                onClick={() => setMainTab('settings')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                  mainTab === 'settings'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
                Configurações
              </button>
            )}
            <button
              type="button"
              onClick={() => setMainTab('audit')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                mainTab === 'audit'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Auditoria & WhatsApp
            </button>
          </div>

          <button
            type="button"
            onClick={() => openCreateModal()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors shadow-xs"
          >
            <Plus className="w-4 h-4" />
            Novo Compromisso
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* TAB 1b: WAITLIST & SLOT RECOVERY                                  */}
      {/* ================================================================= */}
      {mainTab === 'waitlist' && (
        <WaitlistPanel services={services.map((s) => ({ id: s.id, name: s.name }))} />
      )}

      {/* ================================================================= */}
      {/* TAB 1c: AI ACTIONS & PROACTIVE CONTROLS (Pilot Control Center)    */}
      {/* ================================================================= */}
      {mainTab === 'ai-actions' && config && canManageConfig && (
        <div className="space-y-5">
          <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-900/60 bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/70 dark:from-indigo-950/40 dark:via-slate-900 dark:to-violet-950/30 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Bot className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Central de Ações da IA — Controle do Piloto da Conta
                </h3>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 max-w-2xl">
                Defina exatamente o que a IA tem autorização para executar de forma autônoma e
                proativa na agenda de <strong>{activeTenant.name}</strong>. Todas as ações respeitam
                o consentimento LGPD e ficam registradas na Auditoria.
              </p>
            </div>
            <button
              type="button"
              disabled={savingConfig}
              onClick={handleSaveConfig}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold shadow-xs shrink-0"
            >
              <Save className="w-4 h-4" />
              {savingConfig ? 'Salvando...' : 'Salvar Permissões da IA'}
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Column 1: Proactive Follow-ups & Retention */}
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-violet-500" />
                    Ações Proativas & Follow-up
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Disparos inteligentes no WhatsApp baseados no comparecimento e movimentação da agenda
                  </p>
                </div>
              </div>

              <div className="space-y-3 text-xs">
                {/* 1. Post-visit Feedback */}
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
                  <label className="flex items-start justify-between gap-3 cursor-pointer">
                    <div className="space-y-0.5">
                      <p className="font-semibold text-slate-900 dark:text-white">
                        Pedido de Feedback Pós-Consulta
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Quando você marcar um agendamento como <strong>Concluído (Compareceu)</strong>,
                        a IA envia uma mensagem educada perguntando como foi o atendimento.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(config.aiProactiveFeedback)}
                      onChange={(e) =>
                        setConfig({ ...config, aiProactiveFeedback: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                  </label>

                  {config.aiProactiveFeedback && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/60">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        Aguardar após conclusão:
                      </span>
                      {[
                        { min: 0, label: 'Imediato' },
                        { min: 30, label: '30 min' },
                        { min: 60, label: '1 hora' },
                        { min: 120, label: '2 horas' },
                        { min: 1440, label: '24 horas' },
                      ].map((opt) => {
                        const active = (config.aiProactiveFeedbackDelayMin ?? 60) === opt.min;
                        return (
                          <button
                            key={opt.min}
                            type="button"
                            onClick={() =>
                              setConfig({ ...config, aiProactiveFeedbackDelayMin: opt.min })
                            }
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold border transition-colors ${
                              active
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 2. No-Show Recovery */}
                <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
                  <div className="space-y-0.5">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      Recuperação Educada de Falta (Não Compareceu)
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Quando você marcar <strong>Não Compareceu</strong> na agenda, a IA entra em
                      contato de forma gentil oferecendo reagendamento para não perder o cliente.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(config.aiProactiveNoShowRecovery)}
                    onChange={(e) =>
                      setConfig({ ...config, aiProactiveNoShowRecovery: e.target.checked })
                    }
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                </label>

                {/* 3. Cancellation Re-engagement */}
                <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
                  <div className="space-y-0.5">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      Reengajamento Proativo em Cancelamentos
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Ao cancelar um compromisso, a IA oferece proativamente um novo horário ou
                      entrada na fila de encaixe na própria mensagem de confirmação.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(config.aiProactiveCancelReengage)}
                    onChange={(e) =>
                      setConfig({ ...config, aiProactiveCancelReengage: e.target.checked })
                    }
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                </label>

                {/* 4. Waitlist Auto Offer */}
                <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
                  <div className="space-y-0.5">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      Oferta Automática na Fila de Encaixes
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Quando um cliente cancela, a IA avisa automaticamente quem está na fila de
                      espera oferecendo a vaga liberada.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={config.aiProactiveWaitlistOffer !== false}
                    onChange={(e) =>
                      setConfig({ ...config, aiProactiveWaitlistOffer: e.target.checked })
                    }
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                </label>

                {/* 5. Return Follow-up */}
                <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
                  <div className="space-y-0.5">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      Follow-up de Retorno / Revisão Periódica
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Autoriza a IA a sugerir agendamento de retorno ou revisão preventiva após
                      atendimentos concluídos.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(config.aiProactiveReturnReminder)}
                    onChange={(e) =>
                      setConfig({ ...config, aiProactiveReturnReminder: e.target.checked })
                    }
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                </label>
              </div>
            </section>

            {/* Column 2: Autonomous Permissions & WhatsApp Notifications */}
            <div className="space-y-5">
              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
                <div className="border-b border-slate-100 dark:border-slate-800 pb-3">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-500" />
                    Permissões de Atendimento da IA
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Controle o que a IA pode executar diretamente na agenda durante o atendimento
                  </p>
                </div>

                <div className="space-y-3 text-xs">
                  <label className="flex items-start justify-between gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        Permitir IA criar agendamentos
                      </p>
                      <p className="text-[11px] text-slate-500">
                        A IA consulta disponibilidade real e grava a reserva após confirmação do cliente.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={config.allowAiBooking}
                      onChange={(e) => setConfig({ ...config, allowAiBooking: e.target.checked })}
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        Permitir IA reagendar compromissos
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Cliente pode pedir troca de data ou horário diretamente pelo WhatsApp.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={config.allowAiReschedule}
                      onChange={(e) =>
                        setConfig({ ...config, allowAiReschedule: e.target.checked })
                      }
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                  </label>

                  <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2">
                    <label className="flex items-start justify-between gap-3 cursor-pointer">
                      <div>
                        <p className="font-semibold text-slate-900 dark:text-white">
                          Permitir IA cancelar compromissos
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Se desligado, pedidos de cancelamento são transferidos para a equipe humana.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={config.allowAiCancel}
                        onChange={(e) => setConfig({ ...config, allowAiCancel: e.target.checked })}
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600"
                      />
                    </label>
                    {config.allowAiCancel && (
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/60">
                        <span className="text-[11px] text-slate-500">
                          Antecedência mínima para cancelamento automático (min):
                        </span>
                        <input
                          type="number"
                          min={0}
                          value={config.requireCancelAdvanceMinutes}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              requireCancelAdvanceMinutes: Number(e.target.value),
                            })
                          }
                          className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-right"
                        />
                      </div>
                    )}
                  </div>
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 text-xs">
                <div className="border-b border-slate-100 dark:border-slate-800 pb-3">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Bell className="w-4 h-4 text-amber-500" />
                    Avisos Automáticos no WhatsApp
                  </h4>
                </div>
                <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
                  <span>Enviar confirmação automática ao agendar</span>
                  <input
                    type="checkbox"
                    checked={config.sendConfirmationWhatsapp}
                    onChange={(e) =>
                      setConfig({ ...config, sendConfirmationWhatsapp: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
                  <span>Enviar aviso automático ao reagendar</span>
                  <input
                    type="checkbox"
                    checked={config.sendRescheduleWhatsapp}
                    onChange={(e) =>
                      setConfig({ ...config, sendRescheduleWhatsapp: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
                  <span>Enviar aviso automático ao cancelar</span>
                  <input
                    type="checkbox"
                    checked={config.sendCancelWhatsapp}
                    onChange={(e) =>
                      setConfig({ ...config, sendCancelWhatsapp: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                </label>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: CALENDAR VIEWS (Day / Week / Month / Upcoming List)        */}
      {/* ================================================================= */}
      {mainTab === 'calendar' && (
        <div className="space-y-4">
          {/* Toolbar: View Switcher + Date Nav + Filters */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex flex-col xl:flex-row gap-3 xl:items-center justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                {(
                  [
                    { id: 'day', label: 'Dia' },
                    { id: 'week', label: 'Semana' },
                    { id: 'month', label: 'Mês' },
                    { id: 'list', label: 'Próximos' },
                  ] as { id: CalendarView; label: string }[]
                ).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setView(v.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      view === v.id
                        ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-300 shadow-xs font-semibold'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {v.label}
                  </button>
                ))}
              </div>

              {view !== 'list' && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => navigateCalendar(-1)}
                    aria-label="Período anterior"
                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnchorDate(todayStr)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Hoje
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateCalendar(1)}
                    aria-label="Próximo período"
                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <span className="ml-1 text-xs font-semibold text-slate-800 dark:text-slate-100">
                    {view === 'month'
                      ? parseLocalDate(anchorDate).toLocaleDateString('pt-BR', {
                          month: 'long',
                          year: 'numeric',
                        })
                      : formatDateBr(anchorDate)}
                  </span>
                </div>
              )}
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar cliente, serviço..."
                  className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs w-44"
                />
              </div>

              <select
                value={filterProf}
                onChange={(e) => setFilterProf(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              >
                <option value="all">Todos Profissionais</option>
                {professionals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <select
                value={filterUnit}
                onChange={(e) => setFilterUnit(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              >
                <option value="all">Todas Unidades</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>

              <select
                value={filterOrigin}
                onChange={(e) => setFilterOrigin(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              >
                <option value="all">Todas Origens</option>
                <option value="AI">IA (WhatsApp)</option>
                <option value="MANUAL">Manual</option>
                <option value="WHATSAPP">WhatsApp</option>
                <option value="WEBSITE">Site</option>
              </select>

              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              >
                <option value="all">Todos Status</option>
                {Object.entries(STATUS_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={loadBootstrap}
                title="Recarregar agenda"
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Confirmation Summary & Quick Filter Bar */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                Presenças ({view === 'day' ? formatDateBr(anchorDate) : view === 'week' ? 'Semana' : view === 'month' ? 'Mês' : 'Próximos'}):
              </span>
              <button
                type="button"
                onClick={() =>
                  setFilterStatus((prev) => (prev === 'CONFIRMED' ? 'all' : 'CONFIRMED'))
                }
                title="Filtrar apenas compromissos confirmados"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-semibold border transition-colors ${
                  filterStatus === 'CONFIRMED'
                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                    : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-950'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {periodConfirmationStats.confirmed}/{periodConfirmationStats.total} confirmados
              </button>
              <button
                type="button"
                onClick={() =>
                  setFilterStatus((prev) => (prev === 'SCHEDULED' ? 'all' : 'SCHEDULED'))
                }
                title="Filtrar apenas compromissos aguardando confirmação"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-semibold border transition-colors ${
                  filterStatus === 'SCHEDULED'
                    ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/80 hover:bg-amber-100 dark:hover:bg-amber-950/70'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    filterStatus === 'SCHEDULED' ? 'bg-white' : 'bg-amber-400'
                  }`}
                />
                {periodConfirmationStats.awaiting} aguardando confirmação
              </button>
              {filterStatus !== 'all' && (
                <button
                  type="button"
                  onClick={() => setFilterStatus('all')}
                  className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Limpar filtro
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                Confirmou presença
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-400" />
                Aguardando resposta
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-3 rounded-full bg-indigo-500" />
                Barra = profissional
              </span>
            </div>
          </div>

          {/* VIEW: DAY */}
          {view === 'day' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 dark:text-white">
                  {WEEKDAY_FULL[parseLocalDate(anchorDate).getDay()]} · {formatDateBr(anchorDate)}
                </span>
                <button
                  type="button"
                  onClick={() => openCreateModal(anchorDate)}
                  className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  + Agendar neste dia
                </button>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredAppointments.filter((a) => a.date === anchorDate).length === 0 ? (
                  <div className="p-10 text-center text-xs text-slate-500">
                    Nenhum compromisso agendado para {formatDateBr(anchorDate)}.
                  </div>
                ) : (
                  filteredAppointments
                    .filter((a) => a.date === anchorDate)
                    .map((appt) => {
                      const confirmMeta = getConfirmationMeta(appt);
                      return (
                        <button
                          key={appt.id}
                          type="button"
                          onClick={() => setSelectedAppt(appt)}
                          className={`w-full p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left transition-colors ${
                            confirmMeta.isConfirmed
                              ? 'bg-emerald-50/60 dark:bg-emerald-950/20 hover:bg-emerald-50 dark:hover:bg-emerald-950/35'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            <div
                              className="w-1.5 self-stretch rounded-full shrink-0"
                              style={{ backgroundColor: appt.professionalColor }}
                            />
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-mono font-bold text-indigo-600 dark:text-indigo-400">
                                  {appt.startTime} – {appt.endTime}
                                </span>
                                <span className="text-sm font-bold text-slate-900 dark:text-white">
                                  {appt.clientName}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                    ORIGIN_META[appt.origin].className
                                  }`}
                                >
                                  {ORIGIN_META[appt.origin].label}
                                </span>
                              </div>
                              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                                {appt.serviceName} ({appt.durationMinutes} min)
                                {appt.professionalName ? ` · ${appt.professionalName}` : ''}
                                {appt.unitName ? ` · ${appt.unitName}` : ''}
                              </p>
                            </div>
                          </div>
                          <span
                            title={confirmMeta.tooltip}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border self-start sm:self-center shrink-0 ${
                              STATUS_META[appt.status].badgeClass
                            }`}
                          >
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${STATUS_META[appt.status].dotClass}`}
                            />
                            {confirmMeta.label}
                          </span>
                        </button>
                      );
                    })
                )}
              </div>
            </div>
          )}

          {/* VIEW: WEEK */}
          {view === 'week' && (
            <div className="grid grid-cols-1 md:grid-cols-7 gap-2.5">
              {weekDays.map((dayStr, idx) => {
                const dayAppts = filteredAppointments.filter((a) => a.date === dayStr);
                const dayActive = dayAppts.filter((a) => a.status !== 'CANCELLED');
                const dayConfirmed = dayActive.filter((a) => a.status === 'CONFIRMED').length;
                const isToday = dayStr === todayStr;
                return (
                  <div
                    key={dayStr}
                    className={`rounded-xl border bg-white dark:bg-slate-900 flex flex-col min-h-[260px] ${
                      isToday
                        ? 'border-indigo-500 ring-1 ring-indigo-500/20'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="px-3 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                      <div>
                        <p className="text-[11px] font-semibold text-slate-500 uppercase">
                          {WEEKDAY_NAMES[idx]}
                        </p>
                        <div className="flex items-center gap-1.5">
                          <p
                            className={`text-sm font-bold ${
                              isToday
                                ? 'text-indigo-600 dark:text-indigo-400'
                                : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {dayStr.slice(8, 10)}/{dayStr.slice(5, 7)}
                          </p>
                          {dayActive.length > 0 && (
                            <span
                              title={`${dayConfirmed} de ${dayActive.length} confirmados`}
                              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${
                                dayConfirmed === dayActive.length
                                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {dayConfirmed}/{dayActive.length} ✓
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => openCreateModal(dayStr)}
                        title="Novo compromisso neste dia"
                        className="p-1 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="p-2 space-y-2 flex-1 overflow-y-auto">
                      {dayAppts.length === 0 ? (
                        <p className="text-[11px] text-slate-400 text-center py-6">Livre</p>
                      ) : (
                        dayAppts.map((appt) => {
                          const confirmMeta = getConfirmationMeta(appt);
                          return (
                            <button
                              key={appt.id}
                              type="button"
                              onClick={() => setSelectedAppt(appt)}
                              title={confirmMeta.tooltip}
                              className={`w-full text-left p-2 rounded-lg border text-xs transition-all hover:shadow-xs ${
                                appt.status === 'CANCELLED'
                                  ? 'opacity-60 line-through bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800'
                                  : confirmMeta.isConfirmed
                                    ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/70 hover:border-emerald-400'
                                    : 'bg-slate-50/80 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                              }`}
                              style={{ borderLeftWidth: 3, borderLeftColor: appt.professionalColor }}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-mono font-bold text-[11px] text-indigo-600 dark:text-indigo-400">
                                  {appt.startTime}
                                </span>
                                <div className="flex items-center gap-1 shrink-0">
                                  {appt.origin === 'AI' && (
                                    <Bot className="w-3 h-3 text-violet-500 shrink-0" />
                                  )}
                                  {confirmMeta.isConfirmed && (
                                    <span
                                      className="inline-flex items-center justify-center px-1.5 py-0.2 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold"
                                      title={confirmMeta.tooltip}
                                    >
                                      ✓
                                    </span>
                                  )}
                                  {confirmMeta.isAwaiting && (
                                    <span
                                      className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
                                      title={confirmMeta.tooltip}
                                    />
                                  )}
                                </div>
                              </div>
                              <p className="font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                                {appt.clientName}
                              </p>
                              <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                {appt.serviceName}
                              </p>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* VIEW: MONTH */}
          {view === 'month' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="grid grid-cols-7 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40">
                {WEEKDAY_NAMES.map((w) => (
                  <div
                    key={w}
                    className="py-2 text-center text-[11px] font-semibold text-slate-500 uppercase"
                  >
                    {w}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 divide-x divide-y divide-slate-100 dark:divide-slate-800">
                {monthGrid.map((cell) => {
                  const dayAppts = filteredAppointments.filter((a) => a.date === cell.dateStr);
                  const isToday = cell.dateStr === todayStr;
                  return (
                    <div
                      key={cell.dateStr}
                      className={`min-h-[96px] p-1.5 flex flex-col gap-1 ${
                        cell.inCurrentMonth
                          ? 'bg-white dark:bg-slate-900'
                          : 'bg-slate-50/50 dark:bg-slate-950/40 opacity-50'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => {
                            setAnchorDate(cell.dateStr);
                            setView('day');
                          }}
                          className={`w-6 h-6 rounded-full text-xs font-semibold flex items-center justify-center ${
                            isToday
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {cell.dayNum}
                        </button>
                        {cell.inCurrentMonth && (
                          <button
                            type="button"
                            onClick={() => openCreateModal(cell.dateStr)}
                            className="text-slate-300 hover:text-indigo-500"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      {dayAppts.slice(0, 3).map((a) => {
                        const confirmMeta = getConfirmationMeta(a);
                        return (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => setSelectedAppt(a)}
                            title={confirmMeta.tooltip}
                            className={`w-full text-left px-1.5 py-0.5 rounded text-[10px] truncate font-medium flex items-center gap-1 ${
                              a.status === 'CANCELLED'
                                ? 'line-through opacity-55 bg-slate-100 dark:bg-slate-800 text-slate-500'
                                : confirmMeta.isConfirmed
                                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60'
                                  : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                            }`}
                          >
                            {confirmMeta.isConfirmed ? (
                              <span className="text-emerald-600 dark:text-emerald-400 font-bold shrink-0">
                                ✓
                              </span>
                            ) : confirmMeta.isAwaiting ? (
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                            ) : null}
                            <span className="truncate">
                              {a.startTime} {a.clientName}
                            </span>
                          </button>
                        );
                      })}
                      {dayAppts.length > 3 && (
                        <span className="text-[10px] text-slate-400 px-1">
                          +{dayAppts.length - 3} mais
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* VIEW: UPCOMING LIST */}
          {view === 'list' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-[11px] font-semibold text-slate-500">
                    <th className="py-3 px-4">Data & Horário</th>
                    <th className="py-3 px-4">Cliente</th>
                    <th className="py-3 px-4">Serviço</th>
                    <th className="py-3 px-4">Profissional / Unidade</th>
                    <th className="py-3 px-4">Origem</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filteredAppointments.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-500">
                        Nenhum compromisso encontrado com os filtros atuais.
                      </td>
                    </tr>
                  ) : (
                    filteredAppointments.map((appt) => {
                      const confirmMeta = getConfirmationMeta(appt);
                      return (
                        <tr
                          key={appt.id}
                          className={`cursor-pointer transition-colors ${
                            confirmMeta.isConfirmed
                              ? 'bg-emerald-50/45 dark:bg-emerald-950/15 hover:bg-emerald-50/80 dark:hover:bg-emerald-950/30'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                          }`}
                          onClick={() => setSelectedAppt(appt)}
                        >
                          <td
                            className="py-3 px-4 font-mono"
                            style={{ borderLeft: `3px solid ${appt.professionalColor}` }}
                          >
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {formatDateBr(appt.date)}
                            </div>
                            <div className="text-[11px] text-indigo-600 dark:text-indigo-400">
                              {appt.startTime} – {appt.endTime}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {appt.clientName}
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              {appt.clientPhone}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-medium">{appt.serviceName}</div>
                            <div className="text-[11px] text-slate-500">
                              {appt.durationMinutes} min
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div>{appt.professionalName || 'Qualquer disponível'}</div>
                            <div className="text-[11px] text-slate-500">{appt.unitName || '—'}</div>
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                ORIGIN_META[appt.origin].className
                              }`}
                            >
                              {ORIGIN_META[appt.origin].label}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <span
                              title={confirmMeta.tooltip}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                                STATUS_META[appt.status].badgeClass
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${STATUS_META[appt.status].dotClass}`}
                              />
                              {confirmMeta.label}
                            </span>
                          </td>
                          <td
                            className="py-3 px-4 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => openEditModal(appt)}
                              className="p-1.5 rounded-md text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                              title="Editar / Reagendar"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: COMPANY SCHEDULE SETTINGS (Owner / Manager)                */}
      {/* ================================================================= */}
      {mainTab === 'settings' && canManageConfig && config && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Business Hours + AI & Reminder Rules */}
          <div className="xl:col-span-7 space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Funcionamento, Regras da IA & Lembretes WhatsApp
                  </h3>
                  <p className="text-xs text-slate-500">
                    A IA consulta estas regras em tempo real antes de oferecer qualquer horário.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSaveConfig}
                  disabled={savingConfig}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingConfig ? 'Salvando...' : 'Salvar Regras'}
                </button>
              </div>

              {/* Business Hours per weekday */}
              <div className="space-y-2">
                {WEEKDAY_FULL.map((dayName, idx) => {
                  const key = String(idx);
                  const dh: DayHoursConfig = config.businessHours?.[key] ?? {
                    enabled: idx >= 1 && idx <= 5,
                    open: '08:00',
                    close: '18:00',
                    breakStart: '12:00',
                    breakEnd: '13:00',
                  };
                  const updateDay = (patch: Partial<DayHoursConfig>) => {
                    setConfig({
                      ...config,
                      businessHours: {
                        ...config.businessHours,
                        [key]: { ...dh, ...patch },
                      },
                    });
                  };
                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs"
                    >
                      <label className="flex items-center gap-2 w-36 font-medium">
                        <input
                          type="checkbox"
                          checked={dh.enabled}
                          onChange={(e) => updateDay({ enabled: e.target.checked })}
                          className="rounded text-indigo-600"
                        />
                        <span>{dayName}</span>
                      </label>
                      {dh.enabled ? (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <input
                            type="time"
                            value={dh.open}
                            onChange={(e) => updateDay({ open: e.target.value })}
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <span>às</span>
                          <input
                            type="time"
                            value={dh.close}
                            onChange={(e) => updateDay({ close: e.target.value })}
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <span className="ml-2 text-slate-400">Almoço:</span>
                          <input
                            type="time"
                            value={dh.breakStart || ''}
                            onChange={(e) => updateDay({ breakStart: e.target.value || undefined })}
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <span>–</span>
                          <input
                            type="time"
                            value={dh.breakEnd || ''}
                            onChange={(e) => updateDay({ breakEnd: e.target.value || undefined })}
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">Fechado</span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Numeric Rules */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Antecedência (min)
                  </label>
                  <input
                    type="number"
                    value={config.minAdvanceMinutes}
                    onChange={(e) =>
                      setConfig({ ...config, minAdvanceMinutes: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Intervalo Grade (min)
                  </label>
                  <input
                    type="number"
                    value={config.slotIntervalMinutes}
                    onChange={(e) =>
                      setConfig({ ...config, slotIntervalMinutes: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Buffer Padrão (min)
                  </label>
                  <input
                    type="number"
                    value={config.bufferMinutes}
                    onChange={(e) =>
                      setConfig({ ...config, bufferMinutes: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Simultâneos / Slot
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={config.maxConcurrentPerSlot}
                    onChange={(e) =>
                      setConfig({ ...config, maxConcurrentPerSlot: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                </div>
              </div>

              {/* AI Permissions & WhatsApp Reminders */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div className="space-y-2">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Autorizações da IA no WhatsApp
                  </p>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={config.allowAiBooking}
                      onChange={(e) => setConfig({ ...config, allowAiBooking: e.target.checked })}
                    />
                    Permitir IA criar agendamentos
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={config.allowAiReschedule}
                      onChange={(e) =>
                        setConfig({ ...config, allowAiReschedule: e.target.checked })
                      }
                    />
                    Permitir IA reagendar compromissos
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={config.allowAiCancel}
                      onChange={(e) => setConfig({ ...config, allowAiCancel: e.target.checked })}
                    />
                    Permitir IA cancelar compromissos
                  </label>
                </div>

                <div className="space-y-2">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Notificações & Lembretes WhatsApp
                  </p>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={config.sendConfirmationWhatsapp}
                      onChange={(e) =>
                        setConfig({ ...config, sendConfirmationWhatsapp: e.target.checked })
                      }
                    />
                    Enviar confirmação ao agendar
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={config.sendRescheduleWhatsapp}
                      onChange={(e) =>
                        setConfig({ ...config, sendRescheduleWhatsapp: e.target.checked })
                      }
                    />
                    Enviar aviso ao reagendar
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={config.sendCancelWhatsapp}
                      onChange={(e) =>
                        setConfig({ ...config, sendCancelWhatsapp: e.target.checked })
                      }
                    />
                    Enviar aviso ao cancelar
                  </label>
                  <div className="flex items-center gap-2 pt-1">
                    <span className="text-[11px] text-slate-500">Lembretes (horas antes):</span>
                    {[24, 2, 1].map((h) => {
                      const active = config.reminderHoursBefore.includes(h);
                      return (
                        <button
                          key={h}
                          type="button"
                          onClick={() =>
                            setConfig({
                              ...config,
                              reminderHoursBefore: active
                                ? config.reminderHoursBefore.filter((x) => x !== h)
                                : [...config.reminderHoursBefore, h].sort((a, b) => b - a),
                            })
                          }
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'border-slate-200 dark:border-slate-700 text-slate-500'
                          }`}
                        >
                          {h}h
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>
          </div>

          {/* Right: Services, Professionals, Units, Blocks */}
          <div className="xl:col-span-5 space-y-5">
            {/* Services */}
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Serviços & Durações
              </h3>
              <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
                {services.map((s) => (
                  <div
                    key={s.id}
                    data-schedule-item-id={s.id}
                    className={`flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-all ${
                      highlightedScheduleId === s.id
                        ? 'bg-indigo-50 dark:bg-indigo-950/40 ring-2 ring-indigo-500'
                        : 'bg-slate-50 dark:bg-slate-800/60'
                    }`}
                  >
                    <div>
                      <p className="font-semibold">{s.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {s.durationMinutes} min (+{s.bufferMinutes} min intervalo) ·{' '}
                        {formatServicePrice(s.price, s.requiresInPersonQuote)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.deleteScheduleService(s.id);
                          notify('ok', `Serviço "${s.name}" removido.`);
                          loadBootstrap();
                        } catch (err: any) {
                          notify('err', err?.message || 'Erro ao remover serviço.');
                        }
                      }}
                      className="text-slate-400 hover:text-rose-500"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newSvcName.trim() || quickBusy) return;
                  setQuickBusy('svc');
                  try {
                    const res = await api.createScheduleService({
                      name: newSvcName.trim(),
                      durationMinutes: Number(newSvcDuration) || 45,
                      bufferMinutes: Number(newSvcBuffer) || 10,
                      price: newSvcInPersonQuote ? 0 : Number(newSvcPrice) || 0,
                      requiresInPersonQuote: newSvcInPersonQuote,
                    });
                    setNewSvcName('');
                    setNewSvcInPersonQuote(false);
                    notify('ok', 'Serviço adicionado com sucesso!');
                    await loadBootstrap();
                    highlightScheduleItem(res?.service?.id);
                  } catch (err: any) {
                    notify('err', err?.message || 'Erro ao adicionar serviço.');
                  } finally {
                    setQuickBusy(null);
                  }
                }}
                className="space-y-2 pt-1 sticky bottom-0 bg-white dark:bg-slate-900"
              >
                <div className="grid grid-cols-12 gap-2">
                  <input
                    type="text"
                    required
                    value={newSvcName}
                    onChange={(e) => setNewSvcName(e.target.value)}
                    placeholder="Novo serviço"
                    className="col-span-5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                  <input
                    type="number"
                    value={newSvcDuration}
                    onChange={(e) => setNewSvcDuration(e.target.value)}
                    placeholder="Min"
                    title="Duração em minutos"
                    className="col-span-2 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                  <input
                    type="number"
                    disabled={newSvcInPersonQuote}
                    value={newSvcInPersonQuote ? '' : newSvcPrice}
                    onChange={(e) => setNewSvcPrice(e.target.value)}
                    placeholder={newSvcInPersonQuote ? 'Sob consulta' : 'R$'}
                    title="Preço"
                    className="col-span-3 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={quickBusy === 'svc'}
                    className="col-span-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {quickBusy === 'svc' ? '...' : '+'}
                  </button>
                </div>
                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newSvcInPersonQuote}
                    onChange={(e) => setNewSvcInPersonQuote(e.target.checked)}
                  />
                  Orçamento presencial (exibir como "Sob consulta", nunca R$ 0)
                </label>
              </form>
            </section>

            {/* Professionals */}
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">Profissionais</h3>
                <button
                  type="button"
                  onClick={() => setActiveScreen('onboarding')}
                  className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1"
                >
                  <Settings className="w-3 h-3" />
                  Editar em Configurações
                </button>
              </div>
              <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
                {professionals.map((p) => {
                  const linkedServiceNames =
                    p.serviceIds && p.serviceIds.length > 0
                      ? services.filter((s) => p.serviceIds?.includes(s.id)).map((s) => s.name)
                      : [];
                  const multiUnitLines =
                    p.unitSchedules && p.unitSchedules.length > 0
                      ? p.unitSchedules.map((us) => {
                          const uName =
                            us.unit?.name ||
                            units.find((u) => u.id === us.unitId)?.name ||
                            'Unidade';
                          const hSum = summarizeHoursCompact(us.workingHours);
                          return `${uName}${hSum ? `: ${hSum}` : ''}`;
                        })
                      : [];

                  return (
                    <div
                      key={p.id}
                      data-schedule-item-id={p.id}
                      className={`flex items-start justify-between gap-2 px-3 py-2.5 rounded-lg text-xs transition-all ${
                        highlightedScheduleId === p.id
                          ? 'bg-indigo-50 dark:bg-indigo-950/40 ring-2 ring-indigo-500'
                          : 'bg-slate-50 dark:bg-slate-800/60'
                      }`}
                    >
                      <div className="space-y-1 min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-white">{p.name}</p>
                        <p className="text-[11px] text-slate-500">
                          {p.specialty}
                          {multiUnitLines.length === 0
                            ? ` · ${units.find((u) => u.id === p.unitId)?.name || 'Todas unidades'}`
                            : ''}
                        </p>
                        {linkedServiceNames.length > 0 && (
                          <p className="text-[10px] text-indigo-600 dark:text-indigo-400 font-medium">
                            Serviços: {linkedServiceNames.join(', ')}
                          </p>
                        )}
                        {multiUnitLines.length > 0 && (
                          <div className="space-y-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                            {multiUnitLines.map((line, i) => (
                              <p key={i}>• {line}</p>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.deleteScheduleProfessional(p.id);
                            notify('ok', `Profissional "${p.name}" removido.`);
                            loadBootstrap();
                          } catch (err: any) {
                            notify('err', err?.message || 'Erro ao remover profissional.');
                          }
                        }}
                        className="text-slate-400 hover:text-rose-500 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newProfName.trim() || quickBusy) return;
                  setQuickBusy('prof');
                  try {
                    const res = await api.createScheduleProfessional({
                      name: newProfName.trim(),
                      specialty: newProfSpec.trim() || 'Atendimento',
                      unitId: newProfUnitId || null,
                    });
                    setNewProfName('');
                    setNewProfSpec('');
                    notify('ok', 'Profissional adicionado com sucesso!');
                    await loadBootstrap();
                    highlightScheduleItem(res?.professional?.id);
                  } catch (err: any) {
                    notify('err', err?.message || 'Erro ao adicionar profissional.');
                  } finally {
                    setQuickBusy(null);
                  }
                }}
                className="grid grid-cols-12 gap-2 sticky bottom-0 bg-white dark:bg-slate-900 pt-1"
              >
                <input
                  type="text"
                  required
                  value={newProfName}
                  onChange={(e) => setNewProfName(e.target.value)}
                  placeholder="Nome profissional"
                  className="col-span-5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                />
                <input
                  type="text"
                  value={newProfSpec}
                  onChange={(e) => setNewProfSpec(e.target.value)}
                  placeholder="Especialidade principal"
                  className="col-span-5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                />
                <button
                  type="submit"
                  disabled={quickBusy === 'prof'}
                  className="col-span-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                >
                  {quickBusy === 'prof' ? '...' : '+'}
                </button>
              </form>
            </section>

            {/* Units */}
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Unidades de Atendimento
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveScreen('onboarding')}
                  className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1"
                >
                  <Settings className="w-3 h-3" />
                  CEP & Feriados
                </button>
              </div>
              <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
                {units.map((u) => {
                  const unitHoursSummary = summarizeHoursCompact(u.businessHours);
                  return (
                    <div
                      key={u.id}
                      data-schedule-item-id={u.id}
                      className={`flex items-start justify-between gap-2 px-3 py-2 rounded-lg text-xs transition-all ${
                        highlightedScheduleId === u.id
                          ? 'bg-indigo-50 dark:bg-indigo-950/40 ring-2 ring-indigo-500'
                          : 'bg-slate-50 dark:bg-slate-800/60'
                      }`}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="font-semibold">{u.name}</p>
                        <p className="text-[11px] text-slate-500">{u.address || 'Sem endereço'}</p>
                        {unitHoursSummary && (
                          <p className="text-[10px] text-slate-500 dark:text-slate-400">
                            {unitHoursSummary}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.deleteScheduleUnit(u.id);
                            notify('ok', `Unidade "${u.name}" removida.`);
                            loadBootstrap();
                          } catch (err: any) {
                            notify('err', err?.message || 'Erro ao remover unidade.');
                          }
                        }}
                        className="text-slate-400 hover:text-rose-500 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newUnitName.trim() || quickBusy) return;
                  setQuickBusy('unit');
                  try {
                    const res = await api.createScheduleUnit({
                      name: newUnitName.trim(),
                      address: newUnitAddress.trim(),
                    });
                    setNewUnitName('');
                    setNewUnitAddress('');
                    notify('ok', 'Unidade adicionada com sucesso!');
                    await loadBootstrap();
                    highlightScheduleItem(res?.unit?.id);
                  } catch (err: any) {
                    notify('err', err?.message || 'Erro ao adicionar unidade.');
                  } finally {
                    setQuickBusy(null);
                  }
                }}
                className="grid grid-cols-12 gap-2 sticky bottom-0 bg-white dark:bg-slate-900 pt-1"
              >
                <input
                  type="text"
                  required
                  value={newUnitName}
                  onChange={(e) => setNewUnitName(e.target.value)}
                  placeholder="Nome unidade"
                  className="col-span-5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                />
                <input
                  type="text"
                  value={newUnitAddress}
                  onChange={(e) => setNewUnitAddress(e.target.value)}
                  placeholder="Endereço"
                  className="col-span-5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                />
                <button
                  type="submit"
                  disabled={quickBusy === 'unit'}
                  className="col-span-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                >
                  {quickBusy === 'unit' ? '...' : '+'}
                </button>
              </form>
            </section>

            {/* Holidays & Blocks */}
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Feriados, Folgas & Bloqueios
              </h3>
              <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
                {blocks.length === 0 ? (
                  <p className="text-xs text-slate-400">Nenhum bloqueio cadastrado.</p>
                ) : (
                  blocks.map((b) => (
                    <div
                      key={b.id}
                      data-schedule-item-id={b.id}
                      className={`flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-all ${
                        highlightedScheduleId === b.id
                          ? 'bg-amber-100 dark:bg-amber-900/50 ring-2 ring-amber-500'
                          : 'bg-amber-50/70 dark:bg-amber-950/30'
                      }`}
                    >
                      <div>
                        <p className="font-semibold">{b.title}</p>
                        <p className="text-[11px] text-slate-500">
                          {new Date(b.startAt).toLocaleString('pt-BR')} até{' '}
                          {new Date(b.endAt).toLocaleTimeString('pt-BR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.deleteScheduleBlock(b.id);
                            notify('ok', 'Bloqueio removido.');
                            loadBootstrap();
                          } catch (err: any) {
                            notify('err', err?.message || 'Erro ao remover bloqueio.');
                          }
                        }}
                        className="text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newBlockTitle.trim() || quickBusy) return;
                  setQuickBusy('block');
                  try {
                    const startAt = buildIsoBrazil(newBlockDate, newBlockStart);
                    const endAt = buildIsoBrazil(newBlockDate, newBlockEnd);
                    const preview = await api.previewScheduleBlock({ startAt, endAt });
                    if ((preview.affectedCount ?? 0) > 0) {
                      setBlockPreview({
                        title: newBlockTitle.trim(),
                        startAt,
                        endAt,
                        affected: preview.affectedAppointments || [],
                      });
                      return;
                    }
                    const res = await api.createScheduleBlock({
                      title: newBlockTitle.trim(),
                      startAt,
                      endAt,
                    });
                    setNewBlockTitle('');
                    notify('ok', 'Bloqueio criado sem compromissos afetados.');
                    await loadBootstrap();
                    highlightScheduleItem(res?.block?.id);
                  } catch (err: any) {
                    notify('err', err?.message || 'Erro ao criar bloqueio.');
                  } finally {
                    setQuickBusy(null);
                  }
                }}
                className="space-y-2 sticky bottom-0 bg-white dark:bg-slate-900 pt-1"
              >
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    value={newBlockTitle}
                    onChange={(e) => setNewBlockTitle(e.target.value)}
                    placeholder="Ex.: Feriado / Folga"
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                  <input
                    type="date"
                    value={newBlockDate}
                    onChange={(e) => setNewBlockDate(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="time"
                    value={newBlockStart}
                    onChange={(e) => setNewBlockStart(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                  <span className="text-xs">até</span>
                  <input
                    type="time"
                    value={newBlockEnd}
                    onChange={(e) => setNewBlockEnd(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={quickBusy === 'block'}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    {quickBusy === 'block' ? '...' : 'Bloquear'}
                  </button>
                </div>
              </form>

              {blockPreview && (
                <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 space-y-2 text-xs">
                  <p className="font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    Atenção: {blockPreview.affected.length} agendamento(s) serão afetados por “{blockPreview.title}”
                  </p>
                  <ul className="space-y-1 text-[11px] text-amber-900/90 dark:text-amber-200/90 max-h-28 overflow-y-auto">
                    {blockPreview.affected.map((a) => (
                      <li key={a.id}>
                        • <strong>{a.clientName}</strong> ({a.startTime} — {a.serviceName})
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {!blockPreview.createdBlockId ? (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await api.createScheduleBlock({
                              title: blockPreview.title,
                              startAt: blockPreview.startAt,
                              endAt: blockPreview.endAt,
                            });
                            setBlockPreview({ ...blockPreview, createdBlockId: res.block.id });
                            setNewBlockTitle('');
                            loadBootstrap();
                            notify('ok', 'Bloqueio confirmado! Você pode notificar os clientes afetados abaixo.');
                          }}
                          className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                        >
                          Confirmar Bloqueio
                        </button>
                        <button
                          type="button"
                          onClick={() => setBlockPreview(null)}
                          className="px-3 py-1.5 rounded-lg border border-amber-300 font-semibold"
                        >
                          Cancelar
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await api.notifyBlockAffected(
                              blockPreview.createdBlockId!,
                              blockPreview.affected.map((a) => a.id)
                            );
                            notify(
                              'ok',
                              `${res.notifiedCount} cliente(s) notificados com opções de reagendamento!`
                            );
                            setBlockPreview(null);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                        >
                          Enviar Aviso & Opções via WhatsApp ({blockPreview.affected.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setBlockPreview(null)}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 font-semibold"
                        >
                          Fechar
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: AUDIT TRAIL & WHATSAPP NOTIFICATIONS LOG                   */}
      {/* ================================================================= */}
      {mainTab === 'audit' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-indigo-500" />
                Auditoria da Agenda (Proprietário / Equipe / IA)
              </h3>
              <button
                type="button"
                onClick={loadAuditAndNotifs}
                className="text-xs text-indigo-600 hover:underline"
              >
                Atualizar
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[540px] overflow-y-auto">
              {audits.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-400">
                  Nenhuma operação registrada ainda.
                </p>
              ) : (
                audits.map((a) => (
                  <div key={a.id} className="p-3.5 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {a.action} · {a.appointment?.clientName || 'Compromisso'}
                      </span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                        {a.actorType} ({a.actorName})
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      {a.appointment?.serviceName} ·{' '}
                      {new Date(a.createdAt).toLocaleString('pt-BR')}
                    </p>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Bell className="w-4 h-4 text-emerald-500" />
                Confirmações & Lembretes WhatsApp
              </h3>
              {canManageConfig && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await api.processScheduleReminders();
                    notify('ok', `${res.processed} lembrete(s) processado(s).`);
                    loadAuditAndNotifs();
                  }}
                  className="text-xs font-semibold text-emerald-600 hover:underline"
                >
                  Disparar pendentes
                </button>
              )}
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[540px] overflow-y-auto">
              {notifications.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-400">
                  Nenhuma notificação agendada ou enviada ainda.
                </p>
              ) : (
                notifications.map((n) => (
                  <div key={n.id} className="p-3.5 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {n.type}
                        {n.reminderOffsetHours ? ` (${n.reminderOffsetHours}h antes)` : ''} ·{' '}
                        {n.recipientPhone}
                      </span>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                          n.status === 'SENT'
                            ? 'bg-emerald-100 text-emerald-700'
                            : n.status === 'PENDING'
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-rose-100 text-rose-700'
                        }`}
                      >
                        {n.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 line-clamp-2">{n.messagePreview}</p>
                    {n.errorMessage && (
                      <p className="text-[11px] text-rose-500">{n.errorMessage}</p>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: CREATE / EDIT / RESCHEDULE APPOINTMENT                     */}
      {/* ================================================================= */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
          onClick={() => setFormOpen(false)}
        >
          <div
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {editingAppt ? 'Editar / Reagendar Compromisso' : 'Novo Compromisso na Agenda'}
              </h3>
              <button type="button" onClick={() => setFormOpen(false)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 space-y-2">
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
                {conflictAlts.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <p className="text-[11px] font-medium">
                      Horários alternativos disponíveis (clique para selecionar):
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {conflictAlts.map((alt) => (
                        <button
                          key={alt.startAt}
                          type="button"
                          onClick={() => {
                            const d = new Date(alt.startAt);
                            setFormDate(toDateStr(d));
                            setFormTime(alt.label);
                            setFormError(null);
                            setConflictAlts([]);
                          }}
                          className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 text-xs font-semibold hover:bg-indigo-50"
                        >
                          {formatDateBr(toDateStr(new Date(alt.startAt)))} às {alt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleSubmitForm} className="space-y-3.5 text-xs">
              {/* Contact picker */}
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Vincular Cliente Cadastrado (Opcional)
                </label>
                <select
                  value={formContactId}
                  onChange={(e) => handleSelectExistingContact(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                >
                  <option value="">-- Selecionar contato ou digitar abaixo --</option>
                  {activeTenant.contacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.phone})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Nome do Cliente *
                  </label>
                  <input
                    type="text"
                    required
                    value={formClientName}
                    onChange={(e) => setFormClientName(e.target.value)}
                    placeholder="Ex.: Maria Silva"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Telefone / WhatsApp *
                  </label>
                  <input
                    type="text"
                    required
                    value={formClientPhone}
                    onChange={(e) => setFormClientPhone(e.target.value)}
                    placeholder="+55 (11) 99999-8888"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Serviço
                  </label>
                  <select
                    value={formServiceId}
                    onChange={(e) => setFormServiceId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  >
                    {services.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.durationMinutes}m)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Profissional
                  </label>
                  <select
                    value={formProfId}
                    onChange={(e) => setFormProfId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  >
                    <option value="">Qualquer disponível</option>
                    {professionals.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Unidade
                  </label>
                  <select
                    value={formUnitId}
                    onChange={(e) => setFormUnitId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  >
                    <option value="">Padrão</option>
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Data *
                  </label>
                  <input
                    type="date"
                    required
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Horário Início *
                  </label>
                  <input
                    type="time"
                    required
                    value={formTime}
                    onChange={(e) => setFormTime(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Status
                  </label>
                  <select
                    value={formStatus}
                    onChange={(e) => setFormStatus(e.target.value as AppointmentStatus)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  >
                    {Object.entries(STATUS_META).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Real-time Available Slots Picker */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  <span>Horários livres verificados no banco ({formatDateBr(formDate)})</span>
                  {slotsLoading && <span className="text-indigo-500">Consultando...</span>}
                </div>
                {availableSlots.length === 0 ? (
                  <p className="text-[11px] text-slate-400">
                    Nenhum slot livre automático para esta combinação.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {availableSlots.map((slot) => (
                      <button
                        key={slot.startAt}
                        type="button"
                        onClick={() => setFormTime(slot.label)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-semibold border transition-colors ${
                          formTime === slot.label
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                        }`}
                      >
                        {slot.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Observações do Cliente
                  </label>
                  <textarea
                    rows={2}
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
                    placeholder="Preferências, solicitações..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Observações Internas (Equipe)
                  </label>
                  <textarea
                    rows={2}
                    value={formInternalNotes}
                    onChange={(e) => setFormInternalNotes(e.target.value)}
                    placeholder="Anotações visíveis apenas para a equipe"
                    className="w-full px-3 py-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-semibold"
                >
                  {submitting
                    ? 'Validando conflitos...'
                    : editingAppt
                      ? 'Salvar Alterações'
                      : 'Confirmar Agendamento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: APPOINTMENT DETAILS & QUICK ACTIONS                        */}
      {/* ================================================================= */}
      {selectedAppt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
          onClick={() => setSelectedAppt(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {selectedAppt.clientName}
                  </h3>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      ORIGIN_META[selectedAppt.origin].className
                    }`}
                  >
                    {ORIGIN_META[selectedAppt.origin].label}
                  </span>
                </div>
                <p className="text-xs text-slate-500 font-mono mt-0.5">
                  {selectedAppt.clientPhone || 'Sem telefone'}
                </p>
              </div>
              <button type="button" onClick={() => setSelectedAppt(null)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 dark:bg-slate-800/50 p-3.5 rounded-xl">
              <div>
                <span className="text-slate-400 block text-[11px]">Data e Horário</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {formatDateBr(selectedAppt.date)} · {selectedAppt.startTime}–{selectedAppt.endTime}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block text-[11px]">Serviço</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {selectedAppt.serviceName} ({selectedAppt.durationMinutes} min)
                </span>
              </div>
              <div>
                <span className="text-slate-400 block text-[11px]">Profissional</span>
                <span className="font-medium">{selectedAppt.professionalName || 'Equipe'}</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[11px]">Unidade</span>
                <span className="font-medium">{selectedAppt.unitName || 'Matriz'}</span>
              </div>
              <div className="col-span-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-slate-400 block text-[11px]">Agendado em</span>
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                    {selectedAppt.createdAt
                      ? new Date(selectedAppt.createdAt).toLocaleString('pt-BR', {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '—'}
                  </span>
                </div>
                {selectedAppt.updatedAt &&
                  selectedAppt.createdAt &&
                  Math.abs(
                    new Date(selectedAppt.updatedAt).getTime() -
                      new Date(selectedAppt.createdAt).getTime()
                  ) > 60000 && (
                    <div className="text-right">
                      <span className="text-slate-400 block text-[11px]">Última alteração</span>
                      <span className="font-mono text-slate-600 dark:text-slate-300">
                        {new Date(selectedAppt.updatedAt).toLocaleString('pt-BR', {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  )}
              </div>
            </div>

            {selectedAppt.protocolCode && (
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/30 text-xs">
                <div>
                  <span className="font-mono font-bold text-indigo-700 dark:text-indigo-300">
                    {selectedAppt.protocolCode}
                  </span>
                  <span className="text-slate-600 dark:text-slate-300 ml-2">
                    {selectedAppt.requiresInPersonQuote
                      ? 'Orçamento presencial (sob consulta)'
                      : selectedAppt.protocolNegotiatedAmount
                        ? `Negociado: ${formatBRL(selectedAppt.protocolNegotiatedAmount)}`
                        : 'Protocolo vinculado'}
                    {selectedAppt.protocolAmountReceived
                      ? ` · Recebido: ${formatBRL(selectedAppt.protocolAmountReceived)}`
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedAppt(null);
                    setActiveScreen('billing');
                  }}
                  className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Atualizar orçamento/recebimento →
                </button>
              </div>
            )}

            {selectedAppt.notes && (
              <div className="text-xs">
                <span className="font-semibold text-slate-500 block mb-0.5">Observações:</span>
                <p className="text-slate-700 dark:text-slate-300">{selectedAppt.notes}</p>
              </div>
            )}

            {selectedAppt.internalNotes && (
              <div className="text-xs p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50">
                <span className="font-semibold text-amber-800 dark:text-amber-300 block mb-0.5">
                  Nota Interna:
                </span>
                <p className="text-amber-900 dark:text-amber-200 whitespace-pre-line">
                  {selectedAppt.internalNotes}
                </p>
              </div>
            )}

            {/* Quick Status Switch (Attendance & Proactive AI triggers) */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-500">
                Registrar Comparecimento / Status:
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(['CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] as AppointmentStatus[]).map(
                  (st) => {
                    const customLabel =
                      st === 'COMPLETED'
                        ? 'Compareceu (Concluído)'
                        : st === 'NO_SHOW'
                          ? 'Não Compareceu (Falta)'
                          : STATUS_META[st].label;
                    return (
                      <button
                        key={st}
                        type="button"
                        onClick={() => handleQuickStatus(selectedAppt, st)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                          selectedAppt.status === st
                            ? STATUS_META[st].badgeClass
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {customLabel}
                      </button>
                    );
                  }
                )}
              </div>
              {(config?.aiProactiveFeedback || config?.aiProactiveNoShowRecovery) && (
                <p className="text-[11px] text-indigo-600 dark:text-indigo-400">
                  {config?.aiProactiveFeedback &&
                    '• Marcar Compareceu aciona pedido de feedback pela IA. '}
                  {config?.aiProactiveNoShowRecovery &&
                    '• Marcar Não Compareceu aciona convite educado de reagendamento pela IA.'}
                </p>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openEditModal(selectedAppt)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Editar / Reagendar
                </button>
                {selectedAppt.contactId && (
                  <button
                    type="button"
                    onClick={() => {
                      openContactInChat(selectedAppt.contactId!);
                      setSelectedAppt(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    Abrir Chat
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {selectedAppt.status !== 'CANCELLED' &&
                  selectedAppt.status !== 'COMPLETED' &&
                  selectedAppt.clientPhone && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const res = await api.sendManualAppointmentReminder(selectedAppt.id);
                          notify(
                            res.sent ? 'ok' : 'err',
                            res.sent
                              ? 'Lembrete de confirmação (1/2/3) enviado via WhatsApp!'
                              : res.errorMessage ||
                                  'Lembrete registrado (verifique se o WhatsApp está conectado).'
                          );
                        } catch (err: any) {
                          notify('err', err?.message || 'Erro ao enviar lembrete.');
                        }
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-xs font-semibold"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      Enviar Lembrete
                    </button>
                  )}
                {selectedAppt.status !== 'CANCELLED' && (
                  <button
                    type="button"
                    onClick={() => handleCancelAppt(selectedAppt)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-amber-300 text-amber-700 dark:text-amber-300 hover:bg-amber-50 text-xs font-semibold"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Cancelar
                  </button>
                )}
                {canManageConfig && (
                  <button
                    type="button"
                    onClick={() => setDeleteConfirmAppt(selectedAppt)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Excluir
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: DELETE CONFIRMATION (Audited Soft-Delete)                  */}
      {/* ================================================================= */}
      {deleteConfirmAppt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70"
          onClick={() => setDeleteConfirmAppt(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 text-rose-600">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-sm font-bold">Confirmar Exclusão do Compromisso</h3>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Deseja excluir o compromisso de <strong>{deleteConfirmAppt.clientName}</strong> (
              {deleteConfirmAppt.serviceName} em {formatDateBr(deleteConfirmAppt.date)} às{' '}
              {deleteConfirmAppt.startTime})? O horário será liberado imediatamente e a exclusão
              ficará registrada na <strong>Auditoria LGPD</strong>.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmAppt(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                Voltar
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
              >
                Confirmar Exclusão
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
