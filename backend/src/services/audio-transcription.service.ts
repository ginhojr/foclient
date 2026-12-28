import { env } from '../config/env';
import { decryptSecret } from '../lib/crypto';
import { prisma } from '../lib/prisma';

/**
 * Transcribes a WhatsApp voice note / audio buffer into PT-BR text using Gemini Multimodal API
 * (supports audio/ogg; codecs=opus natively without ffmpeg!).
 * Returns null if no Gemini API key is configured or if transcription fails.
 */
export async function transcribeWhatsAppAudio(params: {
  tenantId: string;
  audioBuffer: Buffer;
  mimetype?: string | null;
}): Promise<string | null> {
  try {
    const agent = await prisma.aIAgent.findUnique({
      where: { tenantId: params.tenantId },
      select: { encryptedApiKey: true, transcribeAudio: true },
    });

    if (agent && agent.transcribeAudio === false) {
      return null;
    }

    let apiKey = env.GEMINI_API_KEY?.trim() || '';
    if (agent?.encryptedApiKey) {
      try {
        const decrypted = decryptSecret(agent.encryptedApiKey).trim();
        if (decrypted) apiKey = decrypted;
      } catch {
        // fallback to env key
      }
    }

    if (!apiKey || params.audioBuffer.length === 0) {
      if (!apiKey) {
        console.warn(
          `[AudioTranscription] Nenhuma chave Gemini configurada (tenant=${params.tenantId}, env.GEMINI_API_KEY vazio). Configure em Agentes de IA ou GEMINI_API_KEY no servidor.`
        );
      }
      return null;
    }

    const cleanMime = (params.mimetype || 'audio/ogg').split(';')[0].trim();
    const base64Audio = params.audioBuffer.toString('base64');

    const candidateModels = [
      'gemini-2.5-flash',
      'gemini-flash-latest',
      'gemini-3.1-flash-lite',
    ];
    for (const modelName of candidateModels) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: 'Transcreva exatamente o que foi falado neste áudio em português do Brasil. Retorne APENAS o texto transcrito, sem comentários, sem aspas e sem prefixos.',
                  },
                  {
                    inlineData: {
                      mimeType: cleanMime,
                      data: base64Audio,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 400,
            },
          }),
        });
      } catch (fetchErr) {
        console.warn(`[AudioTranscription] ${modelName} network/timeout error:`, fetchErr);
        continue;
      } finally {
        clearTimeout(timeout);
      }

      if (!response.ok) {
        console.warn(`[AudioTranscription] ${modelName} returned HTTP ${response.status}`);
        continue;
      }

      const data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const transcript = data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join(' ')
        .trim();

      if (transcript && transcript.length > 0) {
        return transcript;
      }
    }

    return null;
  } catch (err) {
    console.warn('[AudioTranscription] Failed to transcribe WhatsApp audio:', err);
    return null;
  }
}
