/**
 * OCR model receipt — server-side observability for the effective OCR model.
 *
 * Emits a single structured console line, ONLY when VERCEL_ENV === "preview"
 * (hosted Preview). Never emitted in production or when VERCEL_ENV is unset.
 * Contains a request correlation ID and the selected vs provider-reported
 * model. Model strings are emitted only when they match the identifier
 * pattern/length; anything else is replaced by a fixed literal so no raw
 * provider value, user, card, PII, token, or error data ever appears in the
 * receipt. The API response contract is unchanged.
 */

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const UNAVAILABLE = "unavailable";
const INVALID_FORMAT = "invalid-model-format";

function safeModelField(value: unknown): string {
  if (typeof value !== "string") {
    return UNAVAILABLE;
  }
  return MODEL_ID_PATTERN.test(value) ? value : INVALID_FORMAT;
}

export interface OcrModelReceiptFields {
  requestId: string;
  selectedModel: unknown;
  providerReportedModel: unknown;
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
    const reported =
      fields.providerReportedModel === undefined ||
      fields.providerReportedModel === null
        ? UNAVAILABLE
        : safeModelField(fields.providerReportedModel);
    const receipt = {
      event: "ocr_model_receipt",
      requestId: fields.requestId,
      selectedModel: safeModelField(fields.selectedModel),
      providerReportedModel: reported,
    };
    console.log(JSON.stringify(receipt));
  } catch {
    // Observability must never break the OCR scan path.
  }
}
