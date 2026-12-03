# Jeneverbeurs · JavaScript/Vercel

This is a separate, Python-free Vercel version of the jeneverbeurs. The original Python app in the parent folder is unchanged. The interface uses plain HTML, CSS and JavaScript; Vercel runs the API on Node.js 22. The BEL 20 full-screen display is available at `/bel20.html`.

## Deploy

1. In Vercel, set this folder (`vercel-js`) as the project's **Root Directory**, or run the Vercel CLI from this folder:

   ```powershell
   cd .\vercel-js
   npx vercel
   ```

2. Connect a Neon PostgreSQL database and set `DATABASE_URL` in the Vercel project's environment variables.
3. Set a private `BEURS_PIN`. Sellers enter this code before recording sales or changing products/settings.
4. Deploy with:

   ```powershell
   npx vercel --prod
   ```

The API uses the existing `jeneverbeurs_state` PostgreSQL table and JSON state format. Point `DATABASE_URL` at the same database as the Python/Vercel version to continue using its saved sales and product settings. Vercel's filesystem is not used for persistence. The local `jeneverbeurs_data.json` file is not automatically copied to the database.

Products can be added, configured, and deleted from **Verkoop & Beheer**. Deleting a product also deletes its associated sales history and results.

The manager can set an event end time in Belgian local time or a duration of 15 minutes to 24 hours. New sales stop at the configured end. Resetting clears sales and rounds, restores each product's configured starting price, and keeps the product list and cost settings.

The BEL 20 year-end data is bundled with the app, so serving the chart does not require an external market-data request. Four surprise crash discounts per event remain server-side and are not exposed as a schedule.

## Test

```powershell
npm test
```
