// Avance l'horloge de 400 jours : un test qui écrit une date en dur et la compare au jour courant devient rouge avant l'heure
// (le 02-01-2027, « janvier 2026 » est sorti des douze derniers mois). Joué par `npm run test:futur`.
const Vraie = Date;
const DECALAGE = 400 * 24 * 3600 * 1000;
global.Date = class extends Vraie {
  constructor(...args) {
    if (args.length) super(...args);
    else super(Vraie.now() + DECALAGE);
  }
  static now() {
    return Vraie.now() + DECALAGE;
  }
};
