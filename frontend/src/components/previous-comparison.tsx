import { Link } from '@tanstack/react-router';
import { cn, formatEUR, formatMonth, monthInSentence, ofMonthInSentence } from '@/lib/utils';
import type { PreviousStatement } from '@/lib/previous-statement';

const UPLOAD_LINK = 'underline underline-offset-2 hover:text-fg-bright';

/**
 * Écart des débits avec le mois précédent (carte « Débits » de la page d'un relevé). Sans relevé
 * ce mois-là, l'écran le dit et dit comment comparer ; un échec de lecture se distingue de ce cas
 * normal (avertissement, rôle status) et dit sa vraie cause : liste illisible (on ne sait pas si
 * le mois existe → recharger) ou relevé illisible (→ réimporter). Tant qu'on ne sait pas, rien (L203).
 */
export function DebitsComparison({ debits, previous }: { debits: number; previous: PreviousStatement }) {
  if (previous.status === 'pending') return null;
  if (previous.status === 'ready') {
    const prev = previous.statement;
    const delta = debits - prev.totalDebits;
    const pct = prev.totalDebits > 0 ? (delta / prev.totalDebits) * 100 : null;
    return <DeltaBadge delta={delta} pct={pct} prevMonth={formatMonth(prev.month, prev.year)} invertColors />;
  }
  const { month, year } = previous;
  if (previous.status === 'none') {
    return (
      <div className="text-xs text-fg-dim mt-1">
        Pas de relevé en {monthInSentence(month, year)} :{' '}
        <Link to="/upload" className={UPLOAD_LINK}>importe-le</Link> pour comparer les débits.
      </div>
    );
  }
  return (
    <div role="status" className="text-xs text-warning mt-1">
      {previous.status === 'list-error' ? (
        `Comparaison avec ${monthInSentence(month, year)} non chargée : la liste des relevés n’a pas pu être lue. Recharge la page.`
      ) : (
        <>
          Relevé {ofMonthInSentence(month, year)} illisible :{' '}
          <Link to="/upload" className={UPLOAD_LINK}>réimporte-le</Link> pour comparer les débits.
        </>
      )}
    </div>
  );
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
