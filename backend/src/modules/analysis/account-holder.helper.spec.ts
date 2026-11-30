import type { MonthlyStatement } from '../../models/monthly-statement.model';
import {
  establishedHolder,
  holderTokens,
  isPlausibleHolderName,
  resolveAccountHolder,
  sameHolder,
  UNKNOWN_HOLDER,
} from './account-holder.helper';

const st = (id: string, accountHolder: string) =>
  ({ id, accountHolder }) as MonthlyStatement;

describe('account-holder.helper (L198) — isPlausibleHolderName', () => {
  it.each([
    'M. JEAN DUPONT',
    'Mme Anne-Sophie Le Gall',
    'DUPONT JEAN',
    'Élodie Ferré',
  ])('accepte « %s »', (n) => {
    expect(isPlausibleHolderName(n)).toBe(true);
  });
  it.each([
    '',
    '   ',
    'Unknown',
    '12 RUE DES LILAS',
    'RESIDENCE LES PINS BAT B',
    '75011 PARIS',
    'LA BANQUE POSTALE',
    'CENTRE FINANCIER DE PARIS',
    'BP 1234 CEDEX',
    'M.',
    'SCI DES TILLEULS',
  ])('refuse « %s »', (n) => {
    expect(isPlausibleHolderName(n)).toBe(false);
  });
  it('refuse null et undefined', () => {
    expect(isPlausibleHolderName(null)).toBe(false);
    expect(isPlausibleHolderName(undefined)).toBe(false);
  });
});

describe('account-holder.helper (L198) — holderTokens', () => {
  it('holderTokens retire civilités, articles et accents', () => {
    expect(holderTokens('Mme Élodie de la Ferré')).toEqual(['ELODIE', 'FERRE']);
  });
});

describe('account-holder.helper (L198) — establishedHolder', () => {
  it('null sans historique ou avec un seul relevé', () => {
    expect(establishedHolder([])).toBeNull();
    expect(establishedHolder([st('a', 'JEAN DUPONT')])).toBeNull();
  });
  it("regroupe les variantes d'un même nom", () => {
    expect(
      establishedHolder([st('a', 'M. JEAN DUPONT'), st('b', 'DUPONT JEAN')]),
    ).toBe('M. JEAN DUPONT');
  });
  it('ignore les valeurs non plausibles', () => {
    expect(
      establishedHolder([
        st('a', 'Unknown'),
        st('b', 'Unknown'),
        st('c', 'JEAN DUPONT'),
        st('d', 'JEAN DUPONT'),
      ]),
    ).toBe('JEAN DUPONT');
  });
  it("null en cas d'égalité entre deux noms", () => {
    expect(
      establishedHolder([
        st('a', 'JEAN DUPONT'),
        st('b', 'JEAN DUPONT'),
        st('c', 'CLAIRE MARTIN'),
        st('d', 'CLAIRE MARTIN'),
      ]),
    ).toBeNull();
  });
  it("le nom majoritaire l'emporte sur un tiers isolé", () => {
    expect(
      establishedHolder([
        st('a', 'JEAN DUPONT'),
        st('b', 'CLAIRE MARTIN'),
        st('c', 'DUPONT JEAN'),
      ]),
    ).toBe('JEAN DUPONT');
  });
});

describe('account-holder.helper (L198) — resolveAccountHolder', () => {
  const history = [st('a', 'JEAN DUPONT'), st('b', 'JEAN DUPONT')];
  it("garde le nom lu quand il correspond à l'historique", () => {
    expect(resolveAccountHolder(' M. Jean Dupont ', history)).toEqual({
      holder: 'M. Jean Dupont',
      rejected: null,
    });
  });
  it('garde le nom lu sans historique établi', () => {
    expect(resolveAccountHolder('CLAIRE MARTIN', [])).toEqual({
      holder: 'CLAIRE MARTIN',
      rejected: null,
    });
  });
  it('remplace un tiers par le titulaire établi', () => {
    expect(resolveAccountHolder('CLAIRE MARTIN', history)).toEqual({
      holder: 'JEAN DUPONT',
      rejected: 'differs_from_history',
    });
  });
  it('remplace une adresse par le titulaire établi', () => {
    expect(resolveAccountHolder('3 AVENUE FOCH', history)).toEqual({
      holder: 'JEAN DUPONT',
      rejected: 'implausible',
    });
  });
  it('chaîne vide (consigne « en cas de doute ») sans historique → inconnu', () => {
    expect(resolveAccountHolder('', [])).toEqual({
      holder: UNKNOWN_HOLDER,
      rejected: 'implausible',
    });
  });
});

describe('account-holder.helper (L202) — cas 2 : noms qui portent un mot d’adresse', () => {
  it.each([
    'José Sá',
    'Pierre de la Place',
    'Marie Chemin',
    'Paul Cours',
    'Jean Quai',
    'Anne Bat',
    'Luc Route',
    'PLACE JEAN',
  ])('accepte le vrai nom « %s »', (n) => {
    expect(isPlausibleHolderName(n)).toBe(true);
  });
  it.each([
    'PLACE DE LA MAIRIE',
    'CHEMIN DES VIGNES',
    'QUAI DU PORT',
    'ROUTE DE PARIS',
    'COURS SAINT LOUIS',
    'BAT B',
    'AVENUE FOCH',
    'IMPASSE DES LILAS',
  ])('refuse toujours l’adresse « %s »', (n) => {
    expect(isPlausibleHolderName(n)).toBe(false);
  });
  it('« José Sá » lu face à son historique est gardé', () => {
    const h = [st('a', 'JOSE SA'), st('b', 'José Sá')];
    expect(resolveAccountHolder('M. José Sá', h)).toEqual({
      holder: 'M. José Sá',
      rejected: null,
    });
  });
});

