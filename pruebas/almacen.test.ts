import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Reloj } from '../compartido/hlc.ts';
import { Replica } from '../compartido/replica.ts';
import { LIBRO_VACIO } from '../compartido/tipos.ts';
import type { Cambio } from '../compartido/tipos.ts';
import { Almacen } from '../servidor/almacen.ts';

let dir: string;
let csv: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'tsundoku-')); csv = join(dir, 'libros.csv'); });
afterEach(() => rm(dir, { recursive: true }));

const libro = (d: object) => ({ ...LIBRO_VACIO, ...d });
const espera = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

test('lo que se guarda se vuelve a leer igual, con caracteres difíciles', async () => {
  const a = new Almacen(dir);
  const b = await a.altaBiblioteca({ nombre: 'Casa Coto', descripcion: '' });
  const [l] = await a.alta([libro({
    titulo: '=1+1; "Ñandú"', autores: ['Ana Pérez', 'Luis Gil'], isbn: '84-376-0494-X', biblioteca: b.id, notas: 'una\ndos',
  })]);
  assert.deepEqual((await new Almacen(dir).catalogo()).libros, [l]);
  const texto = await readFile(csv, 'utf8');
  assert.match(texto, /978-8437604947/);
  assert.match(texto, /'=1\+1/);
  assert.match(texto, /;Casa Coto;/);
  assert.equal(texto.charCodeAt(0), 0xfeff);
});

test('migra unos CSV sin estado: Windows-1252, comas, filas sin ID, columnas propias y bibliotecas por nombre', async () => {
  await writeFile(csv, Buffer.from('Título,Autores,Biblioteca,Prestado a\r\nFicciones,Jorge Luis Borges,Oficina,Íñigo\r\n', 'latin1'));
  const a = new Almacen(dir);
  const c = await a.catalogo();
  assert.equal(c.libros[0].titulo, 'Ficciones');
  assert.equal(c.bibliotecas[0].nombre, 'Oficina');
  assert.equal(c.libros[0].biblioteca, c.bibliotecas[0].id);
  await a.editar(c.libros[0].id, { ...c.libros[0], notas: 'x' });
  const texto = await readFile(csv, 'utf8');
  assert.match(texto, /Prestado a/);
  assert.match(texto, /Íñigo/);
  assert.match(await readFile(join(dir, 'bibliotecas.csv'), 'utf8'), new RegExp(c.bibliotecas[0].id));
  assert.equal((await new Almacen(dir).catalogo()).libros[0].id, c.libros[0].id);
});

test('una edición externa no se pierde al guardar después desde la aplicación', async () => {
  const a = new Almacen(dir);
  await a.alta([libro({ titulo: 'Uno' })]);
  await espera(15);
  await writeFile(csv, (await readFile(csv, 'utf8')).replace('Uno', 'Uno corregido'));
  await a.alta([libro({ titulo: 'Dos' })]);
  assert.deepEqual((await a.catalogo()).libros.map((l) => l.titulo), ['Uno corregido', 'Dos']);
});

test('Excel guardando una copia antigua no deshace lo que llegó después', async () => {
  const a = new Almacen(dir);
  const [uno] = await a.alta([libro({ titulo: 'Uno', notas: 'nota' })]);
  const abierto = await readFile(csv, 'utf8'); // lo que abre Excel
  await a.alta([libro({ titulo: 'Dos' })]);
  await a.editar(uno.id, { ...uno, notas: 'nota cambiada en el móvil' });
  await espera(15);
  // En Excel se corrige el título de «Uno» y se guarda encima.
  await writeFile(csv, abierto.replace('Uno', 'Uno (Excel)'));
  const { libros } = await a.catalogo();
  assert.deepEqual(libros.map((l) => l.titulo), ['Uno (Excel)', 'Dos']);
  assert.equal(libros[0].notas, 'nota cambiada en el móvil');
});

test('borrar una fila en Excel borra el libro', async () => {
  const a = new Almacen(dir);
  await a.alta([libro({ titulo: 'Uno' }), libro({ titulo: 'Dos' })]);
  await espera(15);
  await writeFile(csv, (await readFile(csv, 'utf8')).split('\r\n').filter((f) => !f.startsWith('Dos;')).join('\r\n'));
  assert.deepEqual((await a.catalogo()).libros.map((l) => l.titulo), ['Uno']);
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

test('bibliotecas: renombrar no toca los libros y no se borra una con libros', async () => {
  const a = new Almacen(dir);
  const coto = await a.altaBiblioteca({ nombre: 'Casa Coto', descripcion: '' });
  const oficina = await a.altaBiblioteca({ nombre: 'Oficina', descripcion: '' });
  const [l] = await a.alta([libro({ titulo: 'Uno', biblioteca: coto.id })]);
  await assert.rejects(a.altaBiblioteca({ nombre: 'casa coto', descripcion: '' }), /Ya existe/);
  await a.editarBiblioteca(coto.id, { ...coto, nombre: 'El Coto' });
  assert.equal((await a.libro(l.id)).biblioteca, coto.id);
  assert.match(await readFile(csv, 'utf8'), /;El Coto;/);
  await assert.rejects(a.borrarBiblioteca(coto.id), /1 libro/);
  await a.mover([l.id], oficina.id, 'Estante 2');
  await a.borrarBiblioteca(coto.id);
  assert.deepEqual((await a.catalogo()).bibliotecas.map((x) => x.nombre), ['Oficina']);
});

test('guarda una copia diaria de cómo estaba el fichero', async () => {
  const a = new Almacen(dir);
  await a.alta([libro({ titulo: 'Uno' })]);
  await a.alta([libro({ titulo: 'Dos' })]);
  assert.equal((await readdir(join(dir, 'copias'))).filter((n) => n.startsWith('libros-')).length, 1);
});

// Sincronización

/** Un dispositivo: su réplica, su cola de pendientes y su cursor. */
class Dispositivo {
  replica: Replica;
  pendientes: Cambio[] = [];
  cursor = 0;
  constructor(nodo: string, ahora: () => number = Date.now) { this.replica = new Replica(new Reloj(nodo, undefined, ahora)); }
  hacer(cambios: Cambio[]) { this.pendientes.push(...cambios); }
  async sync(a: Almacen) {
    const enviados = this.pendientes.splice(0);
    let cursor = this.cursor;
    for (;;) {
      const { respuesta } = await a.sincronizar({ nodo: this.replica.reloj.nodo, cursor, cambios: cursor === this.cursor ? enviados : [] });
      const tocadas = new Set(this.pendientes.map((c) => `${c.tipo}:${c.id}|${c.campo}`));
      for (const c of respuesta.cambios) {
        this.replica.reloj.recibir(c.t);
        this.replica.aplicar(c, !tocadas.has(`${c.tipo}:${c.id}|${c.campo}`));
      }
      cursor = respuesta.cursor;
      if (!respuesta.hayMas) break;
    }
    this.cursor = cursor;
    return this.replica.catalogo();
  }
}

test('dos dispositivos sin conexión editan campos distintos del mismo libro: se conservan los dos cambios', async () => {
  const a = new Almacen(dir);
  const movil = new Dispositivo('movil');
  const portatil = new Dispositivo('portatil');
  const { libros: [l], cambios } = movil.replica.alta([libro({ titulo: 'Rayuela' })]);
  movil.hacer(cambios);
  await movil.sync(a);
  await portatil.sync(a);
  movil.hacer(movil.replica.editar(l.id, { ...l, notas: 'prestado a Ana' }).cambios);
  portatil.hacer(portatil.replica.editar(l.id, { ...l, ubicacion: 'Salón' }).cambios);
  await movil.sync(a);
  await portatil.sync(a);
  const final = await movil.sync(a);
  assert.deepEqual(final, portatil.replica.catalogo());
  assert.deepEqual(final, await a.catalogo());
  assert.equal(final.libros[0].notas, 'prestado a Ana');
  assert.equal(final.libros[0].ubicacion, 'Salón');
});

for (const inicial of [7, 13, 42, 99, 2024]) test(`convergencia (semilla ${inicial}): cambios aleatorios con relojes desfasados acaban igual en todas las réplicas`, async () => {
  const a = new Almacen(join(dir, String(inicial)));
  const desfases = [-90_000, 0, 120_000];
  const dispositivos = desfases.map((d, i) => new Dispositivo(`d${i}`, () => Date.now() + d));
  // mulberry32: determinista, para que un fallo se pueda repetir.
  let semilla = inicial;
  const azar = (n: number) => {
    semilla = (semilla + 0x6d2b79f5) | 0;
    let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
  };
  for (let paso = 0; paso < 300; paso++) {
    const d = dispositivos[azar(dispositivos.length)];
    const { libros, bibliotecas } = d.replica.catalogo();
    try {
      switch (azar(6)) {
        case 0: d.hacer(d.replica.alta([libro({ titulo: `L${paso}`, biblioteca: bibliotecas[azar(bibliotecas.length + 1)]?.id ?? '' })]).cambios); break;
        case 1: if (libros.length) { const l = libros[azar(libros.length)]; d.hacer(d.replica.editar(l.id, { ...l, notas: `n${paso}` }).cambios); } break;
        case 2: if (libros.length) d.hacer(d.replica.borrar(libros[azar(libros.length)].id)); break;
        case 3: d.hacer(d.replica.altaBiblioteca({ nombre: `B${azar(4)}`, descripcion: '' }).cambios); break;
        case 4: if (bibliotecas.length) d.hacer(d.replica.borrarBiblioteca(bibliotecas[azar(bibliotecas.length)].id)); break;
        default: await d.sync(a);
      }
    } catch {
      // Operaciones que la réplica local rechaza (nombre repetido, biblioteca con libros…).
    }
  }
  for (let vuelta = 0; vuelta < 2; vuelta++) for (const d of dispositivos) await d.sync(a);
  const servidor = await a.catalogo();
  assert.ok(servidor.libros.length > 5 && servidor.bibliotecas.length > 0, 'la prueba ha hecho cambios de verdad');
  for (const d of dispositivos) assert.deepEqual(d.replica.catalogo(), servidor);
  // Invariantes: nombres únicos y ningún libro apunta a una biblioteca que no existe.
  const nombres = servidor.bibliotecas.map((b) => b.nombre.toLowerCase());
  assert.equal(new Set(nombres).size, nombres.length);
  for (const l of servidor.libros) assert.ok(!l.biblioteca || servidor.bibliotecas.some((b) => b.id === l.biblioteca));
});

test('invariantes: una biblioteca borrada en un sitio y usada sin conexión en otro se recupera', async () => {
  const a = new Almacen(dir);
  const movil = new Dispositivo('movil');
  const portatil = new Dispositivo('portatil');
  const { biblioteca, cambios } = portatil.replica.altaBiblioteca({ nombre: 'Salón', descripcion: '' });
  portatil.hacer(cambios);
  await portatil.sync(a);
  await movil.sync(a);
  portatil.hacer(portatil.replica.borrarBiblioteca(biblioteca.id));
  movil.hacer(movil.replica.alta([libro({ titulo: 'Rayuela', biblioteca: biblioteca.id })]).cambios);
  await portatil.sync(a);
  await movil.sync(a);
  const final = await portatil.sync(a);
  assert.deepEqual(final.bibliotecas.map((b) => b.nombre), ['Salón']);
  assert.equal(final.libros[0].biblioteca, biblioteca.id);
});

test('invariantes: dos bibliotecas con el mismo nombre creadas sin conexión se fusionan', async () => {
  const a = new Almacen(dir);
  const movil = new Dispositivo('movil');
  const portatil = new Dispositivo('portatil');
  for (const d of [movil, portatil]) {
    const { biblioteca, cambios } = d.replica.altaBiblioteca({ nombre: 'Salón', descripcion: '' });
    d.hacer(cambios);
    d.hacer(d.replica.alta([libro({ titulo: `De ${d.replica.reloj.nodo}`, biblioteca: biblioteca.id })]).cambios);
    await d.sync(a);
  }
  const final = await movil.sync(a);
  assert.equal(final.bibliotecas.length, 1);
  assert.ok(final.libros.every((l) => l.biblioteca === final.bibliotecas[0].id));
  assert.deepEqual(final, await portatil.sync(a));
});

test('sync: es idempotente, rechaza valores no válidos y vuelve a sellar las marcas del futuro', async () => {
  const a = new Almacen(dir);
  const futuro = new Dispositivo('futuro', () => Date.now() + 3_600_000);
  const { libros: [l], cambios } = futuro.replica.alta([libro({ titulo: 'Rayuela' })]);
  const peticion = { nodo: 'futuro', cursor: 0, cambios };
  const r1 = (await a.sincronizar(peticion)).respuesta;
  const r2 = (await a.sincronizar(peticion)).respuesta;
  assert.equal(r2.cursor, r1.cursor);
  assert.ok(r1.cambios.every((c) => Date.parse(c.t.slice(0, 24)) < Date.now() + 60_000), 'marcas vueltas a sellar');

  const malo = { tipo: 'libro' as const, id: l.id, campo: 'titulo', v: '', t: new Reloj('otro').marcar() };
  const r3 = (await a.sincronizar({ nodo: 'otro', cursor: r1.cursor, cambios: [malo] })).respuesta;
  assert.match(r3.rechazados[0].motivo, /título/);
  assert.equal(r3.rechazados[0].actual?.v, 'Rayuela');
});

test('sync: pagina las respuestas grandes', async () => {
  const a = new Almacen(dir);
  await a.alta(Array.from({ length: 400 }, (_, i) => libro({ titulo: `L${i}` })));
  const d = new Dispositivo('nuevo');
  const c = await d.sync(a);
  assert.equal(c.libros.length, 400);
});
