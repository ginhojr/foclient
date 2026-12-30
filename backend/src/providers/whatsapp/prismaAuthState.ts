import fs from 'fs';
import path from 'path';
import {
  AuthenticationCreds,
  AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { decryptSecret, encryptSecret } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';

const CREDS_KEY_ID = 'creds';

function normalizeKeyId(type: string, id: string): string {
  return `${type}-${id}`;
}

function serializeBaileysValue(value: unknown): string {
  return encryptSecret(JSON.stringify(value, BufferJSON.replacer));
}

function deserializeBaileysValue<T = any>(encryptedValue: string): T | null {
  try {
    const plain = decryptSecret(encryptedValue);
    return JSON.parse(plain, BufferJSON.reviver) as T;
  } catch {
    return null;
  }
}

/**
 * Checks whether a tenant already has persisted WhatsApp Multi-Device credentials in PostgreSQL.
 */
export async function hasPersistedPrismaAuth(tenantId: string): Promise<boolean> {
  const row = await prisma.whatsAppAuthKey.findUnique({
    where: {
      tenantId_keyId: {
        tenantId,
        keyId: CREDS_KEY_ID,
      },
    },
    select: { id: true },
  });
  return Boolean(row);
}

/**
 * Lists all tenant IDs that have persisted Baileys credentials in PostgreSQL
 * so the server can auto-restore all connected WhatsApp sessions after restart/deploy.
 */
export async function listPersistedPrismaAuthTenants(): Promise<string[]> {
  const rows = await prisma.whatsAppAuthKey.findMany({
    where: { keyId: CREDS_KEY_ID },
    select: { tenantId: true },
  });
  return rows.map((r) => r.tenantId);
}

/**
 * Removes all persisted Baileys auth keys for a tenant (explicit logout / badSession / disconnect).
 */
export async function clearPersistedPrismaAuth(tenantId: string): Promise<void> {
  await prisma.whatsAppAuthKey.deleteMany({
    where: { tenantId },
  });
}

/**
 * One-time transparent migration from legacy local `.wa_sessions/<tenantId>` directory into PostgreSQL.
 */
export async function migrateLocalSessionDirToPrismaIfNeeded(
  tenantId: string,
  sessionDir: string
): Promise<boolean> {
  if (!fs.existsSync(path.join(sessionDir, 'creds.json'))) {
    return false;
  }
  const alreadyInDb = await hasPersistedPrismaAuth(tenantId);
  if (alreadyInDb) {
    return false;
  }

  try {
    const files = fs.readdirSync(sessionDir).filter((f) => f.endsWith('.json'));
    const ops: Promise<unknown>[] = [];
    for (const file of files) {
      const raw = fs.readFileSync(path.join(sessionDir, file), 'utf8');
      const parsed = JSON.parse(raw, BufferJSON.reviver);
      const keyId = file.replace(/\.json$/i, '');
      const encryptedValue = serializeBaileysValue(parsed);
      ops.push(
        prisma.whatsAppAuthKey.upsert({
          where: { tenantId_keyId: { tenantId, keyId } },
          update: { encryptedValue },
          create: { tenantId, keyId, encryptedValue },
        })
      );
    }
    await Promise.all(ops);
    console.log(
      `[PrismaAuthState] Migrated ${files.length} local session files to PostgreSQL for tenant ${tenantId}`
    );
    return true;
  } catch (err) {
    console.warn(`[PrismaAuthState] Local migration skipped for tenant ${tenantId}:`, err);
    return false;
  }
}

/**
 * PostgreSQL (Neon) + AES-256-GCM backed Baileys Multi-Device auth state with in-memory read cache.
 * Survives container restarts and redeploys on ephemeral hosts (e.g., Render Free) without re-scanning QR Code.
 */
export async function usePrismaAuthState(
  tenantId: string
): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void>; hadExistingCreds: boolean }> {
  const existingRows = await prisma.whatsAppAuthKey.findMany({
    where: { tenantId },
    select: { keyId: true, encryptedValue: true },
  });

  const memoryCache = new Map<string, any>();
  for (const row of existingRows) {
    const decoded = deserializeBaileysValue(row.encryptedValue);
    if (decoded !== null) {
      memoryCache.set(row.keyId, decoded);
    }
  }

  const cachedCreds = memoryCache.get(CREDS_KEY_ID) as AuthenticationCreds | undefined;
  const hadExistingCreds = Boolean(cachedCreds);
  const creds: AuthenticationCreds = cachedCreds ?? initAuthCreds();

  // Serialize creds writes per tenant to prevent overlapping upserts
  let credsWriteChain: Promise<void> = Promise.resolve();

  const saveCreds = async (): Promise<void> => {
    memoryCache.set(CREDS_KEY_ID, creds);
    credsWriteChain = credsWriteChain
      .then(async () => {
        const encryptedValue = serializeBaileysValue(creds);
        await prisma.whatsAppAuthKey.upsert({
          where: {
            tenantId_keyId: {
              tenantId,
              keyId: CREDS_KEY_ID,
            },
          },
          update: { encryptedValue },
          create: {
            tenantId,
            keyId: CREDS_KEY_ID,
            encryptedValue,
          },
        });
      })
      .catch((err) => {
        console.error(`[PrismaAuthState] Failed saving creds for tenant ${tenantId}:`, err);
      });

    return credsWriteChain;
  };

  return {
    hadExistingCreds,
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          for (const id of ids) {
            const keyId = normalizeKeyId(type, id);
            let value = memoryCache.get(keyId);
            if (value !== undefined && value !== null) {
              if (type === 'app-state-sync-key') {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[id] = value;
            }
          }
          return data;
        },
        set: async (data) => {
          const upserts: { keyId: string; encryptedValue: string }[] = [];
          const deletes: string[] = [];

          for (const category in data) {
            const entries = data[category as keyof SignalDataTypeMap];
            if (!entries) continue;
            for (const id in entries) {
              const value = entries[id];
              const keyId = normalizeKeyId(category, id);
              if (value) {
                memoryCache.set(keyId, value);
                upserts.push({
                  keyId,
                  encryptedValue: serializeBaileysValue(value),
                });
              } else {
                memoryCache.delete(keyId);
                deletes.push(keyId);
              }
            }
          }

          try {
            const tasks: Promise<unknown>[] = [];

            if (deletes.length > 0) {
              tasks.push(
                prisma.whatsAppAuthKey.deleteMany({
                  where: {
                    tenantId,
                    keyId: { in: deletes },
                  },
                })
              );
            }

            for (const item of upserts) {
              tasks.push(
                prisma.whatsAppAuthKey.upsert({
                  where: {
                    tenantId_keyId: {
                      tenantId,
                      keyId: item.keyId,
                    },
                  },
                  update: { encryptedValue: item.encryptedValue },
                  create: {
                    tenantId,
                    keyId: item.keyId,
                    encryptedValue: item.encryptedValue,
                  },
                })
              );
            }

            if (tasks.length > 0) {
              await Promise.all(tasks);
            }
          } catch (err) {
            console.error(`[PrismaAuthState] Failed persisting signal keys for tenant ${tenantId}:`, err);
          }
        },
      },
    },
    saveCreds,
  };
}
