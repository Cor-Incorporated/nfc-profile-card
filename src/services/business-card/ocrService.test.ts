const successfulGeminiResponse = {
  response: {
    text: () =>
      JSON.stringify({
        lastName: "山田",
        firstName: "太郎",
        phoneticLastName: "やまだ",
        phoneticFirstName: "たろう",
        company: "",
        department: "",
        title: "",
        addresses: [],
        email: "",
        website: "",
        phoneNumbers: [],
      }),
  },
};

let generateContentMock: jest.Mock;
let getGenerativeModelMock: jest.Mock;
let ocrLoggerMock: {
  debug: jest.Mock;
  error: jest.Mock;
  info: jest.Mock;
  warn: jest.Mock;
};

async function loadOcrService() {
  jest.resetModules();

  generateContentMock = jest.fn().mockResolvedValue(successfulGeminiResponse);
  getGenerativeModelMock = jest.fn(() => ({
    generateContent: generateContentMock,
  }));

  jest.doMock("@google/generative-ai", () => ({
    GoogleGenerativeAI: jest.fn(() => ({
      getGenerativeModel: getGenerativeModelMock,
    })),
  }));

  ocrLoggerMock = {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  };
  jest.doMock("@/lib/logger", () => ({
    ocrLogger: ocrLoggerMock,
  }));

  return import("./ocrService");
}

const FAKE_PII_MARKER = "OCR-TEST-PII-MARKER-R16";

async function loadOcrServiceWithRealLogger() {
  jest.resetModules();

  generateContentMock = jest.fn().mockResolvedValue(successfulGeminiResponse);
  getGenerativeModelMock = jest.fn(() => ({
    generateContent: generateContentMock,
  }));

  jest.doMock("@google/generative-ai", () => ({
    GoogleGenerativeAI: jest.fn(() => ({
      getGenerativeModel: getGenerativeModelMock,
    })),
  }));

  return import("./ocrService");
}

