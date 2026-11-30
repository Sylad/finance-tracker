import { Link } from '@tanstack/react-router';
import { ArrowRight, ArrowDownRight, ArrowUpRight, Search, RefreshCw, Loader2, Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useStatements } from '@/lib/queries';
import { PageHeader } from '@/components/page-header';
import { LoadingState } from '@/components/loading-state';
import { ScoreBadge } from '@/components/score-ring';
import { formatEUR, formatMonth } from '@/lib/utils';
import { api } from '@/lib/api';
import { authStore } from '@/lib/auth';
import { demoStore } from '@/lib/demo';
import { HolderToReviewMark } from '@/components/account-holder-notice';

export function HistoryPage() {
  const { data, isLoading } = useStatements();
  const [query, setQuery] = useState('');
  const qc = useQueryClient();
  const rescore = useMutation({
    mutationFn: () => api.post<{ processed: number; updated: number }>('/statements/rescore-all'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['statements'] });
      qc.invalidateQueries({ queryKey: ['statement'] });
    },
  });

  const handleExport = async () => {
    const pin = authStore.getPin();
    const headers: Record<string, string> = {};
    if (pin) headers.Authorization = `Bearer ${pin}`;
    if (demoStore.isActive()) headers['X-Demo-Mode'] = 'true';
    const res = await fetch('/api/statements/export.csv', { headers });
    if (!res.ok) {
      alert('Export impossible (HTTP ' + res.status + ')');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.headers.get('Content-Disposition')?.match(/filename="(.+?)"/)?.[1]
      ?? 'finance-tracker-export.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const filtered = useMemo(() => {
    const all = data ?? [];
    if (!query.trim()) return all;
    const q = query.toLowerCase();
    return all.filter((s) =>
      formatMonth(s.month, s.year).toLowerCase().includes(q) ||
      s.bankName.toLowerCase().includes(q) ||
      s.accountHolder.toLowerCase().includes(q),
    );
  }, [data, query]);

  const grouped = useMemo(() => {
    const map = new Map<number, typeof filtered>();
    for (const s of filtered) {
      const arr = map.get(s.year) ?? [];
      arr.push(s);
      map.set(s.year, arr);
    }
    return Array.from(map.entries()).sort((a, b) => b[0] - a[0]);
  }, [filtered]);

  if (isLoading) return <LoadingState />;

  return (
    <>
      <PageHeader
        title="Historique"
        subtitle={`${data?.length ?? 0} relevés analysés. Clique sur un mois pour voir le détail.`}
        actions={
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              onClick={handleExport}
              disabled={!data || data.length === 0}
              className="btn-ghost text-sm"
              title="Télécharge toutes les transactions au format CSV (Excel-compatible)"
            >
              <Download className="h-4 w-4" />
              Export CSV
            </button>
            <button
              onClick={() => rescore.mutate()}
              disabled={rescore.isPending || !data || data.length === 0}
              className="btn-ghost text-sm"
              title="Recalcule les scores avec la formule actuelle (instantané, pas d'appel Claude)"
            >
              {rescore.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Recalculer les scores
            </button>
            <div className="relative w-full sm:w-auto">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-fg-dim" aria-hidden="true" />
              <input
                type="text"
                aria-label="Rechercher un relevé"
                placeholder="Rechercher..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="input pl-9 w-full sm:w-64"
              />
            </div>
          </div>
        }
      />

      {rescore.isSuccess && rescore.data && (
        <div className="mb-4 p-3 rounded-md bg-positive/10 border border-positive/40 text-sm">
          Scores recalculés : {rescore.data.updated} relevé(s) modifié(s) sur {rescore.data.processed}.
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="card p-12 text-center text-fg-dim">Aucun relevé.</div>
      ) : (
        <div className="space-y-8">
          {grouped.map(([year, items]) => (
            <div key={year}>
              <h2 className="font-display text-lg font-semibold text-fg-bright mb-3">{year}</h2>
              <ul className="card divide-y divide-border">
                {items.map((s) => {
                  const net = s.totalCredits - s.totalDebits;
                  return (
                    <li key={s.id}>
                    <Link
                      to="/history/$id"
                      params={{ id: s.id }}
                      className="grid grid-cols-12 gap-4 items-center px-4 py-3.5 hover:bg-surface-2 transition-colors"
                    >
                      <div className="col-span-3 sm:col-span-2">
                        <div className="text-sm font-medium text-fg-bright">
                          {formatMonth(s.month, s.year).split(' ')[0]}
                        </div>
                        <div className="text-xs text-fg-dim">{s.bankName}<HolderToReviewMark summary={s} /></div>
                      </div>
                      <div className="col-span-3 sm:col-span-2 text-sm tabular">
                        <div className="text-positive flex items-center gap-1">
                          <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                          {formatEUR(s.totalCredits)}
                        </div>
                        <div className="text-xs text-fg-dim uppercase tracking-wider mt-0.5">crédits</div>
                      </div>
                      <div className="col-span-3 sm:col-span-2 text-sm tabular">
                        <div className="text-negative flex items-center gap-1">
                          <ArrowDownRight className="h-3 w-3" aria-hidden="true" />
                          {formatEUR(s.totalDebits)}
                        </div>
                        <div className="text-xs text-fg-dim uppercase tracking-wider mt-0.5">débits</div>
                      </div>
                      <div className="hidden sm:block sm:col-span-2 text-sm tabular text-fg">
                        <span className={net >= 0 ? 'text-positive' : 'text-negative'}>
                          {formatEUR(net, true)}
                        </span>
                        <div className="text-xs text-fg-dim uppercase tracking-wider mt-0.5">net</div>
                      </div>
                      <div className="hidden sm:block sm:col-span-2 text-sm tabular text-fg-bright">
                        {formatEUR(s.closingBalance)}
                        <div className="text-xs text-fg-dim uppercase tracking-wider mt-0.5">solde</div>
                      </div>
                      <div className="col-span-3 sm:col-span-2 flex items-center justify-end gap-2">
                        <div className="text-right">
                          <ScoreBadge score={s.healthScore} />
                          <div className="text-xs text-fg-dim uppercase tracking-wider mt-0.5 whitespace-nowrap">score /100</div>
                        </div>
                        <ArrowRight className="hidden sm:block h-3.5 w-3.5 text-fg-dim" aria-hidden="true" />
                      </div>
                    </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
