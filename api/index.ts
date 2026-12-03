import 'dotenv/config';
import express from 'express';
import { initializeDatabase } from '../server/db.ts';
import { createApiRouter } from '../server/api.ts';

initializeDatabase();

const app = express();
app.use(express.json({ limit: '2mb' }));

const apiRouter = createApiRouter();
app.use('/api', apiRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

export default app;
