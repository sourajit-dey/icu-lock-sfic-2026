import { describe, expect, it } from "vitest";

import {
  assertSafeMessage,
  createNotifier,
  findSensitiveContent,
  templates,
} from "../src/services/notifier.js";

describe("the notifier guard", () => {
  it("accepts the fixed templates", () => {
    expect(() =>
      assertSafeMessage(templates.offerNew("Ruby Hall", "L3_VENT")),
    ).not.toThrow();
    expect(() => assertSafeMessage(templates.erFull("Sahyadri"))).not.toThrow();
    expect(() => assertSafeMessage(templates.keepLockPrompt(10))).not.toThrow();
    expect(findSensitiveContent(templates.destinationChanged("Ruby Hall"))).toBeNull();
  });

  it.each([
    ["vitals", "BP 90/60 on arrival"],
    ["vitals", "SpO2 88% and falling"],
    ["vitals", "temperature 39 C"],
    ["diagnosis", "Provisional diagnosis: STEMI"],
    ["diagnosis", "suspected stroke"],
    ["patient", "Patient Asha is stable"],
    ["patient", "name: Asha"],
    ["patient", "UHID: 12345"],
  ])("rejects %s text: %s", (_category, text) => {
    expect(() => assertSafeMessage(text)).toThrowError(
      expect.objectContaining({ code: "NOTIFIER_SENSITIVE_DATA" }),
    );
  });

  it("keeps clinical text out of the outbox", () => {
    const notifier = createNotifier();
    const sent = notifier.sendMockSms({ to: "+910000000000", text: templates.erFull("Sahyadri") });

    expect(sent.id).toBe("msg_0001");
    expect(notifier.outbox()).toHaveLength(1);

    expect(() =>
      notifier.sendMockSms({ to: "+910000000000", text: "Patient has BP 80/50" }),
    ).toThrowError(expect.objectContaining({ code: "NOTIFIER_SENSITIVE_DATA" }));
    expect(notifier.outbox()).toHaveLength(1);
  });

  it("requires a recipient and a message", () => {
    const notifier = createNotifier();
    expect(() => notifier.sendMockSms({ to: "", text: "hello" })).toThrowError(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
    expect(() => notifier.sendMockSms({ to: "+91", text: "   " })).toThrowError(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
  });
});
