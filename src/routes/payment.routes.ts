import { Router, type Request, type Response } from "express";
import { Types } from "mongoose";
import Stripe from "stripe";
import { z } from "zod";
import { verifyJwt } from "../middleware/verifyJwt.js";
import { requireRole } from "../middleware/requireRole.js";
import { CollectionRequest } from "../models/CollectionRequest.js";
import { Payment } from "../models/Payment.js";
import { createNotification } from "../services/notification.service.js";

const router = Router();

const initPaymentSchema = z.object({
  requestId: z.string().min(1, "Collection request ID is required"),
});

function getStripeConfig() {
  const secretKey = process.env.STRIPE_SECRET_KEY || "";
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || "";
  const currency = (process.env.STRIPE_CURRENCY || "usd").toLowerCase();
  const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";

  return { secretKey, webhookSecret, currency, frontendUrl };
}

function getStripeClient(): Stripe | null {
  const { secretKey } = getStripeConfig();
  if (!secretKey) return null;
  return new Stripe(secretKey);
}

function generateTransactionId(): string {
  const ts = Date.now();
  const rand = Math.floor(10000 + Math.random() * 90000);
  return `SWP-${ts}-${rand}`;
}

/**
 * Idempotently verifies and finalizes a Stripe Checkout Session as PAID.
 */
async function finalizeStripeCheckoutSession(
  session: Stripe.Checkout.Session
): Promise<{ ok: boolean; reason?: string }> {
  const stripeSessionId = session.id;
  const payment = await Payment.findOne({ stripeSessionId });
  if (!payment) {
    return { ok: false, reason: "Payment record not found for Stripe session" };
  }

  // Idempotency guard: already finalized
  if (payment.status === "PAID") {
    return { ok: true };
  }

  const request = await CollectionRequest.findById(payment.requestId);
  if (!request) {
    return { ok: false, reason: "Associated collection request not found" };
  }

  // Prevent duplicate successful payments on the same collection request
  const existingPaid = await Payment.findOne({
    requestId: request._id,
    status: "PAID",
  });
  if (existingPaid || request.paymentStatus === "PAID") {
    return { ok: true };
  }

  if (session.payment_status !== "paid") {
    return {
      ok: false,
      reason: `Stripe payment status is ${session.payment_status}`,
    };
  }

  const expectedCents = Math.round(payment.amount * 100);
  const actualCents = session.amount_total ?? 0;
  const actualCurrency = (session.currency || "").toUpperCase();

  if (
    actualCents !== expectedCents ||
    actualCurrency !== payment.currency.toUpperCase()
  ) {
    payment.status = "FAILED";
    payment.gatewayResponse = {
      mismatch: true,
      expectedCents,
      actualCents,
      expectedCurrency: payment.currency,
      actualCurrency,
      sessionId: stripeSessionId,
    };
    await payment.save();
    return { ok: false, reason: "Payment amount or currency mismatch" };
  }

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;

  payment.status = "PAID";
  payment.paymentMethod = "Stripe (Card)";
  payment.stripePaymentIntentId = paymentIntentId;
  payment.paidAt = new Date();
  payment.gatewayResponse = {
    sessionId: session.id,
    paymentIntentId,
    paymentStatus: session.payment_status,
    amountTotal: session.amount_total,
    currency: session.currency,
  };
  await payment.save();

  request.paymentStatus = "PAID";
  request.requestStatus = "PAID";
  request.statusHistory.push({
    status: "PAID",
    changedBy: request.customerId,
    changedByRole: "SYSTEM",
    note: `Payment verified via Stripe (TXN: ${payment.transactionId})`,
    timestamp: new Date(),
  });
  await request.save();

  const notifyPromises = [
    createNotification({
      userId: request.customerId,
      title: "Payment Successful",
      message: `Payment of ${payment.currency} ${payment.amount.toFixed(
        2
      )} for ${request.requestNumber} has been verified.`,
      type: "PAID",
      relatedRequestId: request._id,
    }),
  ];
  if (request.operatorId) {
    notifyPromises.push(
      createNotification({
        userId: request.operatorId,
        title: "Customer Payment Verified",
        message: `Request ${request.requestNumber} is now PAID and ready for waste sorting & recycling.`,
        type: "PAID",
        relatedRequestId: request._id,
      })
    );
  }
  await Promise.all(notifyPromises);

  return { ok: true };
}

