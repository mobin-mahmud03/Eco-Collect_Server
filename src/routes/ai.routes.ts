import { Router } from "express";
import { z } from "zod";
import { generateWasteAssistantReply } from "../services/ai.service.js";

const router = Router();

const chatRequestSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(1000, "Message must be 1000 characters or fewer"),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "model"]),
        text: z.string().trim().min(1).max(2000),
      })
    )
    .max(20)
    .optional()
    .default([]),
});

/**
 * POST /api/ai/chat - Multi-turn Gemini AI Waste Management Assistant
 */
router.post("/chat", async (req, res) => {
  try {
    const parsed = chatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid chat request.",
      });
      return;
    }

    const reply = await generateWasteAssistantReply(
      parsed.data.message,
      parsed.data.history
    );

    res.json({
      success: true,
      reply,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "AI_ERROR";

    if (code === "AI_NOT_CONFIGURED") {
      res.status(503).json({
        success: false,
        message:
          "The AI Waste Assistant is not configured yet. Please set GEMINI_API_KEY on the server.",
      });
      return;
    }
    if (code === "AI_RATE_LIMIT") {
      res.status(429).json({
        success: false,
        message: "The AI assistant is busy right now. Please try again in a moment.",
      });
      return;
    }
    if (error instanceof Error && error.name === "TimeoutError") {
      res.status(504).json({
        success: false,
        message: "The AI assistant timed out. Please try again.",
      });
      return;
    }

    console.error("AI chat error:", code);
    res.status(502).json({
      success: false,
      message: "Unable to get a response from the AI assistant right now.",
    });
  }
});

export default router;
