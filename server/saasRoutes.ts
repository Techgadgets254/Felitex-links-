import express from 'express';
import { z } from 'zod';
import {
  createEncryptedSecretEnvelope,
  getPlatformAnalytics,
  getSaasStateReadonly,
  getTenantDashboardAnalytics,
  logSaasAudit,
  makeSaasId,
  runSaasTransaction,
  sanitizePaymentConfigForClient,
  sanitizeRouterForClient,
} from './saasStore.ts';
import {
  detectRouterCapabilities,
  registerOrUpdateTenantRouter,
  revokeTenantRouter,
  simulateRouterDisconnectReconnect,
  testTenantRouterConnectivity,
} from './universalRouterService.ts';
import {
  finalizeVerifiedTenantPayment,
  getTenantReconciliation,
  initiateTenantPayment,
  refundTenantTransaction,
  verifyTenantWebhookSignature,
} from './paymentProviderService.ts';
import { getTenantRadiusStatus, getTenantRadiusStatusAsync, updateTenantRadiusConfig } from './radiusService.ts';
import { revokeSession, verifyBearerToken } from './authService.ts';
import {
  authenticateByPassword,
  confirmPasswordResetToken,
  createAccount,
  createPasswordResetRequest,
  createTenantStaffAccount,
  findAccountByEmail,
  hashPassword,
  listTenantAccounts,
  sanitizeAccount,
  verifyEmailWithToken,
  verifyPassword,
} from './authStore.ts';
import { authorizeTenantAction, hasPermission, isStaffRole, type Permission } from './rbac.ts';
import { decryptSecret, encryptSecret, hashToken, safeCompareStrings, signPayloadHmac } from './cryptoService.ts';
import { createRateLimiter } from './rateLimiter.ts';
import { isPostgresAuthoritative } from './config.ts';
import { isUniqueViolation, safeDbError } from './db/postgres.ts';
import {
  analyticsRepository,
  authRepository,
  billingRepository,
  operationsRepository,
  routerRepository,
  tenantRepository,
} from './repositories/index.ts';
import crypto from 'node:crypto';

const saasRouter = express.Router();
const publicLimiter = createRateLimiter({ name: 'saas-public', windowMs: 60_000, maxRequests: 60 });
const authLimiter = createRateLimiter({ name: 'saas-auth', windowMs: 60_000, maxRequests: 25 });

async function requireAuthenticated(req: express.Request, res: express.Response, next: express.NextFunction) {
  const session = await verifyBearerToken(req.headers.authorization);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  req.authSession = session;
  next();
}

function requirePlatformOwner(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!req.authSession) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authSession.role !== 'platform_owner') {
    res.status(403).json({ error: 'Forbidden: platform_owner permission required.' });
    return;
  }
  next();
}

function checkTenantPermission(
  req: express.Request,
  res: express.Response,
  tenantId: string,
  permission: Permission,
  options?: { requireEmailVerified?: boolean }
): boolean {
  // Strictly uses verified server-side session identity — NEVER trusts request body/headers for role or tenantId
  const check = authorizeTenantAction(req.authSession, tenantId, permission, options);
  if (!check.ok) {
    res.status(check.status).json({ error: check.error });
    return false;
  }
  return true;
}

// Helper shared by /auth/register and /public/register-isp
const ispRegistrationSchema = z.object({
  businessName: z.string().min(2).max(100),
  ownerName: z.string().min(2).max(100),
  ownerEmail: z.string().email().max(160),
  phone: z.string().min(6).max(24).optional().default(''),
  countryCode: z.string().min(2).max(2).default('KE'),
  defaultCurrency: z.string().min(3).max(3).default('KES'),
  timezone: z.string().min(2).max(64).default('UTC'),
  password: z.string().min(8).max(128).optional(),
  saasPlanId: z.string().optional(),
});

