import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { GeneratedArtifact } from '../infraGenerator';

interface CodeViewerProps {
  artifact: GeneratedArtifact;
  disabledExport?: boolean;
}

export function triggerTextDownload(filename: string, content: string): void {
  // Enforce Unix LF line endings for Raspberry Pi OS scripts and systemd units
  const normalized = content.replace(/\r\n/g, '\n');
  const blob = new Blob([normalized], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function CodeViewer({ artifact, disabledExport = false }: CodeViewerProps) {
  const [copied, setCopied] = useState(false);

  const lines = artifact.content.replace(/\n$/, '').split('\n');

  const handleCopy = async () => {
    const normalized = artifact.content.replace(/\r\n/g, '\n');
    try {
      await navigator.clipboard.writeText(normalized);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = normalized;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <article className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h3 className="font-display text-base font-semibold text-slate-950 truncate">
            {artifact.title}
          </h3>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
            <span className="text-slate-700 break-all">{artifact.targetPath}</span>
            <span aria-hidden="true">·</span>
            <span>chmod {artifact.permissions}</span>
            <span aria-hidden="true">·</span>
            <span>{artifact.owner}</span>
            <span aria-hidden="true">·</span>
            <span>{lines.length} linii</span>
          </div>
          <p className="text-xs text-slate-600 pt-0.5">{artifact.summary}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                <span className="text-[#16A34A]">Copiat</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copiază</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={disabledExport}
            onClick={() => triggerTextDownload(artifact.filename, artifact.content)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Descarcă</span>
          </button>
        </div>
      </div>

      <div className="bg-[#0F172A] text-[#F1F5F9] overflow-x-auto">
        <pre className="py-4 px-5 text-[13px] leading-6 font-mono">
          <code>
            {lines.map((line, idx) => (
              <div key={idx} className="table-row">
                <span
                  aria-hidden="true"
                  className="table-cell select-none pr-5 text-right text-slate-500 tabular-nums w-10"
                >
                  {idx + 1}
                </span>
                <span className="table-cell whitespace-pre">{line || ' '}</span>
              </div>
            ))}
          </code>
        </pre>
      </div>
    </article>
  );
}
