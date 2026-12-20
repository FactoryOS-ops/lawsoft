import { serve } from '@hono/node-server';
import { app } from './app.ts';

const port = Number(process.env.API_PORT ?? process.env.PORT ?? 4000);
serve({ fetch: app.fetch, port, hostname: process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' }, () => console.log(`api ready on ${port}`));
