import { withPlatformOwnerTransaction, withTenantTransaction } from '../db/postgres.ts';
import { toDeterministicUuid } from '../db/ids.ts';
import { toNum } from './types.ts';
import { billingRepository } from './billingRepository.ts';
import type { PaymentReconciliationSummary } from '../paymentProviderService.ts';

export const analyticsRepository = {
  async getPlatformAnalytics() {
    return withPlatformOwnerTransaction(async (client) => {
      const [tRes, rRes, cRes, sRes, mrrRes, tkRes] = await Promise.all([
        client.query(`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status IN ('active', 'trial'))::int AS active,
            COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
            COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended
          FROM tenants
        `),
        client.query(`
          SELECT
            COUNT(*) FILTER (WHERE revoked_at IS NULL)::int AS total,
            COUNT(*) FILTER (WHERE router_mode = 'simulated' AND revoked_at IS NULL)::int AS simulated,
            COUNT(*) FILTER (WHERE router_mode = 'physical' AND revoked_at IS NULL)::int AS physical
          FROM routers
        `),
        client.query(`SELECT COUNT(*)::int AS total FROM customers`),
        client.query(`SELECT COUNT(*)::int AS total FROM hotspot_sessions WHERE status = 'active' AND expires_at > NOW()`),
        client.query(`
          SELECT COALESCE(SUM(p.price_monthly), 0)::numeric AS mrr
          FROM tenants t
          JOIN saas_plans p ON p.id = t.saas_plan_id
          WHERE t.status = 'active'
        `),
        client.query(`SELECT COUNT(*)::int AS total FROM support_tickets WHERE status <> 'resolved' AND status <> 'closed'`),
      ]);
      return {
        totalTenants: Number(tRes.rows[0]?.total || 0),
        activeTenants: Number(tRes.rows[0]?.active || 0),
        pendingTenants: Number(tRes.rows[0]?.pending || 0),
        suspendedTenants: Number(tRes.rows[0]?.suspended || 0),
        totalRouters: Number(rRes.rows[0]?.total || 0),
        simulatedRouters: Number(rRes.rows[0]?.simulated || 0),
        physicalRouters: Number(rRes.rows[0]?.physical || 0),
        totalCustomers: Number(cRes.rows[0]?.total || 0),
        activeSessions: Number(sRes.rows[0]?.total || 0),
        estimatedMrrUsd: toNum(mrrRes.rows[0]?.mrr, 0),
        openTickets: Number(tkRes.rows[0]?.total || 0),
      };
    });
  },

  async getTenantDashboardAnalytics(tenantId: string) {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const [custRes, rtrRes, sesRes, payRes, locRes, recentTx] = await Promise.all([
        client.query(
          `SELECT
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE status = 'active')::int AS active,
             COUNT(*) FILTER (WHERE status = 'suspended' OR status = 'disconnected')::int AS expired
           FROM customers WHERE tenant_id = $1`,
          [tenantUuid]
        ),
        client.query(
          `SELECT
             COUNT(*) FILTER (WHERE revoked_at IS NULL)::int AS total,
             COUNT(*) FILTER (WHERE revoked_at IS NULL AND health_status IN ('online','degraded'))::int AS online,
             COUNT(*) FILTER (WHERE revoked_at IS NULL AND health_status = 'offline')::int AS offline
           FROM routers WHERE tenant_id = $1`,
          [tenantUuid]
        ),
        client.query(
          `SELECT
             COUNT(*) FILTER (WHERE status = 'active' AND expires_at > NOW())::int AS active,
             COALESCE(SUM(data_used_mb), 0)::numeric AS data_mb
           FROM hotspot_sessions WHERE tenant_id = $1`,
          [tenantUuid]
        ),
        client.query(
          `SELECT
             COALESCE(SUM(amount_kes) FILTER (WHERE status = 'completed' AND created_at >= date_trunc('day', NOW())), 0)::numeric AS today_rev,
             COALESCE(SUM(amount_kes) FILTER (WHERE status = 'completed' AND created_at >= date_trunc('month', NOW())), 0)::numeric AS month_rev,
             COUNT(*) FILTER (WHERE status = 'pending')::int AS pending
           FROM payments WHERE tenant_id = $1`,
          [tenantUuid]
        ),
        client.query(
          `SELECT
             l.id, l.legacy_id, l.name, l.city,
             COUNT(DISTINCT r.id)::int AS routers_count,
             COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'active')::int AS active_sessions,
             COALESCE(SUM(s.data_used_mb), 0)::numeric AS data_used_mb
           FROM locations l
           LEFT JOIN routers r ON r.location_id = l.id AND r.revoked_at IS NULL
           LEFT JOIN hotspot_sessions s ON s.router_id = r.id
           WHERE l.tenant_id = $1
           GROUP BY l.id, l.legacy_id, l.name, l.city
           ORDER BY active_sessions DESC`,
          [tenantUuid]
        ),
        billingRepository.listTransactions(tenantId, { limit: 10 }),
      ]);

      return {
        totalCustomers: Number(custRes.rows[0]?.total || 0),
        activeCustomers: Number(custRes.rows[0]?.active || 0),
        expiredCustomers: Number(custRes.rows[0]?.expired || 0),
        activeSessions: Number(sesRes.rows[0]?.active || 0),
        registeredRouters: Number(rtrRes.rows[0]?.total || 0),
        onlineRouters: Number(rtrRes.rows[0]?.online || 0),
        offlineRouters: Number(rtrRes.rows[0]?.offline || 0),
        todayRevenue: toNum(payRes.rows[0]?.today_rev, 0),
        monthlyRevenue: toNum(payRes.rows[0]?.month_rev, 0),
        pendingPayments: Number(payRes.rows[0]?.pending || 0),
        dataConsumptionMb: toNum(sesRes.rows[0]?.data_mb, 0),
        recentTransactions: recentTx.items,
        topLocations: locRes.rows.map((row) => ({
          locationId: String(row.legacy_id || row.id),
          name: String(row.name),
          city: String(row.city || ''),
          routersCount: Number(row.routers_count || 0),
          activeSessions: Number(row.active_sessions || 0),
          dataUsedMb: toNum(row.data_used_mb, 0),
        })),
      };
    });
  },

  async getTenantReconciliation(tenantId: string): Promise<PaymentReconciliationSummary> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const tRes = await client.query(`SELECT default_currency FROM tenants WHERE id = $1 LIMIT 1`, [tenantUuid]);
      const pRes = await client.query(
        `SELECT provider, status, refund_status, COUNT(*)::int AS cnt, COALESCE(SUM(amount_kes), 0)::numeric AS vol
         FROM payments WHERE tenant_id = $1
         GROUP BY provider, status, refund_status`,
        [tenantUuid]
      );
      const byProvider: Record<string, { count: number; volume: number }> = {};
      let totalCompleted = 0;
      let totalPending = 0;
      let totalFailed = 0;
      let totalRefunded = 0;
      let grossVolume = 0;
      let refundedVolume = 0;

      for (const row of pRes.rows) {
        const provider = String(row.provider);
        const cnt = Number(row.cnt || 0);
        const vol = toNum(row.vol, 0);
        if (!byProvider[provider]) byProvider[provider] = { count: 0, volume: 0 };
        byProvider[provider].count += cnt;
        if (row.refund_status === 'refunded') {
          totalRefunded += cnt;
          refundedVolume += vol;
        } else if (row.status === 'completed') {
          totalCompleted += cnt;
          grossVolume += vol;
          byProvider[provider].volume += vol;
        } else if (row.status === 'pending') {
          totalPending += cnt;
        } else if (row.status === 'failed') {
          totalFailed += cnt;
        }
      }

      return {
        tenantId,
        currency: String(tRes.rows[0]?.default_currency || 'USD').trim(),
        totalCompleted,
        totalPending,
        totalFailed,
        totalRefunded,
        grossVolume,
        netVolume: Math.max(0, grossVolume - refundedVolume),
        byProvider,
      };
    });
  },
};
