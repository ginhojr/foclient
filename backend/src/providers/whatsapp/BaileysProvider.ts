import fs from 'fs';
import path from 'path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
  WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { env } from '../../config/env';
import { encryptSecret } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import { emitToTenant } from '../../lib/socket';
import { generateAgentReply } from '../../services/ai.service';
import { transcribeWhatsAppAudio } from '../../services/audio-transcription.service';
import { assignConversationRoundRobin } from '../../services/queue-routing.service';
import {
  formatPhoneDisplay,
  normalizePhoneDigits,
  serializeContact,
  serializeConversation,
  serializeMessage,
} from '../../services/serializer.service';
import {
  ConnectionState,
  ConnectOptions,
  IWhatsAppProvider,
  SendMessageResult,
  WhatsAppStatusInfo,
} from './IWhatsAppProvider';
import {
  clearPersistedPrismaAuth,
  hasPersistedPrismaAuth,
  listPersistedPrismaAuthTenants,
  migrateLocalSessionDirToPrismaIfNeeded,
  usePrismaAuthState,
} from './prismaAuthState';

interface TenantSessionRuntime {
  sock: WASocket | null;
  status: ConnectionState;
  statusDetail: string | null;
  qrCodeDataUrl: string | null;
  phoneNumber: string | null;
  reconnectAttempts: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  connectGuardTimer: ReturnType<typeof setTimeout> | null;
  hadCredsBeforeConnect: boolean;
  autoRestoreFailed: boolean;
  sentExternalIds: Set<string>;
  processedExternalIds: Set<string>;
  jidByNormalizedPhone: Map<string, string>;
}

const silentLogger = pino({ level: 'silent' });
let cachedWaVersion: { version: [number, number, number]; fetchedAt: number } | null = null;

async function resolveLiveWaVersion(): Promise<[number, number, number]> {
  if (cachedWaVersion && Date.now() - cachedWaVersion.fetchedAt < 60 * 60 * 1000) {
    return cachedWaVersion.version;
  }
  try {
    const latest = await fetchLatestWaWebVersion({});
    if (Array.isArray(latest?.version) && latest.version.length === 3) {
      cachedWaVersion = {
        version: latest.version as [number, number, number],
        fetchedAt: Date.now(),
      };
      return cachedWaVersion.version;
    }
  } catch {
    // Fallback below
  }
  return [2, 3000, 1056633114];
}

