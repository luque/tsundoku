import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { LIBRO_VACIO } from '../compartido/tipos.ts';
import { Almacen } from '../servidor/almacen.ts';

let dir: string;
let csv: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'tsundoku-')); csv = join(dir, 'libros.csv'); });
afterEach(() => rm(dir, { recursive: true }));

const libro = (d: object) => ({ ...LIBRO_VACIO, ...d });

test('lo que se guarda se vuelve a leer igual, con caracteres difíciles', async () => {
  const a = new Almacen(dir);
  await a.altaBiblioteca({ nombre: 'Casa Coto', descripcion: '' });
  const [l] = await a.alta([libro({
    titulo: '=1+1; "Ñandú"', autores: ['Ana Pérez', 'Luis Gil'], isbn: '84-376-0494-X', biblioteca: 'Casa Coto', notas: 'una\ndos',
  })]);
  assert.deepEqual((await new Almacen(dir).catalogo()).libros, [l]);
  const texto = await readFile(csv, 'utf8');
  assert.match(texto, /978-8437604947/);
  assert.match(texto, /'=1\+1/);
  assert.equal(texto.charCodeAt(0), 0xfeff);
});

test('recoge los cambios hechos con Excel: Windows-1252, comas, filas sin ID y columnas propias', async () => {
  await writeFile(csv, Buffer.from('Título,Autores,Biblioteca,Prestado a\r\nFicciones,Jorge Luis Borges,Oficina,Íñigo\r\n', 'latin1'));
  const a = new Almacen(dir);
  const c = await a.catalogo();
  assert.equal(c.libros[0].titulo, 'Ficciones');
  assert.equal(c.bibliotecas[0].nombre, 'Oficina');
  await a.editar(c.libros[0].id, { ...c.libros[0], notas: 'x' });
  const texto = await readFile(csv, 'utf8');
  assert.match(texto, /Prestado a/);
  assert.match(texto, /Íñigo/);
  assert.equal((await new Almacen(dir).catalogo()).libros[0].id, c.libros[0].id);
});

test('una edición externa no se pierde al guardar después desde la aplicación', async () => {
  const a = new Almacen(dir);
  await a.alta([libro({ titulo: 'Uno' })]);
  await writeFile(csv, (await readFile(csv, 'utf8')).replace('Uno', 'Uno corregido'));
  await a.alta([libro({ titulo: 'Dos' })]);
  assert.deepEqual((await a.catalogo()).libros.map((l) => l.titulo), ['Uno corregido', 'Dos']);
});

test('un CSV irreconocible no se sobrescribe', async () => {
  await writeFile(csv, 'esto no;es un catálogo\r\n1;2\r\n');
  await assert.rejects(new Almacen(dir).alta([libro({ titulo: 'X' })]), /falta la columna/);
  assert.match(await readFile(csv, 'utf8'), /esto no/);
});

test('altas simultáneas: no se pierde ninguna', async () => {
  const a = new Almacen(dir);
  await Promise.all(Array.from({ length: 25 }, (_, i) => a.alta([libro({ titulo: `L${i}` })])));
  assert.equal((await new Almacen(dir).catalogo()).libros.length, 25);
});

test('un alta con un error no deja libros a medias', async () => {
  const a = new Almacen(dir);
  await assert.rejects(a.alta([libro({ titulo: 'Bien' }), libro({ titulo: ' ' })]), /título/);
  assert.equal((await a.catalogo()).libros.length, 0);
});

test('bibliotecas: renombrar arrastra los libros y no se borra una con libros', async () => {
  const a = new Almacen(dir);
  const b = await a.altaBiblioteca({ nombre: 'Casa Coto', descripcion: '' });
  await a.altaBiblioteca({ nombre: 'Oficina', descripcion: '' });
  const [l] = await a.alta([libro({ titulo: 'Uno', biblioteca: 'Casa Coto' })]);
  await assert.rejects(a.altaBiblioteca({ nombre: 'casa coto', descripcion: '' }), /Ya existe/);
  await a.editarBiblioteca('Casa Coto', { ...b, nombre: 'El Coto' });
  assert.equal((await a.libro(l.id)).biblioteca, 'El Coto');
  await assert.rejects(a.borrarBiblioteca('El Coto'), /1 libro/);
  await a.mover([l.id], 'Oficina', 'Estante 2');
  await a.borrarBiblioteca('El Coto');
  assert.deepEqual((await a.catalogo()).bibliotecas.map((x) => x.nombre), ['Oficina']);
});

test('guarda una copia diaria de cómo estaba el fichero', async () => {
  const a = new Almacen(dir);
  await a.alta([libro({ titulo: 'Uno' })]);
  await a.alta([libro({ titulo: 'Dos' })]);
  assert.equal((await readdir(join(dir, 'copias'))).filter((n) => n.startsWith('libros-')).length, 1);
});
