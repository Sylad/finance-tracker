import { useState } from 'react';
import { ComposedChart, Bar, Line, XAxis, YAxis, ResponsiveContainer, Tooltip, ReferenceLine, DefaultZIndexes } from 'recharts';
import { chartTick } from '@/lib/chart-theme';
import { Link } from '@tanstack/react-router';
import { useForecast } from '@/lib/queries';
import { PageHeader } from '@/components/page-header';
import { LoadingState, EmptyState, ErrorState } from '@/components/loading-state';
import { formatEUR, formatEURCompact, cn, chartTooltipProps } from '@/lib/utils';
import { SOLDE_LINE_ANIMATION, forecastChartData, forecastMonthStatus, forecastTooltipFormatter } from './forecast-chart';
import { DECLARATION_TYPE_LABELS, type DeclarationType } from '@/types/api';

const DOT_CLASS: Record<DeclarationType, string> = {
  income: 'bg-positive',
  loan: 'bg-warning',
  subscription: 'bg-info',
  expense: 'bg-negative',
};
const LEGEND: { type: DeclarationType; label: string }[] = [
  { type: 'income', label: 'Revenus' },
  { type: 'loan', label: 'Crédits' },
  { type: 'subscription', label: 'Abonnements' },
  { type: 'expense', label: 'Dépenses' },
];

const HORIZONS = [3, 6, 12] as const;

/** Ligne du zéro sous les barres, comme en Recharts 2 (ordre du code) ; Recharts 3 la mettrait devant (L193). */
const ZERO_LINE_Z_INDEX = DefaultZIndexes.bar - 1;

