import { safeCompareStrings, verifyCallbackSignature } from './cryptoService.ts';

export function normalizeKenyanPhone(input: string): string | null {
  const cleaned = input.replace(/[\s\-()]/g, '');
  if (/^\+254[17]\d{8}$/.test(cleaned)) {
    return cleaned.slice(1);
  }
  if (/^254[17]\d{8}$/.test(cleaned)) {
    return cleaned;
  }
  if (/^0[17]\d{8}$/.test(cleaned)) {
    return `254${cleaned.slice(1)}`;
  }
  return null;
}

export function isValidKenyanPhone(input: string): boolean {
  return normalizeKenyanPhone(input) !== null;
}

export interface StkPushRequest {
  phone: string;
  amountKes: number;
  accountNumber: string;
  description?: string;
}

export interface StkPushResult {
  success: boolean;
  mode: 'live' | 'sandbox_unconfigured';
  environment: 'sandbox' | 'production';
  checkoutRequestId: string;
  merchantRequestId: string;
  normalizedPhone: string;
  amountKes: number;
  customerMessage: string;
}

function getDarajaEnv(): 'sandbox' | 'production' {
  return process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox';
}

function getDarajaBaseUrl(): string {
  return getDarajaEnv() === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';
}

function formatTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

export function getMpesaConfigStatus() {
  const configured = Boolean(
    process.env.MPESA_CONSUMER_KEY &&
      process.env.MPESA_CONSUMER_SECRET &&
      process.env.MPESA_SHORTCODE &&
      process.env.MPESA_PASSKEY &&
      process.env.MPESA_CALLBACK_URL
  );
  const env = getDarajaEnv();
  const liveAllowed = process.env.ALLOW_LIVE_PAYMENTS === 'true';
  return {
    configured,
    livePaymentsEnabled: configured && liveAllowed,
    environment: env,
    shortcodeConfigured: Boolean(process.env.MPESA_SHORTCODE),
    signatureEnforced: true, // Always fail-closed
    callbackSecretConfigured: Boolean(
      process.env.MPESA_CALLBACK_SECRET?.trim() || process.env.MPESA_CALLBACK_URL_TOKEN?.trim()
    ),
  };
}

/**
 * Verifies an inbound Safaricom Daraja callback using either:
 *  1) HMAC-SHA256 header (`X-fleitexLink-Signature` / `X-Callback-Signature`) verified with MPESA_CALLBACK_SECRET
 *  2) Secret URL token query parameter (`?token=...`) verified in constant time with MPESA_CALLBACK_URL_TOKEN
 * Strictly fail-closed: unverified or missing-config requests are ALWAYS rejected.
 */
export function verifyDarajaCallbackRequest(params: {
  rawBody: string;
  signatureHeader?: string;
  urlToken?: string;
}): { valid: boolean; method: 'hmac' | 'url_token' | 'none'; reason: string } {
  const hmacSecret = process.env.MPESA_CALLBACK_SECRET?.trim() || '';
  const urlTokenSecret = process.env.MPESA_CALLBACK_URL_TOKEN?.trim() || '';

  if (params.signatureHeader && hmacSecret) {
    const check = verifyCallbackSignature(params.rawBody, params.signatureHeader, { secret: hmacSecret });
    return { valid: check.valid, method: 'hmac', reason: check.reason };
  }

  if (params.urlToken && urlTokenSecret) {
    const matches = safeCompareStrings(params.urlToken.trim(), urlTokenSecret);
    return {
      valid: matches,
      method: 'url_token',
      reason: matches ? 'Callback URL token verified.' : 'Invalid callback URL token.',
    };
  }

  if (!hmacSecret && !urlTokenSecret) {
    return {
      valid: false,
      method: 'none',
      reason: 'Callback verification is not configured on the server. Unsigned callbacks are rejected.',
    };
  }

  return {
    valid: false,
    method: 'none',
    reason: 'Missing valid callback signature header or URL verification token.',
  };
}

