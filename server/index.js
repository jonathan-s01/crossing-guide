import { createApp, loadConfig } from './app.js';

const config = loadConfig();
const app = createApp(config);

app.server.listen(config.port, config.host, () => {
  console.log(`Crossing Guide listening on http://${config.host}:${config.port}`);
  console.log(`Data directory: ${config.dataDir}`);
  if (!process.env.CONTACT_EMAIL) {
    console.log('Tip: set CONTACT_EMAIL so OpenStreetMap services can reach you if your usage causes problems.');
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    app.close().then(() => process.exit(0));
  });
}
