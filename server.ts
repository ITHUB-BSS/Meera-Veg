import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Razorpay from 'razorpay';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load firebase-applet-config.json safely for verifyIdToken (no IAM needed)
let firebaseProjectId = process.env.FIREBASE_PROJECT_ID || '';
const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
if (fs.existsSync(configPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    if (raw.projectId && raw.projectId !== 'remixed-project-id') {
      firebaseProjectId = raw.projectId;
    }
  } catch {
    // Ignore malformed config at boot
  }
}

const adminApp = getApps().length
  ? getApp()
  : firebaseProjectId
    ? initializeApp({ projectId: firebaseProjectId })
    : initializeApp();

const adminAuth = getAuth(adminApp);

const OFFICIAL_MENU_PDF_URL = 'https://meeraveg.in/wp-content/uploads/2026/08/Meera-Non-AC-Menu.pdf';
const PORT = Number(process.env.PORT || 3000);

// In-memory sliding-window rate limiter & webhook idempotency cache
const rateLimitMap = new Map<string, number[]>();
const processedWebhookKeys = new Set<string>();
const recentWebhookEvents: Array<{
  id: string;
  event: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  billId?: string;
  amountInr?: number;
  status: string;
  receivedAt: string;
}> = [];

function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const now = Date.now();
    const timestamps = (rateLimitMap.get(key) || []).filter((ts) => now - ts < windowMs);
    if (timestamps.length >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
      return;
    }
    timestamps.push(now);
    rateLimitMap.set(key, timestamps);
    next();
  };
}

interface AuthedRequest extends Request {
  user?: {
    uid: string;
    email?: string;
    emailVerified?: boolean;
  };
}

async function verifyAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) {
      res.status(403).json({ error: 'Verified email account required.' });
      return;
    }
    req.user = {
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: decoded.email_verified,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication session.' });
  }
}

function getRazorpayInstance() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!keyId || !keySecret) {
    return null;
  }
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

