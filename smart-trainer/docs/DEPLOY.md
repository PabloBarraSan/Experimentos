# Despliegue de smart-trainer

Producción: https://rodillo.kitraining.app (sitio estático en el VPS de kitraining.app, con nginx).

## Flujo

1. Push a `main` que toque `smart-trainer/**`.
2. GitHub Action `.github/workflows/deploy-rodillo.yml`: `npm ci`, `npm test`, `npm run build` y envío de `dist/` (sin `server/` ni `.map`)
   al VPS por SSH. Allí `kt-deploy` crea una release nueva, conserva los ficheros con hash de la anterior y cambia la web de golpe.
3. La Action comprueba que `https://rodillo.kitraining.app/version.txt` devuelve el SHA publicado.

Si fallan los tests, no se publica nada. Hasta noviembre de 2026 iba por la rama `deploy-rodillo` y el Git de Plesk; esa rama ya no se usa.

## Conexión con training-app

La app habla con `https://app.kitraining.app` (login y `/api/smart-trainer/*`). El origen `https://rodillo.kitraining.app`
está permitido en `backend/config.js` de training-app (CORS).

## Certificado

Let's Encrypt con renovación automática en el VPS (certbot). Detalle en `docs/DEPLOY_VPS.txt` de training-app.
