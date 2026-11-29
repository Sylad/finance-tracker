import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { SlidersHorizontal } from 'lucide-react';
import { LineChart, Line, ResponsiveContainer, XAxis, YAxis, Tooltip } from 'recharts';
import { chartTick } from '@/lib/chart-theme';
import { useHealthDiagnostic, useUpdateThresholds } from '@/lib/queries';
import { PageHeader } from '@/components/page-header';
import { LoadingState, ErrorState } from '@/components/loading-state';
import { AdviceSection } from '@/components/health/advice-section';
import { ThresholdsDrawer } from '@/components/health/thresholds-drawer';
import { formatEUR, cn, chartTooltipProps } from '@/lib/utils';
import type { HealthBlockResult, HealthStatus } from '@/types/api';
import { HEALTH_STATUS_LABELS } from '@/types/api';

const STATUS_BADGE: Record<HealthStatus, string> = {
  green: 'badge-positive',
  orange: 'badge-warning',
  red: 'badge-negative',
};

const VERDICT_BANNER: Record<HealthStatus, string> = {
  green: 'bg-positive/10 border-l-positive',
  orange: 'bg-warning/10 border-l-warning',
  red: 'bg-negative/10 border-l-negative',
};

const VERDICT_SENTENCE: Record<HealthStatus, string> = {
  green: 'Ta situation financière est saine.',
  orange: 'Ta situation financière mérite une vigilance particulière.',
  red: 'Ta situation financière nécessite une action.',
};

// Libellés FR des clés `details` renvoyées par les 4 blocs backend
// (health.service.ts) — union des clés des 4 blocs, réutilisée telle quelle.
const DETAIL_LABELS: Record<string, string> = {
  resteAVivre: 'Reste à vivre',
  income: 'Revenu mensuel',
  mensualitesTotal: 'Mensualités crédits',
  depensesCourantes: 'Dépenses courantes',
  abonnementsMensuels: 'Abonnements',
  operationsNeutres: 'Opérations neutres (exclues)',
  pctIncome: '% du revenu',
  tauxEffortPct: "Taux d'effort",
  pireReserveNom: 'Réserve la plus chargée',
  pireReservePct: '% plafond (pire réserve)',
  utilisationGlobalePct: '% plafond (global)',
  tiragesMensuels: 'Tirages mensuels',
  remboursementsMensuels: 'Remboursements mensuels',
  flux: 'Flux net',
  sumUsed: 'Encours actuel',
  sumProjected: 'Encours projeté',
  avgMonthlyBalance: 'Solde mensuel moyen',
  horizonMonths: 'Horizon',
};

function formatDetailValue(key: string, value: number | string | null): string {
  if (value === null) return '—';
  if (typeof value === 'string') return value;
  if (key === 'horizonMonths') return `${value} mois`;
  // `includes` (pas `endsWith`) : couvre les deux formes de nommage backend,
  // suffixe ("tauxEffortPct", "pireReservePct", "utilisationGlobalePct") et
  // préfixe ("pctIncome"). Vérifié contre les `details` réels de
  // health.service.ts — toutes les clés contenant "pct" sont des pourcentages,
  // aucune n'est un montant en euros.
  if (key.toLowerCase().includes('pct')) return `${value} %`;
  return formatEUR(value);
}

function ManualIncomeField() {
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);
  const updateThresholds = useUpdateThresholds();

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    updateThresholds.mutate({ manualMonthlyIncome: n });
  };

  // Message dans un conteneur dont le rôle est posé d'avance : un rôle ajouté en même temps que son texte n'est pas annoncé de façon fiable.
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2 mt-3">
      <label className="sr-only" htmlFor="manual-income">Revenu mensuel (€)</label>
      <input
        id="manual-income"
        type="number"
        step="0.01"
        min="0"
        placeholder="Revenu mensuel (€)"
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? 'manual-income-error' : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          setInvalid(false);
        }}
        className="input text-sm w-48"
      />
      <button type="submit" className="btn-primary text-sm" disabled={updateThresholds.isPending}>
        {updateThresholds.isPending ? 'Enregistrement…' : 'Enregistrer'}
      </button>
      <div role="status">
        {updateThresholds.isSuccess && !invalid && (
          <span className="text-xs text-positive">Revenu manuel enregistré.</span>
        )}
      </div>
      <div role="alert">
        {invalid && (
          <span id="manual-income-error" className="text-xs text-negative-fg">Saisis un montant supérieur à 0.</span>
        )}
        {!invalid && updateThresholds.isError && (
          <span className="text-xs text-negative-fg">Échec de l'enregistrement.</span>
        )}
      </div>
    </form>
  );
}