export class BaileysProvider implements IWhatsAppProvider {
  public readonly providerType = 'BAILEYS' as const;
  private sessions = new Map<string, TenantSessionRuntime>();
  private connectingLocks = new Map<string, Promise<WhatsAppStatusInfo>>();
  private shuttingDown = false;
  private startupRestoreTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingAiBatches = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>;
      tenantId: string;
      conversationId: string;
      remoteJid: string;
      contactId: string;
      contactName: string;
      contactPhone: string;
      messages: string[];
      quotedMessageId?: string | null;
    }
  >();

  /**
   * Gracefully closes all active Baileys WebSocket connections on SIGTERM/SIGINT
   * WITHOUT revoking Multi-Device credentials in PostgreSQL so rolling deploys
   * on Render never trigger 440 stream-conflict battles between old and new containers.
   */
  public async gracefulShutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.startupRestoreTimer) {
      clearTimeout(this.startupRestoreTimer);
      this.startupRestoreTimer = null;
    }

    for (const [tenantId, rt] of this.sessions.entries()) {
      if (rt.reconnectTimer) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = null;
      }
      if (rt.connectGuardTimer) {
        clearTimeout(rt.connectGuardTimer);
        rt.connectGuardTimer = null;
      }
      if (rt.sock) {
        const oldSock = rt.sock;
        rt.sock = null;
        try {
          oldSock.ev.removeAllListeners('connection.update');
          oldSock.ev.removeAllListeners('messages.upsert');
          oldSock.end(undefined);
          console.log(`[BaileysProvider] Gracefully closed socket for tenant ${tenantId} (creds preserved).`);
        } catch {
          // ignore shutdown close errors
        }
      }
    }
  }

  /**
   * Automatically restores all persisted Multi-Device sessions on server startup
   * from Neon PostgreSQL (and migrates any legacy local `.wa_sessions` folder)
   * so restarting Node.js or redeploying containers never requires re-scanning QR Code.
   *
   * Supports an optional startup delay (e.g. 12s in production) so rolling container deploys
   * let the outgoing container release its WebSocket before the new container connects.
   */
  public async restorePersistedSessions(delayMs = 0): Promise<void> {
    if (process.env.DISABLE_WA_AUTORECONNECT === 'true' || this.shuttingDown) return;

    if (delayMs > 0) {
      console.log(
        `[BaileysProvider] Deferring persisted WhatsApp session restore by ${Math.round(delayMs / 1000)}s to avoid rolling-deploy conflict...`
      );
      await new Promise<void>((resolve) => {
        this.startupRestoreTimer = setTimeout(() => {
          this.startupRestoreTimer = null;
          resolve();
        }, delayMs);
      });
      if (this.shuttingDown) return;
    }

    const tenantIds = new Set<string>();

    try {
      const dbTenants = await listPersistedPrismaAuthTenants();
      for (const id of dbTenants) {
        tenantIds.add(id);
      }
    } catch (err) {
      console.warn('[BaileysProvider] Failed to list PostgreSQL WhatsApp sessions:', err);
    }

    // Legacy local disk check (migrates smoothly to PostgreSQL on first connect)
    const baseDir = path.resolve(process.cwd(), env.WHATSAPP_SESSIONS_DIR);
    if (fs.existsSync(baseDir)) {
      const entries = fs.readdirSync(baseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const tenantId = entry.name;
        if (!/^[0-9a-f-]{36}$/i.test(tenantId)) continue;
        const credsFile = path.join(baseDir, tenantId, 'creds.json');
        if (fs.existsSync(credsFile)) {
          tenantIds.add(tenantId);
        }
      }
    }

    let staggerIdx = 0;
    for (const tenantId of tenantIds) {
      if (this.shuttingDown) break;
      const staggerMs = staggerIdx * 1000;
      staggerIdx += 1;
      setTimeout(() => {
        if (this.shuttingDown) return;
        console.log(
          `[BaileysProvider] Auto-restoring persisted PostgreSQL WhatsApp session for tenant ${tenantId}...`
        );
        this.connect(tenantId, { initiatedByUser: false }).catch((err) =>
          console.warn(`[BaileysProvider] Auto-restore failed for ${tenantId}:`, err?.message || err)
        );
      }, staggerMs);
    }
  }

  private getSessionDir(tenantId: string): string {
    return path.resolve(process.cwd(), env.WHATSAPP_SESSIONS_DIR, tenantId);
  }

  private getOrCreateRuntime(tenantId: string): TenantSessionRuntime {
    let rt = this.sessions.get(tenantId);
    if (!rt) {
      rt = {
        sock: null,
        status: 'DISCONNECTED',
        statusDetail: null,
        qrCodeDataUrl: null,
        phoneNumber: null,
        reconnectAttempts: 0,
        reconnectTimer: null,
        connectGuardTimer: null,
        hadCredsBeforeConnect: false,
        autoRestoreFailed: false,
        sentExternalIds: new Set<string>(),
        processedExternalIds: new Set<string>(),
        jidByNormalizedPhone: new Map<string, string>(),
      };
      this.sessions.set(tenantId, rt);
    }
    return rt;
  }

  private async syncInstanceDb(
    tenantId: string,
    status: ConnectionState,
    phoneNumber?: string | null
  ): Promise<void> {
    try {
      const encryptedSession = encryptSecret(
        JSON.stringify({
          engine: 'baileys-multidevice',
          tenantId,
          status,
          phoneNumber: phoneNumber ?? null,
          updatedAt: new Date().toISOString(),
        })
      );

      await prisma.whatsAppInstance.upsert({
        where: {
          tenantId_name: {
            tenantId,
            name: 'Canal Principal',
          },
        },
        update: {
          provider: 'BAILEYS',
          status,
          phoneNumber: phoneNumber ?? undefined,
          encryptedSession,
          lastConnectedAt: status === 'CONNECTED' ? new Date() : undefined,
        },
        create: {
          tenantId,
          name: 'Canal Principal',
          provider: 'BAILEYS',
          status,
          phoneNumber: phoneNumber ?? null,
          encryptedSession,
          lastConnectedAt: status === 'CONNECTED' ? new Date() : null,
        },
      });

      if (status === 'CONNECTED' && phoneNumber) {
        await prisma.tenant.update({
          where: { id: tenantId },
          data: { whatsappNumber: phoneNumber },
        });
      }
    } catch (err) {
      console.error(`[BaileysProvider] Failed to sync DB for tenant ${tenantId}:`, err);
    }
  }

  public async connect(
    tenantId: string,
    options: ConnectOptions = {}
  ): Promise<WhatsAppStatusInfo> {
    if (this.shuttingDown) {
      return this.getStatus(tenantId);
    }

    const existingLock = this.connectingLocks.get(tenantId);
    if (existingLock && !options.fresh) {
      return existingLock;
    }

    const promise = this.connectInternal(tenantId, options).finally(() => {
      if (this.connectingLocks.get(tenantId) === promise) {
        this.connectingLocks.delete(tenantId);
      }
    });
    this.connectingLocks.set(tenantId, promise);
    return promise;
  }

  private async connectInternal(
    tenantId: string,
    options: ConnectOptions = {}
  ): Promise<WhatsAppStatusInfo> {
    const rt = this.getOrCreateRuntime(tenantId);
    const initiatedByUser = Boolean(options.initiatedByUser);
    const effectiveFresh =
      Boolean(options.fresh) || (initiatedByUser && rt.autoRestoreFailed);

    if (rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
    }
    if (rt.connectGuardTimer) {
      clearTimeout(rt.connectGuardTimer);
      rt.connectGuardTimer = null;
    }

    if (!effectiveFresh && rt.sock && (rt.status === 'CONNECTED' || rt.status === 'QR_READY')) {
      return this.getStatus(tenantId);
    }

    // Close stale socket if any
    if (rt.sock) {
      const oldSock = rt.sock;
      rt.sock = null;
      try {
        oldSock.ev.removeAllListeners('connection.update');
        oldSock.end(undefined);
      } catch {
        // ignore
      }
    }

    const sessionDir = this.getSessionDir(tenantId);

    if (effectiveFresh) {
      rt.phoneNumber = null;
      rt.reconnectAttempts = 0;
      rt.autoRestoreFailed = false;
      try {
        await clearPersistedPrismaAuth(tenantId);
      } catch (err) {
        console.warn('[BaileysProvider] Failed clearing stale PostgreSQL auth for fresh QR:', err);
      }
      try {
        fs.rmSync(sessionDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    } else {
      await migrateLocalSessionDirToPrismaIfNeeded(tenantId, sessionDir);
    }

    const { state, saveCreds, hadExistingCreds } = await usePrismaAuthState(tenantId);
    rt.hadCredsBeforeConnect = hadExistingCreds;
    rt.autoRestoreFailed = false;
    rt.status = 'CONNECTING';
    rt.qrCodeDataUrl = null;
    rt.statusDetail = hadExistingCreds
      ? 'Restaurando sessão salva do WhatsApp...'
      : 'Conectando ao WhatsApp e gerando QR Code...';

    await this.syncInstanceDb(tenantId, 'CONNECTING');
    emitToTenant(tenantId, 'whatsapp:status', {
      tenantId,
      status: 'CONNECTING',
      statusDetail: rt.statusDetail,
      provider: 'BAILEYS',
      engineName: 'Baileys Multi-Device WebSocket',
    });

    const version = await resolveLiveWaVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      logger: silentLogger as any,
      browser: Browsers.ubuntu('Chrome'),
      connectTimeoutMs: 20000,
      defaultQueryTimeoutMs: 60000,
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });

    rt.sock = sock;

    // Guard against stalled handshakes so a session can never stay stuck in CONNECTING forever
    rt.connectGuardTimer = setTimeout(async () => {
      if (rt.sock === sock && rt.status === 'CONNECTING') {
        console.warn(
          `[BaileysProvider] Handshake timeout (22s) in CONNECTING for tenant ${tenantId}; resetting socket.`
        );
        rt.autoRestoreFailed = rt.hadCredsBeforeConnect;
        rt.statusDetail =
          'Tempo limite ao conectar com o WhatsApp. Clique em "Conectar WhatsApp (QR Code)" ou "Forçar Novo QR Code".';
        rt.sock = null;
        rt.status = 'DISCONNECTED';
        try {
          sock.ev.removeAllListeners('connection.update');
          sock.end(new Error('WhatsApp handshake timeout'));
        } catch {
          // ignore
        }
        await this.syncInstanceDb(tenantId, 'DISCONNECTED', rt.phoneNumber);
        emitToTenant(tenantId, 'whatsapp:status', {
          tenantId,
          status: 'DISCONNECTED',
          statusDetail: rt.statusDetail,
          phoneNumber: rt.phoneNumber,
          qrCode: null,
          provider: 'BAILEYS',
          engineName: 'Baileys Multi-Device WebSocket',
        });
      }
    }, 22000);

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      if (this.shuttingDown || (rt.sock && rt.sock !== sock)) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        if (rt.connectGuardTimer) {
          clearTimeout(rt.connectGuardTimer);
          rt.connectGuardTimer = null;
        }
        try {
          const dataUrl = await QRCode.toDataURL(qr, {
            width: 320,
            margin: 2,
            color: { dark: '#0f172a', light: '#ffffff' },
          });
          rt.status = 'QR_READY';
          rt.statusDetail = 'Escaneie o QR Code com o WhatsApp do seu celular.';
          rt.qrCodeDataUrl = dataUrl;
          rt.reconnectAttempts = 0;
          rt.autoRestoreFailed = false;
          await this.syncInstanceDb(tenantId, 'QR_READY');

          emitToTenant(tenantId, 'whatsapp:qr', {
            tenantId,
            qrCode: dataUrl,
            status: 'QR_READY',
            statusDetail: rt.statusDetail,
            provider: 'BAILEYS',
          });
          emitToTenant(tenantId, 'whatsapp:status', {
            tenantId,
            status: 'QR_READY',
            statusDetail: rt.statusDetail,
            qrCode: dataUrl,
            provider: 'BAILEYS',
            engineName: 'Baileys Multi-Device WebSocket',
          });
        } catch (err) {
          console.error('[BaileysProvider] Failed to generate QR DataURL:', err);
        }
      }

      if (connection === 'open') {
        if (rt.connectGuardTimer) {
          clearTimeout(rt.connectGuardTimer);
          rt.connectGuardTimer = null;
        }
        const rawUserId = sock.user?.id ?? '';
        const rawPhone = rawUserId.split(':')[0]?.split('@')[0] ?? '';
        const formattedPhone = rawPhone ? formatPhoneDisplay(rawPhone) : null;

        rt.status = 'CONNECTED';
        rt.statusDetail = null;
        rt.qrCodeDataUrl = null;
        rt.phoneNumber = formattedPhone;
        rt.reconnectAttempts = 0;
        rt.autoRestoreFailed = false;

        await this.syncInstanceDb(tenantId, 'CONNECTED', formattedPhone);
        emitToTenant(tenantId, 'whatsapp:status', {
          tenantId,
          status: 'CONNECTED',
          statusDetail: null,
          phoneNumber: formattedPhone,
          qrCode: null,
          provider: 'BAILEYS',
          engineName: 'Baileys Multi-Device WebSocket',
        });
      }

      if (connection === 'close') {
        if (this.shuttingDown) return;
        if (rt.connectGuardTimer) {
          clearTimeout(rt.connectGuardTimer);
          rt.connectGuardTimer = null;
        }
        const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
        const disconnectMsg = (lastDisconnect?.error as any)?.message || 'unknown';
        console.warn(
          `[BaileysProvider] Connection closed for tenant ${tenantId} (statusCode=${statusCode ?? 'none'}, msg=${disconnectMsg}, attempts=${rt.reconnectAttempts})`
        );
        // ONLY wipe persisted credentials when WhatsApp explicitly revoked/logged out the session (401)
        // or reported a corrupted session (500 badSession). NEVER wipe on 405, 440, 515, 408 or network drops!
        const isExplicitLogout =
          statusCode === DisconnectReason.loggedOut ||
          statusCode === DisconnectReason.badSession;
        const isConnectionReplaced = statusCode === DisconnectReason.connectionReplaced;
        const isQrExpired = statusCode === DisconnectReason.timedOut && rt.status === 'QR_READY';

        rt.sock = null;
        rt.qrCodeDataUrl = null;

        if (statusCode === 405) {
          cachedWaVersion = null; // Refresh WA Web protocol version while KEEPING creds.json intact!
        }

        const maxReconnectAttempts = isConnectionReplaced ? 4 : 5;

        if (isExplicitLogout) {
          rt.phoneNumber = null;
          rt.status = 'DISCONNECTED';
          rt.statusDetail =
            'Sessão encerrada pelo WhatsApp no celular. Clique em "Conectar WhatsApp (QR Code)" para parear novamente.';
          rt.reconnectAttempts = 0;
          rt.autoRestoreFailed = false;
          try {
            await clearPersistedPrismaAuth(tenantId);
          } catch (err) {
            console.warn('[BaileysProvider] Failed to clear PostgreSQL auth state:', err);
          }
          try {
            fs.rmSync(sessionDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
          await this.syncInstanceDb(tenantId, 'DISCONNECTED', null);
          emitToTenant(tenantId, 'whatsapp:status', {
            tenantId,
            status: 'DISCONNECTED',
            statusDetail: rt.statusDetail,
            phoneNumber: null,
            qrCode: null,
            provider: 'BAILEYS',
            engineName: 'Baileys Multi-Device WebSocket',
          });
        } else if (isQrExpired || rt.reconnectAttempts >= maxReconnectAttempts) {
          rt.status = 'DISCONNECTED';
          rt.reconnectAttempts = 0;
          rt.autoRestoreFailed = !isQrExpired && rt.hadCredsBeforeConnect;
          rt.statusDetail = isQrExpired
            ? 'O QR Code expirou antes da leitura. Clique em "Conectar WhatsApp (QR Code)" para gerar um novo.'
            : isConnectionReplaced
              ? 'Sessão temporariamente substituída durante atualização do servidor. Clique em "Conectar WhatsApp (QR Code)" para retomar.'
              : 'A sessão anterior perdeu sincronismo com o WhatsApp. Clique em "Conectar WhatsApp (QR Code)" para gerar um novo QR Code.';
          await this.syncInstanceDb(tenantId, 'DISCONNECTED', rt.phoneNumber);
          emitToTenant(tenantId, 'whatsapp:status', {
            tenantId,
            status: 'DISCONNECTED',
            statusDetail: rt.statusDetail,
            phoneNumber: rt.phoneNumber,
            qrCode: null,
            provider: 'BAILEYS',
            engineName: 'Baileys Multi-Device WebSocket',
          });
        } else if (rt.status !== 'DISCONNECTED') {
          // Automatic reconnect preserving persisted creds.json (handles 515 restartRequired, 405 version refresh, 440 rolling deploy overlap, network hiccups)
          rt.reconnectAttempts += 1;
          const delayMs = isConnectionReplaced
            ? Math.min(8000 * rt.reconnectAttempts, 24000)
            : Math.min(1500 * rt.reconnectAttempts, 6000);
          rt.statusDetail = isConnectionReplaced
            ? 'Sincronizando sessão após atualização do servidor...'
            : `Reconectando sessão WhatsApp (tentativa ${rt.reconnectAttempts}/${maxReconnectAttempts})...`;
          rt.reconnectTimer = setTimeout(() => {
            if (this.shuttingDown) return;
            this.connect(tenantId, { initiatedByUser: false }).catch((err) =>
              console.error('[BaileysProvider] Reconnect error:', err)
            );
          }, delayMs);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const msg of messages) {
        try {
          if (!msg.message) continue;
          const remoteJid = msg.key.remoteJid ?? '';
          if (
            !remoteJid ||
            remoteJid === 'status@broadcast' ||
            remoteJid.endsWith('@g.us') ||
            remoteJid.endsWith('@newsletter')
          ) {
            continue;
          }

          const externalId = msg.key.id ?? '';
          if (msg.key.fromMe) {
            if (externalId && rt.sentExternalIds.has(externalId)) {
              continue;
            }
            continue;
          }

          // Synchronous atomic dedupe BEFORE any async audio download / DB query
          if (externalId) {
            if (rt.processedExternalIds.has(externalId)) {
              continue;
            }
            rt.processedExternalIds.add(externalId);
            if (rt.processedExternalIds.size > 1000) {
              const oldest = rt.processedExternalIds.values().next().value;
              if (oldest) rt.processedExternalIds.delete(oldest);
            }
          }

          let textContent =
            msg.message.conversation ||
            msg.message.extendedTextMessage?.text ||
            msg.message.imageMessage?.caption ||
            msg.message.videoMessage?.caption ||
            msg.message.documentMessage?.caption ||
            '';

          if (!textContent.trim() && msg.message.audioMessage) {
            try {
              const audioBuffer = (await downloadMediaMessage(
                msg,
                'buffer',
                {},
                {
                  logger: pino({ level: 'silent' }) as any,
                  reuploadRequest: sock.updateMediaMessage,
                }
              )) as Buffer;

              const transcript = await transcribeWhatsAppAudio({
                tenantId,
                audioBuffer,
                mimetype: msg.message.audioMessage.mimetype,
              });

              textContent = transcript
                ? `[Áudio transcrito]: ${transcript}`
                : '[Áudio de voz enviado pelo cliente]';
            } catch (audioErr) {
              console.warn('[BaileysProvider] Audio download/transcription error:', audioErr);
              textContent = '[Áudio de voz enviado pelo cliente]';
            }
          }

          if (!textContent.trim()) continue;

          // Resolve phone number from JID (supports @s.whatsapp.net and @lid alt JID)
          const altJid = (msg.key as any).remoteJidAlt as string | undefined;
          const phoneSource =
            remoteJid.endsWith('@s.whatsapp.net')
              ? remoteJid.split('@')[0]
              : altJid?.endsWith('@s.whatsapp.net')
                ? altJid.split('@')[0]
                : remoteJid.split('@')[0];

          const normalizedPhone = normalizePhoneDigits(phoneSource);
          if (!normalizedPhone) continue;

          // Cache exact remoteJid so replies always reach this exact WhatsApp user (even on @lid)
          rt.jidByNormalizedPhone.set(normalizedPhone, remoteJid);

          // Extract quoted/replied WhatsApp message ID (stanzaId) so replies to specific reminders work unambiguously
          const quotedMessageId =
            msg.message.extendedTextMessage?.contextInfo?.stanzaId ||
            msg.message.audioMessage?.contextInfo?.stanzaId ||
            msg.message.imageMessage?.contextInfo?.stanzaId ||
            msg.message.videoMessage?.contextInfo?.stanzaId ||
            msg.message.documentMessage?.contextInfo?.stanzaId ||
            null;

          await this.handleIncomingWhatsAppMessage({
            tenantId,
            remoteJid,
            normalizedPhone,
            pushName: msg.pushName?.trim() || formatPhoneDisplay(normalizedPhone),
            content: textContent.trim(),
            externalId,
            quotedMessageId,
          });
        } catch (err) {
          console.error('[BaileysProvider] Error handling incoming WhatsApp message:', err);
        }
      }
    });

    // Wait for QR Code (or auto-reconnect) so it is returned directly in the HTTP response too
    const waitLimitMs = initiatedByUser ? 8500 : 4500;
    await new Promise<void>((resolve) => {
      let elapsed = 0;
      const interval = setInterval(() => {
        elapsed += 200;
        if (
          rt.status === 'QR_READY' ||
          rt.status === 'CONNECTED' ||
          rt.status === 'DISCONNECTED' ||
          elapsed >= waitLimitMs
        ) {
          clearInterval(interval);
          resolve();
        }
      }, 200);
    });

    // Self-healing fallback: when the user explicitly clicked "Conectar WhatsApp (QR Code)"
    // and stale persisted credentials did not reconnect within 8.5s, discard stale auth keys
    // and immediately generate a fresh scannable QR Code instead of staying stuck in CONNECTING.
    if (
      initiatedByUser &&
      hadExistingCreds &&
      !effectiveFresh &&
      rt.status === 'CONNECTING' &&
      !this.shuttingDown
    ) {
      console.warn(
        `[BaileysProvider] Stale persisted creds stalled for tenant ${tenantId} on user connect; switching to fresh QR Code.`
      );
      return this.connectInternal(tenantId, { fresh: true, initiatedByUser: true });
    }

    return this.getStatus(tenantId);
  }

  private async handleIncomingWhatsAppMessage(params: {
    tenantId: string;
    remoteJid: string;
    normalizedPhone: string;
    pushName: string;
    content: string;
    externalId: string;
    quotedMessageId?: string | null;
  }): Promise<void> {
    const {
      tenantId,
      remoteJid,
      normalizedPhone,
      pushName,
      content,
      externalId,
      quotedMessageId,
    } = params;

    // 0. Idempotency check: never duplicate messages re-delivered during reconnects
    if (externalId) {
      const alreadySaved = await prisma.message.findFirst({
        where: { tenantId, externalId },
        select: { id: true },
      });
      if (alreadySaved) return;
    }

    // 1. Find or create Contact in Neon
    const last8Digits = normalizedPhone.slice(-8);
    let contact = await prisma.contact.findFirst({
      where: {
        tenantId,
        OR: [
          { phoneNormalized: normalizedPhone },
          ...(last8Digits.length === 8 ? [{ phoneNormalized: { endsWith: last8Digits } }] : []),
        ],
      },
    });

    let isNewContact = false;
    if (!contact) {
      isNewContact = true;
      contact = await prisma.contact.create({
        data: {
          tenantId,
          name: pushName,
          phone: formatPhoneDisplay(normalizedPhone),
          phoneNormalized: normalizedPhone,
          email: '',
          stage: 'novo_lead',
          tags: ['WhatsApp Real'],
          origin: 'WhatsApp Direto',
          lgpdConsent: true,
          lgpdConsentAt: new Date(),
          lgpdStatus: 'ativo',
        },
      });

      // Also create an initial CRM Kanban Deal for new real leads
      await prisma.deal.create({
        data: {
          tenantId,
          contactId: contact.id,
          title: `Atendimento WhatsApp — ${pushName}`,
          value: 0,
          stage: 'novo_lead',
          tags: ['WhatsApp Real'],
          origin: 'WhatsApp Direto',
          lastInteractionAt: new Date(),
        },
      });
    } else if (
      pushName &&
      pushName.trim().length >= 2 &&
      !/^[\s+\d()\-]+$/.test(pushName.trim()) &&
      (!contact.name ||
        /^[\s+\d()\-]+$/.test(contact.name.trim()) ||
        contact.name.trim() === contact.phone.trim() ||
        /^cliente(\s+whatsapp)?$/i.test(contact.name.trim()))
    ) {
      // Enrich legacy/outbound-created phone-only contact with the real WhatsApp pushName
      contact = await prisma.contact.update({
        where: { id: contact.id },
        data: { name: pushName.trim() },
      });
    }

    // Cache remoteJid for contact's stored phone digits as well
    rtCacheJid(this.getOrCreateRuntime(tenantId), contact.phoneNormalized, remoteJid);

    // 2. Find or create Conversation
    let conversation = await prisma.conversation.findFirst({
      where: { tenantId, contactId: contact.id },
      orderBy: { updatedAt: 'desc' },
    });

    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: {
          tenantId,
          contactId: contact.id,
          status: 'BOT',
          unreadCount: 1,
          channel: 'WhatsApp Oficial',
          aiSummary: `Lead real conectado via WhatsApp (${contact.phone}).`,
          lastMessageAt: new Date(),
        },
      });
    } else {
      conversation = await prisma.conversation.update({
        where: { id: conversation.id },
        data: {
          unreadCount: { increment: 1 },
          lastMessageAt: new Date(),
        },
      });
    }

    // 3. Save Contact Message in Neon with PostgreSQL transactional advisory lock on externalId
    // Guarantees ZERO duplicates even if TWO backend servers are connected to the same Neon DB!
    let savedMsg;
    if (externalId) {
      const lockKey = `foclient:wa_msg:${tenantId}:${externalId}`;
      const txResult = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        const dup = await tx.message.findFirst({
          where: { tenantId, externalId },
          select: { id: true },
        });
        if (dup) return null;
        return tx.message.create({
          data: {
            tenantId,
            conversationId: conversation.id,
            senderType: 'CONTACT',
            senderName: contact.name,
            content,
            externalId,
          },
        });
      });
      if (!txResult) return; // Already processed by another instance or duplicate event!
      savedMsg = txResult;
    } else {
      savedMsg = await prisma.message.create({
        data: {
          tenantId,
          conversationId: conversation.id,
          senderType: 'CONTACT',
          senderName: contact.name,
          content,
        },
      });
    }

    const fullConv = await prisma.conversation.findUnique({
      where: { id: conversation.id },
      include: {
        assignedUser: { select: { id: true, name: true, role: true } },
        messages: {
          include: { pixCharge: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    // 4. Emit Real-Time WebSocket Events to Inbox
    emitToTenant(tenantId, 'message:new', {
      tenantId,
      conversationId: conversation.id,
      contact: serializeContact(contact),
      isNewContact,
      conversation: fullConv ? serializeConversation(fullConv) : null,
      message: serializeMessage(savedMsg),
    });

    // 4b. Fire deterministic automation triggers (non-blocking, dynamic import avoids cycle)
    void import('../../services/automation-engine.service')
      .then(({ emitAutomationEvent }) => {
        if (isNewContact) {
          void emitAutomationEvent({
            tenantId,
            triggerType: 'LEAD_CREATED',
            contactId: contact.id,
            eventId: `wa-lead:${contact.id}`,
            payload: { message: content },
          });
        }
        void emitAutomationEvent({
          tenantId,
          triggerType: 'MESSAGE_RECEIVED',
          contactId: contact.id,
          eventId: `wa-msg:${savedMsg.id}`,
          payload: { message: content, conversationId: conversation.id },
        });
      })
      .catch(() => {});

    // 5. If Conversation is in BOT mode (IA Active), debounce & aggregate consecutive client messages (3.5s window)
    if (conversation.status === 'BOT') {
      const batchKey = `${tenantId}:${conversation.id}`;
      const existingBatch = this.pendingAiBatches.get(batchKey);
      if (existingBatch) {
        clearTimeout(existingBatch.timer);
        const lastMsgNorm = (existingBatch.messages[existingBatch.messages.length - 1] ?? '')
          .trim()
          .toLowerCase();
        if (content.trim().toLowerCase() !== lastMsgNorm) {
          existingBatch.messages.push(content);
        }
        existingBatch.remoteJid = remoteJid;
        if (quotedMessageId) {
          existingBatch.quotedMessageId = quotedMessageId;
        }
      }

      const aggregatedMessages = existingBatch ? existingBatch.messages : [content];
      const effectiveQuotedMessageId =
        quotedMessageId ?? existingBatch?.quotedMessageId ?? null;
      const timer = setTimeout(() => {
        const batch = this.pendingAiBatches.get(batchKey);
        if (!batch) return;
        this.pendingAiBatches.delete(batchKey);
        this.processAggregatedAIReply(batch).catch((err) =>
          console.error('[BaileysProvider] Error processing aggregated AI reply:', err)
        );
      }, 3500);

      this.pendingAiBatches.set(batchKey, {
        timer,
        tenantId,
        conversationId: conversation.id,
        remoteJid,
        contactId: contact.id,
        contactName: contact.name,
        contactPhone: contact.phone,
        messages: aggregatedMessages,
        quotedMessageId: effectiveQuotedMessageId,
      });
    }
  }

  private async processAggregatedAIReply(batch: {
    tenantId: string;
    conversationId: string;
    remoteJid: string;
    contactId: string;
    contactName: string;
    contactPhone: string;
    messages: string[];
    quotedMessageId?: string | null;
  }): Promise<void> {
    const {
      tenantId,
      conversationId,
      remoteJid,
      contactId,
      contactName,
      contactPhone,
      messages,
      quotedMessageId,
    } = batch;

    // Re-check latest conversation status in DB (in case human assumed during the 3.5s window or deleted)
    const conv = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
      include: {
        contact: true,
        messages: {
          include: { pixCharge: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!conv || conv.status !== 'BOT') return;

    const combinedUserMessage = messages.join('\n').trim();
    // Exclude the trailing messages that belong to the current incoming batch so the LLM doesn't see the latest prompt duplicated
    const priorMessages = conv.messages.slice(0, Math.max(0, conv.messages.length - messages.length));
    const history = priorMessages.slice(-10).map((m) => ({
      sender: m.senderName,
      content: m.content,
    }));

    const aiResult = await generateAgentReply({
      tenantId,
      conversationId: conv.id,
      userMessage: combinedUserMessage,
      contactId,
      contactName,
      contactPhone,
      conversationHistory: history,
      quotedMessageId,
    });

    const tenant = await prisma.tenant.update({
      where: { id: tenantId },
      data: { aiInteractionsUsed: { increment: 1 } },
      include: { aiAgent: true },
    });

    const agentName = tenant.aiAgent?.name ?? 'Clara IA';

    let aiExternalId: string | undefined;
    try {
      const sent = await this.sendTextToJid(tenantId, remoteJid, aiResult.text);
      aiExternalId = sent.externalId;
    } catch (err) {
      console.error('[BaileysProvider] Failed to send AI auto-reply on WhatsApp:', err);
    }

    const aiSavedMsg = await prisma.message.create({
      data: {
        tenantId,
        conversationId: conv.id,
        senderType: 'AI',
        senderName: agentName,
        content: aiResult.text,
        externalId: aiExternalId,
      },
    });

    if (aiResult.triggeredHandoff) {
      // Distribute atomically via Round Robin to next active & available attendant (or leave pending in queue)
      const rr = await assignConversationRoundRobin({
        tenantId,
        conversationId: conv.id,
        reason: `Transbordo automático IA (${contactName})`,
      });

      const handoffNote = rr.assignedUser
        ? `Transbordo automático acionado: ${contactName} encaminhado(a) para ${rr.assignedUser.name}.`
        : `Transbordo automático acionado: ${contactName} aguardando na fila (nenhum atendente disponível no momento).`;

      await prisma.message.create({
        data: {
          tenantId,
          conversationId: conv.id,
          senderType: 'INTERNAL_NOTE',
          senderName: 'Controle de Transbordo IA',
          content: handoffNote,
        },
      });

      emitToTenant(tenantId, 'conversation:handoff', {
        tenantId,
        conversationId: conv.id,
        contactName,
        assignedUserId: rr.assignedUser?.id ?? null,
        assignedUserName: rr.assignedUser?.name ?? null,
        reason: combinedUserMessage,
      });
    } else {
      await prisma.conversation.update({
        where: { id: conv.id },
        data: { lastMessageAt: new Date() },
      });
    }

    const updatedConv = await prisma.conversation.findUnique({
      where: { id: conv.id },
      include: {
        assignedUser: { select: { id: true, name: true, role: true } },
        messages: {
          include: { pixCharge: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    emitToTenant(tenantId, 'message:new', {
      tenantId,
      conversationId: conv.id,
      contact: serializeContact(conv.contact),
      conversation: updatedConv ? serializeConversation(updatedConv) : null,
      message: serializeMessage(aiSavedMsg),
    });
  }

  public async disconnect(tenantId: string): Promise<void> {
    const rt = this.sessions.get(tenantId);
    const sessionDir = this.getSessionDir(tenantId);

    if (rt?.reconnectTimer) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
    }
    if (rt?.connectGuardTimer) {
      clearTimeout(rt.connectGuardTimer);
      rt.connectGuardTimer = null;
    }

    if (rt?.sock) {
      const oldSock = rt.sock;
      rt.sock = null;
      try {
        oldSock.ev.removeAllListeners('connection.update');
        await oldSock.logout();
      } catch {
        try {
          oldSock.end(undefined);
        } catch {
          // ignore
        }
      }
    }

    if (rt) {
      rt.status = 'DISCONNECTED';
      rt.statusDetail = null;
      rt.qrCodeDataUrl = null;
      rt.phoneNumber = null;
      rt.reconnectAttempts = 0;
      rt.autoRestoreFailed = false;
    }

    try {
      await clearPersistedPrismaAuth(tenantId);
    } catch (err) {
      console.warn('[BaileysProvider] Failed clearing PostgreSQL auth on disconnect:', err);
    }

    try {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    } catch {
      // ignore
    }

    await this.syncInstanceDb(tenantId, 'DISCONNECTED', null);
    emitToTenant(tenantId, 'whatsapp:status', {
      tenantId,
      status: 'DISCONNECTED',
      phoneNumber: null,
      qrCode: null,
      provider: 'BAILEYS',
      engineName: 'Baileys Multi-Device WebSocket',
    });
  }

  private async resolveTargetJid(
    rt: TenantSessionRuntime,
    toPhone: string,
    skipCache = false
  ): Promise<string> {
    if (toPhone.includes('@')) return toPhone;
    const digits = normalizePhoneDigits(toPhone);
    if (!digits) {
      throw new Error('Número de telefone inválido para envio no WhatsApp.');
    }

    if (!skipCache) {
      const cachedJid = rt.jidByNormalizedPhone.get(digits);
      if (cachedJid) return cachedJid;
    }

    if (rt.sock) {
      try {
        const results = await rt.sock.onWhatsApp(digits);
        if (results && results.length > 0 && results[0].exists) {
          rt.jidByNormalizedPhone.set(digits, results[0].jid);
          return results[0].jid;
        }
        // Brazilian 9th digit fallback (DDD >= 30 often omits 9th digit on WhatsApp JID)
        if (digits.startsWith('55') && digits.length === 13 && digits[4] === '9') {
          const without9 = digits.slice(0, 4) + digits.slice(5);
          const altResults = await rt.sock.onWhatsApp(without9);
          if (altResults && altResults.length > 0 && altResults[0].exists) {
            rt.jidByNormalizedPhone.set(digits, altResults[0].jid);
            return altResults[0].jid;
          }
        }
        // Brazilian missing 9th digit fallback (12 digits -> insert 9 after DDD)
        if (digits.startsWith('55') && digits.length === 12) {
          const with9 = digits.slice(0, 4) + '9' + digits.slice(4);
          const altResults = await rt.sock.onWhatsApp(with9);
          if (altResults && altResults.length > 0 && altResults[0].exists) {
            rt.jidByNormalizedPhone.set(digits, altResults[0].jid);
            return altResults[0].jid;
          }
        }
      } catch (err) {
        console.warn('[BaileysProvider] onWhatsApp lookup fallback:', (err as any)?.message || err);
      }
    }

    if (digits.length >= 14 && !digits.startsWith('55')) {
      return `${digits}@lid`;
    }

    return `${digits}@s.whatsapp.net`;
  }

  private async sendTextToJid(
    tenantId: string,
    jid: string,
    text: string
  ): Promise<SendMessageResult> {
    const rt = this.getOrCreateRuntime(tenantId);
    if (!rt.sock || rt.status !== 'CONNECTED') {
      return {
        externalId: `sim-${Date.now()}`,
        deliveredVia: 'panel-only (WhatsApp desconectado)',
      };
    }

    const sent = await rt.sock.sendMessage(jid, { text });
    const extId = sent?.key?.id ?? `wa-${Date.now()}`;
    rt.sentExternalIds.add(extId);
    if (rt.sentExternalIds.size > 500) {
      const first = rt.sentExternalIds.values().next().value;
      if (first) rt.sentExternalIds.delete(first);
    }

    return {
      externalId: extId,
      deliveredVia: 'baileys-whatsapp-real',
    };
  }

  public async sendText(
    tenantId: string,
    toPhone: string,
    text: string
  ): Promise<SendMessageResult> {
    const rt = this.getOrCreateRuntime(tenantId);
    if (!rt.sock || rt.status !== 'CONNECTED') {
      return {
        externalId: `sim-${Date.now()}`,
        deliveredVia: 'panel-only (WhatsApp desconectado)',
      };
    }

    const digits = normalizePhoneDigits(toPhone);
    const jid = await this.resolveTargetJid(rt, toPhone);
    try {
      return await this.sendTextToJid(tenantId, jid, text);
    } catch (err: any) {
      console.warn(
        `[BaileysProvider] sendText failed for jid=${jid} (tenant=${tenantId}):`,
        err?.message || err
      );
      if (digits) {
        rt.jidByNormalizedPhone.delete(digits);
      }
      // Retry once with a fresh JID lookup if the first attempt hit a stale JID or protocol error
      const freshJid = await this.resolveTargetJid(rt, toPhone, true);
      if (freshJid !== jid) {
        return await this.sendTextToJid(tenantId, freshJid, text);
      }
      throw err;
    }
  }

  public async sendMedia(
    tenantId: string,
    toPhone: string,
    mediaUrl: string,
    caption?: string,
    mediaType: 'image' | 'video' | 'document' | 'audio' = 'image'
  ): Promise<SendMessageResult> {
    const rt = this.getOrCreateRuntime(tenantId);
    if (!rt.sock || rt.status !== 'CONNECTED') {
      return {
        externalId: `sim-media-${Date.now()}`,
        deliveredVia: 'panel-only (WhatsApp desconectado)',
      };
    }

    const jid = await this.resolveTargetJid(rt, toPhone);
    let sent;
    if (mediaType === 'audio') {
      sent = await rt.sock.sendMessage(jid, {
        audio: { url: mediaUrl },
        mimetype: 'audio/mp4',
      });
    } else if (mediaType === 'document') {
      sent = await rt.sock.sendMessage(jid, {
        document: { url: mediaUrl },
        mimetype: 'application/pdf',
        fileName: caption || 'documento.pdf',
        caption,
      });
    } else {
      sent = await rt.sock.sendMessage(jid, {
        image: { url: mediaUrl },
        caption,
      });
    }

    const extId = sent?.key?.id ?? `wa-media-${Date.now()}`;
    rt.sentExternalIds.add(extId);

    return {
      externalId: extId,
      deliveredVia: 'baileys-whatsapp-real',
    };
  }

  public async getStatus(tenantId: string): Promise<WhatsAppStatusInfo> {
    const rt = this.sessions.get(tenantId);
    const dbInstance = await prisma.whatsAppInstance.findFirst({
      where: { tenantId },
      orderBy: { updatedAt: 'desc' },
    });

    if (rt && rt.status !== 'DISCONNECTED') {
      return {
        provider: 'BAILEYS',
        engineName: 'Baileys Multi-Device WebSocket',
        status: rt.status,
        statusDetail: rt.statusDetail,
        qrCode: rt.qrCodeDataUrl,
        phoneNumber: rt.phoneNumber ?? dbInstance?.phoneNumber ?? null,
        lastConnectedAt: dbInstance?.lastConnectedAt?.toISOString() ?? null,
      };
    }

    // Auto-restore persisted session if credentials exist in Neon PostgreSQL (or legacy disk) after restart,
    // BUT never loop forever if a previous restore attempt with those credentials already failed!
    const credsFile = path.join(this.getSessionDir(tenantId), 'creds.json');
    const hasPersisted =
      (await hasPersistedPrismaAuth(tenantId)) || fs.existsSync(credsFile);
    if (
      !this.shuttingDown &&
      hasPersisted &&
      (!rt || (!rt.sock && !rt.autoRestoreFailed))
    ) {
      this.connect(tenantId, { initiatedByUser: false }).catch((err) =>
        console.error('[BaileysProvider] Background session restore error:', err)
      );
      return {
        provider: 'BAILEYS',
        engineName: 'Baileys Multi-Device WebSocket',
        status: 'CONNECTING',
        statusDetail: 'Restaurando sessão salva do WhatsApp...',
        qrCode: null,
        phoneNumber: dbInstance?.phoneNumber ?? null,
        lastConnectedAt: dbInstance?.lastConnectedAt?.toISOString() ?? null,
      };
    }

    return {
      provider: 'BAILEYS',
      engineName: 'Baileys Multi-Device WebSocket',
      status: 'DISCONNECTED',
      statusDetail: rt?.statusDetail ?? null,
      qrCode: null,
      phoneNumber: dbInstance?.phoneNumber ?? null,
      lastConnectedAt: dbInstance?.lastConnectedAt?.toISOString() ?? null,
    };
  }
}

function rtCacheJid(rt: TenantSessionRuntime, normalizedPhone: string, jid: string) {
  if (normalizedPhone) {
    rt.jidByNormalizedPhone.set(normalizedPhone, jid);
  }
}
