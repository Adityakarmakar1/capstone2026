import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';
import clsx from 'clsx';

interface Toast { id: string; message: string; type: 'success' | 'error' | 'info'; }

const ToastCtx = createContext<{ toast: (msg: string, type?: Toast['type']) => void }>({ toast: () => {} });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((message: string, type: Toast['type'] = 'info') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, message, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  return (
    <ToastCtx.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="fixed bottom-20 md:bottom-6 right-4 z-50 flex flex-col gap-2"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={clsx(
              'flex items-center gap-3 px-4 py-3 rounded-xl shadow-card-hover text-sm font-medium animate-slide-up max-w-xs',
              t.type === 'success' && 'bg-brand-green text-white',
              t.type === 'error'   && 'bg-red-500 text-white',
              t.type === 'info'    && 'bg-text-primary text-white'
            )}
          >
            {t.type === 'success' && <CheckIcon />}
            {t.type === 'error' && <XIcon />}
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

const CheckIcon = () => (
  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);
const XIcon = () => (
  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);
