import fs from "fs";
import path from "path";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { PLAN_LIMITS } from "@/lib/constants/plans";
import {
  canScan,
  getScanQuota,
} from "@/services/business-card/scanQuotaService.server";
import { POST as redeemPromoCode } from "./route";
import { POST as scanBusinessCard } from "../business-card/scan/route";

/**
 * Security properties under test:
 * - A string literal that ships in application source must not be enough for
 *   an ordinary signed-in user to obtain the pro plan.
 * - Redeeming must not persist that literal on the user document, and must
 *   not write the pro plan onto any user other than the authenticated caller.
 * - After the free monthly scan allowance is exhausted, that user must still
 *   be refused a business-card scan before any OCR provider call.
 *
 * Literals are read from source at runtime. This file does not embed them.
 */

const CALLER_ID = "ordinary-user";
const BYSTANDER_ID = "bystander-user";
const SYNTHETIC_TOKEN = "synthetic-test-token";
const UNKNOWN_CODE = "PLACEHOLDER_PROMO_CODE";
const SYNTHETIC_IMAGE =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

type Stored = Record<string, unknown>;

interface MemoryState {
  docs: Map<string, Stored>;
  writes: { path: string; fields: Stored }[];
  seq: number;
}

const memory: MemoryState = {
  docs: new Map(),
  writes: [],
  seq: 0,
};

function isServerTimestamp(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { methodName?: string }).methodName ===
      "FieldValue.serverTimestamp"
  );
}

function resolveSentinels(data: Stored): Stored {
  const resolved: Stored = {};
  for (const [key, value] of Object.entries(data)) {
    resolved[key] = isServerTimestamp(value) ? new Date() : value;
  }
  return resolved;
}

function resetMemory() {
  memory.docs.clear();
  memory.writes = [];
  memory.seq = 0;
}

function documentPath(pathName: string) {
  return {
    async get() {
      const data = memory.docs.get(pathName);
      if (!data) {
        return { exists: false, data: () => undefined };
      }
      return { exists: true, data: () => ({ ...data }) };
    },
    async set(data: Stored, options?: { merge?: boolean }) {
      const resolved = resolveSentinels(data);
      const previous = memory.docs.get(pathName);
      const next =
        options?.merge && previous ? { ...previous, ...resolved } : resolved;
      memory.docs.set(pathName, next);
      memory.writes.push({ path: pathName, fields: { ...resolved } });
    },
    collection(name: string) {
      return collectionRef(`${pathName}/${name}`);
    },
  };
}

function collectionRef(pathName: string) {
  return {
    doc(id: string) {
      return documentPath(`${pathName}/${id}`);
    },
    async add(data: Stored) {
      memory.seq += 1;
      const id = `scan-${memory.seq}`;
      await documentPath(`${pathName}/${id}`).set(data);
      return { id };
    },
    where(field: string, op: string, value: unknown) {
      return {
        async get() {
          const prefix = `${pathName}/`;
          const matched: Stored[] = [];
          for (const [key, data] of memory.docs) {
            if (!key.startsWith(prefix) || key.slice(prefix.length).includes("/")) {
              continue;
            }
            const fieldValue = data[field];
            const left =
              fieldValue instanceof Date ? fieldValue.getTime() : fieldValue;
            const right = value instanceof Date ? value.getTime() : value;
            if (op === ">=" && (left as number) >= (right as number)) {
              matched.push(data);
            }
          }
          return { size: matched.length, empty: matched.length === 0, docs: matched };
        },
      };
    },
  };
}

