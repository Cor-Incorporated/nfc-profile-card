import { POST } from "./route";
import { NextRequest } from "next/server";
import { verifyIdToken } from "@/lib/firebase-admin";
import { strictRateLimit } from "@/lib/rateLimit";
import { canScan } from "@/services/business-card/scanQuotaService.server";
import { processBusinessCardImage } from "@/services/business-card/ocrService";

jest.mock("next/server", () => {
  class MockHeaders {
    private map = new Map<string, string>();
    constructor(init?: Record<string, string>) {
      Object.entries(init ?? {}).forEach(([key, value]) =>
        this.map.set(key.toLowerCase(), value),
      );
    }
    get(key: string): string | null {
      return this.map.get(key.toLowerCase()) ?? null;
    }
    has(key: string): boolean {
      return this.map.has(key.toLowerCase());
    }
  }

  class MockNextRequest {
    url: string;
    method: string;
    headers: MockHeaders;
    private rawBody: string;

    constructor(
      url: string,
      init?: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      },
    ) {
      this.url = url;
      this.method = init?.method ?? "GET";
      this.headers = new MockHeaders(init?.headers);
      this.rawBody = init?.body ?? "";
    }

    async json() {
      return JSON.parse(this.rawBody);
    }
  }

  class MockNextResponse {
    static json(body: unknown, init?: { status?: number }) {
      return {
        status: init?.status ?? 200,
        body,
        async json() {
          return body;
        },
      };
    }
  }

  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse };
});

jest.mock("@/lib/firebase-admin", () => ({
  verifyIdToken: jest.fn(),
}));

jest.mock("@/lib/rateLimit", () => ({
  strictRateLimit: jest.fn(),
}));

jest.mock("@/services/business-card/scanQuotaService.server", () => ({
  canScan: jest.fn(),
}));

jest.mock("@/services/business-card/ocrService", () => ({
  processBusinessCardImage: jest.fn(),
}));

const SYNTHETIC_IMAGE = "c3ludGhldGljLTF4MS1wbmctZml4dHVyZS1uby1jYXJkLWRhdGE=";
const FIXED_TEST_UID = "fixed-test-uid";
const RECEIPT_PREFIX = '{"event":"ocr_model_receipt"';
const TELEMETRY_PREFIX = '{"event":"ocr_production_model_telemetry"';

function structuredLogLines(
  logSpy: jest.SpyInstance,
  prefix: string,
): Record<string, string>[] {
  return logSpy.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith(prefix))
    .map((line) => JSON.parse(line) as Record<string, string>);
}

function receiptLines(logSpy: jest.SpyInstance): Record<string, string>[] {
  return structuredLogLines(logSpy, RECEIPT_PREFIX);
}

function productionTelemetryLines(
  logSpy: jest.SpyInstance,
): Record<string, string>[] {
  return structuredLogLines(logSpy, TELEMETRY_PREFIX);
}

function makeRequest() {
  return new NextRequest("http://localhost:3000/api/business-card/scan", {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic-test-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({ image: SYNTHETIC_IMAGE, mimeType: "image/png" }),
  });
}

