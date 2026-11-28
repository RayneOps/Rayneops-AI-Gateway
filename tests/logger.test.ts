import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { buildLoggerOptions } from "../src/lib/logger.js";

/** Build a logger that writes into memory so tests can inspect exact output. */
function captureLogger() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  const logger = pino(buildLoggerOptions("info"), stream);
  return { logger, output: () => chunks.join("") };
}

describe("redacted logging", () => {
  it("redacts authorization headers and secret-named fields", () => {
    const { logger, output } = captureLogger();
    logger.info(
      {
        req: {
          headers: { authorization: "Bearer rop_live_abc_SECRETVALUE", cookie: "session=SECRETCOOKIE" },
        },
        apiKey: "rop_live_abc_SECRETVALUE",
        providerSecret: "nvapi-SECRETPROVIDER",
      },
      "test event",
    );

    const text = output();
    expect(text).not.toContain("SECRETVALUE");
    expect(text).not.toContain("SECRETCOOKIE");
    expect(text).not.toContain("SECRETPROVIDER");
    expect(text).toContain("[REDACTED]");
  });

  it("does not log prompt or message content by default", () => {
    const { logger, output } = captureLogger();
    logger.info(
      { prompt: "CONFIDENTIAL PROMPT TEXT", messages: [{ content: "CONFIDENTIAL MESSAGE" }] },
      "chat",
    );
    const text = output();
    expect(text).not.toContain("CONFIDENTIAL PROMPT TEXT");
    expect(text).not.toContain("CONFIDENTIAL MESSAGE");
  });
});
