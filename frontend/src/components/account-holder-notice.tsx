import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { useDecideAccountHolder } from '@/lib/account-holder-queries';
import type {
  AccountHolderDecision,
  AccountHolderReview,
  StatementWithHolderReview,
  SummaryWithHolderReview,
} from '@/types/account-holder';

const UNKNOWN_HOLDER = 'Unknown';

/** Libellé affiché du titulaire : « Unknown » (valeur stockée) se dit « Titulaire inconnu ». */
export function holderLabel(holder: string): string {
  return !holder || holder === UNKNOWN_HOLDER ? 'Titulaire inconnu' : holder;
}

/** Phrase qui dit ce qui a été lu, pourquoi il a été écarté et ce qui est affiché à la place. */
function explanation(review: AccountHolderReview, shown: string | null): string {
  const instead = shown ? `« ${shown} » est affiché à la place.` : 'le titulaire est affiché comme inconnu.';
  if (review.reason === 'differs_from_history') {
    return `Le relevé indique « ${review.read} », qui n’est pas le titulaire de tes relevés précédents : ${instead} Si le compte a changé de titulaire, valide le nouveau nom : les relevés suivants seront comparés à lui.`;
  }
  return `Le nom lu sur le relevé, « ${review.read} », ressemble à une adresse ou à un organisme : ${instead}`;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'erreur inconnue';
}

/**
 * L202 — signale un titulaire lu puis écarté par le contrôle du serveur, et
 * laisse l'utilisateur trancher : valider le nom lu (changement de titulaire,
 * ou vrai nom refusé à tort) ou garder le titulaire affiché.
 */
export function AccountHolderNotice({ statement }: { statement: StatementWithHolderReview }) {
  const decide = useDecideAccountHolder();
  const [saved, setSaved] = useState<string | null>(null);
  const review = statement.accountHolderReview;

  if (!review) {
    return saved ? (
      <p role="status" className="card p-4 mb-6 border-l-4 border-l-positive text-sm text-fg flex items-start gap-2">
        <CheckCircle2 className="h-4 w-4 text-positive shrink-0 mt-0.5" aria-hidden="true" />
        {saved}
      </p>
    ) : null;
  }

  const shown = statement.accountHolder && statement.accountHolder !== UNKNOWN_HOLDER ? statement.accountHolder : null;
  const run = (decision: AccountHolderDecision) =>
    decide.mutate(
      { id: statement.id, decision },
      {
        onSuccess: ({ updated }) =>
          setSaved(
            decision === 'use-read'
              ? `« ${review.read} » est enregistré comme titulaire (${updated} relevé${updated > 1 ? 's' : ''}).`
              : 'Titulaire affiché conservé.',
          ),
      },
    );

  return (
    <section aria-labelledby="holder-review-title" className="card p-4 mb-6 border-l-4 border-l-warning">
      <h2 id="holder-review-title" className="font-display font-semibold text-fg-bright flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-warning shrink-0" aria-hidden="true" />
        Titulaire à vérifier
      </h2>
      <p className="text-sm text-fg-muted mt-1.5 leading-relaxed wrap-break-word">{explanation(review, shown)}</p>
      <div className="flex flex-wrap gap-2 mt-3">
        <button type="button" className="btn-primary" disabled={decide.isPending} onClick={() => run('use-read')}>
          {decide.isPending && decide.variables?.decision === 'use-read' && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          )}
          {review.reason === 'differs_from_history' ? 'Valider le nouveau titulaire' : 'C’est bien le titulaire'}
        </button>
        <button type="button" className="btn-secondary" disabled={decide.isPending} onClick={() => run('keep')}>
          {shown ? 'Garder le titulaire affiché' : 'Ignorer'}
        </button>
      </div>
      {decide.isError && (
        <p role="alert" className="text-xs text-negative mt-2">
          Ton choix n’a pas été enregistré : {errorText(decide.error)}
        </p>
      )}
    </section>
  );
}

/** Marque d'une ligne de l'historique dont le titulaire attend une décision (L202) ; rien sinon. */
export function HolderToReviewMark({ summary }: { summary: SummaryWithHolderReview }) {
  if (!summary.accountHolderToReview) return null;
  return <span className="block text-warning font-medium">titulaire à vérifier</span>;
}
