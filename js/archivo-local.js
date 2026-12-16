// Script clásico (no módulo) a propósito: los navegadores bloquean los módulos
// cuando la página se abre con doble clic (file://). Sin este aviso, quien la
// abra así vería una pantalla vacía sin explicación.
if (location.protocol === 'file:') {
  document.body.innerHTML =
    '<main class="landing"><p class="setup-warning">' +
    'El bingo no funciona abriendo el archivo con doble clic. Súbelo a GitHub Pages ' +
    'o ábrelo con un servidor local: en esta carpeta ejecuta <strong>npx http-server</strong> ' +
    'y entra a la dirección que te muestre.</p></main>';
}