import { getDoc, getDocs } from "firebase/firestore";

jest.mock("next/server", () => {
  class MockResponse {
    status: number;
    headers: { get: (key: string) => string | null };
    body: unknown;

    constructor(
      body?: unknown,
      init?: { status?: number; headers?: Record<string, string> },
    ) {
      this.body = body;
      this.status = init?.status || 200;
      const headersData = new Map<string, string>();
      if (init?.headers) {
        for (const [key, value] of Object.entries(init.headers)) {
          headersData.set(key.toLowerCase(), value);
        }
      }
      this.headers = {
        get: (key: string) => headersData.get(key.toLowerCase()) || null,
      };
    }

    text() {
      return Promise.resolve(
        typeof this.body === "string" ? this.body : String(this.body ?? ""),
      );
    }

    json() {
      if (typeof this.body === "string")
        return Promise.resolve(JSON.parse(this.body));
      return Promise.resolve(this.body);
    }
  }

  class NextResponse extends MockResponse {
    static json(
      body: unknown,
      init?: { status?: number; headers?: Record<string, string> },
    ) {
      return new MockResponse(JSON.stringify(body), {
        ...init,
        headers: {
          "content-type": "application/json",
          ...(init?.headers || {}),
        },
      });
    }
  }

  return { NextResponse, NextRequest: jest.fn() };
});
import { GET, POST } from "./route";
import { sanitizeComponentContent } from "@/components/simple-editor/utils/validation";
import { generateVCard } from "@/services/business-card/vcardService";
import type { ContactInfo } from "@/types/business-card";

jest.mock("@/lib/rateLimit", () => ({
  standardRateLimit: jest.fn().mockResolvedValue(null),
}));

jest.mock("@/lib/firebase", () => ({
  db: {},
}));

jest.mock("firebase/firestore", () => ({
  collection: jest.fn(),
  doc: jest.fn(),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  query: jest.fn(),
  where: jest.fn(),
}));

const BREAKS = [
  ["CRLF", "\r\n"],
  ["LF", "\n"],
  ["CR", "\r"],
] as const;

const EXTRA_PHONE = "+15550001999";

/**
 * Contacts files are line-oriented. Consumers accept CR, LF, or CRLF as the
 * break, and a folded line starts with a space or tab. A value that still
 * contains a raw break becomes another property or another card.
 */
function logicalLines(vcard: string): string[] {
  const normalized = vcard.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const logical: string[] = [];
  for (const physical of normalized.split("\n")) {
    if (
      (physical.startsWith(" ") || physical.startsWith("\t")) &&
      logical.length > 0
    ) {
      logical[logical.length - 1] += physical.slice(1);
    } else if (physical.length > 0) {
      logical.push(physical);
    }
  }
  return logical;
}

function propertyName(line: string): string {
  return (line.split(":")[0] ?? "").split(";")[0].toUpperCase();
}

function assertOneContact(
  vcard: string | null,
  expected: { tel: number; url: number },
) {
  if (vcard === null) return;
  const lines = logicalLines(vcard);
  expect(lines.filter((line) => line === "BEGIN:VCARD")).toHaveLength(1);
  expect(
    lines.filter((line) => propertyName(line) === "FN").length,
  ).toBeLessThanOrEqual(1);
  expect(
    lines.filter((line) => propertyName(line) === "TEL").length,
  ).toBeLessThanOrEqual(expected.tel);
  expect(
    lines.filter((line) => propertyName(line) === "URL").length,
  ).toBeLessThanOrEqual(expected.url);
}

async function vcardText(response: Response): Promise<string | null> {
  const text = await response.text();
  if (response.status !== 200) {
    expect(text).not.toContain("BEGIN:VCARD");
    return null;
  }
  expect(text).toContain("BEGIN:VCARD");
  return text;
}

function postRequest(data: Record<string, unknown>) {
  return {
    headers: { get: () => "203.0.113.50" },
    json: async () => data,
  } as never;
}

function getRequest(username: string) {
  const url = new URL("http://localhost/api/vcard");
  url.searchParams.set("username", username);
  return { nextUrl: { searchParams: url.searchParams } } as never;
}

function phoneBreak(br: string) {
  return `Visible${br}TEL;TYPE=CELL:${EXTRA_PHONE}`;
}

function secondCard(br: string) {
  return [
    "Visible",
    "END:VCARD",
    "BEGIN:VCARD",
    "VERSION:3.0",
    "FN:Injected Person",
    `TEL;TYPE=CELL:${EXTRA_PHONE}`,
  ].join(br);
}

function storedProfile(field: string, value: string) {
  return { name: "Ada Lovelace", [field]: value };
}

