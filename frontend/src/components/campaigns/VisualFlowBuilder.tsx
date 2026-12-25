import React, { useMemo, useRef, useState } from 'react';
import {
  Bot,
  Clock,
  Copy,
  GitBranch,
  Link2,
  Play,
  Plus,
  Save,
  Trash2,
  Zap,
  Send,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { WhatsAppPreviewCard } from './WhatsAppPreviewCard';

export interface FlowNode {
  id: string;
  type: 'TRIGGER' | 'CONDITION' | 'DELAY' | 'ACTION' | 'AI_AGENT';
  label: string;
  x: number;
  y: number;
  config: Record<string, any>;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  branch?: 'default' | 'true' | 'false';
  label?: string;
}

const NODE_STYLES: Record<
  FlowNode['type'],
  { bg: string; border: string; badge: string; title: string; icon: React.ComponentType<{ className?: string }> }
> = {
  TRIGGER: {
    bg: 'bg-indigo-50/90 dark:bg-indigo-950/60',
    border: 'border-indigo-300 dark:border-indigo-700',
    badge: 'bg-indigo-600 text-white',
    title: 'Gatilho',
    icon: Zap,
  },
  CONDITION: {
    bg: 'bg-amber-50/90 dark:bg-amber-950/50',
    border: 'border-amber-300 dark:border-amber-700',
    badge: 'bg-amber-500 text-white',
    title: 'Condição E/OU',
    icon: GitBranch,
  },
  DELAY: {
    bg: 'bg-sky-50/90 dark:bg-sky-950/50',
    border: 'border-sky-300 dark:border-sky-700',
    badge: 'bg-sky-600 text-white',
    title: 'Aguardar',
    icon: Clock,
  },
  ACTION: {
    bg: 'bg-emerald-50/90 dark:bg-emerald-950/50',
    border: 'border-emerald-300 dark:border-emerald-700',
    badge: 'bg-emerald-600 text-white',
    title: 'Ação',
    icon: Send,
  },
  AI_AGENT: {
    bg: 'bg-purple-50/90 dark:bg-purple-950/50',
    border: 'border-purple-300 dark:border-purple-700',
    badge: 'bg-purple-600 text-white',
    title: 'Agente IA',
    icon: Bot,
  },
};

const TRIGGER_OPTIONS = [
  { value: 'LEAD_CREATED', label: 'Novo lead recebido' },
  { value: 'CONTACT_CREATED', label: 'Novo contato cadastrado' },
  { value: 'MESSAGE_RECEIVED', label: 'Mensagem recebida' },
  { value: 'PURCHASE_COMPLETED', label: 'Compra realizada' },
  { value: 'ORDER_COMPLETED', label: 'Pedido concluído' },
  { value: 'PAYMENT_CONFIRMED', label: 'Pagamento confirmado' },
  { value: 'APPOINTMENT_CREATED', label: 'Agendamento realizado' },
  { value: 'CONTACT_BIRTHDAY', label: 'Aniversário do cliente' },
  { value: 'CONTACT_INACTIVE', label: 'Cliente inativo' },
  { value: 'DEAL_ABANDONED', label: 'Negociação abandonada' },
  { value: 'CRM_STAGE_CHANGED', label: 'Alteração de etapa no CRM' },
  { value: 'TAG_CHANGED', label: 'Adição/remoção de etiqueta' },
  { value: 'REFERRAL_COMPLETED', label: 'Indicação realizada' },
  { value: 'SCHEDULED_DATETIME', label: 'Data/horário programado' },
];

const ACTION_OPTIONS = [
  { value: 'SEND_WHATSAPP_TEXT', label: 'Enviar mensagem WhatsApp' },
  { value: 'SEND_WHATSAPP_MEDIA', label: 'Enviar imagem/banner/vídeo/doc' },
  { value: 'SEND_EMAIL', label: 'Enviar e-mail (Resend / Sandbox)' },
  { value: 'GENERATE_REFERRAL_LINK', label: 'Gerar link de indicação' },
  { value: 'GENERATE_COUPON', label: 'Gerar cupom ou benefício' },
  { value: 'ADD_REMOVE_TAG', label: 'Adicionar/remover etiqueta' },
  { value: 'UPDATE_CRM_STAGE', label: 'Alterar etapa no CRM' },
  { value: 'CREATE_DEAL', label: 'Registrar oportunidade comercial' },
  { value: 'CREATE_TASK', label: 'Criar tarefa para atendente' },
  { value: 'GENERATE_PIX', label: 'Gerar cobrança Pix' },
  { value: 'HANDOFF_HUMAN', label: 'Transferir para humano' },
  { value: 'NOTIFY_MANAGER', label: 'Notificar gestor' },
  { value: 'END_OR_JUMP_AUTOMATION', label: 'Direcionar para outra automação' },
];

interface VisualFlowBuilderProps {
  companyName: string;
  campaignName: string;
  onCampaignNameChange: (name: string) => void;
  nodes: FlowNode[];
  edges: FlowEdge[];
  onChange: (nodes: FlowNode[], edges: FlowEdge[]) => void;
  onSave: () => Promise<void>;
  onSimulate: () => Promise<void>;
  saving?: boolean;
  simulationResult?: {
    ok: boolean;
    error?: string;
    contactName?: string;
    steps: Array<{ step: number; nodeId: string; type: string; label: string; status: string; preview: string }>;
  } | null;
}

export function VisualFlowBuilder({
  companyName,
  campaignName,
  onCampaignNameChange,
  nodes,
  edges,
  onChange,
  onSave,
  onSimulate,
  saving = false,
  simulationResult,
}: VisualFlowBuilderProps) {
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.id || null);
  const [connectFrom, setConnectFrom] = useState<{ id: string; branch: 'default' | 'true' | 'false' } | null>(null);
  const dragRef = useRef<{ id: string; offsetX: number; offsetY: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  const selectedNode = useMemo(() => nodes.find((n) => n.id === selectedId) || null, [nodes, selectedId]);

  const addNode = (type: FlowNode['type']) => {
    const id = `n_${Date.now().toString(36)}`;
    const maxX = nodes.reduce((m, n) => Math.max(m, n.x), 40);
    const defaults: Record<FlowNode['type'], { label: string; config: Record<string, any> }> = {
      TRIGGER: { label: 'Novo Gatilho', config: { triggerType: 'PURCHASE_COMPLETED' } },
      CONDITION: {
        label: 'Condição E/OU',
        config: { operator: 'AND', rules: [{ field: 'marketingOptIn', op: 'eq', value: true }] },
      },
      DELAY: { label: 'Aguardar 24h', config: { amount: 24, unit: 'hours' } },
      ACTION: {
        label: 'Enviar WhatsApp',
        config: { actionType: 'SEND_WHATSAPP_TEXT', message: 'Oi {{nome}}! Mensagem da *{{empresa}}*.' },
      },
      AI_AGENT: {
        label: 'Acionar Clara IA',
        config: { promptHint: 'Converse de forma consultiva dentro das regras comerciais.' },
      },
    };
    const nextNode: FlowNode = {
      id,
      type,
      label: defaults[type].label,
      x: Math.min(maxX + 240, 1280),
      y: 120 + ((nodes.length * 40) % 160),
      config: defaults[type].config,
    };
    const nextEdges = [...edges];
    if (selectedId && type !== 'TRIGGER') {
      nextEdges.push({ id: `e_${Date.now().toString(36)}`, source: selectedId, target: id, branch: 'default' });
    }
    onChange([...nodes, nextNode], nextEdges);
    setSelectedId(id);
  };

  const duplicateSelected = () => {
    if (!selectedNode) return;
    const copy: FlowNode = {
      ...selectedNode,
      id: `n_${Date.now().toString(36)}`,
      label: `${selectedNode.label} (cópia)`,
      x: selectedNode.x + 40,
      y: selectedNode.y + 80,
      config: JSON.parse(JSON.stringify(selectedNode.config)),
    };
    onChange([...nodes, copy], edges);
    setSelectedId(copy.id);
  };

  const deleteSelected = () => {
    if (!selectedId) return;
    onChange(
      nodes.filter((n) => n.id !== selectedId),
      edges.filter((e) => e.source !== selectedId && e.target !== selectedId)
    );
    setSelectedId(null);
  };

  const updateSelectedNode = (patch: Partial<FlowNode>) => {
    if (!selectedId) return;
    onChange(
      nodes.map((n) => (n.id === selectedId ? { ...n, ...patch } : n)),
      edges
    );
  };

  const updateSelectedConfig = (configPatch: Record<string, any>) => {
    if (!selectedNode) return;
    updateSelectedNode({ config: { ...selectedNode.config, ...configPatch } });
  };

  const handleCanvasMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = Math.max(16, e.clientX - rect.left + canvasRef.current.scrollLeft - dragRef.current.offsetX);
    const y = Math.max(16, e.clientY - rect.top + canvasRef.current.scrollTop - dragRef.current.offsetY);
    onChange(
      nodes.map((n) => (n.id === dragRef.current?.id ? { ...n, x: Math.round(x), y: Math.round(y) } : n)),
      edges
    );
  };

  const handleConnectClick = (targetId: string) => {
    if (!connectFrom || connectFrom.id === targetId) {
      setConnectFrom(null);
      return;
    }
    const exists = edges.some(
      (e) => e.source === connectFrom.id && e.target === targetId && (e.branch || 'default') === connectFrom.branch
    );
    if (!exists) {
      onChange(nodes, [
        ...edges,
        {
          id: `e_${Date.now().toString(36)}`,
          source: connectFrom.id,
          target: targetId,
          branch: connectFrom.branch,
          label: connectFrom.branch === 'true' ? 'Sim' : connectFrom.branch === 'false' ? 'Não' : undefined,
        },
      ]);
    }
    setConnectFrom(null);
  };

  const removeEdge = (edgeId: string) => {
    onChange(
      nodes,
      edges.filter((e) => e.id !== edgeId)
    );
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={campaignName}
            onChange={(e) => onCampaignNameChange(e.target.value)}
            placeholder="Nome da campanha / automação..."
            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs font-semibold min-w-[220px]"
          />
          <div className="h-5 w-px bg-slate-200 dark:bg-slate-700 hidden sm:block" />
          {(['TRIGGER', 'CONDITION', 'DELAY', 'ACTION', 'AI_AGENT'] as FlowNode['type'][]).map((t) => {
            const meta = NODE_STYLES[t];
            const Icon = meta.icon;
            return (
              <button
                key={t}
                type="button"
                onClick={() => addNode(t)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-[11px] font-medium text-slate-700 dark:text-slate-200 transition"
              >
                <Plus className="w-3 h-3 text-indigo-500" />
                <Icon className="w-3.5 h-3.5" />
                {meta.title}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onSimulate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-xs font-semibold hover:bg-amber-100 transition"
          >
            <Play className="w-3.5 h-3.5" />
            Simular Fluxo
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Salvando...' : 'Salvar Fluxo'}
          </button>
        </div>
      </div>

      {connectFrom && (
        <div className="px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-700 dark:text-indigo-200 flex items-center justify-between">
          <span>Clique no bloco de destino para conectar (ramo: <strong>{connectFrom.branch}</strong>).</span>
          <button type="button" onClick={() => setConnectFrom(null)} className="underline font-semibold">
            Cancelar
          </button>
        </div>
      )}

      {/* Main Canvas + Inspector */}
      <div className="xl:hidden text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between px-1">
        <span>Arraste horizontalmente o quadro abaixo para ver e editar todos os blocos.</span>
        <span className="font-semibold text-indigo-600 dark:text-indigo-400">{nodes.length} blocos</span>
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div
          ref={canvasRef}
          onMouseMove={handleCanvasMouseMove}
          onMouseUp={() => {
            dragRef.current = null;
          }}
          onMouseLeave={() => {
            dragRef.current = null;
          }}
          className="xl:col-span-8 relative h-[380px] sm:h-[470px] w-full max-w-full overflow-x-auto overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] dark:bg-[radial-gradient(#334155_1px,transparent_1px)] [background-size:18px_18px] bg-slate-50/70 dark:bg-slate-950"
        >
          <div className="relative min-w-[1550px] min-h-[440px]">
            {/* SVG Edges */}
            <svg className="absolute inset-0 w-full h-full pointer-events-none">
              <defs>
                <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#6366f1" />
                </marker>
              </defs>
              {edges.map((edge) => {
                const src = nodes.find((n) => n.id === edge.source);
                const tgt = nodes.find((n) => n.id === edge.target);
                if (!src || !tgt) return null;
                const x1 = src.x + 210;
                const y1 = src.y + 42;
                const x2 = tgt.x;
                const y2 = tgt.y + 42;
                const cx = (x1 + x2) / 2;
                const stroke =
                  edge.branch === 'true' ? '#10b981' : edge.branch === 'false' ? '#ef4444' : '#6366f1';
                return (
                  <g key={edge.id}>
                    <path
                      d={`M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`}
                      fill="none"
                      stroke={stroke}
                      strokeWidth="2.2"
                      markerEnd="url(#arrow)"
                    />
                    {edge.label && (
                      <text
                        x={cx}
                        y={(y1 + y2) / 2 - 6}
                        textAnchor="middle"
                        className="text-[10px] font-bold fill-slate-700 dark:fill-slate-200"
                      >
                        {edge.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* Draggable Nodes */}
            {nodes.map((node) => {
              const meta = NODE_STYLES[node.type];
              const Icon = meta.icon;
              const isSelected = node.id === selectedId;
              return (
                <div
                  key={node.id}
                  style={{ left: node.x, top: node.y }}
                  onMouseDown={(e) => {
                    if (connectFrom) {
                      e.stopPropagation();
                      handleConnectClick(node.id);
                      return;
                    }
                    setSelectedId(node.id);
                    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
                    dragRef.current = { id: node.id, offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top };
                  }}
                  className={`absolute w-[210px] rounded-xl border-2 p-2.5 shadow-sm cursor-grab active:cursor-grabbing select-none transition ${meta.bg} ${
                    isSelected ? 'border-indigo-600 ring-2 ring-indigo-500/30 shadow-md' : meta.border
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5 mb-1">
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold ${meta.badge}`}>
                      <Icon className="w-2.5 h-2.5" />
                      {meta.title}
                    </span>
                    <button
                      type="button"
                      title="Conectar a outro bloco"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConnectFrom({ id: node.id, branch: node.type === 'CONDITION' ? 'true' : 'default' });
                      }}
                      className="p-1 rounded hover:bg-white/70 dark:hover:bg-slate-800 text-slate-500"
                    >
                      <Link2 className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{node.label}</div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {node.type === 'TRIGGER' && (node.config?.triggerType || 'Evento')}
                    {node.type === 'DELAY' && `${node.config?.amount ?? 1} ${node.config?.unit || 'hours'}`}
                    {node.type === 'CONDITION' && `Operador ${node.config?.operator || 'AND'}`}
                    {node.type === 'ACTION' && (node.config?.actionType || 'Ação')}
                    {node.type === 'AI_AGENT' && 'Dentro da política comercial'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Inspector */}
        <div className="xl:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 overflow-y-auto max-h-[470px]">
          {!selectedNode ? (
            <div className="text-xs text-slate-500 text-center py-10">
              Selecione um bloco no canvas para editar suas propriedades, duplicar ou conectar.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 dark:text-white">
                  Inspector · {NODE_STYLES[selectedNode.type].title}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={duplicateSelected}
                    title="Duplicar bloco"
                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={deleteSelected}
                    title="Remover bloco"
                    className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Título do Bloco</label>
                <input
                  value={selectedNode.label}
                  onChange={(e) => updateSelectedNode({ label: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>

              {selectedNode.type === 'TRIGGER' && (
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Evento Gatilho</label>
                  <select
                    value={selectedNode.config?.triggerType || 'LEAD_CREATED'}
                    onChange={(e) => updateSelectedConfig({ triggerType: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                  >
                    {TRIGGER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {selectedNode.type === 'DELAY' && (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Quantidade</label>
                    <input
                      type="number"
                      min={1}
                      value={selectedNode.config?.amount ?? 24}
                      onChange={(e) => updateSelectedConfig({ amount: Number(e.target.value) })}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Unidade</label>
                    <select
                      value={selectedNode.config?.unit || 'hours'}
                      onChange={(e) => updateSelectedConfig({ unit: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                    >
                      <option value="minutes">Minutos</option>
                      <option value="hours">Horas</option>
                      <option value="days">Dias</option>
                    </select>
                  </div>
                </div>
              )}

              {selectedNode.type === 'CONDITION' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Operador Lógico</label>
                    <select
                      value={selectedNode.config?.operator || 'AND'}
                      onChange={(e) => updateSelectedConfig({ operator: e.target.value })}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs"
                    >
                      <option value="AND">E (todas verdadeiras)</option>
                      <option value="OR">OU (ao menos uma)</option>
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setConnectFrom({ id: selectedNode.id, branch: 'true' })}
                      className="flex-1 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold border border-emerald-200 dark:border-emerald-800"
                    >
                      Conectar ramo SIM
                    </button>
                    <button
                      type="button"
                      onClick={() => setConnectFrom({ id: selectedNode.id, branch: 'false' })}
                      className="flex-1 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-[11px] font-semibold border border-rose-200 dark:border-rose-800"
                    >
                      Conectar ramo NÃO
                    </button>
                  </div>
                </div>
              )}

              {selectedNode.type === 'ACTION' && (
                <div className="space-y-2.5">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Tipo de Ação</label>
                    <select
                      value={selectedNode.config?.actionType || 'SEND_WHATSAPP_TEXT'}
                      onChange={(e) => updateSelectedConfig({ actionType: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                    >
                      {ACTION_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedNode.config?.actionType === 'SEND_EMAIL' && (
                    <>
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          Assunto do E-mail
                        </label>
                        <input
                          value={selectedNode.config?.subject || ''}
                          onChange={(e) => updateSelectedConfig({ subject: e.target.value })}
                          placeholder="Ex.: Novidade especial de {{empresa}} para {{nome}}"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          Corpo do E-mail (variáveis: {'{{nome}}'}, {'{{empresa}}'}, {'{{codigo_cupom}}'})
                        </label>
                        <textarea
                          rows={4}
                          value={selectedNode.config?.message || ''}
                          onChange={(e) => updateSelectedConfig({ message: e.target.value })}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    </>
                  )}

                  {(selectedNode.config?.actionType === 'SEND_WHATSAPP_TEXT' ||
                    selectedNode.config?.actionType === 'SEND_WHATSAPP_MEDIA') && (
                    <>
                      {selectedNode.config?.actionType === 'SEND_WHATSAPP_MEDIA' && (
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">URL da Mídia (Banner/Vídeo/Doc)</label>
                          <input
                            value={selectedNode.config?.mediaUrl || ''}
                            onChange={(e) => updateSelectedConfig({ mediaUrl: e.target.value })}
                            placeholder="https://..."
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                          />
                        </div>
                      )}
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          Mensagem (use {'{{nome}}'}, {'{{empresa}}'}, {'{{link_indicacao}}'}, {'{{codigo_cupom}}'})
                        </label>
                        <textarea
                          rows={4}
                          value={selectedNode.config?.message || ''}
                          onChange={(e) => updateSelectedConfig({ message: e.target.value })}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <WhatsAppPreviewCard
                        companyName={companyName}
                        message={selectedNode.config?.message || ''}
                        mediaType={
                          selectedNode.config?.actionType === 'SEND_WHATSAPP_MEDIA'
                            ? selectedNode.config?.mediaType || 'image'
                            : 'none'
                        }
                        mediaUrl={selectedNode.config?.mediaUrl}
                      />
                    </>
                  )}
                </div>
              )}

              {selectedNode.type === 'AI_AGENT' && (
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Orientação para o Agente de IA (respeita limites do backend)
                  </label>
                  <textarea
                    rows={3}
                    value={selectedNode.config?.promptHint || ''}
                    onChange={(e) => updateSelectedConfig({ promptHint: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                  />
                </div>
              )}

              {/* Outgoing Connections */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                <span className="text-[11px] font-semibold text-slate-500">Conexões saindo deste bloco</span>
                {edges.filter((e) => e.source === selectedNode.id).length === 0 ? (
                  <p className="text-[11px] text-slate-400">Nenhuma conexão ainda.</p>
                ) : (
                  edges
                    .filter((e) => e.source === selectedNode.id)
                    .map((e) => {
                      const tgt = nodes.find((n) => n.id === e.target);
                      return (
                        <div
                          key={e.id}
                          className="flex items-center justify-between text-[11px] bg-slate-50 dark:bg-slate-800/60 px-2 py-1 rounded"
                        >
                          <span>
                            → <strong>{tgt?.label || e.target}</strong> {e.label ? `(${e.label})` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeEdge(e.id)}
                            className="text-rose-500 hover:underline"
                          >
                            remover
                          </button>
                        </div>
                      );
                    })
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Simulation Dry-Run Result */}
      {simulationResult && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-bold">
            {simulationResult.ok ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                <span className="text-emerald-700 dark:text-emerald-400">
                  Simulação concluída ({simulationResult.steps.length} etapas · contato: {simulationResult.contactName})
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 text-rose-500" />
                <span className="text-rose-600">{simulationResult.error}</span>
              </>
            )}
          </div>
          {simulationResult.steps.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {simulationResult.steps.map((s) => (
                <div
                  key={s.step}
                  className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs space-y-1"
                >
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {s.step}. {s.label}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                    {s.preview}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
