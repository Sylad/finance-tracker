import { useEffect, useRef, useState, type Ref } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RotateCcw } from 'lucide-react';
import { ApiError } from '@/lib/api';
import { useDecideAccountHolder, useReloadStatements } from '@/lib/account-holder-queries';
import type {
  AccountHolderDecision,
  AccountHolderReview,
  StatementWithHolderReview,
  SummaryWithHolderReview,
} from '@/types/account-holder';

const UNKNOWN_HOLDER = 'Unknown';
const NBSP = ' ';

/** Guillemets français, espaces insécables à l'intérieur : le nom ne se sépare jamais de ses guillemets. */
const quoted = (s: string) => `«${NBSP}${s}${NBSP}»`;

/** Libellé affiché du titulaire : « Unknown » (valeur stockée) se dit « Titulaire inconnu ». */
export function holderLabel(holder: string): string {
  return !holder || holder === UNKNOWN_HOLDER ? 'Titulaire inconnu' : holder;
}

/** Ce que fait le second bouton, dit avant le clic (revue UX M2). */
function keepEffect(shown: string | null): string {
  return shown
    ? 'garde le titulaire affiché : le nom lu reste noté et tu pourras revenir sur ce choix.'
    : 'laisse le titulaire inconnu : le nom lu reste noté et tu pourras revenir sur ce choix.';
}

/** Phrase qui dit ce qui a été lu, pourquoi il a été écarté, ce qui est affiché et ce que font les boutons. */
function explanation(review: AccountHolderReview, shown: string | null): string {
  const instead = shown ? `${quoted(shown)} est affiché à la place.` : 'le titulaire est affiché comme inconnu.';
  if (review.reason === 'differs_from_history') {
    return `Le relevé indique ${quoted(review.read)}, qui n’est pas le titulaire de tes relevés précédents : ${instead} Si le compte a changé de titulaire, valide le nouveau nom : les relevés suivants seront comparés à lui. Sinon, ${keepEffect(shown)}`;
  }
  return `Le nom lu sur le relevé, ${quoted(review.read)}, ressemble à une adresse ou à un organisme : ${instead} Si c’est bien le nom du titulaire, valide-le. Sinon, ${keepEffect(shown)}`;
}

/**
 * Message d'échec en français, avec ce qu'il faut faire (revue UX M1) : jamais
 * le texte brut du navigateur ou du serveur (« Failed to fetch »,
 * « Internal server error »). `conflict` : la décision a déjà été prise
 * ailleurs (409), il faut recharger le relevé.
 */
export function decisionErrorText(error: unknown): { text: string; conflict: boolean } {
  const lead = 'Ton choix n’a pas été enregistré.';
  if (error instanceof ApiError && error.status === 409) {
    return {
      text: `${lead} Ce relevé a déjà été tranché ailleurs (autre onglet ou appareil). Recharge-le pour voir son état actuel.`,
      conflict: true,
    };
  }
  if (error instanceof TypeError) {
    return { text: `${lead} Le serveur est injoignable. Vérifie ta connexion et réessaie.`, conflict: false };
  }
  if (error instanceof ApiError && error.status >= 500) {
    return { text: `${lead} Le serveur n’a pas pu l’enregistrer. Réessaie dans un instant.`, conflict: false };
  }
  return { text: `${lead} Réessaie ; si l’erreur revient, recharge la page.`, conflict: false };
}

type Phase = 'pending' | 'dismissed' | 'none';

function phaseOf(review: AccountHolderReview | undefined): Phase {
  if (!review) return 'none';
  return review.dismissedAt ? 'dismissed' : 'pending';
}

/** Confirmation d'une décision, affichée quand l'écran a rejoint l'état attendu. */
interface Done {
  message: string;
  phase: Phase;
}

function doneAfter(decision: AccountHolderDecision, read: string, shown: string | null, updated: number): Done {
  if (decision === 'use-read') {
    return { message: `${quoted(read)} est enregistré comme titulaire (${updated} relevé${updated > 1 ? 's' : ''}).`, phase: 'none' };
  }
  if (decision === 'keep') {
    return { message: shown ? 'Titulaire affiché conservé.' : 'Le titulaire reste inconnu.', phase: 'dismissed' };
  }
  return { message: 'Le nom lu attend de nouveau ta décision.', phase: 'pending' };
}

function Spinner({ on }: { on: boolean }) {
  // Revue UX m5 : ne tourne que si l'utilisateur n'a pas demandé moins de mouvement.
  return on ? <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" /> : null;
}

const Status = ({ message, statusRef, className }: { message: string; statusRef: Ref<HTMLParagraphElement>; className: string }) => (
  <p role="status" tabIndex={-1} ref={statusRef} className={className}>
    <CheckCircle2 className="h-4 w-4 text-positive shrink-0 mt-0.5" aria-hidden="true" />
    {message}
  </p>
);

/**
 * L202 — signale un titulaire lu puis écarté par le contrôle du serveur, et
 * laisse l'utilisateur trancher : valider le nom lu (changement de titulaire,
 * ou vrai nom refusé à tort) ou le laisser de côté, choix sur lequel il peut
 * revenir (revues L202).
 */