/**
 * Marks a pending payment & request as FAILED (never overwriting a PAID record).
 */
async function markPaymentFailed(
  stripeSessionId: string,
  reason: string,
  rawDetails?: unknown
): Promise<void> {
  const payment = await Payment.findOne({ stripeSessionId });
  if (!payment || payment.status === "PAID") return;

  payment.status = "FAILED";
  payment.gatewayResponse = rawDetails || { reason };
  await payment.save();

  const request = await CollectionRequest.findById(payment.requestId);
  if (request && request.paymentStatus !== "PAID") {
    request.paymentStatus = "FAILED";
    await request.save();

    await createNotification({
      userId: request.customerId,
      title: "Payment Failed or Cancelled",
      message: `Payment attempt for ${request.requestNumber} was not completed (${reason}). You can retry from your request details page.`,
      type: "PAYMENT_FAILED",
      relatedRequestId: request._id,
    });
  }
}

/**
 * POST /api/payment/init - Customer initiates a Stripe Checkout Session
 */
router.post("/init", verifyJwt, requireRole("CUSTOMER"), async (req, res) => {
  try {
    const parsed = initPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid request ID.",
      });
      return;
    }

    const { requestId } = parsed.data;
    if (!Types.ObjectId.isValid(requestId)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const request = await CollectionRequest.findOne({
      _id: requestId,
      customerId: req.user!.id,
    });
    if (!request) {
      res.status(404).json({
        success: false,
        message: "Collection request not found.",
      });
      return;
    }

    if (request.requestStatus !== "AWAITING_PAYMENT") {
      res.status(400).json({
        success: false,
        message: `Payment can only be initiated when status is AWAITING_PAYMENT (current: ${request.requestStatus}).`,
      });
      return;
    }

    if (!["UNPAID", "FAILED"].includes(request.paymentStatus)) {
      res.status(400).json({
        success: false,
        message: `Payment is not eligible (current payment status: ${request.paymentStatus}).`,
      });
      return;
    }

    const existingPaid = await Payment.findOne({
      requestId: request._id,
      status: "PAID",
    });
    if (existingPaid) {
      res.status(409).json({
        success: false,
        message: "This collection request has already been paid.",
      });
      return;
    }

    const amount = Number((request.finalFee ?? 0).toFixed(2));
    if (amount < 0.5) {
      res.status(400).json({
        success: false,
        message: "Final collection fee must be at least $0.50 USD for Stripe Checkout.",
      });
      return;
    }

    const stripe = getStripeClient();
    if (!stripe) {
      res.status(503).json({
        success: false,
        message:
          "Stripe payment gateway is not configured. Please set STRIPE_SECRET_KEY on the server.",
      });
      return;
    }

    const { currency, frontendUrl } = getStripeConfig();
    const transactionId = generateTransactionId();

    const payment = await Payment.create({
      requestId: request._id,
      requestNumber: request.requestNumber,
      customerId: req.user!.id,
      transactionId,
      amount,
      currency: currency.toUpperCase(),
      paymentMethod: "Stripe",
      status: "PENDING",
    });

    try {
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        customer_email: req.user!.email,
        client_reference_id: request._id.toString(),
        metadata: {
          requestId: request._id.toString(),
          requestNumber: request.requestNumber,
          customerId: req.user!.id,
          transactionId,
        },
        line_items: [
          {
            price_data: {
              currency,
              product_data: {
                name: `Waste Collection — ${request.requestNumber}`,
                description: `Pickup at ${request.pickupInfo.areaName}, ${request.pickupInfo.cityOrDistrict}`,
              },
              unit_amount: Math.round(amount * 100),
            },
            quantity: 1,
          },
        ],
        success_url: `${frontendUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${frontendUrl}/payment/cancel?session_id={CHECKOUT_SESSION_ID}`,
      });

      if (!session.url) {
        throw new Error("Stripe Checkout session URL was not generated.");
      }

      payment.stripeSessionId = session.id;
      await payment.save();

      request.paymentStatus = "PENDING";
      await request.save();

      res.json({
        success: true,
        gatewayUrl: session.url,
        sessionId: session.id,
        transactionId,
      });
    } catch (stripeError) {
      payment.status = "FAILED";
      payment.gatewayResponse = {
        error:
          stripeError instanceof Error ? stripeError.message : "Stripe init failed",
      };
      await payment.save();
      request.paymentStatus = "FAILED";
      await request.save();
      throw stripeError;
    }
  } catch (error) {
    console.error("Error initiating Stripe Checkout:", error);
    res.status(500).json({
      success: false,
      message: "Failed to initiate Stripe payment session.",
    });
  }
});