export function ForecastPage() {
  const [horizon, setHorizon] = useState<3 | 6 | 12>(12);
  const { data, isLoading, isError, isFetching, refetch } = useForecast(horizon);

  if (isLoading) return <LoadingState />;

  const months = data ?? [];

  const horizonSelector = (
    <div className="flex bg-surface-2 rounded p-0.5 text-xs">
      {HORIZONS.map((h) => (
        <button
          key={h}
          type="button"
          aria-pressed={horizon === h}
          onClick={() => setHorizon(h)}
          className={cn(
            'px-3 py-1.5 rounded transition-colors font-medium',
            horizon === h ? 'bg-surface-3 text-fg-bright ring-1 ring-inset ring-accent' : 'text-fg-muted hover:text-fg',
          )}
        >
          {h} mois
        </button>
      ))}
    </div>
  );

  if (isError && !data) {
    return (
      <>
        <PageHeader title="Prévisions" actions={horizonSelector} />
        <ErrorState
          message="Impossible de charger les prévisions."
          onRetry={() => { void refetch(); }}
          retrying={isFetching}
        />
      </>
    );
  }

  if (months.every((m) => m.occurrences.length === 0)) {
    const reduced = horizon < 12;
    return (
      <>
        <PageHeader
          title="Prévisions"
          subtitle={reduced
            ? 'Aucune échéance sur cet horizon.'
            : 'Aucune projection. Configure des déclarations pour générer un prévisionnel.'}
          actions={horizonSelector}
        />
        <EmptyState
          title={reduced ? `Aucune échéance sur les ${horizon} prochains mois` : 'Pas de déclaration → pas de prévision'}
          hint={reduced
            ? 'Élargis l\'horizon avec le sélecteur, ou ajoute des déclarations dans Déclarations.'
            : 'Ajoute tes revenus et engagements dans Déclarations pour générer un prévisionnel.'}
          action={<Link to="/declarations" className="btn-secondary inline-flex">Aller aux Déclarations</Link>}
        />
      </>
    );
  }

  const chartData = forecastChartData(months);

  return (
    <>
      <PageHeader
        title="Prévisions"
        subtitle="Projection mensuelle basée sur tes déclarations actives."
        actions={horizonSelector}
      />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted mb-4">
        <ul aria-label="Légende des lignes" className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {LEGEND.map((l) => (
            <li key={l.type} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={cn('inline-block w-1.5 h-1.5 rounded-full shrink-0', DOT_CLASS[l.type])} />
              {l.label}
            </li>
          ))}
        </ul>
        <span>· estompé = non rapproché</span>
      </div>

      <section className="card p-5 mb-6">
        <div className="stat-label mb-4">Cash flow projeté</div>
        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart accessibilityLayer={false} data={chartData} margin={{ top: 5, right: 5, bottom: 5, left: 0 }} stackOffset="sign">
              <XAxis dataKey="label" tick={chartTick} axisLine={false} tickLine={false} />
              <YAxis
                tick={chartTick}
                axisLine={false}
                tickLine={false}
                width={60}
                tickFormatter={formatEURCompact}
                allowDecimals={false}
              />
              <Tooltip
                {...chartTooltipProps}
                formatter={(v, name) => forecastTooltipFormatter(Number(v), String(name))}
              />
              <ReferenceLine y={0} stroke="hsl(var(--border-strong))" zIndex={ZERO_LINE_Z_INDEX} />
              <Bar dataKey="income" name="Revenus" stackId="cf" fill="hsl(160 84% 50%)" radius={[2, 2, 0, 0]} />
              <Bar dataKey="expense" name="Dépenses" stackId="cf" fill="hsl(0 84% 60%)" radius={[2, 2, 0, 0]} />
              {/* Halo sombre sous la courbe : le blanc seul tombe à ≈ 1,6:1 sur la barre verte (WCAG 1.4.11). */}
              <Line type="monotone" dataKey="net" stroke="hsl(var(--bg))" strokeWidth={5} dot={false} activeDot={false} legendType="none" tooltipType="none" {...SOLDE_LINE_ANIMATION} />
              <Line
                type="monotone"
                dataKey="net"
                name="Solde"
                stroke="hsl(var(--fg-bright))"
                strokeWidth={2}
                dot={{ r: 3.5, fill: 'hsl(var(--fg-bright))', stroke: 'hsl(var(--bg))', strokeWidth: 2 }}
                activeDot={{ r: 5, fill: 'hsl(var(--fg-bright))', stroke: 'hsl(var(--bg))', strokeWidth: 2 }}
                {...SOLDE_LINE_ANIMATION}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {months.map((m) => (
          <div key={m.month} className="card p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="font-display text-base font-semibold text-fg-bright">{m.month}</div>
              <div className="flex items-center gap-2">
                <span className="badge-neutral text-xs">{forecastMonthStatus(m.month)}</span>
                <span className={cn('badge tabular text-xs', m.net >= 0 ? 'badge-positive' : 'badge-negative')}>
                  {formatEUR(m.net, true)}
                </span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs mb-3">
              <div>
                <div className="stat-label text-xs">Entrées</div>
                <div className="tabular text-positive font-semibold">{formatEUR(m.income)}</div>
              </div>
              <div>
                <div className="stat-label text-xs">Sorties</div>
                <div className="tabular text-negative font-semibold">{formatEUR(m.expense)}</div>
              </div>
            </div>
            <div role="list" className="space-y-1 text-xs max-h-40 overflow-auto pr-1">
              {m.occurrences.map((o, i) => (
                <div
                  key={`${o.declarationId}-${i}`}
                  role="listitem"
                  aria-label={`${o.label}, ${DECLARATION_TYPE_LABELS[o.type]}, ${o.matched ? 'rapproché' : 'non rapproché'}`}
                  className="flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      aria-hidden="true"
                      className={cn('inline-block w-1.5 h-1.5 rounded-full shrink-0', DOT_CLASS[o.type])}
                      title={DECLARATION_TYPE_LABELS[o.type]}
                    />
                    <span className={cn('truncate', o.matched ? 'text-fg' : 'text-fg-muted')}>
                      {o.label}
                    </span>
                  </div>
                  <span className={cn('tabular shrink-0', o.amountSigned >= 0 ? 'text-positive' : 'text-fg-muted')}>
                    {formatEUR(o.amountSigned, true)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