export function AccountHolderNotice({ statement }: { statement: StatementWithHolderReview }) {
  const decide = useDecideAccountHolder();
  const reload = useReloadStatements();
  const [done, setDone] = useState<Done | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const review = statement.accountHolderReview;
  const phase = phaseOf(review);
  const shown = statement.accountHolder && statement.accountHolder !== UNKNOWN_HOLDER ? statement.accountHolder : null;
  const message = done && done.phase === phase ? done.message : null;

  // Revue UX m2 : après une décision, le focus clavier va à sa confirmation.
  useEffect(() => {
    if (message) statusRef.current?.focus();
  }, [message]);

  const run = (decision: AccountHolderDecision) => {
    if (!review) return;
    setDone(null);
    decide.mutate(
      { id: statement.id, decision },
      { onSuccess: ({ updated }) => setDone(doneAfter(decision, review.read, shown, updated)) },
    );
  };
  const failure = decide.isError ? decisionErrorText(decide.error) : null;
  const onReload = () => {
    decide.reset();
    void reload();
  };

  if (phase === 'none') {
    return message ? (
      <Status message={message} statusRef={statusRef} className="card p-4 mb-6 border-l-4 border-l-positive text-sm text-fg flex items-start gap-2 outline-none" />
    ) : null;
  }
  const props = { review: review as AccountHolderReview, shown, run, decide, failure, onReload, message, statusRef };
  return phase === 'dismissed' ? <DismissedNotice {...props} /> : <PendingNotice {...props} />;
}

interface NoticeProps {
  review: AccountHolderReview;
  shown: string | null;
  run: (decision: AccountHolderDecision) => void;
  decide: ReturnType<typeof useDecideAccountHolder>;
  failure: { text: string; conflict: boolean } | null;
  onReload: () => void;
  message: string | null;
  statusRef: Ref<HTMLParagraphElement>;
}

function Failure({ failure, onReload }: Pick<NoticeProps, 'failure' | 'onReload'>) {
  if (!failure) return null;
  return (
    <div role="alert" className="mt-2 text-xs text-negative flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>{failure.text}</span>
      {failure.conflict && (
        <button type="button" className="btn-secondary min-h-6" onClick={onReload}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          Recharger le relevé
        </button>
      )}
    </div>
  );
}

function PendingNotice({ review, shown, run, decide, failure, onReload, message, statusRef }: NoticeProps) {
  const busy = decide.isPending || failure?.conflict === true;
  const sending = (d: AccountHolderDecision) => decide.isPending && decide.variables?.decision === d;
  return (
    <section aria-labelledby="holder-review-title" className="card p-4 mb-6 border-l-4 border-l-warning">
      <h2 id="holder-review-title" className="font-display font-semibold text-fg-bright flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-warning shrink-0" aria-hidden="true" />
        Titulaire à vérifier
      </h2>
      {message && <Status message={message} statusRef={statusRef} className="text-sm text-fg mt-1.5 flex items-start gap-2 outline-none" />}
      <p id="holder-review-text" className="text-sm text-fg-muted mt-1.5 leading-relaxed wrap-break-word">
        {explanation(review, shown)}
      </p>
      <div className="flex flex-wrap gap-2 mt-3">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => run('use-read')}>
          <Spinner on={sending('use-read')} />
          {review.reason === 'differs_from_history' ? 'Valider le nouveau titulaire' : 'C’est bien le titulaire'}
        </button>
        <button type="button" className="btn-secondary" disabled={busy} aria-describedby="holder-review-text" onClick={() => run('keep')}>
          <Spinner on={sending('keep')} />
          {shown ? 'Garder le titulaire affiché' : 'Laisser le titulaire inconnu'}
        </button>
      </div>
      <Failure failure={failure} onReload={onReload} />
    </section>
  );
}

/** Nom lu laissé de côté : plus d'alerte, mais il reste visible et le choix se défait (revue UX M2). */
function DismissedNotice({ review, shown, run, decide, failure, onReload, message, statusRef }: NoticeProps) {
  const choice = shown ? 'garder le titulaire affiché' : 'laisser le titulaire inconnu';
  return (
    <section aria-labelledby="holder-dismissed-title" className="card p-4 mb-6 text-sm">
      <h2 id="holder-dismissed-title" className="font-display font-semibold text-fg-bright">
        Nom lu laissé de côté
      </h2>
      {message && <Status message={message} statusRef={statusRef} className="text-fg mt-1.5 flex items-start gap-2 outline-none" />}
      <p className="text-fg-muted mt-1.5 leading-relaxed wrap-break-word">
        {`Le relevé indique ${quoted(review.read)} ; tu as choisi de ${choice}.`}
      </p>
      <button
        type="button"
        className="btn-secondary mt-3"
        disabled={decide.isPending || failure?.conflict === true}
        onClick={() => run('reopen')}
      >
        <Spinner on={decide.isPending} />
        Revenir sur ce choix
      </button>
      <Failure failure={failure} onReload={onReload} />
    </section>
  );
}

/** Marque d'une ligne de l'historique dont le titulaire attend une décision (L202) ; rien sinon. */
export function HolderToReviewMark({ summary }: { summary: SummaryWithHolderReview }) {
  if (!summary.accountHolderToReview) return null;
  return <span className="block text-warning font-medium">titulaire à vérifier</span>;
}