describe('account-holder.helper (L202) — cas 3 : même titulaire', () => {
  it.each([
    ['JEAN MARTIN', 'JEAN DUPONT'],
    ['MARIE DUPONT', 'JEAN DUPONT'],
    ['JEAN MARTIN', 'M JEAN DUPONT ET MME MARIE MARTIN'],
    // Revue de code L202 : une initiale ou un prénom composé ne suffit pas.
    ['J. DUPONT', 'MARIE DUPONT'],
    ['JEAN-PIERRE DUPONT', 'JEAN DUPONT'],
    ['JEAN-PIERRE DUPONT', 'PIERRE DUPONT'],
    // L204 : le tiret omis ne rapproche que les mots qui se suivent dans le même ordre.
    ['JEAN PIERRE DUPONT', 'JEAN-MARC DUPONT'],
    ['PIERRE JEAN DUPONT', 'JEAN-PIERRE DUPONT'],
  ])('« %s » n’est pas le titulaire « %s »', (a, b) => {
    expect(sameHolder(a, b)).toBe(false);
    expect(sameHolder(b, a)).toBe(false);
  });
  it.each([
    ['M. JEAN DUPONT', 'DUPONT JEAN'],
    ['DUPONT', 'JEAN DUPONT'],
    ['JEAN-PIERRE DUPONT', 'DUPONT JEAN-PIERRE'],
    ['J. DUPONT', 'JEAN DUPONT'],
    ['MARIE MARTIN', 'M JEAN DUPONT ET MME MARIE MARTIN'],
    ['M. OU MME JEAN DUPONT', 'JEAN DUPONT'],
    // L204 : une banque qui omet le tiret d'un prénom composé.
    ['JEAN PIERRE DUPONT', 'JEAN-PIERRE DUPONT'],
    ['M. DUPONT JEAN PIERRE', 'JEAN-PIERRE DUPONT'],
    ['Jean Pierre Dupont', 'M JEAN-PIERRE DUPONT ET MME MARIE MARTIN'],
  ])('« %s » et « %s » sont le même titulaire', (a, b) => {
    expect(sameHolder(a, b)).toBe(true);
    expect(sameHolder(b, a)).toBe(true);
  });
  it('L204 : « JEAN PIERRE DUPONT » sans tiret face à « JEAN-PIERRE DUPONT » établi est gardé', () => {
    const h = [st('a', 'JEAN-PIERRE DUPONT'), st('b', 'JEAN-PIERRE DUPONT')];
    expect(resolveAccountHolder('JEAN PIERRE DUPONT', h)).toEqual({
      holder: 'JEAN PIERRE DUPONT',
      rejected: null,
    });
    expect(resolveAccountHolder('JEAN DUPONT', h).rejected).toBe('differs_from_history');
  });
  it('L204 : les deux graphies comptent ensemble pour établir le titulaire', () => {
    const h = [st('a', 'JEAN PIERRE DUPONT'), st('b', 'JEAN-PIERRE DUPONT')];
    expect(resolveAccountHolder('JEAN MARTIN', h)).toEqual({
      holder: 'JEAN PIERRE DUPONT',
      rejected: 'differs_from_history',
    });
  });
  it('un tiers qui partage le prénom du titulaire établi est écarté', () => {
    const h = [st('a', 'JEAN DUPONT'), st('b', 'JEAN DUPONT')];
    expect(resolveAccountHolder('JEAN MARTIN', h)).toEqual({
      holder: 'JEAN DUPONT',
      rejected: 'differs_from_history',
    });
  });
});

describe('account-holder.helper (L202) — cas 4 : changement de titulaire validé', () => {
  const confirmed = (id: string, accountHolder: string, at: string) =>
    ({ id, accountHolder, accountHolderConfirmedAt: at }) as MonthlyStatement;
  it('le titulaire validé par l’utilisateur devient le titulaire établi, même minoritaire', () => {
    const h = [
      st('2026-01', 'JEAN DUPONT'),
      st('2026-02', 'JEAN DUPONT'),
      st('2026-03', 'JEAN DUPONT'),
      confirmed('2026-04', 'CLAIRE MARTIN', '2026-11-30T10:00:00.000Z'),
    ];
    expect(establishedHolder(h)).toBe('CLAIRE MARTIN');
    expect(resolveAccountHolder('MME CLAIRE MARTIN', h)).toEqual({
      holder: 'MME CLAIRE MARTIN',
      rejected: null,
    });
    expect(resolveAccountHolder('JEAN DUPONT', h)).toEqual({
      holder: 'CLAIRE MARTIN',
      rejected: 'differs_from_history',
    });
  });
  it('la validation la plus récente l’emporte', () => {
    const h = [
      confirmed('2026-05', 'JEAN DUPONT', '2026-11-01T10:00:00.000Z'),
      confirmed('2026-04', 'CLAIRE MARTIN', '2026-11-30T10:00:00.000Z'),
    ];
    expect(establishedHolder(h)).toBe('CLAIRE MARTIN');
  });
});
