import express from 'express';
import webhookRoutes from './routes/webhook.routes.js';
import callRoutes from './routes/call.routes.js';
import usageRoutes from './routes/usage.routes.js';
import deliveryRoutes from './routes/delivery.routes.js';

const app = express();

app.use(express.json({ limit: '64kb' }));

app.get('/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Reliable Call Events API is running'
  });
});

app.use('/api/webhooks', webhookRoutes);

app.use('/api/calls', callRoutes);

app.use('/api/usage', usageRoutes);

app.use('/api/webhook-deliveries', deliveryRoutes);


// Global error handler

app.use((error, req, res, next) => {
  const allowedStatuses = [400, 401, 403, 404, 409, 413];

  const status = allowedStatuses.includes(error.status)
    ? error.status
    : 500;

  if (status === 500) {
    console.error('API Error:', error);
  }

  res.status(status).json({
    success: false,
    message: status === 500
      ? 'Internal server error'
      : error.message
  });
});

export default app;