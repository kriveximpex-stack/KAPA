'use strict';
// SANDBOX DEMO – never deploy. Runs the real dashboard and website with sign-in off and an in-memory
// Google Sheets/Drive stand-in that executes the actual Apps Script code. Everything you change here
// (content, enquiries, quotations) is discarded when you stop it. Use `npm start` for real work.
const { startApp } = require('./harness');
(async () => {
  const port = Number(process.env.PORT || 4000);
  const app = await startApp({ port, drive: true });
  console.log(`\nSandbox demo running: dashboard ${app.base}/   website ${app.base}/preview/`);
  console.log('Google services are simulated in memory. Changes are discarded on exit (Ctrl+C).\n');
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.stop(); process.exit(0); });
})().catch(e => { console.error(e.message); process.exit(1); });
