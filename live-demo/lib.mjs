// Small helpers shared by the shop and the bank. No dependencies.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as P from "../wallet-demo/protocol.js";

export const here = dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 256 * 1024;

/** Private and public halves of a P-256 JWK, in the shape protocol.js uses. */
export async function importKey(jwk, use) {
  const { kty, crv, x, y, d, kid } = jwk;
  const algorithm = { name: use === "sig" ? "ECDSA" : "ECDH", namedCurve: "P-256" };
  const priv = await crypto.subtle.importKey("jwk", { kty, crv, x, y, d }, algorithm, false, [use === "sig" ? "sign" : "deriveBits"]);
  return { kid, priv, jwk: { kty, crv, x, y, ...(kid ? { kid } : {}) } };
}

/** The bank's own keys: made once and kept, because an account in a phone names the encryption key it was issued with. */
export async function bankKeys(file = join(here, ".keys", "bank.json")) {
  const stored = await keep(file, async (id) => ({
    enc: await P.exportPrivate(await P.newEncKey(`bank.example#enc-${id}`)),
    authz: await P.exportPrivate(await P.newSigningKey(`bank.example#authz-${id}`)),
  }));
  return { bankEnc: await importKey(stored.enc, "enc"), bankAuthz: await importKey(stored.authz, "sig") };
}

/** Each dispute trustee's key, kept for the same reason. */
export async function trusteeKeys(names, file = join(here, ".keys", "trustees.json")) {
  const stored = await keep(file, async (id) => Object.fromEntries(await Promise.all(
    names.map(async (name) => [name, await P.exportPrivate(await P.newEncKey(`${name}.example#escrow-${id}`))]))));
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await importKey(stored[name], "enc")])));
}

/** What is in a private file, made on first use. */
export async function keep(file, make) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`Cannot read the keys in ${file}`);
  }
  const made = await make(crypto.randomUUID().slice(0, 8));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(made, null, 2) + "\n", { mode: 0o600 });
  return made;
}

/** A refusal with its own status and JSON body. */
export class HttpError extends Error {
  constructor(status, body) {
    super(body.message);
    Object.assign(this, { status, body });
  }
}

/** An answer with a status of its own. */
export class Reply {
  constructor(status, body) { Object.assign(this, { status, body }); }
}

/** Serves `routes` ("GET /path") on this machine only. A handler returns an object for JSON, or a string for HTML. */
export function serve(port, routes) {
  const server = createServer(async (req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(body);
    };
    try {
      const handler = routes[`${req.method} ${new URL(req.url, "http://localhost").pathname}`];
      if (!handler) return send(404, "text/plain", "Not found");
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > MAX_BODY) return send(413, "text/plain", "Too large");
        chunks.push(chunk);
      }
      const result = await handler(size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined, req);
      if (result instanceof Reply) send(result.status, "application/json", result.body && JSON.stringify(result.body));
      else if (typeof result === "string") send(200, "text/html; charset=utf-8", result);
      else send(200, "application/json", JSON.stringify(result));
    } catch (e) {
      console.log("refused:", e.message);
      send(e.status ?? 400, "application/json", JSON.stringify(e.body ?? { error: e.message }));
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

/** Calls another party, passing on its reason if it refuses. */
export async function call(url, body, who) {
  let response;
  try { response = await fetch(url, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); } catch {
    throw new Error(`${who} cannot be reached`);
  }
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