describe("processBusinessCardImage Gemini model selection", () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test-api-key";
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODEL;
  });

  afterEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODEL;
    jest.dontMock("@google/generative-ai");
    jest.dontMock("@/lib/logger");
  });

  it("uses the default Gemini model when GEMINI_MODEL is not configured", async () => {
    const { processBusinessCardImage } = await loadOcrService();

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(true);
    expect(getGenerativeModelMock).toHaveBeenCalledWith({
      model: "gemini-4-hydrogen",
    });
  });

  it("binds the effective model to the same request that carries the synthetic image", async () => {
    // Synthetic 1x1 transparent PNG fixture - contains no business card data.
    const syntheticImage = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082",
      "hex",
    ).toString("base64");
    const { processBusinessCardImage } = await loadOcrService();

    const result = await processBusinessCardImage(syntheticImage, "image/png");

    expect(result.success).toBe(true);

    // Same-request evidence: exactly one request, bound to the effective model.
    expect(getGenerativeModelMock).toHaveBeenCalledTimes(1);
    expect(getGenerativeModelMock).toHaveBeenCalledWith({
      model: "gemini-4-hydrogen",
    });
    expect(generateContentMock).toHaveBeenCalledTimes(1);

    const [generateRequest] = generateContentMock.mock.calls[0];
    const parts = generateRequest.contents[0].parts;
    expect(parts).toHaveLength(2);
    expect(parts[0].inlineData).toEqual({
      data: syntheticImage,
      mimeType: "image/png",
    });
    expect(typeof parts[1].text).toBe("string");
    expect(parts[1].text.length).toBeGreaterThan(0);
  });

  it("keeps optional fields blank when the OCR response omits them", async () => {
    const { processBusinessCardImage } = await loadOcrService();
    generateContentMock.mockResolvedValueOnce({
      response: {
        text: () =>
          JSON.stringify({
            lastName: "山田",
            firstName: "太郎",
          }),
      },
    });

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(true);
    expect(result.contactInfo).toEqual({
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
  });

  it("falls back to the default gemini-2.5-flash when the default gemini-4-hydrogen is not found", async () => {
    const { processBusinessCardImage } = await loadOcrService();
    generateContentMock
      .mockRejectedValueOnce(
        new Error(
          "[GoogleGenerativeAI Error]: [404 Not Found] models/gemini-4-hydrogen is not found for API version v1beta",
        ),
      )
      .mockResolvedValueOnce(successfulGeminiResponse);

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(true);
    expect(getGenerativeModelMock).toHaveBeenNthCalledWith(1, {
      model: "gemini-4-hydrogen",
    });
    expect(getGenerativeModelMock).toHaveBeenNthCalledWith(2, {
      model: "gemini-2.5-flash",
    });
    expect(result.selectedModel).toBe("gemini-2.5-flash");
  });

  it("reports selected and provider-reported models separately", async () => {
    const { processBusinessCardImage } = await loadOcrService();
    generateContentMock.mockResolvedValueOnce({
      response: {
        modelVersion: "gemini-2.5-flash",
        text: () => JSON.stringify({ lastName: "山田", firstName: "太郎" }),
      },
    });

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(true);
    expect(result.selectedModel).toBe("gemini-4-hydrogen");
    expect(result.reportedModel).toBe("gemini-2.5-flash");
  });

  it("leaves reportedModel undefined when the provider omits it", async () => {
    const { processBusinessCardImage } = await loadOcrService();

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(true);
    expect(result.selectedModel).toBe("gemini-4-hydrogen");
    expect(result.reportedModel).toBeUndefined();
  });

  it("trims configured model names before calling Gemini", async () => {
    process.env.GEMINI_MODEL = " custom-primary ";
    const { processBusinessCardImage } = await loadOcrService();

    await processBusinessCardImage("base64-image", "image/png");

    expect(getGenerativeModelMock).toHaveBeenCalledWith({
      model: "custom-primary",
    });
  });

  it("falls back when the primary model is unavailable", async () => {
    process.env.GEMINI_MODEL = "primary-model";
    process.env.GEMINI_FALLBACK_MODEL = "fallback-model";
    const { processBusinessCardImage } = await loadOcrService();
    generateContentMock
      .mockRejectedValueOnce(
        new Error(
          "[GoogleGenerativeAI Error]: [404 Not Found] models/primary-model is not found for API version v1beta",
        ),
      )
      .mockResolvedValueOnce(successfulGeminiResponse);

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(true);
    expect(getGenerativeModelMock).toHaveBeenNthCalledWith(1, {
      model: "primary-model",
    });
    expect(getGenerativeModelMock).toHaveBeenNthCalledWith(2, {
      model: "fallback-model",
    });
  });

  it("falls back when the primary model does not support content generation", async () => {
    process.env.GEMINI_MODEL = "primary-model";
    process.env.GEMINI_FALLBACK_MODEL = "fallback-model";
    const { processBusinessCardImage } = await loadOcrService();
    generateContentMock
      .mockRejectedValueOnce(
        new Error("models/primary-model is not supported for generateContent"),
      )
      .mockResolvedValueOnce(successfulGeminiResponse);

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(true);
    expect(getGenerativeModelMock).toHaveBeenNthCalledWith(1, {
      model: "primary-model",
    });
    expect(getGenerativeModelMock).toHaveBeenNthCalledWith(2, {
      model: "fallback-model",
    });
  });

  it.each([
    "[GoogleGenerativeAI Error]: [429 Too Many Requests] You exceeded your current quota for model gemini-4-hydrogen",
    "Candidate was blocked due to SAFETY. The model returned no content.",
    "[503 Service Unavailable] The model is overloaded. Please try again later.",
    "[401 Unauthorized] API key not valid. Please pass a valid API key.",
    "DEADLINE_EXCEEDED",
    "Invalid or unsupported image data",
  ])(
    "does not fall back for non-model-availability errors: %s",
    async (message) => {
      process.env.GEMINI_MODEL = "primary-model";
      process.env.GEMINI_FALLBACK_MODEL = "fallback-model";
      const { processBusinessCardImage } = await loadOcrService();
      generateContentMock.mockRejectedValueOnce(new Error(message));

      const result = await processBusinessCardImage(
        "base64-image",
        "image/png",
      );

      expect(result.success).toBe(false);
      expect(getGenerativeModelMock).toHaveBeenCalledTimes(1);
      expect(getGenerativeModelMock).toHaveBeenCalledWith({
        model: "primary-model",
      });
    },
  );

  it("never logs Gemini response text or extracted contact fields", async () => {
    const { processBusinessCardImage } = await loadOcrService();

    await processBusinessCardImage("base64-image", "image/png");

    const logPayload = JSON.stringify([
      ...ocrLoggerMock.debug.mock.calls,
      ...ocrLoggerMock.info.mock.calls,
      ...ocrLoggerMock.warn.mock.calls,
      ...ocrLoggerMock.error.mock.calls,
    ]);

    expect(logPayload).not.toContain("山田");
    expect(logPayload).not.toContain("たろう");
    expect(logPayload).not.toContain("やまだ");
    expect(logPayload).not.toContain('"lastName"');
    expect(logPayload).not.toContain("Full response");
  });

  it("logs stable OCR categories only when JSON.parse fails on malformed provider JSON", async () => {
    const { processBusinessCardImage } = await loadOcrServiceWithRealLogger();
    const { ocrLogger } = await import("@/lib/logger");
    const errorSpy = jest.spyOn(ocrLogger, "error");

    generateContentMock.mockResolvedValueOnce({
      response: {
        text: () => `{"lastName":"${FAKE_PII_MARKER}","firstName":`,
      },
    });

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(false);
    expect(result.error).toBe(
      "JSON形式の解析に失敗しました。画像を再撮影してお試しください。",
    );

    const loggedLines = errorSpy.mock.calls.map((call) => String(call[0]));
    const logPayload = loggedLines.join("\n");
    expect(logPayload).not.toContain(FAKE_PII_MARKER);

    const events = loggedLines.map(
      (line) => JSON.parse(line) as { event: string; errorName?: string },
    );
    expect(events.map((e) => e.event)).toEqual([
      "ocr_json_parse_failed",
      "ocr_json_repair_failed",
    ]);
    expect(events[0].errorName).toBe("SyntaxError");

    errorSpy.mockRestore();
  });

  it("does not fall back when the fallback matches the primary model", async () => {
    process.env.GEMINI_MODEL = "same-model";
    process.env.GEMINI_FALLBACK_MODEL = "same-model";
    const { processBusinessCardImage } = await loadOcrService();
    generateContentMock.mockRejectedValueOnce(
      new Error(
        "[GoogleGenerativeAI Error]: [404 Not Found] models/same-model is not found for API version v1beta",
      ),
    );

    const result = await processBusinessCardImage("base64-image", "image/png");

    expect(result.success).toBe(false);
    expect(getGenerativeModelMock).toHaveBeenCalledTimes(1);
    expect(getGenerativeModelMock).toHaveBeenCalledWith({
      model: "same-model",
    });
  });
});
