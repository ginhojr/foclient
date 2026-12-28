import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify from 'fastify';
import { env } from './config/env';
import { prisma } from './lib/prisma';
import { initSocketServer } from './lib/socket';
import { aiAgentsRoutes } from './routes/ai-agents.routes';
import { authRoutes } from './routes/auth.routes';
import { billingRoutes } from './routes/billing.routes';
import { campaignsRoutes } from './routes/campaigns.routes';
import { contactsRoutes } from './routes/contacts.routes';
import { conversationsRoutes } from './routes/conversations.routes';
import { dashboardRoutes } from './routes/dashboard.routes';
import { dealsRoutes } from './routes/deals.routes';
import { onboardingRoutes } from './routes/onboarding.routes';
import { opticalRoutes } from './routes/optical.routes';
import { protocolsRoutes } from './routes/protocols.routes';
import { scheduleRoutes } from './routes/schedule.routes';
import { teamRoutes } from './routes/team.routes';
import { whatsappRoutes } from './routes/whatsapp.routes';
import { whatsAppManager } from './providers/whatsapp/WhatsAppManager';
import { startAutomationScheduler } from './services/automation-engine.service';
import { startReminderScheduler } from './services/schedule-notifications.service';

async function bootstrap() {
  const app = Fastify({
    logger: {
      level: env.NODE_ENV === 'development' ? 'info' : 'warn',
    },
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'FOCLIENT SaaS Multi-tenant API',
        description:
          'Back-end Multi-tenant FOCLIENT — WhatsApp Real (Baileys Multi-Device / Meta Cloud API), CRM Kanban, Inbox Omnichannel, Agentes de IA RAG, Cobrança Pix e LGPD.',
        version: '1.0.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
      },
      security: [{ bearerAuth: [] }],
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
    },
  });

  // Global error handler: convert Neon/Prisma connection & quota failures into fast HTTP 503
  app.setErrorHandler((error, _request, reply) => {
    const errMsg = String((error as any)?.message ?? '');
    const isDbUnavailable =
      (error as any)?.name === 'PrismaClientInitializationError' ||
      /Can't reach database server|exceeded the quota|402 Payment Required|P1001|P1002/i.test(errMsg);

    if (isDbUnavailable) {
      app.log.warn({ err: errMsg.slice(0, 240) }, 'Database unavailable / Neon suspended');
      return reply.status(503).send({
        error:
          'Banco de dados temporariamente indisponível. Verifique o status/cota do Neon PostgreSQL ou tente novamente em instantes.',
        code: 'DB_UNAVAILABLE',
      });
    }

    const statusCode =
      typeof (error as any)?.statusCode === 'number' && (error as any).statusCode >= 400
        ? (error as any).statusCode
        : 500;
    if (statusCode >= 500) {
      app.log.error(error);
    }
    return reply.status(statusCode).send({
      error: (error as any)?.message || 'Erro interno no servidor',
    });
  });

  // Zero-DB Liveness probe for Render health checks (NEVER wakes Neon or crash-loops on DB outage!)
  app.get(
    '/api/live',
    {
      schema: {
        tags: ['System'],
        summary: 'Liveness probe leve sem consulta ao banco (ideal para healthCheckPath no Render)',
      },
    },
    async () => ({
      status: 'ok',
      service: 'foclient-api',
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    })
  );

  // Healthcheck endpoint: lightweight by default so periodic Render probes NEVER keep Neon awake 24/7
  // or trigger 500 -> SIGTERM restart loops. Pass ?db=1 to force a live Neon check (4s timeout).
  app.get(
    '/api/health',
    {
      schema: {
        tags: ['System'],
        summary: 'Verifica saúde da API (use ?db=1 para testar conexão ao vivo com o Neon PostgreSQL)',
      },
    },
    async (request, reply) => {
      const query = (request.query as { db?: string } | undefined) ?? {};
      const checkDbNow = query.db === '1' || query.db === 'true';

      if (!checkDbNow) {
        return {
          status: 'ok',
          database: 'lazy-check (pass ?db=1 for live Neon probe)',
          whatsappEngine: 'Baileys 7.3 Multi-Device WebSocket + Meta Cloud API Adapter',
          uptimeSec: Math.round(process.uptime()),
          timestamp: new Date().toISOString(),
        };
      }

      try {
        const tenantCount = await Promise.race<number>([
          prisma.tenant.count(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('DB_HEALTH_TIMEOUT')), 4000)
          ),
        ]);
        return {
          status: 'ok',
          database: 'neon-postgresql-connected',
          tenantsCount: tenantCount,
          whatsappEngine: 'Baileys 7.3 Multi-Device WebSocket + Meta Cloud API Adapter',
          timestamp: new Date().toISOString(),
        };
      } catch (err: any) {
        return reply.status(503).send({
          status: 'degraded',
          database: 'neon-postgresql-unreachable',
          error: err?.message?.slice(0, 180) || 'Database unreachable',
          timestamp: new Date().toISOString(),
        });
      }
    }
  );

  // Register Domain Routes
  await app.register(authRoutes);
  await app.register(dashboardRoutes);
  await app.register(conversationsRoutes);
  await app.register(whatsappRoutes);
  await app.register(dealsRoutes);
  await app.register(contactsRoutes);
  await app.register(aiAgentsRoutes);
  await app.register(billingRoutes);
  await app.register(scheduleRoutes);
  await app.register(onboardingRoutes);
  await app.register(opticalRoutes);
  await app.register(campaignsRoutes);
  await app.register(teamRoutes);
  await app.register(protocolsRoutes);

  await app.ready();

  // Attach Socket.io to Fastify's underlying Node HTTP server
  initSocketServer(app.server);

  // Start automated WhatsApp Appointment Reminder Scheduler (every 60s)
  startReminderScheduler();
  // Start deterministic Campaigns & Automations Scheduler (every 60s)
  startAutomationScheduler();

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  console.log(`\n🚀 FOCLIENT Backend running at http://localhost:${env.PORT}`);
  console.log(`📚 OpenAPI / Swagger Docs available at http://localhost:${env.PORT}/docs`);
  console.log(`⚡ Socket.io Real-time Server attached & ready\n`);

  // Graceful shutdown so rolling deploys (e.g. Render) release Baileys WebSockets cleanly
  // without wiping PostgreSQL Multi-Device credentials or fighting the incoming container.
  let shuttingDown = false;
  const handleShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Shutdown] Received ${signal}. Closing WhatsApp sockets & HTTP server gracefully...`);
    try {
      await whatsAppManager.gracefulShutdown();
      await app.close();
      await prisma.$disconnect();
    } catch (err) {
      console.warn('[Shutdown] Warning while closing resources:', err);
    } finally {
      process.exit(0);
    }
  };
  process.once('SIGTERM', () => {
    void handleShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void handleShutdown('SIGINT');
  });

  // Auto-restore persisted WhatsApp Multi-Device sessions without requiring new QR Code.
  // In production, wait 12s so any outgoing rolling-deploy container finishes releasing its sockets first.
  const restoreDelayMs =
    process.env.WA_AUTORECONNECT_DELAY_MS !== undefined
      ? Math.max(0, Number(process.env.WA_AUTORECONNECT_DELAY_MS) || 0)
      : env.NODE_ENV === 'production'
        ? 12000
        : 0;

  whatsAppManager.restorePersistedSessions(restoreDelayMs).catch((err) =>
    console.warn('[Bootstrap] WhatsApp auto-restore warning:', err)
  );
}

bootstrap().catch((err) => {
  console.error('❌ Fatal error starting FOCLIENT Backend:', err);
  process.exit(1);
});
