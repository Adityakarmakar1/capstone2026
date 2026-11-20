import { useParams } from 'react-router-dom';

const CATEGORIES = [
  { id: 'seo',           label: 'SEO',           color: 'bg-brand-blue/10   text-brand-blue',   phase: 2, icon: '🔍' },
  { id: 'accessibility', label: 'Accessibility',  color: 'bg-brand-green/10  text-brand-green',  phase: 2, icon: '♿' },
  { id: 'performance',   label: 'Performance',    color: 'bg-brand-yellow/10 text-brand-yellow', phase: 3, icon: '⚡' },
  { id: 'security',      label: 'Security',       color: 'bg-red-100         text-red-600',       phase: 3, icon: '🔒' },
  { id: 'ux',            label: 'UX',             color: 'bg-brand-purple/10 text-brand-purple', phase: 4, icon: '✨' },
  { id: 'ecommerce',     label: 'E-commerce',     color: 'bg-brand-orange/10 text-brand-orange', phase: 5, icon: '🛒' },
];

export default function FindingsPage() {
  const { id } = useParams<{ id: string }>();

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-8 py-8 animate-fade-in">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-text-primary">Findings</h1>
        <p className="text-sm text-text-muted mt-1">
          Analyzers run on stored evidence without re-crawling. Scan ID: <code className="font-mono text-xs">{id}</code>
        </p>
      </div>

      {/* Coming soon grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {CATEGORIES.map((cat) => (
          <div key={cat.id} className="card flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <span className={`inline-flex items-center justify-center w-10 h-10 rounded-xl text-xl ${cat.color}`}>
                {cat.icon}
              </span>
              <div>
                <h2 className="font-semibold text-text-primary">{cat.label}</h2>
                <span className={`chip text-[10px] ${cat.color}`}>Phase {cat.phase}</span>
              </div>
            </div>
            <div className="rounded-xl border-2 border-dashed border-border p-4 text-center">
              <p className="text-sm text-text-muted">
                Coming in <strong>Phase {cat.phase}</strong>
              </p>
              <p className="text-xs text-text-muted mt-1">
                Evidence is already stored — analyzers plug in here.
              </p>
            </div>
            {/* Evidence drawer preview */}
            <div className="rounded-xl bg-surface-muted p-3 space-y-2">
              <div className="skeleton h-3 w-3/4" />
              <div className="skeleton h-3 w-1/2" />
              <div className="skeleton h-3 w-5/6" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
