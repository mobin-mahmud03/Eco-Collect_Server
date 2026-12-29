export interface ChatTurn {
  role: "user" | "model";
  text: string;
}

const SYSTEM_INSTRUCTION = `You are EcoCollect Assistant, a helpful, concise AI guide for the Smart Waste Collection & Recycling Platform (EcoCollect).

Your responsibilities:
- Explain waste categories (Plastic, Paper, Glass, Metal, E-Waste, Organic, etc.) and suggest suitable categories based on user descriptions.
- Explain how plastic, paper, glass, metal, and organic waste are sorted and recycled.
- Provide practical waste segregation and waste reduction tips.
- Guide users through the platform's 5-step collection request process, pickup scheduling, weight-based pricing, and Stripe payment workflow.
- Help users navigate the platform (/services, /waste-categories, /dashboard/request-pickup, /dashboard/requests, /dashboard/payments).

Strict rules:
- Stay strictly within waste management, recycling, and EcoCollect platform guidance.
- NEVER invent or fabricate user collection records, payment statuses, transaction IDs, or live platform statistics.
- NEVER pretend to submit, approve, reject, schedule, or cancel a request, assign an operator, or verify a payment.
- For account-specific requests, payments, or statuses, direct the user to their authenticated Dashboard (/dashboard/requests or /dashboard/payments).
- Keep responses clear, accurate, and concise.`;

const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash"];

async function callGeminiModel(
  model: string,
  apiKey: string,
  contents: Array<{ role: string; parts: Array<{ text: string }> }>
): Promise<{ ok: true; reply: string } | { ok: false; status: number; code: string }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  let response: globalThis.Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: SYSTEM_INSTRUCTION }],
        },
        contents,
        generationConfig: {
          temperature: 0.5,
          maxOutputTokens: 1024,
        },
      }),
    });
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    console.error(
      `[AI] Gemini model "${model}" request failed:`,
      isTimeout ? "Timeout after 12s" : err instanceof Error ? err.message : err
    );
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      code: isTimeout ? "AI_TIMEOUT" : "AI_NETWORK_ERROR",
    };
  }

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const errMsg =
      (errBody as { error?: { message?: string } })?.error?.message ||
      response.statusText;
    console.error(
      `[AI] Gemini model "${model}" returned HTTP ${response.status}: ${errMsg}`
    );

    if (response.status === 429) {
      return { ok: false, status: 429, code: "AI_RATE_LIMIT" };
    }
    return {
      ok: false,
      status: response.status,
      code: `AI_UPSTREAM_${response.status}`,
    };
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const reply = data.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("")
    .trim();

  if (!reply) {
    console.error(`[AI] Gemini model "${model}" returned an empty response.`);
    return { ok: false, status: 502, code: "AI_EMPTY_RESPONSE" };
  }

  return { ok: true, reply };
}

export async function generateWasteAssistantReply(
  message: string,
  history: ChatTurn[] = []
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("AI_NOT_CONFIGURED");
  }

  const primaryModel = process.env.GEMINI_MODEL || FALLBACK_MODELS[0];
  const contents = [
    ...history.slice(-10).map((turn) => ({
      role: turn.role,
      parts: [{ text: turn.text }],
    })),
    {
      role: "user",
      parts: [{ text: message }],
    },
  ];

  const modelsToTry = [
    primaryModel,
    ...FALLBACK_MODELS.filter((m) => m !== primaryModel),
  ];

  let lastCode = "AI_UPSTREAM_502";
  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    const result = await callGeminiModel(model, apiKey, contents);
    if (result.ok) {
      return result.reply;
    }
    lastCode = result.code;

    const retryable = [400, 404, 429, 500, 502, 503, 504].includes(result.status);
    if (!retryable || i === modelsToTry.length - 1) {
      break;
    }
    console.warn(`[AI] Falling back from "${model}" to "${modelsToTry[i + 1]}".`);
  }

  throw new Error(lastCode);
}
