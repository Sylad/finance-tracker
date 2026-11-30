/** Relevé absent de la base (page /history/<id>). */
export function StatementNotFound({ id }: { id: string }) {
  return (
    <div className="card p-8 text-center">
      <div className="text-negative font-medium">Relevé introuvable</div>
      <div className="text-xs text-fg-muted mt-1.5">L'identifiant {id} n'existe pas (ou plus) en base.</div>
    </div>
  );
}
