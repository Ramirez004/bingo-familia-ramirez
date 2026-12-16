# Bingo Familia Ramirez · 75 balotas

La balotera va en un computador, una tablet o un celular; cada jugador lleva su cartón en el suyo.
HTML, CSS y JavaScript sin frameworks ni compilación. Supabase guarda las salas y sincroniza todo en vivo.

## Configuración

### 1. Supabase

1. Crea un proyecto en [supabase.com](https://supabase.com).
2. Abre **SQL Editor → New query**, pega todo `schema.sql` y pulsa **Run**.
   Se puede ejecutar varias veces sin perder datos: **si ya lo habías ejecutado con una versión anterior, vuelve a hacerlo** para tener la verificación del bingo. Si falla en la línea de `pg_cron`, activa la extensión en **Database → Extensions** y vuelve a ejecutarlo.
3. Copia la **URL del proyecto** y la **anon key** (o la nueva *publishable key*, `sb_publishable_…`) desde **Project Settings → API**.
4. Pégalas al inicio de `js/config.js`:

   ```js
   export const SUPABASE_URL = 'https://abcdefgh.supabase.co';
   export const SUPABASE_ANON_KEY = 'eyJ… o sb_publishable_…';
   ```

   Esa clave es pública por diseño y puede ir en el repositorio. La `service_role` y las `sb_secret_…` **nunca**.

### 2. Probar en tu computador

Con doble clic no funciona: los navegadores bloquean los módulos en `file://`. En esta carpeta ejecuta:

```powershell
npx http-server -c-1
```

El QR apunta a la dirección desde la que abriste `host.html`. Para entrar con un celular en la misma Wi-Fi, abre el host con la IP de red que muestra ese comando (por ejemplo `http://192.168.1.20:8080`), no con `localhost`.

Para simular varios jugadores en un solo computador, abre cada uno en una ventana de incógnito o en otro navegador: las pestañas normales comparten la misma sesión.

### 3. GitHub Pages

1. Crea un repositorio y sube el contenido de esta carpeta (con `index.html` en la raíz).
2. En **Settings → Pages**, elige **Deploy from a branch**, rama `main`, carpeta `/ (root)`.
3. Tu bingo queda en `https://TU-USUARIO.github.io/TU-REPO/`.

### 4. Comprobar que quedó bien

En el SQL Editor:

```sql
-- Debe devolver rooms y players
select tablename from pg_publication_tables where pubname = 'supabase_realtime';

-- Debe devolver bingo-limpiar-salas
select jobname, schedule, active from cron.job;
```

## Cómo se juega

1. El anfitrión abre la balotera, elige con qué se gana (línea, columna, diagonal, letra X o cartón lleno) y crea la sala. Un cartoncito animado muestra todas las formas de ganar con lo elegido.
2. Los jugadores escanean el QR (o escriben el código), ponen su nombre y **eligen su tabla**: cada una es de una sola persona, la primera que la tome. Pueden cambiarla hasta que empiece la partida. Antes de empezar, la **✕** junto a un nombre saca a esa persona de la sala; si fue un error, puede volver a entrar.
3. El anfitrión inicia la partida y **gira la perilla**: se agarra con el dedo o el mouse y se le da una vuelta en círculo. Tras un instante de suspenso sale la balota.
   También gira al mantener presionados **ESPACIO**, el botón o la esfera (en el celular vertical, la perilla o el botón; deslizando hacia abajo está el tablero). Con la balota grande en pantalla, un toque la cierra antes de tiempo.
4. Cada jugador marca su cartón **a mano**. Puede marcar cualquier casilla: nada le avisa si se le pasó una o si marcó una que no ha salido.
5. El primero que toque **¡BINGO!** detiene el juego y su cartón se verifica en la pantalla del anfitrión, casilla por casilla:
   - **Todas salieron:** bingo confirmado y se anuncia al ganador. Con **Seguir jugando** se siguen sacando balotas para buscar otro ganador, con los mismos cartones; quien ya ganó no vuelve a cantar en esa ronda.
   - **Falta alguna:** el juego sigue para todos, con sus marcas intactas, también para quien cantó.

| Botón | Qué hace |
| --- | --- |
| Seguir jugando | Después de un ganador: la misma partida continúa con las balotas que ya salieron |
| Nueva ronda | Mismos jugadores, tablas nuevas para elegir, tablero en cero |
| Reiniciar sala | Saca a todos los jugadores; el código y el QR no cambian |
| Cerrar sala | Termina la sala y el código deja de funcionar |

## Archivos

```
index.html          portada
host.html           balotera, tablero y controles
player.html         cartón del jugador
schema.sql          tablas, índices, RLS, funciones y limpieza automática
css/  base.css      colores, letra, balotas y botones compartidos
      host.css · player.css
js/   config.js     SUPABASE_URL y SUPABASE_ANON_KEY
      bingo.js      azar, cartones y figuras ganadoras (sin pantalla ni red)
      api.js        Supabase: consultas, RPC, tiempo real y reconexión
      machine.js    física de la balotera y su dibujo sencillo, con CSS
      machine3d.js  el modelo 3D (WebGL, con Three.js desde jsDelivr)
      crank.js      la perilla: arrastre en círculos e inercia
      host.js · player.js   lógica de cada pantalla
      ui.js · sound.js · qr.js   piezas compartidas
      festive.js    guirnalda de luces y nieve
      ways.js       cartoncito animado con las formas de ganar
      archivo-local.js      aviso si se abre con doble clic
```

## Ajustes rápidos

Al inicio de `js/host.js`:

| Constante | Qué cambia | Valor |
| --- | --- | --- |
| `TURNS_NEEDED` | Vueltas de perilla por balota | 1 |
| `SUSPENSE` | Segundos de espera, al azar en ese rango (más 0,9 segundos mientras sube) | 0,8 a 1,2 |
| `REVEAL_HOLD` | Milisegundos que la balota queda grande | 1100 |
| `WIN_GAP` | Balotas de ventaja del ganador sobre el siguiente; 0 = sorteo sin condiciones | 3 |

Los colores están al inicio de `css/base.css`.

## Decisiones que conviene conocer

- **El `host_token` no está en la tabla `rooms`.** Esa tabla la lee cualquiera, así que el token quedaría a la vista. Se guarda solo su hash SHA-256 en un esquema privado, y el host actualiza la sala con funciones (RPC) que lo verifican. No hay ninguna política que permita escribir directo en las tablas.
- **Con balotas ya cantadas no se puede entrar a esa ronda.** El cartón se genera en el celular; quien llegara tarde podría armarse uno con los números que ya salieron. Espera en una pantalla en vivo y entra solo a la siguiente ronda.
- **El bingo lo decide el servidor**, con el cartón guardado, lo que el jugador marcó y las balotas que salieron. Si dos personas cantan a la vez, se verifica la primera que llega; la otra puede cantar de nuevo si esa no se confirma.
- **Solo cuenta lo marcado.** Si alguien completó una línea pero no marcó una casilla, no puede cantar hasta marcarla.
- **Para cantar hay que tener una figura completa marcada**, y el mismo cartón no se verifica dos veces con las mismas balotas. Así nadie frena el juego tocando el botón sin parar.
- **Mientras se verifica no salen balotas.** Si una venía en camino, vuelve a la esfera. Si la pantalla del anfitrión se recarga, la verificación empieza de nuevo.
- **Al salir la balota 75 la partida sigue abierta**, para que quien completó su cartón con la última alcance a cantar.
- **Un solo ganador a la vez.** Con cartones al azar, dos personas completan con la misma balota en 1 de cada 10 partidas de línea y en 1 de cada 5 de cartón lleno. Para evitarlo, en cada balota se baraja un orden completo de las que faltan y se descartan los órdenes en que el ganador no le saca al menos `WIN_GAP` balotas al siguiente; de los que quedan se usa la primera. Sigue siendo al azar y ninguna tabla tiene ventaja (medido en 400.000 partidas con 12 tablas: entre 7,8 % y 9 % cada una; lo ideal es 8,3 %). A los jugadores se les avisa mientras esperan. Con `WIN_GAP = 0` es un sorteo sin condiciones.
- **Las tablas no se guardan en el servidor.** Las n.º 1, 2, 3… de cada ronda salen de una semilla (sala + ronda), así que todos los celulares calculan las mismas. Van en tríos que se reparten los 75 números. Que cada una sea de una sola persona lo garantiza un índice único.
- **La conexión usa dos caminos.** Los cambios llegan por Realtime (WebSocket) y además se consulta cada pocos segundos, por si se perdió alguno. «Sin conexión» solo sale cuando el servidor lleva 9 segundos sin responder por ninguno de los dos. Lo que se puede repetir sin riesgo (sacar una balota, cantar, elegir tabla) se reintenta solo.
- **La balotera 3D es una mejora, no un requisito.** Aparece primero la de CSS y la reemplaza el modelo 3D cuando termina de cargar. Si el dispositivo va lento baja la calidad por pasos y, si no alcanza, vuelve a la sencilla.
- **El anfitrión es de confianza.** El número se sortea en su navegador con `crypto.getRandomValues`, como pide el diseño; el servidor solo garantiza que no se repita. Alguien con conocimientos técnicos y el control de la sala podría elegir la balota. Si algún día hay premios serios, conviene pasar el sorteo al servidor.
- **Los nombres y cartones son legibles** para quien tenga la URL del sitio, porque Realtime lo necesita. Se borran con la sala: vence a las 4 horas y la limpieza corre cada 10 minutos.

## Si algo falla

| Mensaje o síntoma | Solución |
| --- | --- |
| «Faltan las tablas» | Ejecuta `schema.sql` completo |
| «Supabase rechazó la clave» | Revisa `SUPABASE_ANON_KEY`, sin espacios ni comillas de más |
| «Sin conexión. Reconectando…» | El servidor no responde. Revisa el internet de ese dispositivo: wifi de 5 GHz, más cerca del router o cable |
| El QR abre una página que no carga | Abriste el host con `localhost`; usa la IP de red o la dirección de GitHub Pages |
| El proyecto no responde después de días sin uso | Supabase pausa los proyectos gratuitos inactivos: reactívalo en su panel |
