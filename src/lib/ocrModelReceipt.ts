/**
 * OCR model receipt & production telemetry — server-side observability only.
 *
 * Preview (VERCEL_ENV === "preview"): `ocr_model_receipt` with requestId +
 * selected vs provider-reported model. Model strings pass an identifier pattern;
 * invalid values become fixed literals (never raw provider strings).
 *
 * Production (VERCEL_ENV === "production"): `ocr_production_model_telemetry`
 * with the same field names (no requestId). Only exact trusted model IDs are
 * emitted verbatim; other pattern-valid identifiers are replaced by a fixed
 * literal; invalid/absent values use the same literals as preview.
 *
 * Never emitted when VERCEL_ENV is unset (local). No PII, tokens, request
 * bodies, or OCR field content. API response contract unchanged.
 */

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const UNAVAILABLE = "unavailable";
const INVALID_FORMAT = "invalid-model-format";
const UNTRUSTED_MODEL_ID = "untrusted-model-id";

/** Matches {@link DEFAULT_GEMINI_MODEL} in ocrService. */
const DEFAULT_PRIMARY_MODEL = "gemini-4-hydrogen";
/** Matches {@link DEFAULT_GEMINI_FALLBACK_MODEL} in ocrService. */
const DEFAULT_FALLBACK_MODEL = "gemini-2.5-flash";

function safeModelField(value: unknown): string {
  if (typeof value !== "string") {
    return UNAVAILABLE;
  }
  return MODEL_ID_PATTERN.test(value) ? value : INVALID_FORMAT;
}

function productionTrustedModelIds(): ReadonlySet<string> {
  const ids = new Set<string>([DEFAULT_PRIMARY_MODEL, DEFAULT_FALLBACK_MODEL]);
  const configuredPrimary = process.env.GEMINI_MODEL?.trim();
  const configuredFallback = process.env.GEMINI_FALLBACK_MODEL?.trim();
  if (configuredPrimary) {
    ids.add(configuredPrimary);
  }
  if (configuredFallback) {
    ids.add(configuredFallback);
  }
  return ids;
}

function safeProductionModelField(
  value: unknown,
  trusted: ReadonlySet<string>,
): string {
  if (typeof value !== "string") {
    return UNAVAILABLE;
  }
  if (!MODEL_ID_PATTERN.test(value)) {
    return INVALID_FORMAT;
  }
  return trusted.has(value) ? value : UNTRUSTED_MODEL_ID;
}

export interface OcrModelReceiptFields {
  requestId: string;
  selectedModel: unknown;
  providerReportedModel: unknown;
}

export interface OcrModelTelemetryFields {
  selectedModel: unknown;
  providerReportedModel: unknown;
}

function buildAllowlistedModelPayload(
  selectedModel: unknown,
  providerReportedModel: unknown,
): { selectedModel: string; providerReportedModel: string } {
  const reported =
    providerReportedModel === undefined || providerReportedModel === null
      ? UNAVAILABLE
      : safeModelField(providerReportedModel);
  return {
    selectedModel: safeModelField(selectedModel),
    providerReportedModel: reported,
  };
}

function buildProductionModelTelemetryPayload(
  selectedModel: unknown,
  providerReportedModel: unknown,
): { selectedModel: string; providerReportedModel: string } {
  const trusted = productionTrustedModelIds();
  const reported =
    providerReportedModel === undefined || providerReportedModel === null
      ? UNAVAILABLE
      : safeProductionModelField(providerReportedModel, trusted);
  return {
    selectedModel: safeProductionModelField(selectedModel, trusted),
    providerReportedModel: reported,
  };
}

/**
 * Emit the preview-only OCR model receipt. Absent provider-reported model is
 * logged explicitly as "unavailable"; values failing identifier validation are
 * logged as "invalid-model-format" (never the raw value). Never throws — a
 * receipt failure must not affect the OCR scan path.
 */
export function logOcrModelReceipt(fields: OcrModelReceiptFields): void {
  try {
    if (process.env.VERCEL_ENV !== "preview") {
      return;
    }
    const models = buildAllowlistedModelPayload(
      fields.selectedModel,
      fields.providerReportedModel,
    );
    const receipt = {
      event: "ocr_model_receipt",
      requestId: fields.requestId,
      ...models,
    };
    console.log(JSON.stringify(receipt));
  } catch {
    // Observability must never break the OCR scan path.
  }
}

/**
 * Production-only model telemetry after a successful OCR scan. Enables synthetic
 * checks of effective model / fallback without correlation IDs or card data.
 */
export function logOcrProductionModelTelemetry(
  fields: OcrModelTelemetryFields,
): void {
  try {
    if (process.env.VERCEL_ENV !== "production") {
      return;
    }
    const models = buildProductionModelTelemetryPayload(
      fields.selectedModel,
      fields.providerReportedModel,
    );
    const telemetry = {
      event: "ocr_production_model_telemetry",
      ...models,
    };
    console.log(JSON.stringify(telemetry));
  } catch {
    // Observability must never break the OCR scan path.
  }
}
