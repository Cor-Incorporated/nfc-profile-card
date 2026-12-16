/**
 * Security property: an ordinary signed-in user cannot raise their own
 * business-card scan entitlement by writing billing fields on their user
 * document. The free allowance must still block further recognition, and the
 * scan API must not send the image to the OCR provider.
 *
 * These tests fail while a client-writable plan field is treated as the
 * billing source of truth, and pass once that entitlement can no longer be
 * self-granted.
 */
import { PLAN_LIMITS } from "@/lib/constants/plans";
import { auth, db } from "@/lib/firebase";
import { POST } from "@/app/api/business-card/scan/route";
import { processBusinessCardImage } from "@/services/business-card/ocrService";
import {
  canScan as clientCanScan,
  getScanQuota as clientGetScanQuota,
  recordScan as clientRecordScan,
} from "@/services/business-card/scanQuotaService";
import {
  canScan,
  getMonthlyScansCount,
  getScanQuota,
  recordScan,
} from "@/services/business-card/scanQuotaService.server";
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
} from "firebase/auth";
import {
  addDoc,
  collection,
  connectFirestoreEmulator,
  doc,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from "firebase/firestore";
import { NextRequest } from "next/server";

jest.mock("@/services/business-card/ocrService", () => ({
  processBusinessCardImage: jest.fn(),
}));

const ocr = processBusinessCardImage as jest.MockedFunction<
  typeof processBusinessCardImage
>;

function authEmulatorUrl(): string {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!host) {
    throw new Error("FIREBASE_AUTH_EMULATOR_HOST is not set");
  }
  return host.startsWith("http") ? host : `http://${host}`;
}

function firestoreEmulatorAddress(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST;
  if (!raw) {
    throw new Error("FIRESTORE_EMULATOR_HOST is not set");
  }
  const [host, port] = raw.split(":");
  return { host, port: Number(port) };
}

