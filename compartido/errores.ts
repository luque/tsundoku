/** Error con un mensaje pensado para enseñárselo tal cual a quien usa la aplicación. */
export class ErrorUsuario extends Error {
  readonly estado: 400 | 403 | 404 | 409 | 502 | 503;
  constructor(mensaje: string, estado: ErrorUsuario['estado'] = 400) {
    super(mensaje);
    this.estado = estado;
  }
}
