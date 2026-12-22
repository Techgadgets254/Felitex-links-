import crypto from 'node:crypto';
import { getBillingStateReadonly, runBillingTransaction } from './billingStore.ts';
import { isPostgresAuthoritative } from './config.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';

export interface NotificationRecord {
  id: string;
  channel: 'sms' | 'email' | 'admin_alert';
  recipient: string;
  subject: string;
  message: string;
  status: 'sent' | 'queued_preview' | 'failed';
  createdAt: string;
}

export function queueNotification(input: {
  channel: 'sms' | 'email' | 'admin_alert';
  recipient: string;
  subject: string;
  message: string;
  tenantId?: string | null;
}): NotificationRecord {
  const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);
  const smsConfigured = Boolean(process.env.SMS_API_KEY && process.env.SMS_SENDER_ID);
  const isLive =
    input.channel === 'email'
      ? smtpConfigured
      : input.channel === 'sms'
        ? smsConfigured
        : true;

  const status: NotificationRecord['status'] =
    input.channel === 'admin_alert' ? 'sent' : isLive ? 'sent' : 'queued_preview';

  const record: NotificationRecord = {
    id: `NTF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    channel: input.channel,
    recipient: input.recipient,
    subject: input.subject.slice(0, 120),
    message: input.message.slice(0, 500),
    status,
    createdAt: new Date().toISOString(),
  };

  if (isPostgresAuthoritative()) {
    void operationsRepository
      .createNotification({
        legacyId: record.id,
        tenantId: input.tenantId ?? null,
        channel: record.channel,
        recipient: record.recipient,
        subject: record.subject,
        message: record.message,
        status: record.status,
      })
      .catch((err) => {
        console.error('[notifications] Failed to persist notification to PostgreSQL:', err instanceof Error ? err.message : err);
      });
    return record;
  }

  void runBillingTransaction((db) => {
    if (!Array.isArray(db.notifications)) db.notifications = [];
    db.notifications.unshift(record);
    if (db.notifications.length > 200) db.notifications.length = 200;
  }).catch(() => undefined);

  return record;
}

export function listNotifications(limit = 50): NotificationRecord[] {
  const list = getBillingStateReadonly().notifications || [];
  return list.slice(0, Math.min(200, Math.max(1, limit)));
}

export async function listNotificationsAsync(limit = 50, tenantId: string | null = null): Promise<NotificationRecord[]> {
  if (isPostgresAuthoritative()) {
    const rows = await operationsRepository.listNotifications(tenantId, limit);
    return rows.map((r) => ({
      id: r.id,
      channel: r.channel,
      recipient: r.recipient,
      subject: r.subject,
      message: r.message,
      status: r.status,
      createdAt: r.createdAt,
    }));
  }
  return listNotifications(limit);
}
