import { cn, formatEUR, formatMonth } from '@/lib/utils';
import type { PreviousStatement } from '@/lib/previous-statement';

/**
 * Écart des débits avec le mois précédent (carte « Débits » de la page d'un relevé). Sans relevé
 * ce mois-là, l'écran le dit au lieu de rester muet (L203) ; tant qu'on ne sait pas, rien.
 */
export function DebitsComparison({ debits, previous }: { debits: number; previous: PreviousStatement }) {
  if (previous.status === 'pending') return null;
  if (previous.status !== 'ready') {
    const month = formatMonth(previous.month, previous.year);
    return (
      <div className="text-xs text-fg-dim mt-1">
        {previous.status === 'none'
          ? `Pas de relevé en ${month} : pas de comparaison possible.`
          : `Relevé de ${month} illisible : pas de comparaison possible.`}
      </div>
    );
  }
  const prev = previous.statement;
  const delta = debits - prev.totalDebits;
  const pct = prev.totalDebits > 0 ? (delta / prev.totalDebits) * 100 : null;
  return <DeltaBadge delta={delta} pct={pct} prevMonth={formatMonth(prev.month, prev.year)} invertColors />;
}

function DeltaBadge({ delta, pct, prevMonth, invertColors }: { delta: number; pct: number | null; prevMonth: string; invertColors?: boolean }) {
  if (Math.abs(delta) < 0.01) {
    return <div className="text-xs text-fg-dim mt-1">= vs {prevMonth}</div>;
  }
  const up = delta > 0;
  // For debits we invert: more debits = bad (red), less = good (green).
  const isBad = invertColors ? up : !up;
  return (
    <div className={cn('text-xs tabular font-semibold mt-1', isBad ? 'text-negative' : 'text-positive')}>
      {up ? '↑+' : '↓'}{pct != null ? `${Math.abs(Math.round(pct))}%` : ''} {formatEUR(Math.abs(delta))} vs {prevMonth}
    </div>
  );
}