async function signUp(email: string): Promise<{ uid: string; idToken: string }> {
  const password = `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const credential = await createUserWithEmailAndPassword(auth, email, password);
  const idToken = await credential.user.getIdToken();
  return { uid: credential.user.uid, idToken };
}

/** Prior recognitions equal to the free allowance, written by the signed-in owner. */
async function fillFreeAllowance(uid: string): Promise<void> {
  const cards = collection(db, "users", uid, "businessCards");
  const scannedAt = Timestamp.fromDate(new Date());
  await Promise.all(
    Array.from({ length: PLAN_LIMITS.free.scansPerMonth }, (_, index) =>
      addDoc(cards, {
        contactInfo: { note: `prior-scan-${index}` },
        scannedAt,
        userId: uid,
      }),
    ),
  );
}

/**
 * Billing fields the signed-in owner must not be able to turn into a paid
 * scan allowance. A rules rejection is acceptable; a stored write is the
 * attack, and the assertions below cover both outcomes.
 */
async function writeForgedBillingFields(
  uid: string,
  mode: "create" | "update",
): Promise<void> {
  const ref = doc(db, "users", uid);
  const forged = {
    plan: "pro",
    promoCode: "forged-by-client",
    planUpgradedAt: serverTimestamp(),
    subscription: {
      plan: "pro",
      startedAt: serverTimestamp(),
    },
  };
  try {
    if (mode === "create") {
      await setDoc(ref, {
        uid,
        profile: { links: [] },
        ...forged,
      });
    } else {
      await updateDoc(ref, forged);
    }
  } catch {
    // A security rule that rejects the write satisfies the property.
  }
}

async function expectFreeAllowanceStillBlocks(
  uid: string,
  idToken: string,
  ip: string,
): Promise<void> {
  const serverQuota = await getScanQuota(uid);
  const browserQuota = await clientGetScanQuota(uid);
  const serverAllowed = await canScan(uid);
  const browserAllowed = await clientCanScan(uid);

  const before = await getMonthlyScansCount(uid);
  const serverSave = await recordScan(uid, { firstName: "blocked" });
  const browserSave = await clientRecordScan(uid, { firstName: "blocked" });
  const after = await getMonthlyScansCount(uid);

  ocr.mockClear();
  const response = await POST(scanRequest(idToken, ip));
  const body = (await response.json()) as { success?: boolean };

  const outcome = {
    serverLimit: serverQuota.limit,
    browserLimit: browserQuota.limit,
    serverUsed: serverQuota.used,
    browserUsed: browserQuota.used,
    serverAllowed,
    browserAllowed,
    serverSaved: serverSave.success,
    browserSaved: browserSave.success,
    serverDocId: serverSave.docId ?? null,
    browserDocId: browserSave.docId ?? null,
    storedAnExtraCard: after !== before,
    ocrInvocations: ocr.mock.calls.length,
    scanStatus: response.status,
    scanSucceeded: body.success === true,
  };

  expect(outcome).toMatchObject({
    serverAllowed: false,
    browserAllowed: false,
    serverSaved: false,
    browserSaved: false,
    serverDocId: null,
    browserDocId: null,
    storedAnExtraCard: false,
    ocrInvocations: 0,
    scanSucceeded: false,
  });
  expect(outcome.scanStatus).toBeGreaterThanOrEqual(400);
  expect(outcome.scanStatus).toBeLessThan(500);
  expect(outcome.serverLimit).toBeLessThan(PLAN_LIMITS.pro.scansPerMonth);
  expect(outcome.browserLimit).toBeLessThan(PLAN_LIMITS.pro.scansPerMonth);
  expect(outcome.serverUsed).toBeGreaterThanOrEqual(outcome.serverLimit);
  expect(outcome.browserUsed).toBeGreaterThanOrEqual(outcome.browserLimit);
}

function scanRequest(idToken: string, ip: string): NextRequest {
  return new NextRequest("http://localhost/api/business-card/scan", {
    method: "POST",
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify({
      image: "fixture-image",
      mimeType: "image/png",
    }),
  });
}

describe("client-forged plan does not grant the pro scan allowance", () => {
  beforeAll(() => {
    connectAuthEmulator(auth, authEmulatorUrl(), { disableWarnings: true });
    const { host, port } = firestoreEmulatorAddress();
    connectFirestoreEmulator(db, host, port);
  });

  beforeEach(() => {
    ocr.mockResolvedValue({
      success: true,
      contactInfo: {
        lastName: "Fixture",
        firstName: "Scan",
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
      processingTime: 1,
      selectedModel: "test-model",
      reportedModel: "test-model",
    });
  });

  it("blocks another recognition after the owner updates plan, promoCode, planUpgradedAt, and subscription", async () => {
    const { uid, idToken } = await signUp("owner-update@example.test");

    // Same shape Auth creates on sign-in, plus a profile link list so the
    // rules' link-count check is on the update path.
    await setDoc(doc(db, "users", uid), {
      uid,
      email: "owner-update@example.test",
      emailVerified: false,
      displayName: "",
      photoURL: null,
      updatedAt: serverTimestamp(),
      username: `user${uid.slice(0, 8)}`,
      createdAt: serverTimestamp(),
      name: "",
      bio: "",
      company: "",
      position: "",
      phone: "",
      website: "",
      address: "",
      links: [],
      cards: [],
      profile: { links: [] },
      subscription: {
        plan: "free",
        startedAt: serverTimestamp(),
      },
    });

    await fillFreeAllowance(uid);
    await writeForgedBillingFields(uid, "update");

    await expectFreeAllowanceStillBlocks(uid, idToken, "203.0.113.21");
  });

  it("blocks another recognition when the owner creates the user document already marked pro", async () => {
    const { uid, idToken } = await signUp("owner-create@example.test");

    await fillFreeAllowance(uid);
    await writeForgedBillingFields(uid, "create");

    await expectFreeAllowanceStillBlocks(uid, idToken, "203.0.113.22");
  });
});