function BlockCard({
  title,
  block,
  mainFigure,
  children,
}: {
  title: string;
  block: HealthBlockResult;
  mainFigure: ReactNode;
  children?: ReactNode;
}) {
  const detailEntries = Object.entries(block.details);
  return (
    <div className="card p-5">
      <div className="flex items-center justify-between mb-2 gap-2">
        <div className="stat-label">{title}</div>
        <span className={cn('badge', STATUS_BADGE[block.status])}>
          {HEALTH_STATUS_LABELS[block.status]}
        </span>
      </div>
      <div className="font-display text-display-md font-semibold tabular text-fg-bright mb-1">
        {mainFigure}
      </div>
      {block.thresholdHit && (
        <p className="text-xs text-fg-muted mb-2">{block.thresholdHit}</p>
      )}
      {children}
      {detailEntries.length > 0 && (
        <details className="mt-3 text-xs text-fg-dim">
          {/* L174 (WCAG 2.5.8) : 24 px de haut (py-1 autour d'une ligne de 16 px), -my-1 rend les
              4 px gagnés en haut et en bas : la carte garde sa hauteur, ouverte comme fermée. */}
          <summary className="-my-1 py-1 cursor-pointer select-none hover:text-fg-muted">Détails</summary>
          <div className="mt-2 space-y-1">
            {detailEntries.map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3">
                <span>{DETAIL_LABELS[k] ?? k}</span>
                <span className="tabular text-fg-muted">{formatDetailValue(k, v)}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function HealthPage() {
  const { data, isLoading, isError, refetch, isFetching } = useHealthDiagnostic();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const headerActions = (
    <button type="button" onClick={() => setDrawerOpen(true)} className="btn-secondary text-sm">
      <SlidersHorizontal className="h-4 w-4" /> Ajuster les seuils
    </button>
  );

  if (isLoading) return <LoadingState />;
  if (isError || !data) {
    return (
      <ErrorState
        message="Impossible de charger le diagnostic de santé financière."
        onRetry={() => refetch()}
        retrying={isFetching}
      />
    );
  }

  const { verdict, causes, blocks, income, reliability } = data;

  if (reliability === 'unavailable') {
    return (
      <>
        <PageHeader
          title="Santé financière"
          subtitle="Diagnostic automatique basé sur tes revenus, crédits et abonnements."
          actions={headerActions}
        />
        <div className="card p-5 bg-surface-2 border-l-4 border-l-border-strong">
          <div className="font-display font-semibold text-fg-bright mb-1">
            Diagnostic impossible — configure tes revenus
          </div>
          <p className="text-sm text-fg-muted">
            Aucun revenu récurrent n'a pu être détecté automatiquement.{' '}
            <Link to="/income" className="text-accent hover:underline">
              Voir la page Revenus
            </Link>{' '}
            ou saisis un revenu mensuel manuel ci-dessous.
          </p>
          <ManualIncomeField />
        </div>
        {drawerOpen && <ThresholdsDrawer onClose={() => setDrawerOpen(false)} />}
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Santé financière"
        subtitle="Diagnostic automatique basé sur tes revenus, crédits et abonnements."
        actions={headerActions}
      />

      <div className={cn('card p-5 mb-6 border-l-4', VERDICT_BANNER[verdict])}>
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <span className={cn('badge', STATUS_BADGE[verdict])}>{HEALTH_STATUS_LABELS[verdict]}</span>
          {reliability === 'reduced' && (
            <span className="badge-neutral">Fiabilité réduite (moins de 3 relevés)</span>
          )}
        </div>
        <p className="text-sm font-medium text-fg-bright mb-2">{VERDICT_SENTENCE[verdict]}</p>
        {causes.length > 0 && (
          <ul className="list-disc list-inside text-sm text-fg-muted space-y-1">
            {causes.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        )}
      </div>

      {income.source === 'transition' && (
        <div className="card p-5 mb-6 bg-warning/10 border-l-4 border-l-warning">
          <div className="font-display font-semibold text-fg-bright mb-1">
            Changement de revenu détecté — confirme le montant
          </div>
          <p className="text-sm text-fg-muted">
            Le revenu mensuel détecté a varié récemment ({income.label ?? 'revenu'} :{' '}
            {income.monthly != null ? formatEUR(income.monthly) : '—'}). Confirme ou corrige le montant ci-dessous.
          </p>
          <ManualIncomeField />
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <BlockCard
          title="Reste à vivre"
          block={blocks.resteAVivre}
          mainFigure={
            typeof blocks.resteAVivre.details.resteAVivre === 'number'
              ? `${formatEUR(blocks.resteAVivre.details.resteAVivre)} / mois`
              : '—'
          }
        />
        <BlockCard
          title="Charge de la dette"
          block={blocks.chargeDette}
          mainFigure={
            typeof blocks.chargeDette.details.tauxEffortPct === 'number'
              ? `${blocks.chargeDette.details.tauxEffortPct} %`
              : '—'
          }
        />
        <BlockCard
          title="Dépendance aux tirages"
          block={blocks.fluxTirages}
          mainFigure={
            typeof blocks.fluxTirages.details.flux === 'number'
              ? `${formatEUR(blocks.fluxTirages.details.flux)} / mois`
              : '—'
          }
        />
        <TrajectoireCard block={blocks.trajectoire} />
      </div>

      <AdviceSection />

      {drawerOpen && <ThresholdsDrawer onClose={() => setDrawerOpen(false)} />}
    </>
  );
}

function TrajectoireCard({ block }: { block: HealthBlockResult }) {
  const sumUsed = typeof block.details.sumUsed === 'number' ? block.details.sumUsed : null;
  const sumProjected = typeof block.details.sumProjected === 'number' ? block.details.sumProjected : null;
  const horizonMonths =
    typeof block.details.horizonMonths === 'number' ? block.details.horizonMonths : null;
  const chartData =
    sumUsed !== null && sumProjected !== null
      ? [
          { label: 'Actuel', value: sumUsed },
          { label: 'Projeté', value: sumProjected },
        ]
      : [];

  return (
    <BlockCard
      title={horizonMonths !== null ? `Trajectoire ${horizonMonths} mois` : 'Trajectoire'}
      block={block}
      mainFigure={sumProjected !== null ? `${formatEUR(sumProjected)} projeté` : '—'}
    >
      {chartData.length > 0 && (
        <div
          className="h-24 my-2"
          role="img"
          aria-label={`Encours actuel ${formatEUR(chartData[0].value)}, projeté ${formatEUR(chartData[1].value)}${horizonMonths !== null ? ` à ${horizonMonths} mois` : ''}`}
        >
          <ResponsiveContainer width="100%" height="100%">
            <LineChart accessibilityLayer={false} data={chartData} margin={{ top: 5, right: 10, bottom: 0, left: 0 }}>
              <XAxis dataKey="label" padding={{ left: 24, right: 24 }} interval={0} tick={chartTick} axisLine={false} tickLine={false} />
              <YAxis hide />
              <Tooltip {...chartTooltipProps} formatter={(v) => [formatEUR(Number(v)), 'Encours']} />
              <Line
                type="monotone"
                dataKey="value"
                stroke="hsl(217 91% 60%)"
                strokeWidth={2}
                dot={{ r: 3, fill: 'hsl(217 91% 60%)' }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </BlockCard>
  );
}