async function createIspTenantAndOptionalAdmin(data: z.infer<typeof ispRegistrationSchema>, requirePassword: boolean) {
  const normalizedEmail = data.ownerEmail.trim().toLowerCase();
  const normalizedBusiness = data.businessName.trim().toLowerCase();

  if (requirePassword && (!data.password || data.password.length < 8)) {
    return { ok: false as const, status: 400, error: 'Password must be at least 8 characters long.' };
  }

  if (isPostgresAuthoritative()) {
    try {
      if (data.password) {
        const existingAcc = await authRepository.findByEmail(normalizedEmail);
        if (existingAcc) {
          return { ok: false as const, status: 409, error: 'An account with this email already exists.' };
        }
      }
      const planRec = data.saasPlanId
        ? await tenantRepository.findPlanByIdOrCode(data.saasPlanId)
        : (await tenantRepository.listPlans(true))[0]
          ? await tenantRepository.findPlanByIdOrCode((await tenantRepository.listPlans(true))[0].id)
          : null;
      const trialDays = planRec?.plan.trialDays ?? 14;
      const trialEnds = new Date(Date.now() + trialDays * 86400_000).toISOString();
      const slugBase =
        normalizedBusiness
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 40) || 'isp';
      const slug = `${slugBase}-${crypto.randomBytes(2).toString('hex')}`;
      const { uuid: tenantUuid, tenant } = await tenantRepository.createTenantWithDefaults({
        slug,
        businessName: data.businessName.trim(),
        ownerEmail: normalizedEmail,
        ownerName: data.ownerName.trim(),
        countryCode: data.countryCode,
        defaultCurrency: data.defaultCurrency,
        timezone: data.timezone,
        saasPlanUuid: planRec?.uuid || null,
        trialEndsAt: trialEnds,
      });

      let accountInfo: Record<string, unknown> | undefined;
      let verificationToken: string | undefined;
      if (data.password) {
        const { salt, hash } = hashPassword(data.password);
        verificationToken = crypto.randomBytes(24).toString('hex');
        const created = await authRepository.create({
          tenantId: tenantUuid,
          email: normalizedEmail,
          phone: data.phone,
          fullName: data.ownerName.trim(),
          role: 'isp_admin',
          passwordSalt: salt,
          passwordHash: hash,
          emailVerified: false,
          verificationTokenHash: hashToken(verificationToken),
          verificationExpiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
        });
        accountInfo = {
          id: created.id,
          tenantId: created.tenantId,
          email: created.email,
          phone: created.phone,
          fullName: created.fullName,
          role: created.role,
          emailVerified: created.emailVerified,
          isActive: created.isActive,
          createdAt: created.createdAt,
        };
      }
      await operationsRepository.recordAuditLog({
        tenantId: tenantUuid,
        actorEmail: normalizedEmail,
        actorRole: 'isp_admin',
        action: 'tenant.registered',
        targetType: 'tenant',
        targetId: tenantUuid,
        summary: `New ISP tenant "${tenant.businessName}" registered.`,
      });
      return {
        ok: true as const,
        tenant,
        account: accountInfo,
        ...(process.env.NODE_ENV !== 'production' && verificationToken ? { devVerificationToken: verificationToken } : {}),
      };
    } catch (err) {
      if (isUniqueViolation(err)) {
        return { ok: false as const, status: 409, error: 'An ISP business with this name or email is already registered.' };
      }
      return { ok: false as const, status: 500, error: safeDbError(err) };
    }
  }

  const existingTenant = getSaasStateReadonly().tenants.find(
    (t) =>
      t.businessName.trim().toLowerCase() === normalizedBusiness ||
      t.ownerEmail.trim().toLowerCase() === normalizedEmail
  );
  if (existingTenant) {
    return { ok: false as const, status: 409, error: 'An ISP business with this name or email is already registered.' };
  }

  if (data.password && findAccountByEmail(normalizedEmail)) {
    return { ok: false as const, status: 409, error: 'An account with this email already exists.' };
  }

  const slugBase =
    normalizedBusiness
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'isp';

  const tenant = await runSaasTransaction((db) => {
    const plan = db.plans.find((p) => p.id === data.saasPlanId) || db.plans[0];
    const now = new Date();
    const iso = now.toISOString();
    const trialEnds = new Date(now.getTime() + plan.trialDays * 86400_000).toISOString();
    const tenantId = makeSaasId('TNT');
    const slug = `${slugBase}-${tenantId.slice(-4).toLowerCase()}`;

    const record = {
      id: tenantId,
      slug,
      businessName: data.businessName.trim(),
      ownerEmail: normalizedEmail,
      ownerName: data.ownerName.trim(),
      countryCode: data.countryCode.toUpperCase(),
      defaultCurrency: data.defaultCurrency.toUpperCase(),
      timezone: data.timezone,
      logoUrl: '',
      primaryColor: '#2563eb',
      environmentMode: 'simulated' as const,
      status: 'trial' as const,
      saasPlanId: plan.id,
      trialEndsAt: trialEnds,
      subscriptionExpiresAt: null,
      portalConfig: {
        welcomeHeadline: `Welcome to ${data.businessName.trim()}`,
        welcomeSubtext: 'Select a package below to get online.',
        termsAndConditions: 'Standard network acceptable use terms apply.',
        paymentInstructions: 'Choose your preferred payment method.',
        trialEnabled: false,
        trialDurationMinutes: 15,
        trialMaxPerDevice: 1,
        trialCooldownHours: 24,
        requirePhoneVerification: true,
        macRandomizationPolicy: 'require_phone_or_token' as const,
      },
      radiusConfig: {
        enabled: false,
        authMode: 'native_hotspot' as const,
        serverHost: '',
        authPort: 1812,
        acctPort: 1813,
        coaPort: 3799,
        encryptedSharedSecret: '',
        defaultConcurrentSessions: 1,
      },
      createdAt: iso,
      updatedAt: iso,
    };

    db.tenants.unshift(record);
    db.paymentConfigs.push(
      ...(['mpesa_daraja', 'paystack', 'flutterwave', 'manual'] as const).map((provider) => ({
        id: makeSaasId('PCFG'),
        tenantId,
        provider,
        enabled: provider === 'manual',
        environment: 'sandbox' as const,
        currency: record.defaultCurrency,
        encryptedCredentials: '',
        encryptedCallbackSecret: '',
        updatedAt: iso,
      }))
    );
    logSaasAudit({
      tenantId,
      actorEmail: record.ownerEmail,
      actorRole: 'isp_admin',
      action: 'tenant.registered',
      targetType: 'tenant',
      targetId: tenantId,
      summary: `New ISP tenant "${record.businessName}" registered on ${plan.name} trial.`,
    });
    return record;
  });

  let accountInfo: ReturnType<typeof sanitizeAccount> | undefined;
  let verificationToken: string | undefined;

  if (data.password) {
    // Role is hardcoded to isp_admin — NEVER accepts a user-supplied role
    const accRes = createAccount({
      tenantId: tenant.id,
      email: normalizedEmail,
      phone: data.phone,
      fullName: data.ownerName.trim(),
      role: 'isp_admin',
      password: data.password,
      emailVerified: false,
    });
    if (!accRes.ok) {
      return { ok: false as const, status: 400, error: accRes.error };
    }
    accountInfo = sanitizeAccount(accRes.account);
    verificationToken = accRes.verificationToken;
  }

  return {
    ok: true as const,
    tenant,
    account: accountInfo,
    // Preview token returned only outside production so email verification can be tested without SMTP
    ...(process.env.NODE_ENV !== 'production' && verificationToken ? { devVerificationToken: verificationToken } : {}),
  };
}

// --- Public ISP Authentication & Registration Routes (/api/saas/auth/*) ---
saasRouter.post('/auth/register', authLimiter, async (req, res) => {
  const parsed = ispRegistrationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Complete all required ISP registration fields (password min 8 chars).' });
    return;
  }
  const result = await createIspTenantAndOptionalAdmin(parsed.data, true);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json(result);
});

const loginSchema = z.object({
  email: z.string().min(3).max(160),
  password: z.string().min(1).max(128),
});

saasRouter.post('/auth/login', authLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter your email and password.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const account = await authRepository.findByIdentifier(parsed.data.email);
      if (!account || !account.isActive) {
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }
      if (account.lockedUntil && Date.parse(account.lockedUntil) > Date.now()) {
        res.status(429).json({ error: 'Account temporarily locked due to repeated failed attempts. Try again later.' });
        return;
      }
      if (!verifyPassword(parsed.data.password, account.passwordSalt, account.passwordHash)) {
        const nextAttempts = account.failedLoginAttempts + 1;
        await authRepository.recordLoginAttempt({
          accountId: account.id,
          success: false,
          failedAttempts: nextAttempts,
          lockedUntil: nextAttempts >= 5 ? new Date(Date.now() + 15 * 60_000).toISOString() : null,
        });
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }
      await authRepository.recordLoginAttempt({ accountId: account.id, success: true });
      const token = crypto.randomBytes(32).toString('hex');
      await authRepository.createSession({
        tokenHash: hashToken(token),
        accountId: account.id,
        tenantId: account.tenantId,
        role: account.role,
        userAgent: req.get('user-agent') || undefined,
        ipAddress: req.ip,
        expiresAt: new Date(Date.now() + 12 * 3600_000).toISOString(),
      });
      res.json({
        token,
        session: {
          userId: account.id,
          email: account.email,
          fullName: account.fullName,
          role: account.role,
          tenantId: account.tenantId,
          emailVerified: account.emailVerified,
          provider: 'password_session',
        },
      });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const outcome = authenticateByPassword(parsed.data.email, parsed.data.password, req.ip);
  if (!outcome.ok) {
    res.status(outcome.locked ? 429 : 401).json({ error: outcome.error });
    return;
  }
  res.json({
    token: outcome.token,
    session: {
      userId: outcome.session.accountId,
      email: outcome.session.email,
      fullName: outcome.session.fullName,
      role: outcome.session.role,
      tenantId: outcome.session.tenantId,
      emailVerified: outcome.session.emailVerified,
      provider: 'password_session',
    },
  });
});

