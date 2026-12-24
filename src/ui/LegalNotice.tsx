export function LegalNotice() {
  return (
    <p className="secondary legal">
      Aplicación no oficial, sin relación con Portfolio Performance. Incluye código de ese proyecto, © Andreas Buchen y
      colaboradores. Se ofrece sin garantía, bajo la{' '}
      <a href="https://www.eclipse.org/legal/epl-v10.html" target="_blank" rel="noreferrer">
        Eclipse Public License 1.0
      </a>
      .{' '}
      <a href="https://github.com/edezacas/portfolio-mobile" target="_blank" rel="noreferrer">
        Código fuente
      </a>
      .{' '}
      <a href={`${import.meta.env.BASE_URL}licencias.txt`} target="_blank" rel="noreferrer">
        Licencias de terceros
      </a>
      .
    </p>
  );
}
