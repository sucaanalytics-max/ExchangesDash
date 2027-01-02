# Sign-in for the dashboard

`dashboard/middleware.js` puts the whole site (every page, data file and `/api` route) behind a Microsoft sign-in
for `@tuskinvest.com` accounts, the same rule as OctoTusk. It does nothing until `AUTH_REQUIRED` is `1`, so merging
the code changes nothing on its own.

## What stays public

- `/api/trigger-live-polls` and `/api/trigger-scheduled`: Vercel Cron cannot sign in, and both check their own
  bearer secrets (`CRON_SECRET` / `CRON_TRIGGER_SECRET`).
- `/api/pulse` and `/api/house-targets`: OctoTusk's server reads them (the Tusk Pulse page; its BSE, MCX and NSE
  targets) and cannot sign in. Both check the same bearer token, `PULSE_READ_TOKEN`: 32+ random characters
  (`openssl rand -hex 32`), the same value in the ExchangesDash and OctoTusk Vercel projects, Production. Unset, too
  short or wrong, they answer `401`. To revoke, change it in both and redeploy both.
- The favicons, `apple-touch-icon.png` and `og-image.png` (browser tabs and link previews).
- A link-preview robot (Slack, Teams, WhatsApp) asking for a page: it gets a card with the dashboard's name and logo, nothing
  from the site. Anyone can claim to be one, so nothing else may go on that card.
- Everything read from `raw.githubusercontent.com` (Tusk's broker tracker, the brokers engine, `analyst/`): that is
  GitHub, not this site, so it is not affected. Making the repository private is a separate decision.

## Turning it on (once)

1. **App registration.** In Microsoft Entra (portal.azure.com, App registrations), either open OctoTusk's
   registration or create a new one in the same tenant ("ExchangesDash", single tenant). Under Authentication, add the
   Web redirect URI `https://exchangesdash.vercel.app/auth/callback`. A new registration needs a client secret
   (Certificates & secrets) and nothing else: the default `openid email profile` permissions are enough.
   A separate registration is the cleaner choice (rotating one site's secret does not touch the other).
2. **Vercel, ExchangesDash project, Settings, Environment Variables, Production only:**

   | Variable | Value |
   |---|---|
   | `AUTH_URL` | `https://exchangesdash.vercel.app` |
   | `AZURE_TENANT_ID` | the tenant id (the same value as OctoTusk's) |
   | `AUTH_MICROSOFT_ENTRA_ID_ID` | the registration's Application (client) ID |
   | `AUTH_MICROSOFT_ENTRA_ID_SECRET` | its client secret |
   | `AUTH_SESSION_SECRET` | 32+ random characters, e.g. `openssl rand -hex 32`; never OctoTusk's |
   | `AUTH_REQUIRED` | `1` (set this last) |

   Optional: `AUTH_ALLOWED_DOMAIN` (default `tuskinvest.com`).
3. **Redeploy** production (env changes apply to new deployments only).
4. **Check:** open the site in a private window. It should go to Microsoft, then back to the page you asked for.
   `curl -sI https://exchangesdash.vercel.app/data/nse_dashboard_data.json` should answer `401`.

## Behaviour

- A signed-out page view redirects to `/auth/login` and returns to the same page afterwards. A signed-out data,
  `/api` or non-GET request gets `401 {"error":"sign_in_required"}` (no redirect, so the dashboard's own fetches
  never land on Microsoft's page).
- A session lasts 12 hours (cookie `ed_session`, HttpOnly, Secure, HMAC-signed). After that the next page load signs
  in again, usually without a prompt since Microsoft remembers the browser. A tab left open overnight shows load
  errors until it is reloaded.
- `/auth/logout` signs out of this site only.
- If `AUTH_REQUIRED` is `1` but any other setting is missing or malformed, every gated path answers `503` (fails
  closed) and the cron endpoints keep working.

## Saving valuation inputs for everyone

`/api/valuation-inputs` stores the Valuation Model's inputs for all users (Supabase `valuation_inputs`, schema and
change log in `valuation_sync_schema.sql`): one row per exchange, and since 2 Jan 2027 one per broker with a PAT model
(`ANGELONE`, `GROWW`), which also holds that broker's PAT Predictor inputs. A table made before that date needs
`valuation_inputs_brokers.sql` run once, or a broker's save is refused by the table's check (HTTP 502). Reading needs sign-in like the rest of the site. Saving also needs a PIN,
and the saver's e-mail is stored with each change in `valuation_inputs_log`. Vercel settings, Production only (so a
preview cannot write):

- `SUPABASE_URL`, with `SUPABASE_SERVICE_KEY` or `SUPABASE_SERVICE_ROLE_KEY` (the name Vercel's Supabase integration
  uses; the first wins if both are set): the project that holds the tables, NSE-BSE. Without them the dashboard shows the
  file's defaults and says saving is not set up.
- `VALUATION_SAVE_PIN`: at least 6 characters, marked Sensitive, not a PIN used elsewhere. Without it the saved inputs
  still show, but nobody can save (nor can anyone while `AUTH_REQUIRED` is off; readers then see no saver's name). To change it or stop saves, edit or remove it and redeploy.

Five wrong PINs in a row lock that person out for 15 minutes. The count is per running function instance, so it slows
guessing rather than ruling it out; every wrong PIN is in the Vercel log with the person's e-mail.

## Rolling back / revoking

- Turn it off: remove `AUTH_REQUIRED` (or set anything but `1`) and redeploy.
- Sign everyone out: change `AUTH_SESSION_SECRET` and redeploy.
- Block a person: they lose access when their Microsoft account is disabled, at their next sign-in (within 12 hours);
  change `AUTH_SESSION_SECRET` to make it immediate.

Tests: `python3 -m unittest tests.test_auth_middleware` (Node, mocked token endpoint).
