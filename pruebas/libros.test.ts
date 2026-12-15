import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mismoLibro, normalizarIsbn } from '../compartido/libros.ts';

test('normaliza ISBN-10, ISBN-13 y rechaza los erróneos', () => {
  assert.equal(normalizarIsbn('978-84-376-0494-7'), '9788437604947');
  assert.equal(normalizarIsbn('84-376-0494-X'), '9788437604947');
  assert.equal(normalizarIsbn('9788437604948'), null);
  assert.equal(normalizarIsbn('9,78844E+12'), null);
});

test('detecta duplicados aunque cambien tildes, mayúsculas u orden del autor', () => {
  const a = { titulo: 'Cien años de soledad', autores: ['Gabriel García Márquez'], isbn: '' };
  assert.ok(mismoLibro(a, { titulo: 'CIEN AÑOS DE SOLEDAD', autores: ['García Márquez, Gabriel'] }));
  assert.ok(!mismoLibro(a, { titulo: 'Cien años de soledad', autores: ['Otro Nombre'] }));
  assert.ok(!mismoLibro(a, { titulo: 'El otoño del patriarca', autores: a.autores, isbn: '' }));
});
