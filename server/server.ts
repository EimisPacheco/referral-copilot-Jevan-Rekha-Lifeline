import { createApp, lakebase, serving, server } from '@databricks/appkit';
import { setupReferralRoutes } from './routes/referral/referral-routes';
import { setupConversationRoutes } from './routes/referral/conversation-routes';
import { setupCostRoutes } from './routes/referral/cost-routes';
import { setupExploreRoutes } from './routes/referral/explore-routes';

createApp({
  plugins: [
    lakebase(),
    // `embed` -> databricks-gte-large-en (1024-d query embeddings).
    // `llm`   -> a chat model for translate-in / localize-out (multilingual).
    // Endpoint names are injected via EMBED_ENDPOINT / LLM_ENDPOINT (app.yaml
    // valueFrom the serving_endpoint resources). DATABRICKS_SERVING_ENDPOINT_NAME
    // is also set to satisfy the serving plugin's required default-endpoint check.
    serving({ endpoints: { embed: { env: 'EMBED_ENDPOINT' }, llm: { env: 'LLM_ENDPOINT' } } }),
    server(),
  ],
  async onPluginsReady(appkit) {
    await setupReferralRoutes(appkit);
    setupConversationRoutes(appkit);
    setupCostRoutes(appkit);
    setupExploreRoutes(appkit);
    // Expose the (browser, referrer-restricted) Google Maps key to the client
    // so the 3D map can load it. Empty string -> client falls back to the 2D map.
    appkit.server.extend((app) => {
      app.get('/api/config', (_req, res) => {
        res.json({
          googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY ?? '',
          // Tells the client whether the OpenAI Realtime voice agent is available
          // (the "Talk" button hides itself when no key is configured).
          voiceEnabled: !!process.env.OPENAI_API_KEY,
        });
      });

      // Mint a short-lived OpenAI Realtime ephemeral key so the browser can open a
      // WebRTC voice-to-voice session WITHOUT ever seeing the standard API key.
      // The browser POSTs its SDP offer straight to OpenAI with this `value`.
      app.post('/api/realtime/token', async (_req, res) => {
        const key = process.env.OPENAI_API_KEY;
        if (!key) {
          res.status(503).json({ error: 'voice agent not configured' });
          return;
        }
        const model = process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime';
        try {
          const r = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              session: { type: 'realtime', model, audio: { output: { voice: 'marin' } } },
            }),
          });
          const data = (await r.json()) as { value?: string; expires_at?: number };
          if (!r.ok || !data.value) {
            res.status(502).json({ error: 'token mint failed', detail: data });
            return;
          }
          res.json({ value: data.value, expires_at: data.expires_at, model });
        } catch (e) {
          res.status(502).json({ error: 'token mint failed', detail: (e as Error).message });
        }
      });
    });
  },
}).catch(console.error);
