import { randomBytes } from "node:crypto";

/**
 * Prints two secrets the server accepts. `npm run secrets`.
 * Prints only — never writes .env, so this is safe to run anywhere.
 */
const make = () => randomBytes(48).toString("base64url");

console.log("# Paste into .env (must differ from each other):");
console.log(`JWT_SECRET=${make()}`);
console.log(`HMAC_SECRET=${make()}`);