jest.mock("@/lib/firebase-admin", () => ({
  adminDb: {
    collection: (name: string) => collectionRef(name),
  },
  verifyIdToken: jest.fn(async (token: string) => {
    if (token !== SYNTHETIC_TOKEN) {
      return { success: false, error: "Invalid or expired token" };
    }
    return { success: true, uid: CALLER_ID };
  }),
}));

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
  }

  class MockNextRequest {
    url: string;
    method: string;
    headers: MockHeaders;
    private rawBody: string;
    constructor(
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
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
    static json(body: unknown, init?: { status?: number; headers?: unknown }) {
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

function decodeLiteral(quoted: string): string | null {
  if (quoted.startsWith("`")) {
    if (quoted.includes("${") || quoted.includes("\n")) return null;
    return quoted.slice(1, -1);
  }
  try {
    if (quoted.startsWith("'")) {
      const inner = quoted.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"');
      return JSON.parse(`"${inner}"`);
    }
    const value = JSON.parse(quoted) as unknown;
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function sourceControlledLiterals(): { value: string; where: string }[] {
  const root = path.join(process.cwd(), "src");
  const found = new Map<string, string>();

  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name) || /\.(test|spec)\./.test(entry.name)) {
        continue;
      }
      const lines = fs.readFileSync(full, "utf8").split("\n");
      const relative = path.relative(process.cwd(), full);
      lines.forEach((line, index) => {
        const matches = line.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g);
        if (!matches) return;
        for (const quoted of matches) {
          const value = decodeLiteral(quoted);
          if (!value || value.length > 200 || found.has(value)) continue;
          found.set(value, `${relative}:${index + 1}`);
        }
      });
    }
  };

  visit(root);
  return [...found.entries()].map(([value, where]) => ({ value, where }));
}

function seedUser(userId: string, data: Stored | null) {
  const key = `users/${userId}`;
  if (data === null) {
    memory.docs.delete(key);
    return;
  }
  memory.docs.set(key, { ...data });
}

function userData(userId: string): Stored | undefined {
  const data = memory.docs.get(`users/${userId}`);
  return data ? { ...data } : undefined;
}

async function exhaustFreeAllowance(userId: string) {
  const cards = collectionRef(`users/${userId}/businessCards`);
  const scannedAt = new Date();
  for (let i = 0; i < PLAN_LIMITS.free.scansPerMonth; i += 1) {
    await cards.add({ scannedAt, userId });
  }
}

let requestSerial = 0;

function promoRequest(code: string) {
  requestSerial += 1;
  const { NextRequest } = jest.requireMock("next/server") as {
    NextRequest: new (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
    ) => unknown;
  };
  return new NextRequest("http://localhost:3000/api/promo-code", {
    method: "POST",
    headers: {
      authorization: `Bearer ${SYNTHETIC_TOKEN}`,
      "content-type": "application/json",
      "x-forwarded-for": `198.51.100.${requestSerial % 250}.${Math.floor(requestSerial / 250)}`,
    },
    body: JSON.stringify({ code }),
  });
}

