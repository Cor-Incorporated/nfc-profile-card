/**
 * Security property: a free account's calls to the paid recognition provider
 * from POST /api/business-card/scan stay within the free monthly allowance.
 *
 * The allowance must stick when the caller never saves a card, when they
 * delete saved cards and their user document (both permitted for the owner
 * by firebase/firestore.rules), and when several scans are in flight together.
 * Refusals must not call the provider.
 */

import { PLAN_LIMITS } from "@/lib/constants/plans";
import { NextRequest } from "next/server";
import { POST } from "./route";
import {
  QUOTA_TEST_TOKEN,
  getMemoryFirestore,
  quotaTestAuth,
  resetMemoryFirestore,
} from "./quotaMemoryFirestore";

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
        async json() {
          return body;
        },
      };
    }
  }

  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse };
});

jest.mock("@/lib/firebase-admin", () => {
  const support =
    require("./quotaMemoryFirestore") as typeof import("./quotaMemoryFirestore");
  return {
    adminDb: support.getMemoryFirestore(),
    verifyIdToken: jest.fn(async (token: string) => {
      if (token !== support.QUOTA_TEST_TOKEN) {
        return { success: false };
      }
      return { success: true, uid: support.quotaTestAuth.uid };
    }),
  };
});

jest.mock("@google/generative-ai", () => {
  const generateContent = jest.fn();
  (
    global as typeof globalThis & { __quotaGenerateContent?: jest.Mock }
  ).__quotaGenerateContent = generateContent;
  return {
    GoogleGenerativeAI: jest.fn().mockImplementation(() => ({
      getGenerativeModel: jest.fn().mockImplementation(() => ({
        generateContent,
      })),
    })),
  };
});

const FREE_ALLOWANCE = PLAN_LIMITS.free.scansPerMonth;
const CONTACT_JSON = JSON.stringify({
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
});

function providerMock(): jest.Mock {
  const fn = (
    global as typeof globalThis & { __quotaGenerateContent?: jest.Mock }
  ).__quotaGenerateContent;
  if (!fn) {
    throw new Error("Recognition provider mock was not installed");
  }
  return fn;
}

function isRecognizedScan(body: {
  success?: boolean;
  data?: unknown;
}): boolean {
  return body.success === true && !!body.data && typeof body.data === "object";
}

let now = Date.now();
let clientSerial = 0;

function makeRequest(ip: string) {
  return new NextRequest("http://localhost:3000/api/business-card/scan", {
    method: "POST",
    headers: {
      authorization: `Bearer ${QUOTA_TEST_TOKEN}`,
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify({
      image: "c3ludGhldGljLXNjYW4tcXVvdGEtZml4dHVyZQ==",
      mimeType: "image/png",
    }),
  });
}

async function postScan(ip: string, advanceClock: boolean) {
  const response = await POST(makeRequest(ip) as never);
  const body = await response.json();
  if (advanceClock) {
    now += 61_000;
  }
  return { status: response.status, body };
}

/**
 * Mutations the signed-in owner can perform on their own data.
 * firebase/firestore.rules allows the owner to delete and recreate
 * users/{userId} and to write users/{userId}/businessCards|contacts|profile.
 * Subcollections the rules do not grant are left in place.
 */
async function applyOwnerTampering(uid: string) {
  const db = getMemoryFirestore();
  for (const name of ["businessCards", "contacts", "profile"] as const) {
    const snapshot = await db
      .collection("users")
      .doc(uid)
      .collection(name)
      .get();
    for (const doc of snapshot.docs) {
      await doc.ref.delete();
    }
  }
  const userRef = db.collection("users").doc(uid);
  await userRef.delete();
  await userRef.set({ uid, plan: "free" });
}

describe("POST /api/business-card/scan free-plan recognition quota", () => {
  const allowance = FREE_ALLOWANCE;
  let ip = "";

  beforeEach(() => {
    resetMemoryFirestore();
    quotaTestAuth.uid = "free-user-quota-test";
    now = Date.now();
    clientSerial += 1;
    ip = `203.0.113.${clientSerial}`;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    process.env.GEMINI_API_KEY = "test-api-key";
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODEL;
    providerMock().mockReset();
    providerMock().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        response: {
          modelVersion: "gemini-4-hydrogen",
          text: () => CONTACT_JSON,
        },
      };
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("stops calling the recognition provider once a free account reaches the monthly allowance, even if no card is saved", async () => {
    let recognized = 0;
    for (let attempt = 0; attempt < allowance; attempt++) {
      const before = providerMock().mock.calls.length;
      const result = await postScan(ip, true);
      expect(isRecognizedScan(result.body)).toBe(true);
      expect(providerMock().mock.calls.length).toBe(before + 1);
      recognized += 1;
    }

    const beforeExtra = providerMock().mock.calls.length;
    const extra = await postScan(ip, true);

    expect(recognized).toBe(allowance);
    expect(isRecognizedScan(extra.body)).toBe(false);
    expect(providerMock().mock.calls.length).toBe(beforeExtra);
    expect(providerMock().mock.calls.length).toBeLessThanOrEqual(allowance);
  });

  it("does not restore the allowance after the owner deletes saved cards and the user document", async () => {
    for (let attempt = 0; attempt < allowance; attempt++) {
      const result = await postScan(ip, true);
      expect(isRecognizedScan(result.body)).toBe(true);
    }
    expect(providerMock().mock.calls.length).toBe(allowance);

    await applyOwnerTampering(quotaTestAuth.uid);

    const beforeExtra = providerMock().mock.calls.length;
    const extra = await postScan(ip, true);

    expect(isRecognizedScan(extra.body)).toBe(false);
    expect(providerMock().mock.calls.length).toBe(beforeExtra);
  });

  it("does not let overlapping scans exceed the allowance by re-reading an unreserved count", async () => {
    for (let attempt = 0; attempt < allowance - 1; attempt++) {
      const result = await postScan(ip, true);
      expect(isRecognizedScan(result.body)).toBe(true);
    }

    const burst = await Promise.all(
      Array.from({ length: allowance }, () => postScan(ip, false)),
    );
    const recognized =
      allowance -
      1 +
      burst.filter((result) => isRecognizedScan(result.body)).length;

    expect(recognized).toBe(allowance);
    expect(providerMock().mock.calls.length).toBeLessThanOrEqual(allowance);
    for (const result of burst) {
      if (!isRecognizedScan(result.body)) {
        expect(result.body?.data).toBeUndefined();
      }
    }
  });

  it("still recognizes cards for a pro plan stored on the server beyond the free allowance", async () => {
    quotaTestAuth.uid = "pro-user-quota-test";
    await getMemoryFirestore()
      .collection("users")
      .doc(quotaTestAuth.uid)
      .set({ uid: quotaTestAuth.uid, plan: "pro" });

    const attempts = allowance + 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const result = await postScan(ip, true);
      expect(isRecognizedScan(result.body)).toBe(true);
    }
    expect(providerMock().mock.calls.length).toBe(attempts);
  });
});
