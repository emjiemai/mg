import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inSoum, number, parseRows } from '../src/columns.ts';

const HEAD = ['НАИМЕНОВАНИЕ', 'АРТИКУЛ', 'БАРКОД', 'КОЛ-ВО', 'ЦЕНА ПОСТАВКИ (USD)', 'РОЗНИЧНАЯ ЦЕНА (UZS)', 'Код упаковки', 'ИКПУ', 'КАТЕГОРИЯ', 'БРЕНД', 'ЕДИНИЦА ИЗМЕРЕНИЯ', 'ПОСТАВЩИК', 'ОПИСАНИЕ', 'V_Бокс', 'Местоположение / Номер коробки'];

test('the Russian template is read, with dollars turned into so‘m', () => {
  const [row] = inSoum(parseRows([HEAD, ['Cup', 'C-1', '123', '10', '2,5', '50 000', '77', '0690', 'Home', 'B', 'шт.', 'S', 'White', 'V1', 'Box 4']]), 12000);
  assert.deepEqual(row, { name: 'Cup', sku: 'C-1', barcode: '123', qty: '10', supply: '30000', retail: '50000', category: 'Home', brand: 'B', unit: 'pcs', supplier: 'S', description: 'White',
    traits: { 'Код упаковки': '77', 'ИКПУ': '0690', 'V_Бокс': 'V1', 'Местоположение / Номер коробки': 'Box 4' } });
  assert.throws(() => inSoum(parseRows([HEAD, ['Cup', '', '', '', 'abc', '5']]), 12000), /Row 2/);
});

test('thousands are read in any usual form, and an unclear number stops the file', () => {
  for (const s of ['50000', '50 000', '50,000', '50.000', '50,000.00', '50.000,00']) assert.equal(Number(number(s, true)), 50000, s);
  assert.equal(number('1,250,000', true), '1250000');
  assert.equal(number('33333.33', true), '33333.33');
  assert.equal(number('12650,5', true), '12650.5');
  assert.equal(number('2,5', false), '2.5');
  assert.equal(number('0,125', false), '0.125');
  assert.equal(number('1.234', false), '1.234');
  assert.throws(() => parseRows([['name', 'retail', 'qty'], ['A', '5', '1'], ['B', '5', '1,500']]), /Row 3: 1,500 can be read in two ways. Write 1500 or 1.5/);
});
