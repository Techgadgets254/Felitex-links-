/**
 * Real PostgreSQL Multi-Tenant RLS Integration Test Suite.
 *
 * Requires a live PostgreSQL server (NEVER mocked):
 *   TEST_DATABASE_URL="postgres://admin:pass@host:5432/fleitexlink_test" \
 *   npx tsx --test tests/postgres.rls.test.ts
 *
 * Optional dedicated restricted role URL (otherwise uses SET LOCAL ROLE fleitexlink_app):
 *   TEST_PG_APP_DATABASE_URL="postgres://fleitexlink_app:pass@host:5432/fleitexlink_test"
 *
 * When no PostgreSQL URL is configured, every live test is explicitly marked SKIPPED.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import { runMigrations } from '../server/db/postgres.ts';

const TEST_DB_URL = process.env.TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim() || '';
const HAS_LIVE_PG = Boolean(TEST_DB_URL);

const ALPHA_ID = '11111111-1111-4111-8111-111111111111';
const BETA_ID = '22222222-2222-4222-8222-222222222222';
const ALPHA_LOC = '11111111-1111-4111-8111-111111111112';
const BETA_LOC = '22222222-2222-4222-8222-222222222222'.replace(/2$/, '3');
const ALPHA_PKG = '11111111-1111-4111-8111-111111111114';
const BETA_PKG = '22222222-2222-4222-8222-222222222224';
const ALPHA_CUST = '11111111-1111-4111-8111-111111111115';
const BETA_CUST = '22222222-2222-4222-8222-222222222225';
const ALPHA_PAY = '11111111-1111-4111-8111-111111111116';
const BETA_PAY = '22222222-2222-4222-8222-222222222226';
const ALPHA_RTR = '11111111-1111-4111-8111-111111111117';
const BETA_RTR = '22222222-2222-4222-8222-222222222227';

async function withRestrictedRole<T>(
  pool: Pool,
  ctx: { tenantId: string | null; isPlatformOwner?: boolean },
  fn: (client: import('pg').PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE fleitexlink_app');
    await client.query(`SELECT set_config('app.is_platform_owner', $1, true)`, [ctx.isPlatformOwner ? 'true' : 'false']);
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [ctx.tenantId ?? '']);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

test(
  'live PostgreSQL two-tenant RLS isolation (ISP Alpha vs ISP Beta) under restricted NOBYPASSRLS role',
  { skip: !HAS_LIVE_PG ? 'No live PostgreSQL server (TEST_DATABASE_URL / DATABASE_URL unset). RLS NOT executed.' : false },
  async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    await runMigrations();

    const pool = new Pool({ connectionString: TEST_DB_URL });
    const suffix = crypto.randomBytes(3).toString('hex');

    try {
      // Confirm restricted role truly cannot bypass RLS
      const roleCheck = await pool.query(
        `SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'fleitexlink_app'`
      );
      assert.equal(roleCheck.rows[0]?.rolbypassrls, false, 'fleitexlink_app must have NOBYPASSRLS');
      assert.equal(roleCheck.rows[0]?.rolsuper, false, 'fleitexlink_app must not be superuser');

      // Seed ISP Alpha & ISP Beta using platform_owner context
      await withRestrictedRole(pool, { tenantId: null, isPlatformOwner: true }, async (client) => {
        for (const t of [
          { id: ALPHA_ID, slug: `alpha-${suffix}`, name: `ISP Alpha ${suffix}`, email: `alpha-${suffix}@test.local`, loc: ALPHA_LOC, pkg: ALPHA_PKG, cust: ALPHA_CUST, pay: ALPHA_PAY, rtr: ALPHA_RTR },
          { id: BETA_ID, slug: `beta-${suffix}`, name: `ISP Beta ${suffix}`, email: `beta-${suffix}@test.local`, loc: BETA_LOC, pkg: BETA_PKG, cust: BETA_CUST, pay: BETA_PAY, rtr: BETA_RTR },
        ]) {
          await client.query(
            `INSERT INTO tenants (id, slug, business_name, owner_email, owner_name, country_code, default_currency, status)
             VALUES ($1,$2,$3,$4,'Owner','KE','KES','active')
             ON CONFLICT (id) DO NOTHING`,
            [t.id, t.slug, t.name, t.email]
          );
          await client.query(
            `INSERT INTO locations (id, tenant_id, name) VALUES ($1,$2,'Main Hub') ON CONFLICT (id) DO NOTHING`,
            [t.loc, t.id]
          );
          await client.query(
            `INSERT INTO routers (id, tenant_id, location_id, name, host, api_port, protocol, username, encrypted_password, router_mode)
             VALUES ($1,$2,$3,'Core Router','10.10.0.1',8728,'api','api-user','','simulated')
             ON CONFLICT (id) DO NOTHING`,
            [t.rtr, t.id, t.loc]
          );
          // Same package code 'daily-1gb' in both tenants proves tenant-scoped uniqueness works!
          await client.query(
            `INSERT INTO packages (id, tenant_id, code, name, price_kes, download_mbps, upload_mbps, billing_cycle, duration_minutes)
             VALUES ($1,$2,'daily-1gb','Daily 1GB',100,10,5,'daily',1440)
             ON CONFLICT (id) DO NOTHING`,
            [t.pkg, t.id]
          );
          await client.query(
            `INSERT INTO customers (id, tenant_id, account_number, full_name, phone_normalized, status)
             VALUES ($1,$2,'ACC-1001',$3,'254700000001','active')
             ON CONFLICT (id) DO NOTHING`,
            [t.cust, t.id, `Customer of ${t.name}`]
          );
          await client.query(
            `INSERT INTO payments (id, tenant_id, customer_id, package_id, provider, idempotency_key, phone_normalized, amount_kes, status)
             VALUES ($1,$2,$3,$4,'mpesa_daraja',$5,'254700000001',100,'completed')
             ON CONFLICT (id) DO NOTHING`,
            [t.pay, t.id, t.cust, t.pkg, `IDEM-${t.id}-${suffix}`]
          );
        }
      });

      // 1 & 9. Unfiltered SELECT under Alpha sees ONLY Alpha customers
      const alphaCustomers = await withRestrictedRole(pool, { tenantId: ALPHA_ID }, (c) =>
        c.query(`SELECT id, tenant_id FROM customers`)
      );
      assert.ok(alphaCustomers.rows.length > 0);
      assert.ok(alphaCustomers.rows.every((r) => r.tenant_id === ALPHA_ID));

      // 2. Unfiltered SELECT under Beta sees ONLY Beta customers
      const betaCustomers = await withRestrictedRole(pool, { tenantId: BETA_ID }, (c) =>
        c.query(`SELECT id, tenant_id FROM customers`)
      );
      assert.ok(betaCustomers.rows.length > 0);
      assert.ok(betaCustomers.rows.every((r) => r.tenant_id === BETA_ID));

      // 3. Alpha cannot read or modify Beta's packages
      const alphaSeesBetaPkg = await withRestrictedRole(pool, { tenantId: ALPHA_ID }, (c) =>
        c.query(`SELECT id FROM packages WHERE id = $1`, [BETA_PKG])
      );
      assert.equal(alphaSeesBetaPkg.rows.length, 0);
      const alphaUpdatesBetaPkg = await withRestrictedRole(pool, { tenantId: ALPHA_ID }, (c) =>
        c.query(`UPDATE packages SET price_kes = 1 WHERE id = $1`, [BETA_PKG])
      );
      assert.equal(alphaUpdatesBetaPkg.rowCount, 0);

      // 4. Beta cannot access Alpha's payments
      const betaSeesAlphaPay = await withRestrictedRole(pool, { tenantId: BETA_ID }, (c) =>
        c.query(`SELECT id FROM payments WHERE id = $1`, [ALPHA_PAY])
      );
      assert.equal(betaSeesAlphaPay.rows.length, 0);

      // 5. Tenant cannot change tenant_id to gain cross-tenant access (WITH CHECK blocks)
      await assert.rejects(() =>
        withRestrictedRole(pool, { tenantId: ALPHA_ID }, (c) =>
          c.query(`UPDATE customers SET tenant_id = $1 WHERE id = $2`, [BETA_ID, ALPHA_CUST])
        )
      );

      // 6. Missing or malformed tenant context fails closed (returns 0 rows, no crash)
      const noCtx = await withRestrictedRole(pool, { tenantId: null }, (c) =>
        c.query(`SELECT id FROM customers`)
      );
      assert.equal(noCtx.rows.length, 0);
      const badCtx = await withRestrictedRole(pool, { tenantId: 'not-a-uuid' }, (c) =>
        c.query(`SELECT id FROM customers`)
      );
      assert.equal(badCtx.rows.length, 0);

      // 7. Cross-tenant DELETE affects 0 rows
      const crossDelete = await withRestrictedRole(pool, { tenantId: ALPHA_ID }, (c) =>
        c.query(`DELETE FROM customers WHERE id = $1`, [BETA_CUST])
      );
      assert.equal(crossDelete.rowCount, 0);

      // 8. Platform owner context sees both tenants
      const ownerTenants = await withRestrictedRole(pool, { tenantId: null, isPlatformOwner: true }, (c) =>
        c.query(`SELECT id FROM tenants WHERE id = ANY($1::uuid[])`, [[ALPHA_ID, BETA_ID]])
      );
      assert.equal(ownerTenants.rows.length, 2);

      // 10. Transaction rollback reverts changes on failure
      await assert.rejects(() =>
        withRestrictedRole(pool, { tenantId: ALPHA_ID }, async (c) => {
          await c.query(`UPDATE customers SET full_name = 'SHOULD_ROLLBACK' WHERE id = $1`, [ALPHA_CUST]);
          throw new Error('forced rollback');
        })
      );
      const afterRollback = await withRestrictedRole(pool, { tenantId: ALPHA_ID }, (c) =>
        c.query(`SELECT full_name FROM customers WHERE id = $1`, [ALPHA_CUST])
      );
      assert.notEqual(afterRollback.rows[0]?.full_name, 'SHOULD_ROLLBACK');

      // 11. Tenant cannot self-upgrade status / plan / environment_mode
      await assert.rejects(() =>
        withRestrictedRole(pool, { tenantId: ALPHA_ID }, (c) =>
          c.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [ALPHA_ID])
        )
      );
    } finally {
      // Cleanup test tenants (cascades cleanly)
      await withRestrictedRole(pool, { tenantId: null, isPlatformOwner: true }, async (client) => {
        await client.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [[ALPHA_ID, BETA_ID]]);
      }).catch(() => undefined);
      await pool.end();
    }
  }
);