describe("POST /api/business-card/scan OCR model receipt (offline mocks)", () => {
  const ORIGINAL_ENV = { ...process.env };
  let logSpy: jest.SpyInstance;

  const setEnv = (vercelEnv: string | undefined) => {
    (process.env as { NODE_ENV?: string }).NODE_ENV = "production";
    if (vercelEnv === undefined) {
      delete process.env.VERCEL_ENV;
    } else {
      process.env.VERCEL_ENV = vercelEnv;
    }
  };

  beforeEach(() => {
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    (verifyIdToken as jest.Mock).mockResolvedValue({
      success: true,
      uid: FIXED_TEST_UID,
    });
    (strictRateLimit as jest.Mock).mockResolvedValue(null);
    (canScan as jest.Mock).mockResolvedValue(true);
    (processBusinessCardImage as jest.Mock).mockResolvedValue({
      success: true,
      contactInfo: {
        lastName: "山田",
        firstName: "太郎",
        phoneticLastName: "",
        phoneticFirstName: "",
        company: "",
        department: "",
        title: "",
        addresses: [],
        email: "",
        website: "",
        phoneNumbers: [],
      },
      processingTime: 5,
      selectedModel: "gemini-4-hydrogen",
      reportedModel: "gemini-4-hydrogen",
    });
  });

  afterEach(() => {
    (process.env as { NODE_ENV?: string }).NODE_ENV = ORIGINAL_ENV.NODE_ENV;
    if (ORIGINAL_ENV.VERCEL_ENV === undefined) {
      delete process.env.VERCEL_ENV;
    } else {
      process.env.VERCEL_ENV = ORIGINAL_ENV.VERCEL_ENV;
    }
    jest.restoreAllMocks();
  });

  it("emits the receipt under NODE_ENV=production + VERCEL_ENV=preview with correlation ID and validated models", async () => {
    setEnv("preview");

    const response = await POST(makeRequest() as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);

    const receipts = receiptLines(logSpy);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(receipts[0].selectedModel).toBe("gemini-4-hydrogen");
    expect(receipts[0].providerReportedModel).toBe("gemini-4-hydrogen");

    // Receipt carries no user, card, token, or error data.
    const receiptText = JSON.stringify(receipts[0]);
    expect(receiptText).not.toContain(FIXED_TEST_UID);
    expect(receiptText).not.toContain(SYNTHETIC_IMAGE);
    expect(receiptText).not.toContain("synthetic-test-token");
    expect(Object.keys(receipts[0]).sort()).toEqual([
      "event",
      "providerReportedModel",
      "requestId",
      "selectedModel",
    ]);
    expect(productionTelemetryLines(logSpy)).toHaveLength(0);
  });

  it("marks the provider-reported model explicitly unavailable when absent (preview)", async () => {
    setEnv("preview");
    (processBusinessCardImage as jest.Mock).mockResolvedValue({
      success: true,
      contactInfo: { lastName: "山田", firstName: "太郎" },
      processingTime: 5,
      selectedModel: "gemini-4-hydrogen",
      reportedModel: undefined,
    });

    await POST(makeRequest() as never);

    const receipts = receiptLines(logSpy);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].selectedModel).toBe("gemini-4-hydrogen");
    expect(receipts[0].providerReportedModel).toBe("unavailable");
  });

  it("never emits raw provider values failing identifier validation (preview)", async () => {
    setEnv("preview");
    const hostileReported = "gemini-4\nDROP TABLE x".padEnd(120, "!");
    (processBusinessCardImage as jest.Mock).mockResolvedValue({
      success: true,
      contactInfo: { lastName: "山田", firstName: "太郎" },
      processingTime: 5,
      selectedModel: "models/gemini-4-hydrogen",
      reportedModel: hostileReported,
    });

    await POST(makeRequest() as never);

    const receipts = receiptLines(logSpy);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].selectedModel).toBe("invalid-model-format");
    expect(receipts[0].providerReportedModel).toBe("invalid-model-format");
    const receiptText = JSON.stringify(receipts[0]);
    expect(receiptText).not.toContain("DROP");
    expect(receiptText).not.toContain(hostileReported);
    expect(receiptText).not.toContain("models/");
  });

  it("emits production model telemetry (not preview receipt) on VERCEL_ENV=production", async () => {
    setEnv("production");
    (processBusinessCardImage as jest.Mock).mockResolvedValue({
      success: true,
      contactInfo: {
        lastName: "山田",
        firstName: "太郎",
      },
      processingTime: 5,
      selectedModel: "gemini-2.5-flash",
      reportedModel: "gemini-2.5-flash",
    });

    const response = await POST(makeRequest() as never);

    expect(response.status).toBe(200);
    expect(receiptLines(logSpy)).toHaveLength(0);

    const telemetry = productionTelemetryLines(logSpy);
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0].selectedModel).toBe("gemini-2.5-flash");
    expect(telemetry[0].providerReportedModel).toBe("gemini-2.5-flash");
    expect(Object.keys(telemetry[0]).sort()).toEqual([
      "event",
      "providerReportedModel",
      "selectedModel",
    ]);
    const telemetryText = JSON.stringify(telemetry[0]);
    expect(telemetryText).not.toContain(FIXED_TEST_UID);
    expect(telemetryText).not.toContain(SYNTHETIC_IMAGE);
    expect(telemetryText).not.toContain("山田");
  });

  it("redacts regex-valid but untrusted model ids in production telemetry", async () => {
    setEnv("production");
    const regexValidUntrusted = "gemini-9-unlisted-alias";
    expect(regexValidUntrusted).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
    (processBusinessCardImage as jest.Mock).mockResolvedValue({
      success: true,
      contactInfo: { lastName: "山田", firstName: "太郎" },
      processingTime: 5,
      selectedModel: regexValidUntrusted,
      reportedModel: regexValidUntrusted,
    });

    await POST(makeRequest() as never);

    const telemetry = productionTelemetryLines(logSpy);
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0].selectedModel).toBe("untrusted-model-id");
    expect(telemetry[0].providerReportedModel).toBe("untrusted-model-id");
    const telemetryText = JSON.stringify(telemetry[0]);
    expect(telemetryText).not.toContain(regexValidUntrusted);
  });

  it("does not emit the receipt when VERCEL_ENV is unset (local)", async () => {
    setEnv(undefined);

    const response = await POST(makeRequest() as never);

    expect(response.status).toBe(200);
    expect(receiptLines(logSpy)).toHaveLength(0);
    expect(productionTelemetryLines(logSpy)).toHaveLength(0);
  });

  it("correlates each request with its own receipt request ID (preview)", async () => {
    setEnv("preview");

    await POST(makeRequest() as never);
    await POST(makeRequest() as never);

    const receipts = receiptLines(logSpy);
    expect(receipts).toHaveLength(2);
    expect(receipts[0].requestId).not.toBe(receipts[1].requestId);
  });
});
