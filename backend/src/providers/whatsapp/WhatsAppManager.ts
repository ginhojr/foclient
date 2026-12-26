import { WhatsAppProviderType } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { BaileysProvider } from './BaileysProvider';
import { IWhatsAppProvider } from './IWhatsAppProvider';
import { MetaCloudAPIProvider } from './MetaCloudAPIProvider';

class WhatsAppManagerSingleton {
  private baileys = new BaileysProvider();
  private metaCloud = new MetaCloudAPIProvider();

  /**
   * Resolves the active Strategy/Provider for a given tenant.
   * Both `BAILEYS` and legacy `OPENWA` map to `BaileysProvider` (lightweight Multi-Device WebSocket).
   * `META_CLOUD_API` maps to `MetaCloudAPIProvider`.
   */
  public async getProviderForTenant(tenantId: string): Promise<IWhatsAppProvider> {
    const instance = await prisma.whatsAppInstance.findFirst({
      where: { tenantId },
      orderBy: { updatedAt: 'desc' },
    });

    const providerType: WhatsAppProviderType =
      instance?.provider ?? env.WHATSAPP_DEFAULT_PROVIDER;

    if (providerType === 'META_CLOUD_API') {
      return this.metaCloud;
    }

    return this.baileys;
  }

  public async sendText(tenantId: string, toPhone: string, text: string) {
    const provider = await this.getProviderForTenant(tenantId);
    return provider.sendText(tenantId, toPhone, text);
  }

  public async sendMedia(
    tenantId: string,
    toPhone: string,
    mediaUrl: string,
    caption?: string,
    mediaType: 'image' | 'video' | 'document' | 'audio' = 'image'
  ) {
    const provider = await this.getProviderForTenant(tenantId);
    return provider.sendMedia(tenantId, toPhone, mediaUrl, caption, mediaType);
  }

  public async restorePersistedSessions(delayMs = 0): Promise<void> {
    await this.baileys.restorePersistedSessions(delayMs);
  }

  public async gracefulShutdown(): Promise<void> {
    await this.baileys.gracefulShutdown();
  }
}

export const whatsAppManager = new WhatsAppManagerSingleton();