function getGeminiClient() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function createServer() {
  const app = express();
  app.set('trust proxy', 1);

  // Baseline security headers & /api CORS for split static deployments (e.g., Netlify + Cloud Run backend)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    if (req.path.startsWith('/api/')) {
      const origin = String(req.headers.origin || '').trim();
      const extraOrigins = (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean);
      const isAllowedOrigin =
        Boolean(origin) &&
        (extraOrigins.includes(origin) ||
          origin === 'https://myhotel-billing.netlify.app' ||
          /^https:\/\/[a-z0-9-]+\.(netlify\.app|run\.app|web\.app|firebaseapp\.com)$/i.test(origin) ||
          /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin));

      if (isAllowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
      }
      if (req.method === 'OPTIONS') {
        res.sendStatus(204);
        return;
      }
    }
    next();
  });

  // ============================================================================
  // RAZORPAY WEBHOOK (MUST use raw body BEFORE express.json())
  // ============================================================================
  app.post(
    '/api/payments/razorpay/webhook',
    rateLimit(60, 60_000),
    express.raw({ type: 'application/json', limit: '1mb' }),
    (req: Request, res: Response) => {
      const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
      const signature = String(req.headers['x-razorpay-signature'] || '');
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ''));

      if (!webhookSecret) {
        res.status(503).json({ error: 'RAZORPAY_WEBHOOK_SECRET is not configured on server.' });
        return;
      }
      if (!signature) {
        res.status(400).json({ error: 'Missing X-Razorpay-Signature header.' });
        return;
      }

      const expectedSig = crypto
        .createHmac('sha256', webhookSecret)
        .update(rawBody)
        .digest('hex');

      const sigBuf = Buffer.from(signature, 'utf8');
      const expBuf = Buffer.from(expectedSig, 'utf8');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        res.status(400).json({ error: 'Invalid webhook signature.' });
        return;
      }

      try {
        const payload = JSON.parse(rawBody.toString('utf8'));
        const eventName = String(payload.event || 'unknown');
        const paymentEntity = payload?.payload?.payment?.entity;
        const razorpayPaymentId = String(paymentEntity?.id || '');
        const razorpayOrderId = String(paymentEntity?.order_id || '');
        const billId = String(paymentEntity?.notes?.billId || '');
        const amountInr = paymentEntity?.amount ? Number(paymentEntity.amount) / 100 : undefined;
        const eventKey = `${eventName}:${razorpayPaymentId || razorpayOrderId || crypto.createHash('sha256').update(rawBody).digest('hex')}`;

        if (processedWebhookKeys.has(eventKey)) {
          res.status(200).json({ received: true, duplicate: true, eventKey });
          return;
        }
        processedWebhookKeys.add(eventKey);

        recentWebhookEvents.unshift({
          id: eventKey,
          event: eventName,
          razorpayOrderId,
          razorpayPaymentId,
          billId,
          amountInr,
          status: 'PROCESSED',
          receivedAt: new Date().toISOString(),
        });
        if (recentWebhookEvents.length > 50) {
          recentWebhookEvents.pop();
        }

        res.status(200).json({ received: true, duplicate: false, eventKey });
      } catch {
        res.status(400).json({ error: 'Malformed webhook JSON payload.' });
      }
    }
  );

  // JSON parser for all remaining routes (20mb headroom allows 10MB binary PDF as base64)
  app.use(express.json({ limit: '20mb' }));

  // ============================================================================
  // SYSTEM HEALTH
  // ============================================================================
  app.get('/api/health', (_req, res) => {
    const rzpKeyId = (process.env.RAZORPAY_KEY_ID || '').trim();
    const rzpSecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    const rzpMode = (process.env.RAZORPAY_MODE || 'TEST').toUpperCase();
    const waToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    const waPhoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();

    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      timezone: 'Asia/Kolkata',
      firebaseProjectId: firebaseProjectId || null,
      razorpay: {
        configured: Boolean(rzpKeyId && rzpSecret),
        mode: rzpMode === 'LIVE' ? 'LIVE' : 'TEST',
      },
      whatsapp: {
        configured: Boolean(waToken && waPhoneId),
      },
      geminiConfigured: Boolean(getGeminiClient()),
    });
  });

  // ============================================================================
  // OFFICIAL MENU PDF PROXY & STRUCTURED EXTRACTION
  // ============================================================================
  app.get('/api/menu/official-pdf', rateLimit(20, 60_000), async (req, res) => {
    try {
      const requestedUrl = typeof req.query.url === 'string' && req.query.url.startsWith('https://')
        ? req.query.url
        : OFFICIAL_MENU_PDF_URL;
      const response = await fetch(requestedUrl, {
        headers: { 'User-Agent': 'MyHotel-SaaS-POS/1.0' },
      });
      if (!response.ok) {
        res.status(502).json({ error: 'Unable to fetch official menu PDF from URL.' });
        return;
      }
      const buf = Buffer.from(await response.arrayBuffer());
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="Hotel-Menu.pdf"');
      res.send(buf);
    } catch {
      res.status(502).json({ error: 'Failed to retrieve official menu PDF.' });
    }
  });

  function parseGeminiError(err: unknown): { code: number; status: string; message: string } {
    const rawMsg = err instanceof Error ? err.message : String(err || 'Unknown error');
    const obj = err as { status?: number; code?: number; message?: string } | null;
    let code = Number(obj?.status || obj?.code || 0);
    let status = '';
    let message = rawMsg;

    const jsonStart = rawMsg.indexOf('{');
    if (jsonStart !== -1) {
      try {
        const parsed = JSON.parse(rawMsg.slice(jsonStart)) as {
          error?: { code?: number; message?: string; status?: string };
        };
        if (parsed?.error) {
          code = Number(parsed.error.code || code || 0);
          status = String(parsed.error.status || '');
          message = String(parsed.error.message || message);
        }
      } catch {
        // Keep raw message if not JSON
      }
    }
    return { code, status, message };
  }

  function isTransientGeminiError(details: { code: number; status: string; message: string }): boolean {
    if ([429, 500, 502, 503, 504].includes(details.code)) return true;
    if (['UNAVAILABLE', 'RESOURCE_EXHAUSTED', 'INTERNAL', 'DEADLINE_EXCEEDED'].includes(details.status)) {
      return true;
    }
    return /high demand|temporarily|unavailable|overloaded|try again|rate limit|timeout|econnreset|fetch failed/i.test(
      details.message
    );
  }

  function sleepMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  app.post('/api/menu/import-pdf', rateLimit(15, 60_000), verifyAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const { sourceType, pdfBase64, menuPdfUrl, restaurantName } = req.body as {
        sourceType?: 'OFFICIAL_URL' | 'UPLOADED_PDF';
        pdfBase64?: string;
        menuPdfUrl?: string;
        restaurantName?: string;
      };

      const hotelLabel = (restaurantName || 'My Hotel').trim();
      const targetUrl =
        menuPdfUrl && menuPdfUrl.startsWith('https://') ? menuPdfUrl : OFFICIAL_MENU_PDF_URL;
      let base64Data = '';
      let sourceLabel = targetUrl;

      if (sourceType === 'UPLOADED_PDF') {
        if (!pdfBase64 || typeof pdfBase64 !== 'string') {
          res.status(400).json({ error: 'Uploaded PDF data is required.' });
          return;
        }
        const cleaned = pdfBase64.replace(/^data:[^;]*;base64,/i, '').trim();
        if (!cleaned) {
          res.status(400).json({ error: 'Uploaded PDF file appears empty.' });
          return;
        }
        if (Buffer.byteLength(cleaned, 'base64') > 10 * 1024 * 1024) {
          res.status(400).json({ error: 'PDF file must be 10 MB or smaller.' });
          return;
        }
        base64Data = cleaned;
        sourceLabel = 'Uploaded Menu PDF';
      } else {
        const pdfResp = await fetch(targetUrl, {
          headers: { 'User-Agent': 'MyHotel-SaaS-POS/1.0' },
        });
        if (!pdfResp.ok) {
          res.status(502).json({ error: 'Could not download official menu PDF from the configured URL.' });
          return;
        }
        const arrBuf = await pdfResp.arrayBuffer();
        base64Data = Buffer.from(arrBuf).toString('base64');
      }

      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'GEMINI_API_KEY is not configured in Settings > Secrets. Configure GEMINI_API_KEY to extract items from the PDF, or add categories and dishes manually in Menu Management.',
          retryable: false,
        });
        return;
      }

      const attempts: Array<{ model: string; thinkingLevel: ThinkingLevel; delayMs: number }> = [
        { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 0 },
        { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 1400 },
        { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, delayMs: 1800 },
        { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, delayMs: 2800 },
      ];

      let extractionResponse: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
      let modelUsed = '';
      let lastDetails: { code: number; status: string; message: string } = {
        code: 500,
        status: 'UNKNOWN',
        message: 'PDF extraction failed.',
      };

      for (let i = 0; i < attempts.length; i++) {
        const attempt = attempts[i];
        if (attempt.delayMs > 0) {
          const jitter = Math.floor(Math.random() * 400);
          await sleepMs(attempt.delayMs + jitter);
        }
        try {
          extractionResponse = await ai.models.generateContent({
            model: attempt.model,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: base64Data,
                  },
                },
                {
                  text: `Extract the complete restaurant/hotel menu from this PDF for ${hotelLabel}. Preserve exact category names, dish names, descriptions (if shown), prices in INR, and variants (e.g. Half/Full or Regular/Jain if shown). Do NOT invent any dishes or prices not present in the PDF.`,
                },
              ],
            },
            config: {
              thinkingConfig: { thinkingLevel: attempt.thinkingLevel },
              systemInstruction:
                `You are a strict menu digitizer for ${hotelLabel}. Extract ONLY items and prices literally visible in the PDF document. Never hallucinate prices or dish names. If an item has multiple portion sizes/prices (like Half/Full), list the base price as the primary price and add each size in variants.`,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  categories: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING },
                        displayOrder: { type: Type.INTEGER },
                      },
                    },
                  },
                  items: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        categoryName: { type: Type.STRING },
                        name: { type: Type.STRING },
                        description: { type: Type.STRING },
                        price: { type: Type.NUMBER },
                        variants: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              name: { type: Type.STRING },
                              price: { type: Type.NUMBER },
                            },
                          },
                        },
                        addons: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              name: { type: Type.STRING },
                              price: { type: Type.NUMBER },
                            },
                          },
                        },
                        needsReview: { type: Type.BOOLEAN },
                      },
                    },
                  },
                },
              },
            },
          });
          modelUsed = attempt.model;
          break;
        } catch (modelErr) {
          lastDetails = parseGeminiError(modelErr);
          if (!isTransientGeminiError(lastDetails)) {
            break;
          }
        }
      }

      if (!extractionResponse) {
        if (lastDetails.code === 403 || lastDetails.status === 'PERMISSION_DENIED' || /API_KEY_INVALID/i.test(lastDetails.message)) {
          res.status(403).json({
            error: 'Gemini API key permission or validation error. Please verify your GEMINI_API_KEY in Settings > Secrets.',
            retryable: false,
          });
          return;
        }
        if (lastDetails.code === 429 || lastDetails.status === 'RESOURCE_EXHAUSTED') {
          res.status(429).json({
            error: 'AI extraction quota temporarily reached. Wait a moment and retry, or check your Gemini API tier in Settings > Secrets.',
            retryable: true,
          });
          return;
        }
        if (isTransientGeminiError(lastDetails)) {
          res.status(503).json({
            error: 'AI PDF extraction models are experiencing temporary high demand (503). Please wait a few seconds and click Retry, or add items manually in Live Menu.',
            retryable: true,
          });
          return;
        }
        res.status(500).json({
          error: `Menu PDF extraction error: ${lastDetails.message}`,
          retryable: false,
        });
        return;
      }

      const rawText = (extractionResponse.text || '{}')
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();
      const parsed = JSON.parse(rawText || '{}');
      res.json({
        source: sourceLabel,
        modelUsed,
        extractedAt: new Date().toISOString(),
        categories: Array.isArray(parsed.categories) ? parsed.categories : [],
        items: Array.isArray(parsed.items) ? parsed.items : [],
      });
    } catch (err) {
      const details = parseGeminiError(err);
      const retryable = isTransientGeminiError(details);
      res.status(retryable ? 503 : 500).json({
        error: retryable
          ? 'AI PDF extraction is temporarily busy. Please wait a few seconds and click Retry.'
          : `Menu PDF extraction error: ${details.message}`,
        retryable,
      });
    }
  });

  // ============================================================================
  // RAZORPAY PAYMENT GATEWAY ROUTES
  // ============================================================================
  app.get('/api/payments/razorpay/config', verifyAuth, (_req: AuthedRequest, res: Response) => {
    const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
    const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    const mode = (process.env.RAZORPAY_MODE || 'TEST').toUpperCase() === 'LIVE' ? 'LIVE' : 'TEST';
    res.json({
      configured: Boolean(keyId && keySecret),
      mode,
      keyId: keyId || null,
      webhookConfigured: Boolean((process.env.RAZORPAY_WEBHOOK_SECRET || '').trim()),
    });
  });

  app.get('/api/payments/razorpay/webhooks/recent', verifyAuth, (_req: AuthedRequest, res: Response) => {
    res.json({ events: recentWebhookEvents });
  });

  app.post('/api/payments/razorpay/create-order', rateLimit(30, 60_000), verifyAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const { billId, invoiceNumber, amountInr, environment, restaurantName } = req.body as {
        billId?: string;
        invoiceNumber?: string;
        amountInr?: number;
        environment?: 'TEST' | 'LIVE';
        restaurantName?: string;
      };

      if (!billId || !invoiceNumber || typeof amountInr !== 'number' || amountInr <= 0) {
        res.status(400).json({ error: 'Valid billId, invoiceNumber, and positive amountInr are required.' });
        return;
      }

      const activeEnv = environment === 'LIVE' ? 'LIVE' : 'TEST';
      const razorpay = getRazorpayInstance();
      const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
      const hotelLabel = (restaurantName || 'My Hotel').trim().slice(0, 80);

      if (!razorpay) {
        if (activeEnv === 'LIVE') {
          res.status(503).json({
            error: 'Razorpay LIVE credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured on the server.',
          });
          return;
        }
        // Explicitly flagged TEST-mode sandbox simulation when Razorpay test keys are not yet attached
        const testOrderId = `order_test_${crypto.randomBytes(8).toString('hex')}`;
        res.json({
          isSimulatedTest: true,
          mode: 'TEST',
          razorpayOrderId: testOrderId,
          amountPaise: Math.round(amountInr * 100),
          currency: 'INR',
          receipt: invoiceNumber,
          keyId: null,
        });
        return;
      }

      const order = await razorpay.orders.create({
        amount: Math.round(amountInr * 100),
        currency: 'INR',
        receipt: invoiceNumber.slice(0, 40),
        notes: {
          billId,
          restaurant: hotelLabel,
          environment: activeEnv,
        },
      });

      res.json({
        isSimulatedTest: false,
        mode: (process.env.RAZORPAY_MODE || 'TEST').toUpperCase() === 'LIVE' ? 'LIVE' : 'TEST',
        razorpayOrderId: order.id,
        amountPaise: order.amount,
        currency: order.currency,
        receipt: order.receipt,
        keyId,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Razorpay order creation failed';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/payments/razorpay/verify', rateLimit(30, 60_000), verifyAuth, (req: AuthedRequest, res: Response) => {
    const {
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      isSimulatedTest,
      simulatedOutcome,
      environment,
    } = req.body as {
      razorpayOrderId?: string;
      razorpayPaymentId?: string;
      razorpaySignature?: string;
      isSimulatedTest?: boolean;
      simulatedOutcome?: 'SUCCESS' | 'FAILED' | 'PENDING' | 'EXPIRED';
      environment?: 'TEST' | 'LIVE';
    };

    if (!razorpayOrderId) {
      res.status(400).json({ error: 'razorpayOrderId is required.' });
      return;
    }

    if (isSimulatedTest) {
      if (environment === 'LIVE') {
        res.status(403).json({ error: 'Simulated payments are strictly prohibited in LIVE mode.' });
        return;
      }
      const outcome = simulatedOutcome || 'SUCCESS';
      if (outcome !== 'SUCCESS') {
        res.json({
          verified: false,
          status: outcome,
          isSimulatedTest: true,
          razorpayOrderId,
          razorpayPaymentId: razorpayPaymentId || `pay_test_${crypto.randomBytes(6).toString('hex')}`,
        });
        return;
      }
      res.json({
        verified: true,
        status: 'VERIFIED',
        isSimulatedTest: true,
        razorpayOrderId,
        razorpayPaymentId: razorpayPaymentId || `pay_test_${crypto.randomBytes(6).toString('hex')}`,
        verifiedAt: new Date().toISOString(),
      });
      return;
    }

    const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    if (!keySecret) {
      res.status(503).json({ error: 'RAZORPAY_KEY_SECRET is not configured on the server.' });
      return;
    }
    if (!razorpayPaymentId || !razorpaySignature) {
      res.status(400).json({ error: 'razorpayPaymentId and razorpaySignature are required.' });
      return;
    }

    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest('hex');

    const providedBuf = Buffer.from(razorpaySignature, 'utf8');
    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const isValid =
      providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!isValid) {
      res.status(400).json({ verified: false, status: 'FAILED', error: 'Razorpay signature verification failed.' });
      return;
    }

    res.json({
      verified: true,
      status: 'VERIFIED',
      isSimulatedTest: false,
      razorpayOrderId,
      razorpayPaymentId,
      verifiedAt: new Date().toISOString(),
    });
  });

  app.post('/api/payments/razorpay/create-qr', rateLimit(20, 60_000), verifyAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const { billId, invoiceNumber, amountInr, environment, restaurantName } = req.body as {
        billId?: string;
        invoiceNumber?: string;
        amountInr?: number;
        environment?: 'TEST' | 'LIVE';
        restaurantName?: string;
      };

      if (!billId || !invoiceNumber || typeof amountInr !== 'number' || amountInr <= 0) {
        res.status(400).json({ error: 'Valid billId, invoiceNumber, and amountInr required.' });
        return;
      }

      const hotelLabel = (restaurantName || 'My Hotel').trim().slice(0, 80);
      const activeEnv = environment === 'LIVE' ? 'LIVE' : 'TEST';
      const razorpay = getRazorpayInstance();
      if (!razorpay) {
        if (activeEnv === 'LIVE') {
          res.status(503).json({ error: 'Razorpay credentials required for LIVE dynamic QR generation.' });
          return;
        }
        const testQrId = `qr_test_${crypto.randomBytes(6).toString('hex')}`;
        res.json({
          isSimulatedTest: true,
          qrId: testQrId,
          upiPayload: `upi://pay?pa=myhotel@razorpay&pn=${encodeURIComponent(hotelLabel)}&am=${amountInr.toFixed(2)}&cu=INR&tr=${encodeURIComponent(invoiceNumber)}`,
          imageUrl: null,
        });
        return;
      }

      const qr = await razorpay.qrCode.create({
        type: 'upi_qr',
        name: `${hotelLabel} ${invoiceNumber}`.slice(0, 60),
        usage: 'single_use',
        fixed_amount: true,
        payment_amount: Math.round(amountInr * 100),
        description: `${hotelLabel} Invoice ${invoiceNumber}`.slice(0, 120),
        notes: { billId, invoiceNumber, environment: activeEnv },
      });

      res.json({
        isSimulatedTest: false,
        qrId: qr.id,
        imageUrl: qr.image_url || null,
        upiPayload: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Dynamic QR creation failed';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/payments/razorpay/refund', rateLimit(15, 60_000), verifyAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const { razorpayPaymentId, amountInr, reason, environment } = req.body as {
        razorpayPaymentId?: string;
        amountInr?: number;
        reason?: string;
        environment?: 'TEST' | 'LIVE';
      };
      if (!razorpayPaymentId || typeof amountInr !== 'number' || amountInr <= 0 || !reason) {
        res.status(400).json({ error: 'razorpayPaymentId, positive amountInr, and reason are required.' });
        return;
      }

      const activeEnv = environment === 'LIVE' ? 'LIVE' : 'TEST';
      const razorpay = getRazorpayInstance();
      if (!razorpay || razorpayPaymentId.startsWith('pay_test_')) {
        if (activeEnv === 'LIVE') {
          res.status(503).json({ error: 'Live Razorpay refund requires configured live credentials and payment ID.' });
          return;
        }
        res.json({
          isSimulatedTest: true,
          refundId: `rfnd_test_${crypto.randomBytes(6).toString('hex')}`,
          status: 'PROCESSED',
        });
        return;
      }

      const refund = await razorpay.payments.refund(razorpayPaymentId, {
        amount: Math.round(amountInr * 100),
        notes: { reason: reason.slice(0, 200) },
      });
      res.json({
        isSimulatedTest: false,
        refundId: refund.id,
        status: 'PROCESSED',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Razorpay refund failed';
      res.status(500).json({ error: msg });
    }
  });

  // ============================================================================
  // WHATSAPP BUSINESS PLATFORM CLOUD API
  // ============================================================================
  app.get('/api/whatsapp/status', verifyAuth, (_req: AuthedRequest, res: Response) => {
    const wabaId = (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();
    const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
    const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    res.json({
      configured: Boolean(phoneNumberId && accessToken),
      wabaIdConfigured: Boolean(wabaId),
      phoneNumberIdConfigured: Boolean(phoneNumberId),
      webhookVerifyConfigured: Boolean((process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim()),
    });
  });

  app.post('/api/whatsapp/test-connection', rateLimit(10, 60_000), verifyAuth, async (_req: AuthedRequest, res: Response) => {
    const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
    const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    if (!phoneNumberId || !accessToken) {
      res.status(503).json({
        connected: false,
        error: 'WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN must be configured in server secrets.',
      });
      return;
    }

    try {
      const resp = await fetch(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}?fields=verified_name,display_phone_number,quality_rating`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const data = await resp.json();
      if (!resp.ok) {
        res.status(resp.status).json({ connected: false, error: data?.error?.message || 'WhatsApp API connection failed' });
        return;
      }
      res.json({ connected: true, phoneInfo: data });
    } catch (err) {
      res.status(502).json({ connected: false, error: err instanceof Error ? err.message : 'Network error' });
    }
  });

  app.post('/api/whatsapp/send-invoice', rateLimit(20, 60_000), verifyAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const {
        recipientPhone,
        messageType,
        invoiceNumber,
        tableNumber,
        amountInr,
        paymentMethod,
        loyaltyPointsEarned,
        whatsappConsent,
        environment,
        pdfBase64,
        templateName,
        restaurantName,
      } = req.body as {
        recipientPhone?: string;
        messageType?: 'PAID_RECEIPT' | 'UNPAID_BILL' | 'PAYMENT_REMINDER' | 'PROMOTIONAL';
        invoiceNumber?: string;
        tableNumber?: string;
        amountInr?: number;
        paymentMethod?: string;
        loyaltyPointsEarned?: number;
        whatsappConsent?: boolean;
        environment?: 'TEST' | 'LIVE';
        pdfBase64?: string;
        templateName?: string;
        restaurantName?: string;
      };

      if (!recipientPhone || !messageType) {
        res.status(400).json({ error: 'recipientPhone and messageType are required.' });
        return;
      }

      if (messageType === 'PROMOTIONAL' && !whatsappConsent) {
        res.status(403).json({ error: 'Customer WhatsApp consent is required before sending promotional messages.' });
        return;
      }

      const hotelLabel = (restaurantName || 'My Hotel').trim();
      const cleanPhone = recipientPhone.replace(/[^0-9]/g, '');
      const e164Phone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
      const activeEnv = environment === 'LIVE' ? 'LIVE' : 'TEST';

      const receiptBody =
        messageType === 'PAID_RECEIPT'
          ? `Thank you for visiting ${hotelLabel}!\n\nYour payment has been received successfully.\n\nInvoice Number: ${invoiceNumber}\nTable Number: ${tableNumber}\nBill Amount: ₹${Number(amountInr || 0).toFixed(2)}\nPayment Method: ${paymentMethod || 'Verified'}\nLoyalty Points Earned: ${loyaltyPointsEarned || 0}\n\nYour digital receipt is attached.\n\nWe look forward to serving you again!`
          : messageType === 'UNPAID_BILL'
            ? `${hotelLabel} Bill Summary\nInvoice: ${invoiceNumber}\nTable: ${tableNumber}\nPayable Amount: ₹${Number(amountInr || 0).toFixed(2)}\nPlease complete payment at your convenience.`
            : messageType === 'PAYMENT_REMINDER'
              ? `Gentle reminder from ${hotelLabel}: Invoice ${invoiceNumber} for Table ${tableNumber} has a pending balance of ₹${Number(amountInr || 0).toFixed(2)}.`
              : `Warm greetings from ${hotelLabel}! Explore our chef's specials this week.`;

      const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
      const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();

      if (!phoneNumberId || !accessToken) {
        if (activeEnv === 'LIVE') {
          res.status(503).json({
            error: 'WhatsApp Cloud API credentials are not configured on the server for LIVE mode.',
          });
          return;
        }
        res.json({
          status: 'SIMULATED_TEST',
          providerMessageId: `wamid.test_${crypto.randomBytes(8).toString('hex')}`,
          recipientPhone: e164Phone,
          previewText: receiptBody,
        });
        return;
      }

      // Upload PDF media if provided
      let mediaId: string | undefined;
      if (pdfBase64 && typeof pdfBase64 === 'string') {
        const cleanPdf = pdfBase64.replace(/^data:application\/pdf;base64,/, '');
        const pdfBytes = Buffer.from(cleanPdf, 'base64');
        const formData = new FormData();
        formData.append('messaging_product', 'whatsapp');
        formData.append('type', 'application/pdf');
        formData.append(
          'file',
          new Blob([pdfBytes], { type: 'application/pdf' }),
          `${invoiceNumber || 'hotel-invoice'}.pdf`
        );

        const mediaResp = await fetch(
          `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}/media`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}` },
            body: formData,
          }
        );
        const mediaData = await mediaResp.json();
        if (mediaResp.ok && mediaData?.id) {
          mediaId = mediaData.id;
        }
      }

      const payloadBody = mediaId
        ? {
            messaging_product: 'whatsapp',
            to: e164Phone,
            type: 'document',
            document: {
              id: mediaId,
              filename: `${invoiceNumber || 'Hotel-Invoice'}.pdf`,
              caption: receiptBody,
            },
          }
        : templateName
          ? {
              messaging_product: 'whatsapp',
              to: e164Phone,
              type: 'template',
              template: {
                name: templateName,
                language: { code: 'en' },
                components: [
                  {
                    type: 'body',
                    parameters: [
                      { type: 'text', text: String(invoiceNumber || '') },
                      { type: 'text', text: String(tableNumber || '') },
                      { type: 'text', text: String(Number(amountInr || 0).toFixed(2)) },
                      { type: 'text', text: String(paymentMethod || 'Verified') },
                      { type: 'text', text: String(loyaltyPointsEarned || 0) },
                    ],
                  },
                ],
              },
            }
          : {
              messaging_product: 'whatsapp',
              to: e164Phone,
              type: 'text',
              text: { body: receiptBody },
            };

      const msgResp = await fetch(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payloadBody),
        }
      );

      const msgData = await msgResp.json();
      if (!msgResp.ok) {
        res.status(msgResp.status).json({
          status: 'FAILED',
          error: msgData?.error?.message || 'WhatsApp message delivery failed',
        });
        return;
      }

      res.json({
        status: 'SENT',
        providerMessageId: msgData?.messages?.[0]?.id || '',
        recipientPhone: e164Phone,
      });
    } catch (err) {
      res.status(500).json({ status: 'FAILED', error: err instanceof Error ? err.message : 'WhatsApp delivery error' });
    }
  });

  app.get('/api/whatsapp/webhook', (req: Request, res: Response) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const verifyToken = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim();
    if (mode === 'subscribe' && verifyToken && token === verifyToken) {
      res.status(200).send(challenge);
      return;
    }
    res.sendStatus(403);
  });

  app.post('/api/whatsapp/webhook', (_req: Request, res: Response) => {
    res.sendStatus(200);
  });

  // Never allow /api/* routes to fall through to HTML index.html or Express HTML error pages
  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    const errObj = err as { type?: string; status?: number; statusCode?: number; message?: string } | null;
    if (req.path.startsWith('/api/')) {
      if (errObj?.type === 'entity.too.large' || errObj?.status === 413 || errObj?.statusCode === 413) {
        res.status(413).json({ error: 'Uploaded file is too large. Please upload a PDF of 10 MB or smaller.' });
        return;
      }
      if (errObj?.type === 'entity.parse.failed') {
        res.status(400).json({ error: 'Malformed JSON request body.' });
        return;
      }
      const status = Number(errObj?.status || errObj?.statusCode || 500);
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error: errObj?.message || 'Internal server error.',
      });
      return;
    }
    next(err);
  });

  // ============================================================================
  // VITE / STATIC SERVING
  // ============================================================================
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`My Hotel SaaS server running on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
