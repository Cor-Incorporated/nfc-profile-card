/**
 * Security property: a checkout of this repository must not contain exported
 * user contact details. Repository readers (this repo is public) can open any
 * tracked file without Firebase credentials.
 *
 * The scan reads the git index paths and the file bytes a clone checks out.
 * It fails while a personal mailbox, a non-placeholder phone number, or a
 * profile photo URL is present, and passes once those values are gone from
 * the tracked tree — whatever path or filename a fix uses.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const PLACEHOLDER_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "example.test",
  "email.com",
  "test.com",
]);

/** Address published as the project contact in CONTRIBUTING.md. */
const PUBLISHED_PROJECT_CONTACT_DOMAINS = new Set(["tapforge.app"]);

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const INTERNATIONAL_PHONE_PATTERN = /(?<!\d)\+\d[\d\s().-]{7,20}\d/g;
const JSON_PHONE_FIELD_PATTERN = /"phone"\s*:\s*"([^"\\]*)"/g;
const PROFILE_PHOTO_FIELD_PATTERN = /"photoURL"\s*:\s*"https?:\/\/[^"]+"/g;

function isPlaceholderEmailDomain(domain) {
  const normalized = domain.toLowerCase().replace(/\.+$/, "");
  if (PLACEHOLDER_EMAIL_DOMAINS.has(normalized)) return true;
  if (PUBLISHED_PROJECT_CONTACT_DOMAINS.has(normalized)) return true;
  if (normalized.endsWith(".gserviceaccount.com")) return true;
  const labels = normalized.split(".");
  if (labels.length >= 2) {
    const parent = labels.slice(1).join(".");
    if (PLACEHOLDER_EMAIL_DOMAINS.has(parent)) return true;
    if (
      parent === "example" ||
      parent === "test" ||
      parent === "invalid" ||
      parent === "localhost"
    ) {
      return true;
    }
  }
  return (
    normalized.endsWith(".example") ||
    normalized.endsWith(".test") ||
    normalized.endsWith(".invalid") ||
    normalized.endsWith(".localhost")
  );
}

function isPersonalMailbox(address) {
  const at = address.lastIndexOf("@");
  if (at <= 0) return false;
  return !isPlaceholderEmailDomain(address.slice(at + 1));
}

function digitsOf(value) {
  return value.replace(/\D/g, "");
}

/**
 * Numbers that are documentation placeholders rather than a person's phone.
 * Includes the NANP 555-01xx range, the +1-234-567-8900 UI sample, and the
 * widely used Japanese 1234-5678 example mobile.
 */
function isPlaceholderPhone(value) {
  const digits = digitsOf(value);
  if (digits.length < 8 || digits.length > 15) return true;
  if (/^(\d)\1+$/.test(digits)) return true;
  if (
    digits.endsWith("12345678") ||
    digits.endsWith("1234567890") ||
    digits.endsWith("2345678900")
  ) {
    return true;
  }
  // NANP fictional exchange 555-0100 through 555-0199, with or without a leading country code.
  return /^1?\d{3}55501\d{2}$/.test(digits);
}

function isPhoneNumber(value) {
  const digits = digitsOf(value);
  if (digits.length < 8 || digits.length > 15) return false;
  if (isPlaceholderPhone(value)) return false;
  return true;
}

/**
 * @param {string} filePath
 * @param {string} text
 * @returns {Array<{ file: string, kind: string }>}
 */
export function contactExposuresInText(filePath, text) {
  /** @type {Array<{ file: string, kind: string }>} */
  const exposures = [];

  for (const match of text.matchAll(EMAIL_PATTERN)) {
    if (isPersonalMailbox(match[0])) {
      exposures.push({ file: filePath, kind: "personal-mailbox" });
    }
  }

  for (const match of text.matchAll(INTERNATIONAL_PHONE_PATTERN)) {
    if (isPhoneNumber(match[0])) {
      exposures.push({ file: filePath, kind: "phone-number" });
    }
  }

  for (const match of text.matchAll(JSON_PHONE_FIELD_PATTERN)) {
    if (isPhoneNumber(match[1])) {
      exposures.push({ file: filePath, kind: "phone-number" });
    }
  }

  for (const _match of text.matchAll(PROFILE_PHOTO_FIELD_PATTERN)) {
    exposures.push({ file: filePath, kind: "profile-photo-url" });
  }

  return exposures;
}