/**
 * POST /api/payment/webhook - Stripe Webhook with signature verification (raw body)
 */
router.post("/webhook", async (req: Request, res: Response) => {
  const stripe = getStripeClient();
  const { webhookSecret } = getStripeConfig();
  const sig = req.headers["stripe-signature"];

  if (!stripe || !webhookSecret) {
    res.status(503).json({
      success: false,
      message: "Stripe webhook secret is not configured.",
    });
    return;
  }

  if (typeof sig !== "string") {
    res.status(400).json({ success: false, message: "Missing stripe-signature." });
    return;
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(req.body as Buffer, sig, webhookSecret);
  } catch (err) {
    console.error("Stripe webhook signature verification failed:", err);
    res.status(400).json({
      success: false,
      message: "Webhook signature verification failed.",
    });
    return;
  }

  try {
    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      await finalizeStripeCheckoutSession(session);
    } else if (event.type === "checkout.session.expired") {
      const session = event.data.object as Stripe.Checkout.Session;
      await markPaymentFailed(session.id, "Checkout session expired", {
        eventId: event.id,
        type: event.type,
      });
    } else if (event.type === "payment_intent.payment_failed") {
      const pi = event.data.object as Stripe.PaymentIntent;
      const payment = await Payment.findOne({ stripePaymentIntentId: pi.id });
      if (payment?.stripeSessionId) {
        await markPaymentFailed(
          payment.stripeSessionId,
          pi.last_payment_error?.message || "Card payment failed",
          { eventId: event.id, type: event.type }
        );
      }
    }

    res.json({ received: true });
  } catch (error) {
    console.error("Error processing Stripe webhook event:", error);
    res.status(500).json({ success: false, message: "Webhook handler error." });
  }
});

/**
 * GET /api/payment/verify/:sessionId - Customer verifies Stripe Checkout Session server-side
 */
router.get(
  "/verify/:sessionId",
  verifyJwt,
  requireRole("CUSTOMER"),
  async (req, res) => {
    try {
      const sessionId = String(req.params.sessionId);
      const payment = await Payment.findOne({
        stripeSessionId: sessionId,
        customerId: req.user!.id,
      });

      if (!payment) {
        res.status(404).json({
          success: false,
          message: "Payment record not found.",
        });
        return;
      }

      if (payment.status !== "PAID") {
        const stripe = getStripeClient();
        if (stripe) {
          const session = await stripe.checkout.sessions.retrieve(sessionId);
          if (session.payment_status === "paid" && session.status === "complete") {
            await finalizeStripeCheckoutSession(session);
          }
        }
      }

      const refreshed = await Payment.findById(payment._id).lean();
      res.json({ success: true, payment: refreshed });
    } catch (error) {
      console.error("Error verifying Stripe session:", error);
      res.status(500).json({
        success: false,
        message: "Failed to verify payment session.",
      });
    }
  }
);

/**
 * POST /api/payment/cancel/:sessionId - Records customer cancellation safely
 */
router.post(
  "/cancel/:sessionId",
  verifyJwt,
  requireRole("CUSTOMER"),
  async (req, res) => {
    try {
      const sessionId = String(req.params.sessionId);
      const payment = await Payment.findOne({
        stripeSessionId: sessionId,
        customerId: req.user!.id,
      });
      if (!payment) {
        res.status(404).json({ success: false, message: "Payment record not found." });
        return;
      }

      if (payment.status === "PENDING") {
        await markPaymentFailed(
          sessionId,
          "Cancelled by customer at checkout"
        );
      }

      res.json({ success: true, message: "Payment cancellation recorded." });
    } catch (error) {
      console.error("Error recording payment cancellation:", error);
      res.status(500).json({
        success: false,
        message: "Failed to record cancellation.",
      });
    }
  }
);

export default router;
