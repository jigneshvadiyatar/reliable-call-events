import express from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';

const modes = ['success', 'failure', 'timeout'];

function matches(value, expected) {
  const bytes = Buffer.from(value ?? '');
  return bytes.length === expected.length && timingSafeEqual(bytes, expected);
}

function verify(req, tenant) {
  const timestamp = req.get('X-Webhook-Timestamp');
  if (!Buffer.isBuffer(req.body) || !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
    return false;
  }
  const digest = createHmac('sha256', tenant.secret)
    .update(timestamp + '.').update(req.body).digest('hex');
  return matches(req.get('X-Webhook-Signature'), Buffer.from('sha256=' + digest));
}

export function createReceiver(tenants, timeout, controlToken, resolveTenant) {
  const app = express();
  const states = new Map();
  function register(path, tenant) {
    states.set(path, {
      ...tenant, mode: path === 'bank' ? 'failure' : 'success',
      accepted: new Set(), events: []
    });
  }

  for (const [path, tenant] of tenants) register(path, tenant);

  app.param('tenant', async (req, res, next, path) => {
    if (!states.has(path) && resolveTenant) {
      const tenant = await resolveTenant(path);
      if (tenant && !states.has(path)) register(path, tenant);
    }
    req.tenant = states.get(path);
    if (!req.tenant) return res.sendStatus(404);
    next();
  });

  const raw = express.raw({ type: 'application/json', limit: '64kb', inflate: false });
  app.post('/webhooks/:tenant', raw, (req, res) => {
    const tenant = req.tenant;
    const signatureValid = verify(req, tenant);
    function reply(status, eventId = null, duplicate = false) {
      tenant.events.unshift({
        eventId, timestamp: new Date().toISOString(), status, signatureValid, duplicate, mode: tenant.mode
      });
      tenant.events.length = Math.min(100, tenant.events.length);
      if (status === 'timeout') {
        const timer = setTimeout(() => res.sendStatus(504), timeout + 1000);
        res.once('close', () => clearTimeout(timer));
        return;
      }
      res.sendStatus(status);
    }

    if (!signatureValid) return reply(401);
    let payload;
    try {
      payload = JSON.parse(req.body.toString('utf8'));
    } catch {
      return reply(400);
    }
    const eventId = payload?.eventId;
    if (payload?.workspaceId !== tenant.id || !eventId ||
        eventId !== req.get('X-Webhook-Event-Id')) return reply(400);

    if (tenant.accepted.has(eventId)) return reply(200, eventId, true);
    if (tenant.mode === 'failure') return reply(500, eventId);
    if (tenant.mode === 'timeout') return reply('timeout', eventId);
    tenant.accepted.add(eventId);
    return reply(200, eventId);
  });

  if (process.env.NODE_ENV !== 'production' && controlToken) {
    if (!/^[a-f0-9]{64}$/i.test(controlToken ?? '')) {
      throw new Error('Expected a 32-byte hex receiver control token');
    }
    const token = Buffer.from(controlToken);
    app.use('/controls', (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
          !matches(req.get('X-Receiver-Token'), token)) return res.sendStatus(401);
      next();
    });
    app.get('/controls/:tenant/mode', (req, res) => res.json({ mode: req.tenant.mode }));
    app.get('/controls/:tenant/events', (req, res) => res.json({ data: req.tenant.events }));
    app.post('/controls/:tenant/mode', express.json({ limit: '1kb' }), (req, res) => {
      if (!modes.includes(req.body?.mode) || Object.keys(req.body).length !== 1) {
        return res.sendStatus(400);
      }
      req.tenant.mode = req.body.mode;
      res.json({ mode: req.tenant.mode });
    });
  }

  app.use((error, req, res, next) => res.sendStatus(error.status === 413 ? 413 : 400));
  return app;
}
