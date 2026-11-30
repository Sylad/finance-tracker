import type { MonthlyStatement } from '../../models/monthly-statement.model';
import {
  establishedHolder,
  holderTokens,
  isPlausibleHolderName,
  resolveAccountHolder,
  UNKNOWN_HOLDER,
} from './account-holder.helper';

const st = (id: string, accountHolder: string) =>
  ({ id, accountHolder }) as MonthlyStatement;

describe('account-holder.helper (L198)', () => {
  describe('isPlausibleHolderName', () => {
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

  it('holderTokens retire civilités, articles et accents', () => {
    expect(holderTokens('Mme Élodie de la Ferré')).toEqual(['ELODIE', 'FERRE']);
  });

  describe('establishedHolder', () => {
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

  describe('resolveAccountHolder', () => {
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
});
