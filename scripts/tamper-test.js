import "dotenv/config";

import { canonicalJson, hashEvent, GENESIS_HASH } from "../server/src/store/eventLog.js";
import { api, loginAdmin, requireSeed } from "./_lib.js";

/**
 * `npm run tamper-test` (AGENT.md §17.2): copies the audit chain from the
 * running server, changes one past event IN THE COPY, re-verifies, and
 * prints the first broken seq. The live log is never touched.
 *
 * Recomputation uses the same canonical JSON + sha256(prevHash + canonical)
 * the server uses (eventLog.js), so a mismatch here is a real break.
 */

const seed = requireSeed();
const adminToken = await loginAdmin(seed);
const { events } = await api("GET", "/api/admin/audit", { token: adminToken });

if (!events?.length) {
  console.error("The audit chain is empty. Drive some traffic first (or run the story).");
  process.exit(1);
}

function firstBrokenSeq(copiedEvents) {
  let prevHash = GENESIS_HASH;
  for (const event of copiedEvents) {
    const { hash, ...rest } = event;
    // The API renders timestamps as ISO strings; the chain hashes epoch ms.
    const body = {
      ...rest,
      timestamp:
        typeof rest.timestamp === "string" ? Date.parse(rest.timestamp) : rest.timestamp,
    };
    const recomputed = hashEvent(body.prevHash, body);
    if (body.prevHash !== prevHash || recomputed !== hash) return event.seq;
    prevHash = hash;
  }
  return null;
}

const intact = firstBrokenSeq(events);
console.log(`live chain: ${events.length} events, first broken seq = ${intact ?? "none (intact)"}`);

const tampered = structuredClone(events);
// Change a past event in the copy only: flip a reason code to another valid one.
const victim = tampered.find((event) => event.seq === 2) ?? tampered[0];
victim.reasonCode = victim.reasonCode === "LOCK" ? "RELEASE" : "LOCK";
const brokenSeq = firstBrokenSeq(tampered);
console.log(`tampered copy: changed seq ${victim.seq} reasonCode -> ${victim.reasonCode}`);
console.log(`first broken seq in the copy: ${brokenSeq}`);
console.log("live chain untouched (reads only).");

if (intact !== null) {
  console.error("The LIVE chain is already broken - investigate before presenting.");
  process.exit(1);
}
if (brokenSeq !== victim.seq) {
  console.error("Tamper was not detected at the changed seq - verifier problem.");
  process.exit(1);
}
console.log("PASS: tamper detected at the right seq; live chain intact.");