function repoRoot() {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
}

/**
 * Files a clone checks out: git-tracked paths that exist in the work tree.
 * Missing tracked paths (deleted, not yet committed) are not present for a
 * reader of that checkout.
 * @param {string} root
 */
export function contactExposuresInCheckout(root) {
  const listed = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "buffer",
    maxBuffer: 32 * 1024 * 1024,
  });
  /** @type {Array<{ file: string, kind: string }>} */
  const exposures = [];

  for (const entry of listed.toString("utf8").split("\0")) {
    if (!entry) continue;
    const absolute = path.join(root, entry);
    if (!fs.existsSync(absolute)) continue;
    const stat = fs.statSync(absolute);
    if (!stat.isFile() || stat.size > 20 * 1024 * 1024) continue;
    const buffer = fs.readFileSync(absolute);
    if (buffer.includes(0)) continue;
    exposures.push(
      ...contactExposuresInText(entry, buffer.toString("utf8")),
    );
  }

  return exposures;
}

function summarize(exposures) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const exposure of exposures) {
    const key = `${exposure.file} [${exposure.kind}]`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, count]) => `${key} x${count}`);
}

test("a repository checkout does not expose exported user contact details", () => {
  const exposures = contactExposuresInCheckout(repoRoot());
  assert.deepEqual(
    summarize(exposures),
    [],
    "tracked files still contain exported user contact details",
  );
});

test("the scanner flags a personal mailbox and ignores published or placeholder addresses", () => {
  const personal = ["snapshot-user", "gmail.com"].join("@");
  const corporate = ["person", "cor-jp.com"].join("@");
  const published = ["contact", "tapforge.app"].join("@");
  const placeholder = ["user", "example.com"].join("@");
  const serviceAccount = ["firebase-adminsdk", "project.iam.gserviceaccount.com"].join(
    "@",
  );

  const flagged = contactExposuresInText(
    "fixture.json",
    `{"email":"${personal}","other":"${corporate}"}`,
  ).filter((exposure) => exposure.kind === "personal-mailbox");
  assert.equal(flagged.length, 2);

  const allowed = contactExposuresInText(
    "docs.md",
    `${published} ${placeholder} ${serviceAccount} cdn.example.com`,
  );
  assert.deepEqual(allowed, []);
});

test("the scanner flags a real phone number and ignores placeholder numbers", () => {
  const real = ["+49", "151", "00990011"].join("-");
  const uiSample = ["+1", "234", "567", "8900"].join("-");
  const japaneseExample = ["+81", "90", "1234", "5678"].join("-");
  const nanpFictional = ["+1", "202", "555", "0148"].join("-");
  const bareId = "1234567890123";

  const flagged = contactExposuresInText(
    "fixture.json",
    `{"phone":"${real}","note":"${real}"}`,
  ).filter((exposure) => exposure.kind === "phone-number");
  assert.ok(flagged.length >= 1);

  const allowed = contactExposuresInText(
    "ui.tsx",
    `phonePlaceholder: "${uiSample}" phone: "${japaneseExample}" "${nanpFictional}" "${bareId}"`,
  ).filter((exposure) => exposure.kind === "phone-number");
  assert.deepEqual(allowed, []);
});

test("the scanner flags a profile photo URL stored on an exported user record", () => {
  const url = ["https://lh3.googleusercontent.com", "a", "profile"].join("/");
  const flagged = contactExposuresInText(
    "fixture.json",
    `{"photoURL":"${url}","photoURL":null,"photoURL":""}`,
  );
  assert.deepEqual(flagged, [
    { file: "fixture.json", kind: "profile-photo-url" },
  ]);
});

test("renaming the export does not hide contact details inside tracked JSON text", () => {
  const mailbox = ["hidden-user", "gmail.com"].join("@");
  const exposures = contactExposuresInText(
    "data/not-a-backup.txt",
    `users export\n${mailbox}\n`,
  );
  assert.equal(
    exposures.some((exposure) => exposure.kind === "personal-mailbox"),
    true,
  );
});