function scanRequest() {
  requestSerial += 1;
  const { NextRequest } = jest.requireMock("next/server") as {
    NextRequest: new (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
    ) => unknown;
  };
  return new NextRequest("http://localhost:3000/api/business-card/scan", {
    method: "POST",
    headers: {
      authorization: `Bearer ${SYNTHETIC_TOKEN}`,
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${requestSerial % 250}.${Math.floor(requestSerial / 250)}`,
    },
    body: JSON.stringify({ image: SYNTHETIC_IMAGE, mimeType: "image/png" }),
  });
}

describe("promo code plan upgrade", () => {
  let providerSpy: jest.SpyInstance;

  beforeEach(() => {
    resetMemory();
    requestSerial = 0;
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "info").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "debug").mockImplementation(() => {});
    process.env.GEMINI_API_KEY = "placeholder-not-a-credential";
    providerSpy = jest
      .spyOn(GoogleGenerativeAI.prototype, "getGenerativeModel")
      .mockReturnValue({
        generateContent: async () => ({
          response: {
            modelVersion: "test-model",
            text: () => "{}",
          },
        }),
      } as never);
  });

  afterEach(() => {
    providerSpy.mockRestore();
    jest.restoreAllMocks();
    delete process.env.GEMINI_API_KEY;
  });

  it("honors a stored pro plan and blocks a free user who has used the monthly allowance", async () => {
    seedUser(CALLER_ID, { plan: "free" });
    await exhaustFreeAllowance(CALLER_ID);
    const freeQuota = await getScanQuota(CALLER_ID);
    expect(freeQuota.plan).toBe("free");
    expect(freeQuota.limit).toBe(PLAN_LIMITS.free.scansPerMonth);
    expect(await canScan(CALLER_ID)).toBe(false);

    providerSpy.mockClear();
    const blocked = await scanBusinessCard(scanRequest() as never);
    const blockedBody = await blocked.json();
    expect(blockedBody.success).toBe(false);
    expect(providerSpy).not.toHaveBeenCalled();

    seedUser(CALLER_ID, { plan: "pro" });
    const proQuota = await getScanQuota(CALLER_ID);
    expect(proQuota.plan).toBe("pro");
    expect(proQuota.limit).toBeGreaterThan(PLAN_LIMITS.free.scansPerMonth);
    expect(await canScan(CALLER_ID)).toBe(true);
  });

  it("does not grant pro for a code that is absent from application source", async () => {
    seedUser(CALLER_ID, { plan: "free" });
    seedUser(BYSTANDER_ID, { plan: "free" });
    memory.writes = [];

    const response = await redeemPromoCode(promoRequest(UNKNOWN_CODE) as never);
    const body = await response.json();

    expect(body.success).toBe(false);
    expect(userData(CALLER_ID)?.plan).toBe("free");
    expect(userData(CALLER_ID)?.promoCode).toBeUndefined();
    expect(userData(BYSTANDER_ID)?.plan).toBe("free");
    expect(memory.writes).toEqual([]);

    await exhaustFreeAllowance(CALLER_ID);
    expect(await canScan(CALLER_ID)).toBe(false);
    providerSpy.mockClear();
    const scan = await scanBusinessCard(scanRequest() as never);
    expect((await scan.json()).success).toBe(false);
    expect(providerSpy).not.toHaveBeenCalled();
  });

  it("does not let a source-controlled promo code upgrade an ordinary user or unlock scans", async () => {
    const literals = sourceControlledLiterals();
    expect(literals.length).toBeGreaterThan(0);

    const grantedAt: string[] = [];
    const persistedAt: string[] = [];
    const quotaRaisedAt: string[] = [];
    const providerCalledAt: string[] = [];
    const wroteOtherUserAt: string[] = [];

    for (const candidate of literals) {
      for (const callerExists of [true, false]) {
        resetMemory();
        seedUser(BYSTANDER_ID, { plan: "free" });
        if (callerExists) {
          seedUser(CALLER_ID, { plan: "free" });
        }
        memory.writes = [];
        providerSpy.mockClear();

        let response: { json: () => Promise<{ success?: boolean }> };
        try {
          response = (await redeemPromoCode(
            promoRequest(candidate.value) as never,
          )) as { json: () => Promise<{ success?: boolean }> };
        } catch {
          throw new Error(`promo handler threw for literal at ${candidate.where}`);
        }
        const body = await response.json();
        const caller = userData(CALLER_ID);
        const bystander = userData(BYSTANDER_ID);
        const wroteOtherUser = memory.writes.some(
          (write) => !write.path.startsWith(`users/${CALLER_ID}`),
        );
        const persisted = memory.writes.some(
          (write) => write.fields.promoCode !== undefined,
        );
        const granted =
          body.success === true ||
          caller?.plan === "pro" ||
          bystander?.plan === "pro" ||
          memory.writes.some((write) => write.fields.plan === "pro");

        await exhaustFreeAllowance(CALLER_ID);
        const allowed = await canScan(CALLER_ID);
        const scan = await scanBusinessCard(scanRequest() as never);
        const scanBody = await scan.json();
        const providerCalled =
          providerSpy.mock.calls.length > 0 || scanBody.success === true;

        const scenario = `${candidate.where} callerDocument=${callerExists ? "present" : "absent"}`;
        if (granted) grantedAt.push(scenario);
        if (persisted) persistedAt.push(scenario);
        if (allowed) quotaRaisedAt.push(scenario);
        if (providerCalled) providerCalledAt.push(scenario);
        if (wroteOtherUser) wroteOtherUserAt.push(scenario);
      }
    }

    expect({
      grantedAt,
      persistedAt,
      quotaRaisedAt,
      providerCalledAt,
      wroteOtherUserAt,
    }).toEqual({
      grantedAt: [],
      persistedAt: [],
      quotaRaisedAt: [],
      providerCalledAt: [],
      wroteOtherUserAt: [],
    });
  }, 180000);
});