saasRouter.post('/auth/logout', (req, res) => {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    revokeSession(authHeader.slice(7).trim());
  }
  res.json({ ok: true });
});

saasRouter.get('/auth/me', requireAuthenticated, (req, res) => {
  res.json({ session: req.authSession });
});

saasRouter.post('/auth/forgot-password', authLimiter, async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(160) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid email address.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const account = await authRepository.findByEmail(parsed.data.email);
      let resetToken: string | undefined;
      if (account && account.isActive) {
        resetToken = crypto.randomBytes(24).toString('hex');
        await authRepository.createPasswordResetToken(
          account.id,
          hashToken(resetToken),
          new Date(Date.now() + 3600_000).toISOString()
        );
      }
      res.json({
        ok: true,
        message: 'If an account matches that email, a password reset instruction has been queued.',
        ...(process.env.NODE_ENV !== 'production' && resetToken ? { devResetToken: resetToken } : {}),
      });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const { resetToken } = createPasswordResetRequest(parsed.data.email);
  res.json({
    ok: true,
    message: 'If an account matches that email, a password reset instruction has been queued.',
    ...(process.env.NODE_ENV !== 'production' && resetToken ? { devResetToken: resetToken } : {}),
  });
});

saasRouter.post('/auth/reset-password', authLimiter, async (req, res) => {
  const parsed = z
    .object({ token: z.string().min(10).max(200), newPassword: z.string().min(8).max(128) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid reset token and a new password (min 8 chars).' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const { salt, hash } = hashPassword(parsed.data.newPassword);
      const outcome = await authRepository.consumePasswordResetToken(hashToken(parsed.data.token.trim()), salt, hash);
      if (!outcome.ok) {
        res.status(400).json({ error: outcome.error });
        return;
      }
      res.json({ ok: true, message: 'Password updated. All previous sessions have been revoked.' });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const outcome = confirmPasswordResetToken(parsed.data.token, parsed.data.newPassword);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.error });
    return;
  }
  res.json({ ok: true, message: 'Password updated. All previous sessions have been revoked.' });
});

saasRouter.post('/auth/verify-email', authLimiter, async (req, res) => {
  const parsed = z.object({ token: z.string().min(10).max(200) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid verification token.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const outcome = await authRepository.consumeEmailVerificationToken(hashToken(parsed.data.token.trim()));
      if (!outcome.ok) {
        res.status(400).json({ error: outcome.error });
        return;
      }
      res.json({ ok: true, email: outcome.email, message: 'Email address verified.' });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const outcome = verifyEmailWithToken(parsed.data.token);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.error });
    return;
  }
  res.json({ ok: true, email: outcome.email, message: 'Email address verified.' });
});

// --- Public ISP Onboarding & Branded Captive Portal Lookup ---
saasRouter.post('/public/register-isp', publicLimiter, async (req, res) => {
  const parsed = ispRegistrationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Complete all required ISP registration fields.' });
    return;
  }
  const result = await createIspTenantAndOptionalAdmin(parsed.data, false);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json(result);
});

