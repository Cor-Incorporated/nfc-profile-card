/**
 * Structured OCR failure logs — allowlisted fields only. Never log raw provider
 * bodies, OCR field content, or Error messages that may embed parsed JSON text
 * (e.g. V8 SyntaxError snippets).
 */
import { ocrLogger } from "@/lib/logger";

export const OCR_LOG_EVENTS = {
  JSON_PARSE_FAILED: "ocr_json_parse_failed",
  JSON_REPAIR_FAILED: "ocr_json_repair_failed",
  RESPONSE_TEXT_EXTRACT_FAILED: "ocr_response_text_extract_failed",
  PROCESSING_FAILED: "ocr_processing_failed",
} as const;

type OcrLogEvent = (typeof OCR_LOG_EVENTS)[keyof typeof OCR_LOG_EVENTS];

type SafeOcrLogFields = {
  jsonCandidateLength?: number;
  responseLengthChars?: number;
  processingTimeMs?: number;
  errorName?: string;
  failureCategory?: string;
};

export function logOcrStructuredEvent(
  event: OcrLogEvent,
  fields: SafeOcrLogFields = {},
): void {
  try {
    const payload: Record<string, string | number> = { event };
    if (fields.jsonCandidateLength !== undefined) {
      payload.jsonCandidateLength = fields.jsonCandidateLength;
    }
    if (fields.responseLengthChars !== undefined) {
      payload.responseLengthChars = fields.responseLengthChars;
    }
    if (fields.processingTimeMs !== undefined) {
      payload.processingTimeMs = fields.processingTimeMs;
    }
    if (fields.errorName !== undefined) {
      payload.errorName = fields.errorName;
    }
    if (fields.failureCategory !== undefined) {
      payload.failureCategory = fields.failureCategory;
    }
    ocrLogger.error(JSON.stringify(payload));
  } catch {
    ocrLogger.error(JSON.stringify({ event: "ocr_log_emit_failed" }));
  }
}

export function safeErrorName(error: unknown): string | undefined {
  if (error instanceof Error && error.name) {
    return error.name;
  }
  return undefined;
}

/** Stable failure bucket for outer OCR catch — never log raw error.message. */
export function classifyOcrProcessingFailure(error: Error): string {
  const message = error.message;
  if (message.includes("API key") || message.includes("API_KEY_INVALID")) {
    return "api_key";
  }
  if (message.includes("timeout")) {
    return "timeout";
  }
  if (message.includes("quota") || message.includes("RESOURCE_EXHAUSTED")) {
    return "quota";
  }
  if (message.includes("The string did not match the expected pattern")) {
    return "response_pattern";
  }
  if (
    message.includes("Unexpected token") ||
    message.includes("not valid JSON")
  ) {
    return "json_syntax";
  }
  return "unknown";
}
