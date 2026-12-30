# smart-trainer (rodillo.kitraining.app)

App web para controlar el rodillo por Bluetooth. Vite y JavaScript sin framework; sincroniza con training-app.

- **Un push a `main` que toque esta carpeta publica en producción.** Espera al sí del usuario. Detalle en `docs/DEPLOY.md`.
- El repo es público: nada de claves ni datos de personas.
- Antes de dar algo por hecho: `npm test`, `npm run lint` y `npm run flujo` (abre todas las pantallas en Chrome sin ventana, también sin red; unos 40 s).
- El service worker (`src/pwa/sw-template.js`) sirve primero de la caché: un fichero que cambia sin cambiar de nombre no le llega a
  quien ya lo tiene. Los modelos nuevos se importan con `?url` para que lleven hash. `sw.js` de la raíz solo se usa en desarrollo.
- `three.js` no debe entrar en el arranque: las vistas 3D se cargan con `import()`.
- Lo que toca Bluetooth no se puede comprobar aquí: dilo y deja que el usuario lo pruebe con el rodillo.

## Mejora continua

En cada encargo: quitar lo que ya no se usa en lo que se toca, medir antes y después y acortar esperas. Lo pequeño y claro se
arregla de paso; lo grande o que cambie el producto, se propone. Qué se ha probado ya: `docs/PROMPTS_MEJORA.txt`.
