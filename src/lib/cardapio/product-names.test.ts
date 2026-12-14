import { describe, expect, it } from 'vitest';
import { productNameFromCardapio } from './product-names';

describe('productNameFromCardapio', () => {
  it('maps a catalog retailer_id to the product name', () => {
    expect(productNameFromCardapio('beb_coca_2l')).toBe('Coca-Cola 2L');
  });

  it('ignores case and stray spaces in the id', () => {
    expect(productNameFromCardapio('emp_Frango com Espinafre e Cheddar')).toBe(
      'Empanada de Frango com Espinafre e Cheddar'
    );
    expect(productNameFromCardapio('EMP_ROMEU')).toBe(
      'Empanada Romeu e Julieta'
    );
  });

  it('keeps emp_carne, emp_hamburguer and emp_Bacon Cheeseburger as three distinct items', () => {
    expect(productNameFromCardapio('emp_carne')).toBe(
      'Empanada de Carne com Ovos'
    );
    expect(productNameFromCardapio('emp_hamburguer')).toBe(
      'Empanada Hamburguer'
    );
    expect(productNameFromCardapio('emp_Bacon Cheeseburger')).toBe(
      'Empanada Bacon Cheeseburger'
    );
  });

  it('returns undefined for unknown ids', () => {
    expect(productNameFromCardapio('nao_existe')).toBeUndefined();
  });
});
