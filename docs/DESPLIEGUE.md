# Despliegue en producción — paso a paso

Todo el sistema en un servidor con Docker: **plataforma SaaS** (Next.js), **backend Python**
(servicio interno de Meta Ads y agencia), **n8n**, **PostgreSQL** con copias diarias y **Caddy** con
HTTPS automático. Probado de extremo a extremo con `docker compose` (HTTPS, cookies seguras, tiempo
real, n8n, esquemas por empresa, copia y restauración, reinicios).

```
Internet ──443──▶ Caddy ──▶ platform:3000   (https://www.labs24k.com)
                       └──▶ n8n:5678        (https://n8n.labs24k.com)
          (interno)  platform ──▶ app:8000 (Meta Ads)   todos ──▶ db:5432   backup ──▶ ./backups
```

Solo Caddy publica puertos (80 y 443). PostgreSQL, el backend y n8n no son accesibles desde fuera.

## 1. Servidor (15 min)

1. Un VPS en la UE con **4 GB de RAM** y 40 GB de disco como mínimo (Hetzner CX32, OVH, etc.), Ubuntu 24.04.
2. Instala Docker: `curl -fsSL https://get.docker.com | sh`
3. Cortafuegos: abre solo 22 (SSH), 80 y 443.
   `ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable`
4. En tu proveedor de DNS crea tres registros **A** con la IP del servidor:
   `labs24k.com`, `www.labs24k.com` y `n8n.labs24k.com` (el dominio raíz redirige a `www`).

## 2. Código y configuración (10 min)

```bash
git clone <tu-repositorio> plataforma && cd plataforma
cp .env.prod.example .env
nano .env
```

Rellena como mínimo:

| Variable | Qué poner |
|---|---|
| `DOMAIN`, `N8N_DOMAIN`, `ACME_EMAIL` | Tus dominios y un email para Let's Encrypt |
| `POSTGRES_PASSWORD`, `PLATFORM_SECRET`, `N8N_ENCRYPTION_KEY`, `API_KEY`, `OPTOUT_SECRET` | Claves aleatorias: `openssl rand -hex 32`. **Guárdalas en un gestor de contraseñas y no las cambies después** (cifran datos). |
| `PLATFORM_ADMIN_EMAILS` | Tu email (acceso a `/admin`). Con `REQUIRE_ADMIN_2FA=1` la consola exige verificación en dos pasos (actívala en «Mi cuenta»). |
| `PLATFORM_ANTHROPIC_API_KEY` | Clave de Claude de la plataforma (pon un límite de gasto en la consola de Anthropic) |
| `EMAIL_PROVIDER`, `EMAIL_FROM`, `RESEND_API_KEY` | Emails de la plataforma (o `smtp` con `SMTP_*`) |
| `STRIPE_*` | Ver paso 5 |
| Marca (`NEXT_PUBLIC_*`) | Nombre, razón social y email de soporte |

## 3. Arranque (10 min)

```bash
docker compose up -d --build
docker compose ps          # todos "running"; db, app y platform "healthy"
```

- Abre `https://www.labs24k.com`: el certificado HTTPS se emite solo en el primer acceso.
- Regístrate con el email de `PLATFORM_ADMIN_EMAILS`: tendrás la consola en `/admin`.
- Abre `https://n8n.labs24k.com` y crea tu usuario de n8n.

> Si construyes detrás de un proxy corporativo con certificado propio, usa
> `EXTRA_CA_FILE=/ruta/ca.crt docker compose -f docker-compose.yml -f deploy/compose.build-proxy.yml build`.
> En un VPS normal no hace falta.

## 4. Emails (10 min)

1. En Resend: añade y verifica tu dominio (registros SPF/DKIM que te indica).
2. Pon `RESEND_API_KEY` y `EMAIL_FROM` (con ese dominio) en `.env` y `docker compose up -d platform`.
3. Prueba: «¿Olvidaste tu contraseña?» en `/login` debe llegarte en segundos.

Usa un **dominio distinto** para la prospección de tus clientes (sus envíos en frío): no mezcles su
reputación con la de los emails de tu plataforma.

## 5. Stripe (20 min)

1. Crea tres productos con precio mensual (Starter, Growth, Scale) y copia sus `price_…` a `STRIPE_PRICE_*`.
2. *Developers → Webhooks*: endpoint `https://www.labs24k.com/api/billing/webhook` con los eventos
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted` e `invoice.payment_failed`. Copia el secreto a `STRIPE_WEBHOOK_SECRET`.
3. *Settings → Billing → Customer portal*: actívalo (cambio de plan, método de pago, cancelación).
4. Activa Stripe Tax si quieres que calcule el IVA (`STRIPE_AUTOMATIC_TAX=1`).
5. `docker compose up -d platform` y prueba una suscripción en modo test antes de pasar a `sk_live_`.

## 6. Canales con n8n (por cliente o para ti)

Importa las plantillas de `n8n/plantillas/` en tu n8n (guía en `n8n/plantillas/README.md`), rellena
el bloque `CONFIG`, actívalas y pega sus URLs en *Ajustes → Conexiones* de la empresa. El botón
**Probar** confirma la conexión sin gastar nada.

## 7. Copias de seguridad

- El contenedor `backup` hace una copia diaria de las bases `agency` (plataforma, empresas, backend)
  y `n8n` en `./backups`, y borra las de más de `BACKUP_RETENTION_DAYS` días (14 por defecto).
- Copia manual en cualquier momento: `docker compose exec backup sh /backup.sh once`
- **Saca las copias del servidor** (si se pierde el disco, se pierden también las copias). Por ejemplo,
  con `rclone` a un almacenamiento S3/Backblaze cada noche:
  `0 4 * * * rclone sync /root/plataforma/backups remoto:copias-plataforma`

**Restaurar** (probado):

```bash
docker compose stop platform app n8n
docker compose exec -T db psql -U agency -d postgres -c "DROP DATABASE agency" -c "CREATE DATABASE agency"
docker compose exec -T db pg_restore -U agency -d agency --no-owner < backups/agency-AAAAMMDD-HHMMSS.dump
docker compose start platform app n8n
```

Haz un simulacro de restauración una vez al mes en un servidor de pruebas.

## 8. Actualizar a una versión nueva

```bash
docker compose exec backup sh /backup.sh once     # copia antes de actualizar
git pull
docker compose up -d --build
```

## 9. Comprobaciones de salud

| Qué | Cómo |
|---|---|
| Plataforma | `curl https://www.labs24k.com/api/health` → `{"ok":true}` |
| Contenedores | `docker compose ps` |
| Registros | `docker compose logs -f platform` (o `app`, `n8n`, `caddy`) |
| Avisos externos | Un monitor gratuito (UptimeRobot, Better Stack) contra `/api/health` cada minuto |

## Límites de esta versión

- Un único servidor: los agentes de cada empresa trabajan en el proceso de la plataforma. Para crecer
  en horizontal hace falta separar el trabajo en un proceso aparte (siguiente fase).
- Las llamadas a los webhooks de las empresas validan la IP resuelta al conectar (anti-SSRF). Si tu n8n
  está en una red privada junto a la plataforma, define `ALLOW_PRIVATE_WEBHOOKS=1`.
- Los webhooks entrantes tienen un límite por empresa (`WEBHOOK_RATE_PER_MIN`, 600 por defecto).