async function fetchDarajaAccessToken(): Promise<string> {
  const consumerKey = process.env.MPESA_CONSUMER_KEY || '';
  const consumerSecret = process.env.MPESA_CONSUMER_SECRET || '';
  const baseUrl = getDarajaBaseUrl();
  const basicAuth = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');

  const tokenRes = await fetch(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${basicAuth}` },
  });
  if (!tokenRes.ok) {
    throw new Error(`M-Pesa OAuth failed (HTTP ${tokenRes.status}). Verify Daraja credentials.`);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error('M-Pesa OAuth response did not include an access token.');
  }
  return tokenJson.access_token;
}

/**
 * Server-side confirmation using Safaricom Daraja STK Push Query API.
 * Used to cross-check callback claims against Safaricom before granting access.
 */
export async function queryMpesaStkStatus(checkoutRequestId: string): Promise<{
  verified: boolean;
  resultCode?: number;
  resultDesc?: string;
  skipped?: boolean;
  reason?: string;
}> {
  const status = getMpesaConfigStatus();
  if (!status.configured || !status.livePaymentsEnabled) {
    return {
      verified: false,
      skipped: true,
      reason: 'Daraja live STK Query skipped (live payments disabled or credentials missing).',
    };
  }

  const shortcode = process.env.MPESA_SHORTCODE || '';
  const passkey = process.env.MPESA_PASSKEY || '';
  const accessToken = await fetchDarajaAccessToken();
  const timestamp = formatTimestamp();
  const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');

  const res = await fetch(`${getDarajaBaseUrl()}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    }),
  });

  const json = (await res.json().catch(() => ({}))) as {
    ResultCode?: string | number;
    ResultDesc?: string;
    errorMessage?: string;
  };
  if (!res.ok) {
    return { verified: false, reason: json.errorMessage || `STK Query HTTP ${res.status}` };
  }
  const code = Number(json.ResultCode);
  return {
    verified: code === 0,
    resultCode: Number.isNaN(code) ? undefined : code,
    resultDesc: json.ResultDesc,
    reason: code === 0 ? 'Confirmed paid by Safaricom STK Query.' : json.ResultDesc || 'Payment not confirmed.',
  };
}

export async function initiateMpesaStkPush(req: StkPushRequest): Promise<StkPushResult> {
  const normalizedPhone = normalizeKenyanPhone(req.phone);
  if (!normalizedPhone) {
    throw new Error('Invalid Kenyan phone number. Use 07XXXXXXXX, 01XXXXXXXX, 254XXXXXXXXX, or +254XXXXXXXXX.');
  }

  const amount = Math.round(Number(req.amountKes));
  if (!Number.isFinite(amount) || amount < 1 || amount > 500000) {
    throw new Error('Payment amount must be between KES 1 and KES 500,000.');
  }

  const env = getDarajaEnv();
  const consumerKey = process.env.MPESA_CONSUMER_KEY || '';
  const consumerSecret = process.env.MPESA_CONSUMER_SECRET || '';
  const shortcode = process.env.MPESA_SHORTCODE || '';
  const passkey = process.env.MPESA_PASSKEY || '';
  const callbackUrl = process.env.MPESA_CALLBACK_URL || '';
  const liveAllowed = process.env.ALLOW_LIVE_PAYMENTS === 'true';

  // Never initiate real charges unless credentials AND ALLOW_LIVE_PAYMENTS=true are set
  if (!consumerKey || !consumerSecret || !shortcode || !passkey || !callbackUrl || (env === 'production' && !liveAllowed)) {
    const suffix = Date.now().toString(36).toUpperCase();
    return {
      success: true,
      mode: 'sandbox_unconfigured',
      environment: env,
      checkoutRequestId: `PENDING_CFG_${suffix}`,
      merchantRequestId: `MR_${suffix}`,
      normalizedPhone,
      amountKes: amount,
      customerMessage:
        env === 'production' && !liveAllowed
          ? 'Production M-Pesa charges are disabled in this development phase (set ALLOW_LIVE_PAYMENTS=true after verification).'
          : 'STK request queued in preview mode. Configure Daraja credentials and callback secrets on the server for live prompts.',
    };
  }

  const accessToken = await fetchDarajaAccessToken();
  const timestamp = formatTimestamp();
  const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');

  const stkRes = await fetch(`${getDarajaBaseUrl()}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: amount,
      PartyA: normalizedPhone,
      PartyB: shortcode,
      PhoneNumber: normalizedPhone,
      CallBackURL: callbackUrl,
      AccountReference: req.accountNumber.slice(0, 12),
      TransactionDesc: (req.description || 'WiFi Subscription').slice(0, 20),
    }),
  });

  const stkJson = (await stkRes.json()) as {
    ResponseCode?: string;
    CheckoutRequestID?: string;
    MerchantRequestID?: string;
    CustomerMessage?: string;
    errorMessage?: string;
  };

  if (!stkRes.ok || stkJson.ResponseCode !== '0') {
    throw new Error(stkJson.errorMessage || stkJson.CustomerMessage || 'M-Pesa STK Push rejected.');
  }

  return {
    success: true,
    mode: 'live',
    environment: env,
    checkoutRequestId: stkJson.CheckoutRequestID || '',
    merchantRequestId: stkJson.MerchantRequestID || '',
    normalizedPhone,
    amountKes: amount,
    customerMessage: stkJson.CustomerMessage || 'Prompt sent to customer phone. Enter M-Pesa PIN to complete.',
  };
}
