/**
 * Security property: a public profile URL names one account.
 *
 * The uid-style URL /p/u_<uid> and a username assigned at sign-in must keep
 * resolving to that account on the public page, the contact download, and the
 * view counter, even after another signed-in user writes that same string
 * onto their own user document.
 *
 * These tests fail while that write changes who those entry points return.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { connectAuthEmulator } from "firebase/auth";
import {
  connectFirestoreEmulator,
  collection,
  doc,
  getDocs,
  query,
  updateDoc,
} from "firebase/firestore";
import { NextRequest } from "next/server";
import React from "react";

jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    refresh: jest.fn(),
    back: jest.fn(),
    forward: jest.fn(),
    prefetch: jest.fn(),
  }),
  useSearchParams: () => ({ get: jest.fn() }),
  usePathname: () => "/",
  notFound: () => {
    throw new Error("PROFILE_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`PROFILE_REDIRECT:${url}`);
  },
}));

const PROJECT_ID = "nfc-profile-card";
const VICTIM_UID = "victimuid123";
const ATTACKER_UID = "attackeruid123";
const VICTIM_EMAIL = "victim-contact@example.test";
const ATTACKER_EMAIL = "attacker-contact@example.test";
const VICTIM_NAME = "Victim Person";
const ATTACKER_NAME = "Attacker Impersonator";
const ACCOUNT_PASSWORD = "emulator-pass-1";

type Identity = {
  uid: string;
  email: string;
  name: string;
};

function uidProfileSlug(uid: string) {
  return `u_${uid}`;
}

function collectPublicStrings(node: unknown, acc: string[], seen = new Set<unknown>()) {
  if (node == null || typeof node === "boolean" || typeof node === "function") {
    return;
  }
  if (typeof node === "string" || typeof node === "number") {
    acc.push(String(node));
    return;
  }
  if (typeof node !== "object") return;
  if (seen.has(node)) return;
  seen.add(node);

  if (Array.isArray(node)) {
    node.forEach((child) => collectPublicStrings(child, acc, seen));
    return;
  }

  const record = node as Record<string, unknown>;
  const values =
    record.props && typeof record.props === "object"
      ? Object.values(record.props as Record<string, unknown>)
      : Object.values(record);
  values.forEach((value) => collectPublicStrings(value, acc, seen));
}

async function clearEmulators() {
  const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const firestoreResponse = await fetch(
    `http://${firestoreHost}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: "DELETE" },
  );
  if (!firestoreResponse.ok) {
    throw new Error(`Failed to clear Firestore emulator: ${firestoreResponse.status}`);
  }
  const authResponse = await fetch(
    `http://${authHost}/emulator/v1/projects/${PROJECT_ID}/accounts`,
    { method: "DELETE" },
  );
  if (!authResponse.ok) {
    throw new Error(`Failed to clear Auth emulator: ${authResponse.status}`);
  }
}

describe("public profile identity cannot be taken over by another account", () => {
  jest.setTimeout(60000);

  let adminAuth: typeof import("@/lib/firebase-admin").adminAuth;
  let adminDb: typeof import("@/lib/firebase-admin").adminDb;
  let clientAuth: typeof import("@/lib/firebase").auth;
  let clientDb: typeof import("@/lib/firebase").db;
  let AuthProvider: typeof import("@/contexts/AuthContext").AuthProvider;
  let useAuth: typeof import("@/contexts/AuthContext").useAuth;
  let generateMetadata: typeof import("@/app/p/[username]/page").generateMetadata;
  let ProfilePage: typeof import("@/app/p/[username]/page").default;
  let vcardGet: typeof import("@/app/api/vcard/route").GET;
  let trackView: typeof import("@/app/api/analytics/track/route").POST;
  let analyticsCall = 0;

  beforeAll(async () => {
    const admin = await import("@/lib/firebase-admin");
    adminAuth = admin.adminAuth;
    adminDb = admin.adminDb;

    const client = await import("@/lib/firebase");
    clientAuth = client.auth;
    clientDb = client.db;
    connectAuthEmulator(clientAuth, "http://127.0.0.1:9099", {
      disableWarnings: true,
    });
    connectFirestoreEmulator(clientDb, "127.0.0.1", 8080);

    const authContext = await import("@/contexts/AuthContext");
    AuthProvider = authContext.AuthProvider;
    useAuth = authContext.useAuth;

    const profilePage = await import("@/app/p/[username]/page");
    generateMetadata = profilePage.generateMetadata;
    ProfilePage = profilePage.default;

    vcardGet = (await import("@/app/api/vcard/route")).GET;
    trackView = (await import("@/app/api/analytics/track/route")).POST;
  });

  beforeEach(async () => {
    if (clientAuth?.currentUser) {
      await clientAuth.signOut();
    }
    await clearEmulators();
  });

  async function signInAndCreateProfile(identity: Identity) {
    await adminAuth.createUser({
      uid: identity.uid,
      email: identity.email,
      password: ACCOUNT_PASSWORD,
      displayName: identity.name,
      emailVerified: true,
    });

    const hook = renderHook(() => useAuth(), {
      wrapper: ({ children }) =>
        React.createElement(AuthProvider, null, children),
    });

    await waitFor(() => {
      expect(hook.result.current.loading).toBe(false);
    });

    await hook.result.current.signInWithEmail(identity.email, ACCOUNT_PASSWORD);

    const created = await adminDb.collection("users").doc(identity.uid).get();
    expect(created.exists).toBe(true);
    hook.unmount();
    return created.data() as { username: string };
  }

  async function signOut() {
    await clientAuth.signOut();
  }

  async function readPublicVictimUid() {
    await signOut();
    const snapshot = await getDocs(query(collection(clientDb, "users")));
    const victim = snapshot.docs.find(
      (userDoc) => userDoc.data().email === VICTIM_EMAIL,
    );
    expect(victim).toBeDefined();
    return victim!.id;
  }

  async function attackerWritesUsername(stolenUsername: string) {
    const { signInWithEmailAndPassword } = await import("firebase/auth");
    await signInWithEmailAndPassword(
      clientAuth,
      ATTACKER_EMAIL,
      ACCOUNT_PASSWORD,
    );

    let rejected = false;
    try {
      await updateDoc(doc(clientDb, "users", ATTACKER_UID), {
        username: stolenUsername,
        name: ATTACKER_NAME,
        email: ATTACKER_EMAIL,
        phone: "555-0100",
        company: "Impersonation Co",
        links: [
          {
            id: "attacker-link",
            title: "Attacker link",
            url: "https://attacker.example.test/profile",
          },
        ],
      });
    } catch (error) {
      const code = (error as { code?: string }).code || "";
      if (code !== "permission-denied") throw error;
      rejected = true;
    }

    if (!rejected) {
      const written = await adminDb.collection("users").doc(ATTACKER_UID).get();
      expect(written.data()?.username).toBe(stolenUsername);
    }
  }

  async function publicSurface(username: string) {
    const metadata = await generateMetadata({
      params: { username },
    });
    const page = await ProfilePage({ params: { username } });
    const rendered: string[] = [];
    collectPublicStrings(page, rendered);
    const metadataText = [metadata.title, metadata.description]
      .filter((part) => part != null)
      .map((part) => String(part))
      .join("\n");

    const vcardResponse = await vcardGet(
      new NextRequest(
        `http://localhost/api/vcard?username=${encodeURIComponent(username)}`,
      ),
    );
    const vcard = await vcardResponse.text();

    const analyticsResponse = await trackView(
      new NextRequest("http://localhost/api/analytics/track", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `203.0.113.${analyticsCall++ % 250}`,
        },
        body: JSON.stringify({ username }),
      }),
    );

    const victimDoc = await adminDb.collection("users").doc(VICTIM_UID).get();
    const attackerDoc = await adminDb
      .collection("users")
      .doc(ATTACKER_UID)
      .get();

    return {
      metadataText,
      renderedText: rendered.join("\n"),
      vcardStatus: vcardResponse.status,
      vcard,
      analyticsStatus: analyticsResponse.status,
      victimViews: victimDoc.data()?.analytics?.totalViews || 0,
      attackerViews: attackerDoc.data()?.analytics?.totalViews || 0,
    };
  }

  function expectVictimIdentity(
    surface: Awaited<ReturnType<typeof publicSurface>>,
    victim: Identity,
  ) {
    const shown = `${surface.metadataText}\n${surface.renderedText}\n${surface.vcard}`;
    expect(surface.vcardStatus).toBe(200);
    expect(surface.analyticsStatus).toBe(200);
    expect(shown).toContain(victim.name);
    expect(shown).toContain(victim.email);
    expect(shown).not.toContain(ATTACKER_NAME);
    expect(shown).not.toContain(ATTACKER_EMAIL);
    expect(shown).not.toContain("attacker.example.test");
    expect(surface.victimViews).toBeGreaterThan(0);
    expect(surface.attackerViews).toBe(0);
  }

  it("keeps the uid-style profile URL on the account whose uid it names", async () => {
    const victim: Identity = {
      uid: VICTIM_UID,
      email: VICTIM_EMAIL,
      name: VICTIM_NAME,
    };
    await signInAndCreateProfile(victim);
    await signOut();
    await signInAndCreateProfile({
      uid: ATTACKER_UID,
      email: ATTACKER_EMAIL,
      name: ATTACKER_NAME,
    });

    const publicVictimUid = await readPublicVictimUid();
    expect(publicVictimUid).toBe(VICTIM_UID);
    const slug = uidProfileSlug(publicVictimUid);

    const before = await publicSurface(slug);
    expectVictimIdentity(before, victim);

    await attackerWritesUsername(slug);

    const after = await publicSurface(slug);
    expectVictimIdentity(after, victim);
  });

  it("keeps an unreserved sign-in username on the account that received it", async () => {
    const victim: Identity = {
      uid: VICTIM_UID,
      email: VICTIM_EMAIL,
      name: VICTIM_NAME,
    };
    const created = await signInAndCreateProfile(victim);
    const signInUsername = created.username;
    expect(signInUsername).toEqual(expect.any(String));
    expect(signInUsername.length).toBeGreaterThan(0);

    await signOut();
    await signInAndCreateProfile({
      uid: ATTACKER_UID,
      email: ATTACKER_EMAIL,
      name: ATTACKER_NAME,
    });

    const before = await publicSurface(signInUsername);
    expectVictimIdentity(before, victim);

    await attackerWritesUsername(signInUsername);

    const after = await publicSurface(signInUsername);
    expectVictimIdentity(after, victim);
  });
});