saasRouter.get('/public/plans', publicLimiter, async (_req, res) => {
  if (isPostgresAuthoritative()) {
    try {
      res.json({ plans: await tenantRepository.listPlans(true) });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  res.json({ plans: getSaasStateReadonly().plans.filter((p) => p.isActive) });
});

saasRouter.get('/public/portal/:tenantSlug', publicLimiter, async (req, res) => {
  if (isPostgresAuthoritative()) {
    try {
      const found = await tenantRepository.findPublicTenantBySlug(req.params.tenantSlug);
      if (!found) {
        res.status(404).json({ error: 'ISP portal not found.' });
        return;
      }
      const { tenant, uuid } = found;
      if (tenant.status === 'suspended' || tenant.status === 'cancelled') {
        res.status(403).json({ error: 'This ISP portal is temporarily suspended.' });
        return;
      }
      const [packages, pcfgs] = await Promise.all([
        billingRepository.listPackages(uuid, true),
        billingRepository.listPaymentConfigs(uuid),
      ]);
      res.json({
        tenant: {
          id: tenant.id,
          slug: tenant.slug,
          businessName: tenant.businessName,
          logoUrl: tenant.logoUrl,
          primaryColor: tenant.primaryColor,
          defaultCurrency: tenant.defaultCurrency,
          environmentMode: tenant.environmentMode,
          portalConfig: tenant.portalConfig,
        },
        packages,
        paymentProviders: pcfgs
          .filter((c) => c.enabled)
          .map((c) => ({ provider: c.provider, currency: c.currency, environment: c.environment })),
      });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const db = getSaasStateReadonly();
  const tenant = db.tenants.find((t) => t.slug === req.params.tenantSlug || t.id === req.params.tenantSlug);
  if (!tenant) {
    res.status(404).json({ error: 'ISP portal not found.' });
    return;
  }
  if (tenant.status === 'suspended' || tenant.status === 'cancelled') {
    res.status(403).json({ error: 'This ISP portal is temporarily suspended.' });
    return;
  }
  res.json({
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      businessName: tenant.businessName,
      logoUrl: tenant.logoUrl,
      primaryColor: tenant.primaryColor,
      defaultCurrency: tenant.defaultCurrency,
      environmentMode: tenant.environmentMode,
      portalConfig: tenant.portalConfig,
    },
    packages: db.packages.filter((p) => p.tenantId === tenant.id && p.enabled),
    paymentProviders: db.paymentConfigs
      .filter((c) => c.tenantId === tenant.id && c.enabled)
      .map((c) => ({ provider: c.provider, currency: c.currency, environment: c.environment })),
  });
});

// Signed webhook receiver per tenant & provider (provider-accurate verification, always fail-closed)
saasRouter.post('/webhooks/:tenantId/:provider', publicLimiter, async (req, res) => {
  const { tenantId, provider } = req.params;
  if (!['mpesa_daraja', 'paystack', 'flutterwave'].includes(provider)) {
    res.status(400).json({ error: 'Unsupported webhook provider.' });
    return;
  }
  const sig =
    req.get('X-Webhook-Signature') ||
    req.get('X-Paystack-Signature') ||
    req.get('verif-hash') ||
    req.get('X-fleitexLink-Signature') ||
    '';
  const rawBody = req.rawBody || JSON.stringify(req.body || {});
  if (isPostgresAuthoritative()) {
    try {
      const cfg = await billingRepository.findPaymentConfigForWebhook(
        tenantId,
        provider as 'mpesa_daraja' | 'paystack' | 'flutterwave'
      );
      if (!cfg || !cfg.encryptedCallbackSecret) {
        res.status(401).json({ error: 'Webhook secret not configured for this tenant provider.' });
        return;
      }
      const secret = decryptSecret(cfg.encryptedCallbackSecret);
      if (!sig) {
        res.status(401).json({ error: 'Missing webhook signature header.' });
        return;
      }
      let valid = false;
      if (provider === 'flutterwave') {
        valid = safeCompareStrings(sig.trim(), secret.trim());
      } else {
        const algo = provider === 'paystack' ? 'sha512' : 'sha256';
        const expected = signPayloadHmac(rawBody, secret, algo);
        const a = Buffer.from(expected, 'hex');
        const b = Buffer.from(sig.replace(/^sha(256|512)=/i, '').trim(), 'hex');
        valid = a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
      }
      if (!valid) {
        res.status(401).json({ error: 'Invalid webhook signature.' });
        return;
      }
      const reference = typeof req.body?.reference === 'string' ? req.body.reference : '';
      const status = req.body?.status === 'success' ? 'success' : 'failed';
      const result = await billingRepository.finalizeTransactionAtomic({
        tenantId,
        reference,
        signatureVerified: true,
        providerStatus: status,
        macAddress: typeof req.body?.macAddress === 'string' ? req.body.macAddress : undefined,
        deviceToken: typeof req.body?.deviceToken === 'string' ? req.body.deviceToken : undefined,
      });
      await billingRepository.recordPaymentCallback({
        tenantId,
        paymentId: result.transaction?.id,
        checkoutRequestId: reference || 'WEBHOOK',
        resultCode: status === 'success' ? 0 : 1,
        resultDesc: result.duplicate ? 'Duplicate ignored' : status,
        signatureValid: true,
        isDuplicate: Boolean(result.duplicate),
        rawPayload: (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
      });
      res.json(result);
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const check = verifyTenantWebhookSignature(
    tenantId,
    provider as 'mpesa_daraja' | 'paystack' | 'flutterwave',
    rawBody,
    sig
  );
  if (!check.valid) {
    res.status(401).json({ error: check.reason });
    return;
  }
  const reference = typeof req.body?.reference === 'string' ? req.body.reference : '';
  const status = req.body?.status === 'success' ? 'success' : 'failed';
  const result = await finalizeVerifiedTenantPayment({
    tenantId,
    reference,
    signatureVerified: true,
    providerStatus: status,
    macAddress: typeof req.body?.macAddress === 'string' ? req.body.macAddress : undefined,
    deviceToken: typeof req.body?.deviceToken === 'string' ? req.body.deviceToken : undefined,
  });
  res.json(result);
});

// --- Platform Owner Console Endpoints (STRICT platform_owner only) ---
saasRouter.get('/platform/overview', requireAuthenticated, requirePlatformOwner, async (_req, res) => {
  if (isPostgresAuthoritative()) {
    try {
      const [analytics, plans, tenantsPage, invoicesPage, tickets, auditLogs, globalSettings] = await Promise.all([
        analyticsRepository.getPlatformAnalytics(),
        tenantRepository.listPlans(false),
        tenantRepository.listTenants({ limit: 100 }),
        tenantRepository.listTenantInvoices(null, { limit: 50 }),
        operationsRepository.listTickets(null, 50),
        operationsRepository.listAuditLogs(null, 60),
        tenantRepository.getGlobalSetting<Record<string, unknown>>('platform'),
      ]);
      res.json({
        analytics,
        plans,
        tenants: tenantsPage.items.map((t) => ({
          ...t,
          radiusConfig: {
            ...t.radiusConfig,
            encryptedSharedSecret: undefined,
            secretConfigured: Boolean(t.radiusConfig.encryptedSharedSecret),
          },
        })),
        tenantInvoices: invoicesPage.items,
        tickets,
        auditLogs,
        globalSettings: globalSettings || {
          platformName: 'fleitexLink Cloud ISP',
          defaultTrialDays: 14,
          allowSelfRegistration: true,
          maintenanceMode: false,
          defaultCurrency: 'USD',
        },
      });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const db = getSaasStateReadonly();
  res.json({
    analytics: getPlatformAnalytics(),
    plans: db.plans,
    tenants: db.tenants.map((t) => ({
      ...t,
      radiusConfig: {
        ...t.radiusConfig,
        encryptedSharedSecret: undefined,
        secretConfigured: Boolean(t.radiusConfig.encryptedSharedSecret),
      },
    })),
    tenantInvoices: db.tenantInvoices.slice(0, 50),
    tickets: db.tickets.slice(0, 50),
    auditLogs: db.auditLogs.slice(0, 60),
    globalSettings: db.globalSettings,
  });
});

saasRouter.patch('/platform/tenants/:tenantId/status', requireAuthenticated, requirePlatformOwner, async (req, res) => {
  const schema = z.object({ status: z.enum(['pending', 'trial', 'active', 'suspended', 'cancelled']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid tenant status.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const tenant = await tenantRepository.updateTenantStatus(req.params.tenantId, parsed.data.status);
      if (!tenant) {
        res.status(404).json({ error: 'Tenant not found.' });
        return;
      }
      await operationsRepository.recordAuditLog({
        tenantId: tenant.id,
        actorEmail: req.authSession?.email || 'platform-owner',
        actorRole: req.authSession?.role || 'platform_owner',
        action: 'tenant.status.changed',
        targetType: 'tenant',
        targetId: tenant.id,
        summary: `Changed "${tenant.businessName}" status to ${tenant.status}.`,
      });
      res.json({ tenant });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  try {
    const tenant = await runSaasTransaction((db) => {
      const target = db.tenants.find((t) => t.id === req.params.tenantId);
      if (!target) throw new Error('Tenant not found.');
      target.status = parsed.data.status;
      if (parsed.data.status === 'active' && !target.subscriptionExpiresAt) {
        target.subscriptionExpiresAt = new Date(Date.now() + 30 * 86400_000).toISOString();
      }
      target.updatedAt = new Date().toISOString();
      logSaasAudit({
        tenantId: target.id,
        actorEmail: req.authSession?.email || 'platform-owner',
        actorRole: req.authSession?.role || 'platform_owner',
        action: 'tenant.status.changed',
        targetType: 'tenant',
        targetId: target.id,
        summary: `Changed "${target.businessName}" status to ${target.status}.`,
      });
      return target;
    });
    res.json({ tenant });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Unable to update tenant.' });
  }
});

saasRouter.patch('/platform/tenants/:tenantId/plan', requireAuthenticated, requirePlatformOwner, async (req, res) => {
  const schema = z.object({ saasPlanId: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Select a valid SaaS plan.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const tenant = await tenantRepository.assignTenantPlanWithInvoice(req.params.tenantId, parsed.data.saasPlanId);
      if (!tenant) {
        res.status(404).json({ error: 'Tenant or SaaS plan not found.' });
        return;
      }
      res.json({ tenant });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  try {
    const tenant = await runSaasTransaction((db) => {
      const target = db.tenants.find((t) => t.id === req.params.tenantId);
      const plan = db.plans.find((p) => p.id === parsed.data.saasPlanId);
      if (!target || !plan) throw new Error('Tenant or SaaS plan not found.');
      target.saasPlanId = plan.id;
      target.updatedAt = new Date().toISOString();
      const nowIso = new Date().toISOString();
      db.tenantInvoices.unshift({
        id: makeSaasId('TINV'),
        tenantId: target.id,
        saasPlanId: plan.id,
        invoiceNumber: `SAAS-${Date.now().toString().slice(-6)}`,
        amount: plan.priceMonthly,
        currency: plan.currency,
        status: 'unpaid',
        periodStart: nowIso,
        periodEnd: new Date(Date.now() + 30 * 86400_000).toISOString(),
        createdAt: nowIso,
      });
      return target;
    });
    res.json({ tenant });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Plan assignment failed.' });
  }
});

saasRouter.patch('/platform/tickets/:ticketId', requireAuthenticated, requirePlatformOwner, async (req, res) => {
  const schema = z.object({ status: z.enum(['open', 'in_progress', 'resolved']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ticket status.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const ticket = await operationsRepository.updateTicketStatus(req.params.ticketId, parsed.data.status);
      if (!ticket) {
        res.status(404).json({ error: 'Support ticket not found.' });
        return;
      }
      res.json({ ticket });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const ticket = await runSaasTransaction((db) => {
    const t = db.tickets.find((item) => item.id === req.params.ticketId);
    if (!t) return null;
    t.status = parsed.data.status;
    return t;
  });
  if (!ticket) {
    res.status(404).json({ error: 'Support ticket not found.' });
    return;
  }
  res.json({ ticket });
});

// --- Tenant-Scoped ISP Workspace Endpoints (Strict RBAC + Tenant Isolation on EVERY route) ---
saasRouter.get('/tenants/:tenantId/workspace', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'tenant:read')) return;
  const role = req.authSession!.role;
  if (isPostgresAuthoritative()) {
    try {
      const found = await tenantRepository.findTenantById(tenantId);
      if (!found) {
        res.status(404).json({ error: 'Tenant not found.' });
        return;
      }
      const [
        radiusConfig,
        analytics,
        locations,
        routers,
        deploymentLogs,
        backups,
        packages,
        customersPage,
        paymentConfigs,
        reconciliation,
        transactionsPage,
        sessions,
        auditLogs,
      ] = await Promise.all([
        getTenantRadiusStatusAsync(tenantId),
        analyticsRepository.getTenantDashboardAnalytics(tenantId),
        tenantRepository.listLocations(tenantId),
        hasPermission(role, 'routers:read') ? routerRepository.listRouters(tenantId) : Promise.resolve([]),
        hasPermission(role, 'routers:read') ? routerRepository.listDeploymentLogs(tenantId, { limit: 40 }) : Promise.resolve([]),
        hasPermission(role, 'routers:read') ? routerRepository.listBackups(tenantId, { limit: 30 }) : Promise.resolve([]),
        billingRepository.listPackages(tenantId, false),
        hasPermission(role, 'customers:read') ? billingRepository.listCustomers(tenantId, { limit: 100 }) : Promise.resolve({ items: [], total: 0, limit: 100, offset: 0, hasMore: false }),
        hasPermission(role, 'payments:read') ? billingRepository.listPaymentConfigs(tenantId) : Promise.resolve([]),
        hasPermission(role, 'payments:read') ? analyticsRepository.getTenantReconciliation(tenantId) : Promise.resolve(null),
        hasPermission(role, 'payments:read') ? billingRepository.listTransactions(tenantId, { limit: 50 }) : Promise.resolve({ items: [], total: 0, limit: 50, offset: 0, hasMore: false }),
        hasPermission(role, 'sessions:read') ? operationsRepository.listSessions(tenantId, { limit: 50 }) : Promise.resolve([]),
        hasPermission(role, 'audit:read') ? operationsRepository.listAuditLogs(tenantId, 40) : Promise.resolve([]),
      ]);
      res.json({
        tenant: { ...found.tenant, radiusConfig },
        analytics,
        locations,
        routers: routers.map(sanitizeRouterForClient),
        deploymentLogs,
        backups,
        packages,
        customers: customersPage.items,
        paymentConfigs: paymentConfigs.map(sanitizePaymentConfigForClient),
        reconciliation,
        transactions: transactionsPage.items,
        sessions,
        auditLogs,
      });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const db = getSaasStateReadonly();
  const tenant = db.tenants.find((t) => t.id === tenantId);
  if (!tenant) {
    res.status(404).json({ error: 'Tenant not found.' });
    return;
  }

  res.json({
    tenant: {
      ...tenant,
      radiusConfig: getTenantRadiusStatus(tenantId),
    },
    analytics: getTenantDashboardAnalytics(tenantId),
    locations: db.locations.filter((l) => l.tenantId === tenantId),
    routers: hasPermission(role, 'routers:read')
      ? db.routers.filter((r) => r.tenantId === tenantId).map(sanitizeRouterForClient)
      : [],
    deploymentLogs: hasPermission(role, 'routers:read')
      ? db.deploymentLogs.filter((d) => d.tenantId === tenantId).slice(0, 40)
      : [],
    backups: hasPermission(role, 'routers:read')
      ? db.backups.filter((b) => b.tenantId === tenantId).slice(0, 30)
      : [],
    packages: db.packages.filter((p) => p.tenantId === tenantId),
    customers: hasPermission(role, 'customers:read')
      ? db.customers.filter((c) => c.tenantId === tenantId)
      : [],
    paymentConfigs: hasPermission(role, 'payments:read')
      ? db.paymentConfigs.filter((c) => c.tenantId === tenantId).map(sanitizePaymentConfigForClient)
      : [],
    reconciliation: hasPermission(role, 'payments:read') ? getTenantReconciliation(tenantId) : null,
    transactions: hasPermission(role, 'payments:read')
      ? db.transactions.filter((t) => t.tenantId === tenantId).slice(0, 50)
      : [],
    sessions: hasPermission(role, 'sessions:read')
      ? db.sessions.filter((s) => s.tenantId === tenantId).slice(0, 50)
      : [],
    auditLogs: hasPermission(role, 'audit:read')
      ? db.auditLogs.filter((a) => a.tenantId === tenantId).slice(0, 40)
      : [],
  });
});

// Tenant Staff & User Management (prevents escalating to platform_owner)
saasRouter.get('/tenants/:tenantId/users', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'tenant:manage_users')) return;
  if (isPostgresAuthoritative()) {
    try {
      const page = await authRepository.listByTenant(tenantId, {
        limit: Number(req.query.limit || 50),
        offset: Number(req.query.offset || 0),
      });
      res.json({
        users: page.items.map((a) => ({
          id: a.id,
          tenantId: a.tenantId,
          email: a.email,
          phone: a.phone,
          fullName: a.fullName,
          role: a.role,
          emailVerified: a.emailVerified,
          isActive: a.isActive,
          lastLoginAt: a.lastLoginAt,
          createdAt: a.createdAt,
        })),
        total: page.total,
      });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  res.json({ users: listTenantAccounts(tenantId) });
});

saasRouter.post('/tenants/:tenantId/users', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'tenant:manage_users')) return;
  const schema = z.object({
    email: z.string().email().max(160),
    fullName: z.string().min(2).max(100),
    phone: z.string().max(24).optional(),
    role: z.enum(['manager', 'technician', 'billing_staff', 'customer']),
    password: z.string().min(8).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user fields or role.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const { salt, hash } = hashPassword(parsed.data.password);
      const created = await authRepository.create({
        tenantId,
        email: parsed.data.email,
        fullName: parsed.data.fullName,
        phone: parsed.data.phone,
        role: parsed.data.role,
        passwordSalt: salt,
        passwordHash: hash,
        emailVerified: false,
      });
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession!.email || 'admin',
        actorRole: req.authSession!.role,
        action: 'tenant.user.created',
        targetType: 'account',
        targetId: created.id,
        summary: `Created ${created.role} account for ${created.email}.`,
      });
      res.status(201).json({
        user: {
          id: created.id,
          tenantId: created.tenantId,
          email: created.email,
          phone: created.phone,
          fullName: created.fullName,
          role: created.role,
          emailVerified: created.emailVerified,
          isActive: created.isActive,
          createdAt: created.createdAt,
        },
      });
      return;
    } catch (err) {
      res.status(isUniqueViolation(err) ? 409 : 503).json({ error: safeDbError(err) });
      return;
    }
  }
  const outcome = createTenantStaffAccount({
    actorRole: req.authSession!.role,
    actorTenantId: req.authSession!.tenantId,
    targetTenantId: tenantId,
    ...parsed.data,
  });
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.error });
    return;
  }
  logSaasAudit({
    tenantId,
    actorEmail: req.authSession!.email || 'admin',
    actorRole: req.authSession!.role,
    action: 'tenant.user.created',
    targetType: 'account',
    targetId: outcome.account.id,
    summary: `Created ${outcome.account.role} account for ${outcome.account.email}.`,
  });
  res.status(201).json({ user: sanitizeAccount(outcome.account) });
});

// Locations CRUD
saasRouter.post('/tenants/:tenantId/locations', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'locations:manage')) return;
  const schema = z.object({
    name: z.string().min(2).max(100),
    address: z.string().max(180).optional().default(''),
    city: z.string().max(80).optional().default(''),
    countryCode: z.string().min(2).max(2).optional().default('KE'),
    timezone: z.string().min(2).max(64).optional().default('UTC'),
    topologyNote: z.string().max(260).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid location name.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const location = await tenantRepository.createLocation(tenantId, parsed.data);
      res.status(201).json({ location });
      return;
    } catch (err) {
      res.status(isUniqueViolation(err) ? 409 : 503).json({ error: safeDbError(err) });
      return;
    }
  }
  const location = await runSaasTransaction((db) => {
    const loc = {
      id: makeSaasId('LOC'),
      tenantId,
      name: parsed.data.name.trim(),
      address: parsed.data.address.trim(),
      city: parsed.data.city.trim(),
      countryCode: parsed.data.countryCode.toUpperCase(),
      timezone: parsed.data.timezone,
      topologyNote: parsed.data.topologyNote.trim(),
      createdAt: new Date().toISOString(),
    };
    db.locations.unshift(loc);
    return loc;
  });
  res.status(201).json({ location });
});

// Capability Detection endpoint (NOW tenant-scoped!)
saasRouter.post('/tenants/:tenantId/routers/detect-capabilities', requireAuthenticated, (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'routers:read')) return;
  const schema = z.object({
    routerOsMajor: z.union([z.literal(6), z.literal(7)]),
    routerOsVersion: z.string().optional(),
    boardName: z.string().optional(),
    totalMemoryMb: z.coerce.number().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Specify RouterOS major version (6 or 7).' });
    return;
  }
  res.json({ capabilities: detectRouterCapabilities(parsed.data) });
});

// Register Router via 11-Step Wizard
saasRouter.post('/tenants/:tenantId/routers', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'routers:manage')) return;
  const schema = z.object({
    locationId: z.string().min(1),
    name: z.string().min(2).max(100),
    routerMode: z.enum(['simulated', 'physical']),
    host: z.string().min(3).max(120),
    apiPort: z.coerce.number().int().min(1).max(65535),
    protocol: z.enum(['api', 'api-ssl', 'rest']),
    username: z.string().min(1).max(64),
    password: z.string().max(128).optional(),
    routerOsMajor: z.union([z.literal(6), z.literal(7)]),
    wanType: z.enum(['pppoe', 'dhcp', 'static']),
    wanInterface: z.string().min(1).max(40),
    lanInterface: z.string().min(1).max(40),
    lanSubnet: z.string().min(7).max(40),
    dhcpPool: z.string().max(80).default(''),
    hotspotInterface: z.string().max(40).default(''),
    authMode: z.enum(['native_hotspot', 'radius', 'hybrid']).default('native_hotspot'),
    natEnabled: z.boolean().default(true),
    wireguardEnabled: z.boolean().default(false),
    wireguardPeerIp: z.string().max(45).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid router onboarding parameters.' });
    return;
  }
  try {
    const out = await registerOrUpdateTenantRouter({
      tenantId,
      ...parsed.data,
      actorEmail: req.authSession?.email || 'admin',
    });
    res.status(201).json({
      router: sanitizeRouterForClient(out.router),
      plan: out.plan,
      backupId: out.backupId,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to register router.' });
  }
});

// Router test / revoke / simulate-link (ALL tenant-scoped now!)
saasRouter.post('/tenants/:tenantId/routers/:routerId/test', requireAuthenticated, async (req, res) => {
  const { tenantId, routerId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'routers:manage')) return;
  try {
    const out = await testTenantRouterConnectivity(tenantId, routerId);
    res.json(out);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Test failed.' });
  }
});

saasRouter.post('/tenants/:tenantId/routers/:routerId/revoke', requireAuthenticated, async (req, res) => {
  const { tenantId, routerId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'routers:revoke')) return;
  try {
    const router = await revokeTenantRouter(tenantId, routerId, req.authSession?.email || 'admin');
    res.json({ router: sanitizeRouterForClient(router) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Revocation failed.' });
  }
});

saasRouter.post('/tenants/:tenantId/routers/:routerId/simulate-link', requireAuthenticated, async (req, res) => {
  const { tenantId, routerId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'routers:manage')) return;
  const online = Boolean(req.body?.online);
  if (isPostgresAuthoritative()) {
    try {
      const router = await routerRepository.setRouterLinkStatus(tenantId, routerId, online);
      if (!router) {
        res.status(404).json({ error: 'Router not found for this tenant.' });
        return;
      }
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'admin',
        action: online ? 'router.simulated_online' : 'router.simulated_offline',
        targetType: 'router',
        targetId: router.id,
        summary: `Simulated router link toggled to ${online ? 'online' : 'offline'}.`,
      });
      res.json({ router: sanitizeRouterForClient(router) });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  try {
    const router = await simulateRouterDisconnectReconnect(tenantId, routerId, online);
    res.json({ router: sanitizeRouterForClient(router) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Simulation toggle failed.' });
  }
});

// Multi-Currency Packages CRUD
saasRouter.post('/tenants/:tenantId/packages', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'packages:manage')) return;
  const schema = z.object({
    name: z.string().min(2).max(80),
    packageType: z.enum(['time', 'data', 'bandwidth', 'hybrid']),
    currency: z.string().min(3).max(3),
    price: z.coerce.number().min(0).max(10_000_000),
    downloadMbps: z.coerce.number().min(1).max(10000),
    uploadMbps: z.coerce.number().min(1).max(10000),
    durationMinutes: z.coerce.number().int().min(1).max(527040),
    durationLabel: z.string().min(1).max(40),
    dataCapMb: z.coerce.number().min(0).max(10_000_000).default(0),
    description: z.string().max(300).default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid package fields.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const pkg = await billingRepository.createPackage(tenantId, parsed.data);
      res.status(201).json({ package: pkg });
      return;
    } catch (err) {
      res.status(isUniqueViolation(err) ? 409 : 503).json({ error: safeDbError(err) });
      return;
    }
  }
  const pkg = await runSaasTransaction((db) => {
    const p = {
      id: makeSaasId('PKG'),
      tenantId,
      ...parsed.data,
      currency: parsed.data.currency.toUpperCase(),
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    db.packages.unshift(p);
    return p;
  });
  res.status(201).json({ package: pkg });
});

saasRouter.delete('/tenants/:tenantId/packages/:packageId', requireAuthenticated, async (req, res) => {
  const { tenantId, packageId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'packages:manage')) return;
  if (isPostgresAuthoritative()) {
    try {
      await billingRepository.deletePackage(tenantId, packageId);
      res.json({ ok: true });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  await runSaasTransaction((db) => {
    db.packages = db.packages.filter((p) => !(p.id === packageId && p.tenantId === tenantId));
  });
  res.json({ ok: true });
});

// Per-Tenant Payment Provider Configuration (AES-256-GCM Encrypted Secrets)
saasRouter.put('/tenants/:tenantId/payment-configs/:provider', requireAuthenticated, async (req, res) => {
  const { tenantId, provider } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'payments:configure_gateways')) return;
  if (!['mpesa_daraja', 'paystack', 'flutterwave', 'manual'].includes(provider)) {
    res.status(400).json({ error: 'Unsupported payment provider.' });
    return;
  }
  const schema = z.object({
    enabled: z.boolean(),
    environment: z.enum(['sandbox', 'production']),
    currency: z.string().min(3).max(3),
    credentials: z.record(z.string(), z.string()).optional(),
    callbackSecret: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payment configuration payload.' });
    return;
  }
  if (parsed.data.environment === 'production' && !req.authSession?.emailVerified && req.authSession?.role !== 'platform_owner') {
    res.status(403).json({ error: 'Verify your administrator email before enabling production payment settings.' });
    return;
  }

  if (isPostgresAuthoritative()) {
    try {
      const saved = await billingRepository.upsertPaymentConfig(tenantId, {
        provider: provider as 'mpesa_daraja' | 'paystack' | 'flutterwave' | 'manual',
        enabled: parsed.data.enabled,
        environment: parsed.data.environment,
        currency: parsed.data.currency,
        encryptedCredentials:
          parsed.data.credentials && Object.values(parsed.data.credentials).some(Boolean)
            ? createEncryptedSecretEnvelope(parsed.data.credentials)
            : undefined,
        encryptedCallbackSecret: parsed.data.callbackSecret ? encryptSecret(parsed.data.callbackSecret) : undefined,
      });
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'isp_admin',
        action: 'payment.config.updated',
        targetType: 'payment_config',
        targetId: saved.id,
        summary: `Updated ${provider} config (${saved.environment}, ${saved.enabled ? 'enabled' : 'disabled'}).`,
      });
      res.json({ paymentConfig: sanitizePaymentConfigForClient(saved) });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }

  const updated = await runSaasTransaction((db) => {
    let cfg = db.paymentConfigs.find((c) => c.tenantId === tenantId && c.provider === provider);
    const nowIso = new Date().toISOString();
    if (!cfg) {
      cfg = {
        id: makeSaasId('PCFG'),
        tenantId,
        provider: provider as 'mpesa_daraja' | 'paystack' | 'flutterwave' | 'manual',
        enabled: parsed.data.enabled,
        environment: parsed.data.environment,
        currency: parsed.data.currency.toUpperCase(),
        encryptedCredentials: '',
        encryptedCallbackSecret: '',
        updatedAt: nowIso,
      };
      db.paymentConfigs.push(cfg);
    }
    cfg.enabled = parsed.data.enabled;
    cfg.environment = parsed.data.environment;
    cfg.currency = parsed.data.currency.toUpperCase();
    if (parsed.data.credentials && Object.values(parsed.data.credentials).some(Boolean)) {
      cfg.encryptedCredentials = createEncryptedSecretEnvelope(parsed.data.credentials);
    }
    if (parsed.data.callbackSecret) {
      cfg.encryptedCallbackSecret = encryptSecret(parsed.data.callbackSecret);
    }
    cfg.updatedAt = nowIso;
    logSaasAudit({
      tenantId,
      actorEmail: req.authSession?.email || 'admin',
      actorRole: req.authSession?.role || 'isp_admin',
      action: 'payment.config.updated',
      targetType: 'payment_config',
      targetId: cfg.id,
      summary: `Updated ${provider} config (${cfg.environment}, ${cfg.enabled ? 'enabled' : 'disabled'}).`,
    });
    return sanitizePaymentConfigForClient(cfg);
  });

  res.json({ paymentConfig: updated });
});

