import crypto from 'crypto';

export interface EmailSendResult {
  sent: boolean;
  deliveryMode: 'resend' | 'sandbox';
  message: string;
}

export function generateVerificationCode(): string {
  const num = crypto.randomInt(100000, 999999);
  return String(num);
}

export function generateInviteToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function hashSecretToken(raw: string): string {
  return crypto.createHash('sha256').update(raw.trim()).digest('hex');
}

async function sendViaResend(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return false;

  const from = process.env.EMAIL_FROM?.trim() || 'FOCLIENT <no-reply@foclient.com>';
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
    });
    return res.ok;
  } catch (err) {
    console.warn('[EmailService] Resend send failed:', err);
    return false;
  }
}

export async function sendEmailVerificationCode(params: {
  to: string;
  name: string;
  companyName: string;
  code: string;
}): Promise<EmailSendResult> {
  const subject = `Seu código de confirmação FOCLIENT: ${params.code}`;
  const text = `Olá ${params.name},\n\nUse o código ${params.code} para confirmar seu e-mail e ativar a conta da empresa ${params.companyName} no FOCLIENT.\n\nEste código expira em 15 minutos.`;
  const html = `
    <div style="font-family: sans-serif; max-width: 520px; margin: 0 auto; color: #0f172a;">
      <h2 style="color: #4f46e5;">Confirme seu e-mail no FOCLIENT</h2>
      <p>Olá <strong>${params.name}</strong>,</p>
      <p>Use o código abaixo para confirmar a propriedade do seu e-mail e ativar a conta da empresa <strong>${params.companyName}</strong>:</p>
      <div style="font-size: 32px; font-weight: 700; letter-spacing: 6px; padding: 16px 24px; background: #f1f5f9; border-radius: 12px; text-align: center; margin: 20px 0;">
        ${params.code}
      </div>
      <p style="font-size: 13px; color: #64748b;">Este código expira em 15 minutos. Se você não solicitou este cadastro, ignore este e-mail.</p>
    </div>
  `;

  const delivered = await sendViaResend({ to: params.to, subject, html, text });
  if (delivered) {
    return {
      sent: true,
      deliveryMode: 'resend',
      message: `Código de confirmação enviado para ${params.to}.`,
    };
  }

  console.info(
    `[EmailService][SANDBOX] Código de confirmação para ${params.to} (${params.companyName}): ${params.code}`
  );
  return {
    sent: false,
    deliveryMode: 'sandbox',
    message: `Ambiente sem provedor SMTP/Resend configurado. Use o código de confirmação gerado para validar ${params.to}.`,
  };
}

export async function sendTeamInviteEmail(params: {
  to: string;
  name: string;
  companyName: string;
  inviteUrl: string;
  roleLabel: string;
}): Promise<EmailSendResult> {
  const subject = `Convite de acesso — ${params.companyName} no FOCLIENT`;
  const text = `Olá ${params.name},\n\nVocê foi convidado(a) para acessar a plataforma FOCLIENT pela empresa ${params.companyName} como ${params.roleLabel}.\n\nAcesse o link abaixo para definir sua senha:\n${params.inviteUrl}\n\nO convite é válido por 72 horas.`;
  const html = `
    <div style="font-family: sans-serif; max-width: 520px; margin: 0 auto; color: #0f172a;">
      <h2 style="color: #4f46e5;">Você recebeu um convite do FOCLIENT</h2>
      <p>Olá <strong>${params.name}</strong>,</p>
      <p>Você foi convidado(a) pela empresa <strong>${params.companyName}</strong> com perfil de <strong>${params.roleLabel}</strong>.</p>
      <p style="margin: 24px 0;">
        <a href="${params.inviteUrl}" style="background: #4f46e5; color: #fff; text-decoration: none; padding: 12px 20px; border-radius: 8px; font-weight: 600;">
          Definir senha e acessar
        </a>
      </p>
      <p style="font-size: 12px; color: #64748b;">Ou copie o link: ${params.inviteUrl}</p>
      <p style="font-size: 12px; color: #64748b;">Convite válido por 72 horas.</p>
    </div>
  `;

  const delivered = await sendViaResend({ to: params.to, subject, html, text });
  if (delivered) {
    return {
      sent: true,
      deliveryMode: 'resend',
      message: `Convite enviado por e-mail para ${params.to}.`,
    };
  }

  console.info(
    `[EmailService][SANDBOX] Convite para ${params.to} (${params.companyName}): ${params.inviteUrl}`
  );
  return {
    sent: false,
    deliveryMode: 'sandbox',
    message: `Link de convite gerado. Compartilhe o link seguro diretamente com ${params.name}.`,
  };
}

export async function sendCampaignEmail(params: {
  to: string;
  contactName: string;
  companyName: string;
  subject: string;
  text: string;
}): Promise<EmailSendResult> {
  const cleanEmail = String(params.to || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    return {
      sent: false,
      deliveryMode: 'sandbox',
      message: 'Contato não possui endereço de e-mail válido cadastrado.',
    };
  }

  const escapedBody = params.text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br/>');

  const html = `
    <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a; line-height: 1.6;">
      <h2 style="color: #4f46e5; margin-bottom: 12px;">${params.companyName}</h2>
      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px;">
        ${escapedBody}
      </div>
      <p style="font-size: 11px; color: #64748b; margin-top: 16px;">
        Mensagem enviada por ${params.companyName} via FOCLIENT. Caso não queira mais receber comunicados promocionais, responda solicitando descadastro (LGPD).
      </p>
    </div>
  `;

  const delivered = await sendViaResend({
    to: cleanEmail,
    subject: params.subject || `Comunicado de ${params.companyName}`,
    html,
    text: params.text,
  });

  if (delivered) {
    return {
      sent: true,
      deliveryMode: 'resend',
      message: `E-mail aceito pelo provedor Resend para ${cleanEmail}.`,
    };
  }

  console.info(
    `[EmailService][SANDBOX] E-mail de campanha para ${cleanEmail} (${params.companyName}) — Assunto: ${params.subject}`
  );
  return {
    sent: false,
    deliveryMode: 'sandbox',
    message: `RESEND_API_KEY não configurada no servidor: e-mail registrado em modo sandbox para ${cleanEmail}.`,
  };
}
