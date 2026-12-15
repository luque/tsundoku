import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LIBRO_VACIO } from '../compartido/tipos.ts';
import { Almacen } from '../servidor/almacen.ts';
import { Config } from '../servidor/config.ts';
import { coincide, elegirEdicion, mismaEditorial, numeroEdicion } from '../servidor/ediciones.ts';
import type { Edicion } from '../servidor/ediciones.ts';
import { Portadas } from '../servidor/portadas.ts';

const l = (titulo: string, ...autores: string[]) => ({ titulo, autores });

test('solo acepta sin preguntar una portada del mismo título y autor', () => {
  assert.ok(coincide(l('Mindstorms', 'Seymour Papert'), l('Mindstorms: Children, Computers', 'Seymour A. Papert')));
  assert.ok(!coincide(l('Effective Modern C++', 'Scott Meyers'), l('Effective C++', 'Scott Meyers')));
  assert.ok(!coincide(l('Programming C++', 'Ana Gil'), l('Programming C#', 'Ana Gil')));
  assert.ok(!coincide(l('Nada', 'Carmen Laforet'), l('Nada', 'Janne Teller')));
  assert.ok(!coincide(l('Nada'), l('Nada', 'Carmen Laforet')));
});

test('guarda imágenes, no descarga de sitios desconocidos y respeta la portada elegida a mano', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tsundoku-'));
  try {
    const almacen = new Almacen(dir);
    const p = new Portadas(new Config(dir));
    const ruta = await p.guardar(new Uint8Array([0xff, 0xd8, 1, 2]));
    assert.equal((await p.leer(ruta.split('/')[1])).headers.get('content-type'), 'image/jpeg');
    await assert.rejects(p.guardar(new TextEncoder().encode('<svg onload=x>')), /JPEG/);
    await assert.rejects(p.descargar('http://127.0.0.1:4321/api/ajustes'), /catálogo conocido/);
    await assert.rejects(p.descargar('https://covers.openlibrary.org.malo.com/x.jpg'), /catálogo conocido/);
    await assert.rejects(p.leer('../config.json'), /No existe/);
    const [libro] = await almacen.alta([{ ...LIBRO_VACIO, titulo: 'X', portada: 'https://elegida/a.jpg' }]);
    assert.equal(await almacen.rellenar({ ...libro, portada: '' }, { portada: ruta }), false);
    assert.equal((await almacen.libro(libro.id)).portada, 'https://elegida/a.jpg');
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('compara editoriales y números de edición', () => {
  assert.ok(mismaEditorial("O'Reilly", "O'Reilly Media, Incorporated"));
  assert.ok(mismaEditorial('MIT Press', 'The MIT Press'));
  assert.ok(mismaEditorial('GNU Press / Free Software Foundation', 'Free Software Foundation'));
  assert.ok(!mismaEditorial('Cambridge University Press', 'Oxford University Press'));
  assert.ok(!mismaEditorial('Editorial', 'Press'));
  assert.equal(numeroEdicion('Second Edition'), 2);
  assert.equal(numeroEdicion('2nd ed.'), 2);
  assert.equal(numeroEdicion('3.ª edición'), 3);
  assert.equal(numeroEdicion('Solr in Action'), null);
});

test('elige la edición de la editorial, idioma y número correctos, o ninguna', () => {
  const base = { ...LIBRO_VACIO, titulo: 'Code Complete', subtitulo: 'Second Edition', autores: ['Steve McConnell'], editorial: 'Microsoft Press', idioma: 'Inglés' };
  const e = (isbn: string, o: Partial<Edicion>): Edicion => ({ titulo: 'Code complete', autores: ['Steve McConnell'], editorial: 'Microsoft Press', idioma: 'Inglés', isbn, detalle: '', ...o });
  const todas = [e('1', { anio: '1993' }), e('2', { idioma: 'Alemán', detalle: '2nd ed.' }), e('3', { detalle: '2nd ed., ebook' }), e('4', { editorial: 'Otra', detalle: '2nd ed.' }), e('5', { titulo: 'Code Complete, Second Edition' })];
  assert.equal(elegirEdicion(base, todas)?.isbn, '5');
  assert.equal(elegirEdicion({ ...base, subtitulo: 'Third Edition' }, todas), null);
  assert.equal(elegirEdicion({ ...base, editorial: '' }, todas), null);
  assert.equal(elegirEdicion({ ...base, subtitulo: 'For version 7.3.1' }, todas), null);
});