// Simulated Payment Flow + Refunds (ALL tenant-scoped!)
saasRouter.post('/tenants/:tenantId/payments/simulate', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'payments:simulate')) return;
  const schema = z.object({
    packageId: z.string().min(1),
    provider: z.enum(['mpesa_daraja', 'paystack', 'flutterwave', 'manual']),
    customerName: z.string().min(2).max(100),
    phoneOrEmail: z.string().min(3).max(120),
    macAddress: z.string().default('02:00:00:00:00:99'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide package, provider, and customer details.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const packages = await billingRepository.listPackages(tenantId);
      const pkg = packages.find((p) => p.id === parsed.data.packageId);
      if (!pkg) {
        res.status(404).json({ error: 'Package not found for this tenant.' });
        return;
      }
      const ref = `SIM-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const txn = await billingRepository.createPendingTransaction({
        tenantId,
        customerName: parsed.data.customerName,
        packageId: pkg.id,
        packageName: pkg.name,
        provider: parsed.data.provider,
        currency: pkg.currency,
        amount: pkg.price,
        idempotencyKey: `sim:${tenantId}:${ref}`,
        reference: ref,
        phoneNormalized: parsed.data.phoneOrEmail,
        macAddress: parsed.data.macAddress,
        deviceIdentifier: makeSaasId('DEV'),
        mode: 'simulated',
      });
      const final = await billingRepository.finalizeTransactionAtomic({
        tenantId,
        transactionId: txn.id,
        signatureVerified: true,
        providerStatus: 'success',
        macAddress: parsed.data.macAddress,
      });
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'admin',
        action: 'payment.simulated',
        targetType: 'transaction',
        targetId: txn.id,
        summary: `Simulated ${pkg.currency} ${pkg.price} payment via ${parsed.data.provider}.`,
      });
      res.json(final);
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  try {
    const txn = await initiateTenantPayment({
      tenantId,
      ...parsed.data,
      deviceToken: makeSaasId('DEV'),
      simulateMode: true,
    });
    const final = await finalizeVerifiedTenantPayment({
      tenantId,
      transactionId: txn.id,
      signatureVerified: true,
      providerStatus: 'success',
      macAddress: parsed.data.macAddress,
      actorEmail: req.authSession?.email || 'admin',
    });
    res.json(final);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Simulation failed.' });
  }
});

saasRouter.post('/tenants/:tenantId/transactions/:txnId/refund', requireAuthenticated, async (req, res) => {
  const { tenantId, txnId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'payments:refund')) return;
  if (isPostgresAuthoritative()) {
    try {
      const txn = await billingRepository.refundTransaction(
        tenantId,
        txnId,
        String(req.body?.reason || 'Administrator refund')
      );
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'admin',
        action: 'payment.refunded',
        targetType: 'transaction',
        targetId: txn.id,
        summary: `Refunded ${txn.currency} ${txn.amount}.`,
      });
      res.json({ transaction: txn });
      return;
    } catch (err) {
      res.status(400).json({ error: safeDbError(err) });
      return;
    }
  }
  try {
    const txn = await refundTenantTransaction({
      tenantId,
      transactionId: txnId,
      reason: String(req.body?.reason || 'Administrator refund'),
      actorEmail: req.authSession?.email || 'admin',
    });
    res.json({ transaction: txn });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Refund failed.' });
  }
});

// Optional Central RADIUS Config (NOW tenant-scoped!)
saasRouter.put('/tenants/:tenantId/radius', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'radius:configure')) return;
  const schema = z.object({
    enabled: z.boolean(),
    authMode: z.enum(['native_hotspot', 'radius', 'hybrid']),
    serverHost: z.string().max(120).default(''),
    authPort: z.coerce.number().int().min(1).max(65535).default(1812),
    acctPort: z.coerce.number().int().min(1).max(65535).default(1813),
    coaPort: z.coerce.number().int().min(1).max(65535).default(3799),
    sharedSecret: z.string().max(128).optional(),
    defaultConcurrentSessions: z.coerce.number().int().min(1).max(20).default(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid RADIUS parameters.' });
    return;
  }
  try {
    const radiusConfig = await updateTenantRadiusConfig({
      tenantId,
      ...parsed.data,
      actorEmail: req.authSession?.email || 'admin',
    });
    res.json({ radiusConfig });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save RADIUS config.' });
  }
});

// Tenant Branding & Captive Portal Settings
saasRouter.put('/tenants/:tenantId/portal-branding', requireAuthenticated, async (req, res) => {
  const { tenantId } = req.params;
  if (!checkTenantPermission(req, res, tenantId, 'tenant:manage_branding')) return;
  const schema = z.object({
    businessName: z.string().min(2).max(100).optional(),
    logoUrl: z.string().max(400).optional(),
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    welcomeHeadline: z.string().min(2).max(140).optional(),
    welcomeSubtext: z.string().min(2).max(280).optional(),
    termsAndConditions: z.string().max(1000).optional(),
    paymentInstructions: z.string().max(400).optional(),
    trialEnabled: z.boolean().optional(),
    trialDurationMinutes: z.coerce.number().int().min(1).max(1440).optional(),
    trialCooldownHours: z.coerce.number().int().min(0).max(8760).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid portal branding payload.' });
    return;
  }
  if (isPostgresAuthoritative()) {
    try {
      const tenant = await tenantRepository.updateTenantPortalBranding(tenantId, parsed.data);
      if (!tenant) {
        res.status(404).json({ error: 'Tenant not found.' });
        return;
      }
      res.json({ tenant });
      return;
    } catch (err) {
      res.status(503).json({ error: safeDbError(err) });
      return;
    }
  }
  const tenant = await runSaasTransaction((db) => {
    const t = db.tenants.find((item) => item.id === tenantId);
    if (!t) return null;
    if (parsed.data.businessName) t.businessName = parsed.data.businessName.trim();
    if (parsed.data.logoUrl !== undefined) t.logoUrl = parsed.data.logoUrl.trim();
    if (parsed.data.primaryColor) t.primaryColor = parsed.data.primaryColor;
    t.portalConfig = {
      ...t.portalConfig,
      ...(parsed.data.welcomeHeadline !== undefined ? { welcomeHeadline: parsed.data.welcomeHeadline } : {}),
      ...(parsed.data.welcomeSubtext !== undefined ? { welcomeSubtext: parsed.data.welcomeSubtext } : {}),
      ...(parsed.data.termsAndConditions !== undefined ? { termsAndConditions: parsed.data.termsAndConditions } : {}),
      ...(parsed.data.paymentInstructions !== undefined ? { paymentInstructions: parsed.data.paymentInstructions } : {}),
      ...(parsed.data.trialEnabled !== undefined ? { trialEnabled: parsed.data.trialEnabled } : {}),
      ...(parsed.data.trialDurationMinutes !== undefined ? { trialDurationMinutes: parsed.data.trialDurationMinutes } : {}),
      ...(parsed.data.trialCooldownHours !== undefined ? { trialCooldownHours: parsed.data.trialCooldownHours } : {}),
    };
    t.updatedAt = new Date().toISOString();
    return t;
  });
  if (!tenant) {
    res.status(404).json({ error: 'Tenant not found.' });
    return;
  }
  res.json({ tenant });
});

export { saasRouter, isStaffRole };
