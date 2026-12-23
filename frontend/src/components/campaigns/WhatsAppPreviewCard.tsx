import React from 'react';
import { CheckCheck, FileText, Image as ImageIcon, Play } from 'lucide-react';

interface WhatsAppPreviewCardProps {
  companyName: string;
  message: string;
  mediaType?: 'none' | 'image' | 'video' | 'document';
  mediaUrl?: string;
  buttons?: string[];
  sampleVars?: Record<string, string>;
}

function interpolatePreview(text: string, vars: Record<string, string>) {
  return (text || '').replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, k) => vars[k] ?? `{{${k}}}`);
}

export function WhatsAppPreviewCard({
  companyName,
  message,
  mediaType = 'none',
  mediaUrl,
  buttons = [],
  sampleVars = {},
}: WhatsAppPreviewCardProps) {
  const mergedVars: Record<string, string> = {
    nome: 'Marina Silva',
    empresa: companyName || 'Sua Empresa',
    produto: 'Óculos Multifocal',
    desconto: '10%',
    beneficio: 'Armação Gratuita',
    validade: '30/12/2026',
    link_indicacao: 'https://foclient.app/?ref=IND-8A9F2C',
    codigo_indicacao: 'IND-8A9F2C',
    codigo_cupom: 'FC-VIP10',
    ...sampleVars,
  };

  const rendered = interpolatePreview(message, mergedVars);

  return (
    <div className="rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-700 shadow-sm bg-[#efeae2] dark:bg-slate-950">
      {/* WhatsApp Header */}
      <div className="bg-[#075e54] text-white px-3.5 py-2.5 flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-full bg-emerald-400/20 border border-white/30 flex items-center justify-center text-xs font-bold">
          {(companyName || 'FC').slice(0, 2).toUpperCase()}
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold truncate">{companyName || 'FOCLIENT Business'}</div>
          <div className="text-[10px] text-emerald-100/90">Conta comercial · online</div>
        </div>
      </div>

      {/* Chat Body */}
      <div className="p-3.5 min-h-[210px] flex flex-col justify-end">
        <div className="max-w-[92%] self-start rounded-xl rounded-tl-xs bg-white dark:bg-slate-900 shadow-xs border border-black/5 overflow-hidden">
          {mediaType === 'image' && (
            <div className="bg-slate-100 dark:bg-slate-800 relative">
              {mediaUrl ? (
                <img
                  src={mediaUrl}
                  alt="Preview da mídia"
                  className="w-full max-h-44 object-cover"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = 'none';
                  }}
                />
              ) : (
                <div className="h-32 flex flex-col items-center justify-center text-slate-400 text-xs gap-1">
                  <ImageIcon className="w-6 h-6" />
                  <span>Banner / Imagem promocional</span>
                </div>
              )}
            </div>
          )}

          {mediaType === 'video' && (
            <div className="h-32 bg-slate-900 text-white flex flex-col items-center justify-center gap-1.5 text-xs">
              <div className="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
                <Play className="w-4 h-4 fill-white" />
              </div>
              <span className="text-[11px] text-slate-300 truncate max-w-[200px]">
                {mediaUrl || 'Vídeo promocional (.mp4)'}
              </span>
            </div>
          )}

          {mediaType === 'document' && (
            <div className="m-2 p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
              <FileText className="w-5 h-5 text-indigo-500 shrink-0" />
              <span className="truncate">{mediaUrl || 'Documento anexo.pdf'}</span>
            </div>
          )}

          <div className="px-3 py-2 text-xs text-slate-800 dark:text-slate-100 whitespace-pre-wrap leading-relaxed">
            {rendered || 'Digite sua mensagem para visualizar aqui...'}
          </div>

          <div className="px-3 pb-1.5 flex items-center justify-end gap-1 text-[10px] text-slate-400">
            <span>14:32</span>
            <CheckCheck className="w-3.5 h-3.5 text-sky-500" />
          </div>

          {buttons.filter(Boolean).length > 0 && (
            <div className="border-t border-slate-100 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
              {buttons.filter(Boolean).map((btn, idx) => (
                <div
                  key={idx}
                  className="py-2 px-3 text-center text-xs font-medium text-[#00a884] hover:bg-slate-50 dark:hover:bg-slate-800/50"
                >
                  {btn}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