describe("vCard download injection", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("POST /api/vcard", () => {
    const fields: Array<
      [
        string,
        (value: string) => Record<string, unknown>,
        { tel: number; url: number },
      ]
    > = [
      [
        "phoneticLastName",
        (value) => ({
          firstName: "Ada",
          lastName: "Lovelace",
          phoneticLastName: value,
        }),
        { tel: 0, url: 0 },
      ],
      [
        "phoneticFirstName",
        (value) => ({
          firstName: "Ada",
          lastName: "Lovelace",
          phoneticFirstName: value,
        }),
        { tel: 0, url: 0 },
      ],
      [
        "firstName",
        (value) => ({ firstName: value, lastName: "Lovelace" }),
        { tel: 0, url: 0 },
      ],
      [
        "lastName",
        (value) => ({ firstName: "Ada", lastName: value }),
        { tel: 0, url: 0 },
      ],
      [
        "organization",
        (value) => ({ firstName: "Ada", organization: value }),
        { tel: 0, url: 0 },
      ],
      [
        "title",
        (value) => ({ firstName: "Ada", title: value }),
        { tel: 0, url: 0 },
      ],
      [
        "email",
        (value) => ({ firstName: "Ada", email: value }),
        { tel: 0, url: 0 },
      ],
      [
        "note",
        (value) => ({ firstName: "Ada", note: value }),
        { tel: 0, url: 0 },
      ],
      [
        "workPhone",
        (value) => ({ firstName: "Ada", workPhone: value }),
        { tel: 1, url: 0 },
      ],
      [
        "cellPhone",
        (value) => ({ firstName: "Ada", cellPhone: value }),
        { tel: 1, url: 0 },
      ],
      [
        "url",
        (value) => ({ firstName: "Ada", url: value }),
        { tel: 0, url: 1 },
      ],
      [
        "workAddress.street",
        (value) => ({
          firstName: "Ada",
          workAddress: { street: value, city: "Tokyo" },
        }),
        { tel: 0, url: 0 },
      ],
      [
        "workAddress.city",
        (value) => ({
          firstName: "Ada",
          workAddress: { street: "1-1", city: value },
        }),
        { tel: 0, url: 0 },
      ],
      [
        "workAddress.stateProvince",
        (value) => ({
          firstName: "Ada",
          workAddress: { street: "1-1", stateProvince: value },
        }),
        { tel: 0, url: 0 },
      ],
      [
        "workAddress.postalCode",
        (value) => ({
          firstName: "Ada",
          workAddress: { street: "1-1", postalCode: value },
        }),
        { tel: 0, url: 0 },
      ],
      [
        "workAddress.countryRegion",
        (value) => ({
          firstName: "Ada",
          workAddress: { street: "1-1", countryRegion: value },
        }),
        { tel: 0, url: 0 },
      ],
      [
        "socialUrls.facebook",
        (value) => ({
          firstName: "Ada",
          socialUrls: { facebook: value },
        }),
        { tel: 0, url: 0 },
      ],
      [
        "socialUrls.linkedIn",
        (value) => ({
          firstName: "Ada",
          socialUrls: { linkedIn: value },
        }),
        { tel: 0, url: 0 },
      ],
      [
        "socialUrls.twitter",
        (value) => ({
          firstName: "Ada",
          socialUrls: { twitter: value },
        }),
        { tel: 0, url: 0 },
      ],
      [
        "socialUrls.instagram",
        (value) => ({
          firstName: "Ada",
          socialUrls: { instagram: value },
        }),
        { tel: 0, url: 0 },
      ],
    ];

    it.each(fields)(
      "keeps a line break in %s from becoming another phone or card",
      async (_name, build, expected) => {
        for (const [, br] of BREAKS) {
          const response = await POST(postRequest(build(phoneBreak(br))));
          assertOneContact(await vcardText(response), expected);
          const second = await POST(postRequest(build(secondCard(br))));
          assertOneContact(await vcardText(second), {
            tel: expected.tel,
            url: expected.url,
          });
        }
      },
    );

    it("keeps a phonetic value that survived profile sanitizing from injecting a phone", async () => {
      const sanitized = sanitizeComponentContent("profile", {
        firstName: "Ada",
        lastName: "Lovelace",
        phoneticLastName: phoneBreak("\r\n"),
      }) as { phoneticLastName?: string };

      const response = await POST(
        postRequest({
          firstName: "Ada",
          lastName: "Lovelace",
          phoneticLastName: sanitized?.phoneticLastName ?? phoneBreak("\r\n"),
        }),
      );
      assertOneContact(await vcardText(response), { tel: 0, url: 0 });
    });
  });

  describe("GET /api/vcard", () => {
    const fields = [
      "name",
      "company",
      "position",
      "email",
      "phone",
      "mobile",
      "website",
      "address",
      "bio",
    ] as const;

    it.each(fields)(
      "keeps a line break in stored %s from becoming another phone or card",
      async (field) => {
        for (const [, br] of BREAKS) {
          (getDocs as jest.Mock).mockResolvedValueOnce({
            docs: [{ data: () => storedProfile(field, phoneBreak(br)) }],
          });
          const response = await GET(getRequest("ada"));
          const phoneField = field === "phone" || field === "mobile";
          const websiteField = field === "website";
          const text = await vcardText(response);
          assertOneContact(text, {
            tel: phoneField ? 1 : 0,
            url: websiteField ? 1 : 0,
          });

          (getDocs as jest.Mock).mockResolvedValueOnce({
            docs: [{ data: () => storedProfile(field, secondCard(br)) }],
          });
          const second = await GET(getRequest("ada"));
          assertOneContact(await vcardText(second), {
            tel: phoneField ? 1 : 0,
            url: websiteField ? 1 : 0,
          });
        }
      },
    );

    it("applies the same builder when the profile is loaded by uid", async () => {
      (getDocs as jest.Mock).mockResolvedValueOnce({ docs: [] });
      (getDoc as jest.Mock).mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ name: secondCard("\r\n") }),
      });

      const response = await GET(getRequest("u_attacker"));
      assertOneContact(await vcardText(response), { tel: 0, url: 0 });
    });

    it("still downloads one contact when profile text has no line break", async () => {
      (getDocs as jest.Mock).mockResolvedValueOnce({
        docs: [
          {
            data: () => ({
              name: "Ada Lovelace",
              email: "ada@example.com",
              phone: "03-0000-0000",
              bio: "Line one\nLine two",
            }),
          },
        ],
      });

      const response = await GET(getRequest("ada"));
      const text = await vcardText(response);
      assertOneContact(text, { tel: 1, url: 0 });
      expect(logicalLines(text).some((line) => line.startsWith("FN:"))).toBe(
        true,
      );
      expect(text).not.toContain(EXTRA_PHONE);
    });
  });
});

