import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, X, AlertTriangle, CheckCircle2, Info } from 'lucide-react';

export interface ToastAction { label: string; onClick: () => void; }
interface ToastItem { id: number; kind: 'ok' | 'err' | 'info'; text: string; action?: ToastAction; }
export interface ConfirmOptions { title: string; description?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; }
interface UiContextValue {
  toast: { ok: (t: string, a?: ToastAction) => void; err: (t: string) => void; info: (t: string, a?: ToastAction) => void };
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

const UiContext = createContext<UiContextValue | null>(null);
export const useToast = (): UiContextValue => useContext(UiContext) ?? {
  toast: { ok: () => {}, err: () => {}, info: () => {} },
  confirm: async (o) => window.confirm(`${o.title}${o.description ? `\n${o.description}` : ''}`),
};

const modalStack: symbol[] = [];
let savedBodyOverflow = '';
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timers = useRef<Map<number, number>>(new Map());
  const nextId = useRef(1);
  const [confirmReq, setConfirmReq] = useState<{ opts: ConfirmOptions; resolve: (v: boolean) => void } | null>(null);

  const dismiss = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t) { window.clearTimeout(t); timers.current.delete(id); }
    setToasts((p) => p.filter((x) => x.id !== id));
  }, []);

  const push = useCallback((kind: 'ok' | 'err' | 'info', text: string, action?: ToastAction) => {
    const id = nextId.current++;
    setToasts((p) => [...p.slice(-2), { id, kind, text, action }]);
    timers.current.set(id, window.setTimeout(() => dismiss(id), kind === 'err' || action ? 4800 : 3200));
  }, [dismiss]);

  useEffect(() => () => { timers.current.forEach((t) => window.clearTimeout(t)); timers.current.clear(); }, []);

  const confirm = useCallback((opts: ConfirmOptions) => new Promise<boolean>((resolve) => {
    setConfirmReq((prev) => { prev?.resolve(false); return { opts, resolve }; });
  }), []);
  const settle = useCallback((v: boolean) => setConfirmReq((cur) => { cur?.resolve(v); return null; }), []);
  const value = useMemo<UiContextValue>(() => ({
    toast: { ok: (t, a) => push('ok', t, a), err: (t) => push('err', t), info: (t, a) => push('info', t, a) }, confirm,
  }), [push, confirm]);

  return (
    <UiContext.Provider value={value}>
      {children}
      {toasts.length > 0 && (
        <div aria-live="polite" className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-[60] flex flex-col items-center gap-2 w-[calc(100%-2rem)] max-w-md pointer-events-none">
          {toasts.map((t) => (
            <div
              key={t.id}
              role={t.kind === 'err' ? 'alert' : 'status'}
              className="pointer-events-auto w-full sm:w-auto cv-glass px-4 py-2.5 text-xs flex items-center gap-2.5 text-ink"
            >
              {t.kind === 'err' ? (
                <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
              ) : t.kind === 'ok' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              ) : (
                <Info className="w-3.5 h-3.5 text-ink-2 shrink-0" />
              )}
              <span className="flex-1 leading-snug">{t.text}</span>
              {t.action && (
                <button
                  type="button"
                  onClick={() => { t.action?.onClick(); dismiss(t.id); }}
                  className="font-medium underline underline-offset-4 hover:opacity-80 shrink-0 px-1"
                >
                  {t.action.label}
                </button>
              )}
              <button type="button" aria-label="关闭提示" onClick={() => dismiss(t.id)} className="p-1 text-ink-3 hover:text-ink shrink-0">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(confirmReq)}
        title={confirmReq?.opts.title || ''}
        description={confirmReq?.opts.description}
        confirmLabel={confirmReq?.opts.confirmLabel}
        cancelLabel={confirmReq?.opts.cancelLabel}
        danger={confirmReq?.opts.danger}
        onConfirm={() => settle(true)}
        onCancel={() => settle(false)}
      />
    </UiContext.Provider>
  );
};

const MAX_W = { sm: 'max-w-sm', md: 'max-w-md', lg: 'max-w-lg', xl: 'max-w-xl', '2xl': 'max-w-2xl', '3xl': 'max-w-3xl' } as const;
export interface ModalProps { open: boolean; onClose: () => void; title?: React.ReactNode; subtitle?: React.ReactNode; maxWidth?: keyof typeof MAX_W; bareHeader?: boolean; zIndexClass?: string; children: React.ReactNode; }

export const Modal: React.FC<ModalProps> = ({ open, onClose, title, subtitle, maxWidth = 'lg', bareHeader = false, zIndexClass = 'z-50', children }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const token = Symbol(), prevFocus = document.activeElement as HTMLElement | null;
    if (modalStack.length === 0) { savedBodyOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; }
    modalStack.push(token);
    const frame = window.requestAnimationFrame(() => {
      const p = panelRef.current;
      if (p && !p.contains(document.activeElement)) (p.querySelector<HTMLElement>(FOCUSABLE) ?? p).focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== token) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      if (e.key === 'Tab' && panelRef.current) {
        const els = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (!els.length) return;
        const first = els[0], last = els[els.length - 1];
        if (e.shiftKey && (document.activeElement === first || !panelRef.current.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(frame); window.removeEventListener('keydown', onKey);
      const i = modalStack.indexOf(token); if (i >= 0) modalStack.splice(i, 1);
      if (modalStack.length === 0) document.body.style.overflow = savedBodyOverflow;
      prevFocus?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true" onClick={onClose} className={`fixed inset-0 ${zIndexClass} flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-5`}>
      <div ref={panelRef} tabIndex={-1} onClick={(e) => e.stopPropagation()} className={`w-full ${MAX_W[maxWidth]} max-h-[92dvh] cv-glass overflow-hidden flex flex-col focus:outline-none`}>
        {!bareHeader && (title || subtitle) && (
          <div className="flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-hairline shrink-0">
            <div className="min-w-0">
              {title && <h2 className="text-base font-semibold tracking-tight text-ink">{title}</h2>}
              {subtitle && <p className="text-xs text-ink-2 mt-0.5 truncate">{subtitle}</p>}
            </div>
            <button type="button" aria-label="关闭" onClick={onClose} className="icon-btn w-8 h-8 -mr-1 shrink-0"><X className="w-4 h-4" /></button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
};

export interface ConfirmDialogProps { open: boolean; title: string; description?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onCancel: () => void; }
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({ open, title, description, confirmLabel = '确认', cancelLabel = '取消', danger = false, busy = false, onConfirm, onCancel }) => (
  <Modal open={open} onClose={onCancel} maxWidth="sm" bareHeader zIndexClass="z-[55]">
    <div className="p-6 space-y-5">
      <div className="space-y-1.5">
        <h3 className="text-base font-semibold text-ink">{title}</h3>
        {description && <p className="text-xs text-ink-2 leading-relaxed">{description}</p>}
      </div>
      <div className="flex items-center justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="btn-ghost px-4 py-2 text-xs">{cancelLabel}</button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className={danger ? 'inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium bg-rose-600 hover:bg-rose-500 text-white active:scale-[0.98] disabled:opacity-40 transition radius-theme' : 'btn-primary px-4 py-2 text-xs'}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  </Modal>
);

export interface SegmentedOption<T extends string> { id: T; label: string; icon?: React.ComponentType<{ className?: string }>; count?: number | null; }
export function SegmentedControl<T extends string>({ value, onChange, options, size = 'md', className = '' }: { value: T; onChange: (v: T) => void; options: Array<SegmentedOption<T>>; size?: 'sm' | 'md'; className?: string }) {
  return (
    <div role="tablist" className={`inline-flex items-center gap-1 border-b border-hairline overflow-x-auto no-scrollbar max-w-full ${className}`}>
      {options.map(({ id, label, count }) => {
        const active = value === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(id)}
            className={`relative inline-flex items-center gap-1.5 whitespace-nowrap transition -mb-px border-b-2 ${
              size === 'sm' ? 'px-2.5 py-2 text-xs' : 'px-3 py-2.5 text-[13px]'
            } ${
              active
                ? 'border-[var(--signal)] text-ink font-medium'
                : 'border-transparent text-ink-3 hover:text-ink'
            }`}
          >
            <span>{label}</span>
            {count !== undefined && count !== null && count > 0 && (
              <span className="text-[11px] font-mono-num opacity-65">{count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export interface SwitchProps { checked: boolean; onChange: (next: boolean) => void; label?: string; description?: string; icon?: React.ReactNode; accent?: 'ivory' | 'amber' | 'emerald'; disabled?: boolean; ariaLabel?: string; }
export const Switch: React.FC<SwitchProps> = ({ checked, onChange, label, description, icon, disabled = false, ariaLabel }) => {
  const pill = (
    <span
      aria-hidden="true"
      className={`w-9 h-5 rounded-full transition-colors flex items-center px-0.5 shrink-0 ${
        checked ? 'bg-[var(--accent)] justify-end' : 'bg-[var(--border-strong)] justify-start'
      }`}
    >
      <span className={`w-4 h-4 rounded-full transition-transform ${checked ? 'bg-[var(--accent-fg)]' : 'bg-[var(--bg)]'}`} />
    </span>
  );
  if (!label && !description) {
    return (
      <button type="button" role="switch" aria-checked={checked} aria-label={ariaLabel || '切换开关'} disabled={disabled} onClick={() => onChange(!checked)} className="inline-flex items-center justify-center p-1 -m-1 disabled:opacity-40">
        {pill}
      </button>
    );
  }
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} className="w-full text-left flex items-center justify-between gap-4 py-2.5 disabled:opacity-40">
      <div className="flex items-start gap-3 min-w-0">
        {icon && <span className="mt-0.5 shrink-0 text-ink-2">{icon}</span>}
        <div className="min-w-0">
          {label && <div className="text-sm font-medium text-ink">{label}</div>}
          {description && <div className="text-xs text-ink-2 mt-0.5 leading-relaxed">{description}</div>}
        </div>
      </div>
      {pill}
    </button>
  );
};

export interface SecretInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> { leadingIcon?: React.ReactNode; }
export const SecretInput: React.FC<SecretInputProps> = ({ leadingIcon, className = '', ...props }) => {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      {leadingIcon && <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3">{leadingIcon}</span>}
      <input {...props} type={visible ? 'text' : 'password'} className={`cv-input w-full ${leadingIcon ? 'pl-10' : 'pl-3.5'} pr-10 py-2.5 text-xs font-mono ${className}`} />
      <button type="button" aria-label={visible ? '隐藏内容' : '显示内容'} onClick={() => setVisible((v) => !v)} className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 icon-btn">
        {visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
};

export interface NumberInputProps { value: number; onChange: (next: number) => void; min?: number; max?: number; step?: number; className?: string; id?: string; ariaLabel?: string; }
export const NumberInput: React.FC<NumberInputProps> = ({ value, onChange, min = 0, max = Number.MAX_SAFE_INTEGER, step = 1, className = '', id, ariaLabel }) => {
  const [draft, setDraft] = useState(String(value));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(String(value)); }, [value]);
  return (
    <input
      id={id} type="number" aria-label={ariaLabel} min={min} max={max} step={step} value={draft}
      onFocus={() => { focused.current = true; }}
      onChange={(e) => { const s = e.target.value; setDraft(s); const n = Number(s); if (s.trim() !== '' && Number.isFinite(n) && n >= min && n <= max) onChange(n); }}
      onBlur={(e) => { focused.current = false; const n = Number(e.target.value); const c = Number.isFinite(n) && e.target.value.trim() !== '' ? Math.min(max, Math.max(min, n)) : min; setDraft(String(c)); if (c !== value) onChange(c); }}
      className={`cv-input w-full px-3.5 py-2.5 text-sm font-mono-num ${className}`}
    />
  );
};

const BADGE_TONES = {
  neutral: 'bg-[var(--surface-2)] text-ink-2 border-hairline',
  ivory: 'bg-[var(--accent-subtle)] text-ink border-hairline',
  amber: 'bg-amber-500/10 text-amber-400 border-amber-500/25',
  emerald: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25',
  rose: 'bg-rose-500/10 text-rose-400 border-rose-500/25',
  sky: 'bg-sky-500/10 text-sky-400 border-sky-500/25',
} as const;

export const Badge: React.FC<{ tone?: keyof typeof BADGE_TONES; className?: string; title?: string; children: React.ReactNode }> = ({ tone = 'neutral', className = '', title, children }) => (
  <span title={title} className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] border radius-theme ${BADGE_TONES[tone]} ${className}`}>
    {children}
  </span>
);

export const EmptyState: React.FC<{ icon: React.ReactNode; title: string; description?: string; action?: React.ReactNode }> = ({ icon, title, description, action }) => (
  <div className="cv-surface px-8 py-14 text-center space-y-3">
    <div className="w-10 h-10 mx-auto flex items-center justify-center text-ink-3">{icon}</div>
    <div className="text-sm font-medium text-ink">{title}</div>
    {description && <p className="text-xs text-ink-2 max-w-md mx-auto leading-relaxed">{description}</p>}
    {action && <div className="pt-2 flex items-center justify-center gap-2.5 flex-wrap">{action}</div>}
  </div>
);

export const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`bg-[var(--surface-2)] animate-pulse radius-theme ${className}`} />
);
