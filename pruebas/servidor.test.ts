import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { serve } from '@hono/node-server';
import { writeBarcode } from 'zxing-wasm/writer';
import { LIBRO_VACIO } from '../compartido/tipos.ts';
import { crearApp } from '../servidor/app.ts';
import { Config } from '../servidor/config.ts';
import { isbnsEnFoto } from '../servidor/reconocer.ts';

let dir: string;
let base: string;
let servidor: ReturnType<typeof serve>;
let config: Config;

before(async () => {
  for (const v of ['TSUNDOKU_DIGITALES', 'TSUNDOKU_CONTRASENA', 'TSUNDOKU_HOST']) delete process.env[v];
  dir = await mkdtemp(join(tmpdir(), 'tsundoku-'));
  await mkdir(join(dir, 'digitales', 'Novela'), { recursive: true });
  await mkdir(join(dir, 'web'));
  await mkdir(join(dir, 'digitales', '@eaDir'));
  await writeFile(join(dir, 'digitales', 'Novela', 'Año.pdf'), '%PDF-0123456789');
  await writeFile(join(dir, 'digitales', '@eaDir', 'x.pdf'), 'x');
  await writeFile(join(dir, 'secreto.pdf'), 'secreto');
  await symlink(join(dir, 'secreto.pdf'), join(dir, 'digitales', 'enlace.pdf'));
  config = new Config(dir);
  const app = crearApp(config, join(dir, 'web'));
  await new Promise<void>((ok) => { servidor = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (i) => { base = `http://127.0.0.1:${i.port}/api`; ok(); }); });
});
after(async () => { servidor.close(); await rm(dir, { recursive: true }); });

const json = (metodo: string, ruta: string, d: unknown, headers = {}) =>
  fetch(base + ruta, { method: metodo, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(d) });
const alta = async (d: object) => (await (await json('POST', '/libros', [{ ...LIBRO_VACIO, titulo: 'T', ...d }])).json())[0];

test('abre los digitales, también por rangos', async () => {
  const l = await alta({ formato: 'Digital', archivo: 'Novela/Año.pdf' });
  const r = await fetch(`${base}/libros/${l.id}/archivo`);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal(await r.text(), '%PDF-0123456789');
  const parte = await fetch(`${base}/libros/${l.id}/archivo`, { headers: { Range: 'bytes=5-7' } });
  assert.equal(parte.status, 206);
  assert.equal(parte.headers.get('content-range'), 'bytes 5-7/15');
  assert.equal(await parte.text(), '012');
  const fin = await fetch(`${base}/libros/${l.id}/archivo`, { headers: { Range: 'bytes=-3' } });
  assert.equal(await fin.text(), '789');
});

test('no sale de la carpeta de digitales', async () => {
  for (const archivo of ['../secreto.pdf', 'enlace.pdf', '/etc/passwd', '../config.json']) {
    const l = await alta({ formato: 'Digital', archivo });
    const r = await fetch(`${base}/libros/${l.id}/archivo`);
    assert.ok([400, 403, 404].includes(r.status), `${archivo} → ${r.status}`);
  }
});

test('sube archivos sin pisar los existentes y lista los que faltan por catalogar', async () => {
  const subir = async () => (await (await fetch(`${base}/digitales/${encodeURIComponent('../Nuevo.pdf')}`, { method: 'POST', body: '%PDF', headers: { 'Content-Type': 'application/octet-stream' } })).json()).ruta;
  assert.equal(await subir(), 'Nuevo.pdf');
  assert.equal(await subir(), 'Nuevo (2).pdf');
  const lista = (await (await fetch(`${base}/digitales`)).json()).map((a: { ruta: string }) => a.ruta);
  assert.ok(lista.includes('Nuevo.pdf'));
  assert.ok(!lista.some((r: string) => r.includes('@eaDir')));
});

test('los ajustes no devuelven las claves ni se cambian desde fuera sin contraseña', async () => {
  await json('PUT', '/ajustes', { claveClaude: 'sk-secreta' });
  const texto = await (await fetch(`${base}/ajustes`)).text();
  assert.ok(!texto.includes('sk-secreta'));
  assert.equal(JSON.parse(texto).tieneClaveClaude, true);
  assert.equal((await json('PUT', '/ajustes', { carpetaDigitales: '/' }, { 'X-Forwarded-For': '10.0.0.9' })).status, 403);
});

test('con contraseña, desde fuera hay que darla', async () => {
  config.guardar({ contrasena: 'añil' });
  const fuera = { 'X-Forwarded-For': '10.0.0.9' };
  const con = (c: string) => ({ ...fuera, Authorization: 'Basic ' + Buffer.from(`yo:${c}`).toString('base64') });
  assert.equal((await fetch(`${base}/catalogo`, { headers: fuera })).status, 401);
  assert.equal((await fetch(`${base}/catalogo`, { headers: con('mal') })).status, 401);
  assert.equal((await fetch(`${base}/catalogo`, { headers: con('añil') })).status, 200);
  assert.equal((await fetch(`${base}/catalogo`)).status, 200);
  config.guardar({ contrasena: '' });
});

test('rechaza datos con forma incorrecta', async () => {
  assert.equal((await json('POST', '/libros', [{ titulo: 'x' }])).status, 400);
  assert.equal((await json('POST', '/libros', [{ ...LIBRO_VACIO, titulo: 'x', portada: 'javascript:alert(1)' }])).status, 400);
});

test('lee el ISBN de un código de barras', async () => {
  const { image } = await writeBarcode('9788437604947', { format: 'EAN13', scale: 3 });
  assert.deepEqual(await isbnsEnFoto(new Uint8Array(await image!.arrayBuffer())), ['9788437604947']);
});