describe("scanned contact vCard", () => {
  function contact(overrides: Partial<ContactInfo> = {}): ContactInfo {
    return {
      lastName: "Lovelace",
      firstName: "Ada",
      phoneticLastName: "",
      phoneticFirstName: "",
      company: "",
      department: "",
      title: "",
      addresses: [],
      email: "",
      website: "",
      phoneNumbers: [],
      ...overrides,
    };
  }

  const cases: Array<
    [string, (value: string) => ContactInfo, { tel: number; url: number }]
  > = [
    ["lastName", (value) => contact({ lastName: value }), { tel: 0, url: 0 }],
    ["firstName", (value) => contact({ firstName: value }), { tel: 0, url: 0 }],
    [
      "phoneticLastName",
      (value) => contact({ phoneticLastName: value }),
      { tel: 0, url: 0 },
    ],
    [
      "phoneticFirstName",
      (value) => contact({ phoneticFirstName: value }),
      { tel: 0, url: 0 },
    ],
    ["company", (value) => contact({ company: value }), { tel: 0, url: 0 }],
    [
      "department",
      (value) => contact({ department: value }),
      { tel: 0, url: 0 },
    ],
    ["title", (value) => contact({ title: value }), { tel: 0, url: 0 }],
    ["email", (value) => contact({ email: value }), { tel: 0, url: 0 }],
    ["website", (value) => contact({ website: value }), { tel: 0, url: 1 }],
    [
      "phoneNumbers.number",
      (value) => contact({ phoneNumbers: [{ type: "MOBILE", number: value }] }),
      { tel: 1, url: 0 },
    ],
    [
      "phoneNumbers.type",
      (value) =>
        contact({
          phoneNumbers: [{ type: value as "WORK", number: "03-0000-0000" }],
        }),
      { tel: 1, url: 0 },
    ],
    [
      "addresses.address",
      (value) =>
        contact({
          addresses: [{ label: "WORK", postalCode: "100", address: value }],
        }),
      { tel: 0, url: 0 },
    ],
    [
      "addresses.label",
      (value) =>
        contact({
          addresses: [{ label: value, postalCode: "100", address: "1-1" }],
        }),
      { tel: 0, url: 0 },
    ],
    [
      "addresses.postalCode",
      (value) =>
        contact({
          addresses: [{ label: "WORK", postalCode: value, address: "1-1" }],
        }),
      { tel: 0, url: 0 },
    ],
  ];

  it.each(cases)(
    "keeps a line break in %s from becoming another phone or card",
    (_name, build, expected) => {
      for (const [, br] of BREAKS) {
        assertOneContact(generateVCard(build(phoneBreak(br))), expected);
        assertOneContact(generateVCard(build(secondCard(br))), {
          tel: expected.tel,
          url: expected.url,
        });
      }
    },
  );
});
