// ============================================================================
// QR · se genera en el navegador; el enlace de la sala no pasa por terceros
// ============================================================================

import qrcode from 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/+esm';

/** SVG nítido a cualquier tamaño, con el margen blanco que exige la norma. */
export function qrSvg(text) {
  const qr = qrcode(0, 'M'); // versión automática, corrección de errores media
  qr.addData(text);
  qr.make();

  const count = qr.getModuleCount();
  const margin = 4;
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) path += `M${col + margin} ${row + margin}h1v1h-1z`;
    }
  }
  const size = count + margin * 2;
  return `<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="Código QR para entrar a la sala" shape-rendering="crispEdges">
    <rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#10281f"/></svg>`;
}
