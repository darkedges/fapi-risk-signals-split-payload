// Wallet payment authorization with split risk signals: protocol logic.
//
// Runs in a browser and in Node 20+ (both have WebCrypto). No dependencies.
// The page (index.html) inlines this file; test/run.mjs imports it.
//
// What is standard and what is an extension is marked on every function:
//   [OID4VP]  OpenID for Verifiable Presentations 1.0
//   [TS12]    EUDI Wallet TS12, SCA implementation with the wallet (payment transaction data)
//   [SD-JWT]  RFC 9901 SD-JWT and SD-JWT VC (dc+sd-jwt, KB-JWT)
//   [JOSE]    RFC 7515 JWS, RFC 7516 JWE, RFC 7518 ES256 / ECDH-ES / A256GCM
//   [EXT-n]   an extension point, described in README.md section "Extensions"
//
// Demo only: keys are made per run, x5c chains are skipped, Shamir is textbook code.

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

// ------------------------------------------------------------------ encoding helpers

export const b64u = (bytes) => {
  let s = "";
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const b64uDec = (s) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
export const b64uJson = (o) => b64u(te.encode(JSON.stringify(o)));
export const jsonB64u = (s) => JSON.parse(td.decode(b64uDec(s)));
const concat = (...arrs) => {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};
const u32 = (n) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
export const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
export const uuid = () => globalThis.crypto.randomUUID();
export const now = () => Math.floor(Date.now() / 1000);

// Canonical JSON (sorted keys, no whitespace). Equal to RFC 8785 JCS for the strings,
// integers and the one decimal amount used here, since JS number output is what JCS uses.
export const canon = (v) => {
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (v && typeof v === "object")
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  return JSON.stringify(v);
};
export const sha256 = async (bytes) => new Uint8Array(await subtle.digest("SHA-256", bytes));
export const sha256b64u = async (str) => b64u(await sha256(te.encode(str)));
export const digest = (obj) => sha256b64u(canon(obj));

// ------------------------------------------------------------------------ keys [JOSE]

export async function newSigningKey(kid) {
  const kp = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = await subtle.exportKey("jwk", kp.publicKey);
  return { kid, priv: kp.privateKey, pubKey: kp.publicKey, jwk: pubJwk(pub, kid) };
}
export async function newEncKey(kid) {
  const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = await subtle.exportKey("jwk", kp.publicKey);
  return { kid, priv: kp.privateKey, jwk: pubJwk(pub, kid) };
}
const pubJwk = (j, kid) => {
  const o = { kty: "EC", crv: "P-256", x: j.x, y: j.y };
  if (kid) o.kid = kid;
  return o;
};
export async function exportPrivate(key) {
  const j = await subtle.exportKey("jwk", key.priv);
  return { kty: "EC", crv: "P-256", x: j.x, y: j.y, d: j.d, kid: key.kid };
}
const importVerify = (jwk) =>
  subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
const importEcdhPub = (jwk) =>
  subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, { name: "ECDH", namedCurve: "P-256" }, false, []);

// ------------------------------------------------------------------- JWS ES256 [JOSE]

export async function signJws(key, header, payload) {
  const h = b64uJson({ alg: "ES256", ...header });
  const p = typeof payload === "string" ? b64u(te.encode(payload)) : b64uJson(payload);
  const sig = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.priv, te.encode(h + "." + p));
  return h + "." + p + "." + b64u(sig); // WebCrypto gives raw r||s, which is the JWS form
}
export async function verifyJws(jwk, jws, expectTyp) {
  const [h, p, s] = jws.split(".");
  const header = jsonB64u(h);
  if (header.alg !== "ES256") throw new Error("unexpected alg " + header.alg);
  if (expectTyp && header.typ !== expectTyp) throw new Error(`expected typ ${expectTyp}, got ${header.typ}`);
  const ok = await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, await importVerify(jwk), b64uDec(s), te.encode(h + "." + p));
  if (!ok) throw new Error("signature does not verify" + (expectTyp ? ` (${expectTyp})` : ""));
  return { header, payload: jsonB64u(p) };
}
export const peekJws = (jws) => ({ header: jsonB64u(jws.split(".")[0]), payload: jsonB64u(jws.split(".")[1]) });

// -------------------------------------------------- JWE ECDH-ES / dir + A256GCM [JOSE]

// Concat KDF, RFC 7518 section 4.6.2. One SHA-256 round covers a 256-bit key.
async function concatKdf(z, algId, apu, apv, bits) {
  const lp = (b) => concat(u32(b.length), b);
  return (await sha256(concat(u32(1), z, lp(te.encode(algId)), lp(apu), lp(apv), u32(bits)))).slice(0, bits / 8);
}
async function gcmEncrypt(cek, protectedB64, plaintext) {
  const iv = rand(12);
  const k = await subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const out = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode(protectedB64), tagLength: 128 }, k, plaintext));
  return [b64u(iv), b64u(out.slice(0, -16)), b64u(out.slice(-16))];
}
async function gcmDecrypt(cek, protectedB64, ivB, ctB, tagB) {
  const k = await subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  try {
    return new Uint8Array(await subtle.decrypt(
      { name: "AES-GCM", iv: b64uDec(ivB), additionalData: te.encode(protectedB64), tagLength: 128 },
      k, concat(b64uDec(ctB), b64uDec(tagB))));
  } catch {
    throw new Error("cannot decrypt: wrong key");
  }
}

// ECDH-ES direct key agreement, the OID4VP 1.0 response encryption.
export async function encryptTo(recipientJwk, obj, extraHeader = {}) {
  const eph = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const epkFull = await subtle.exportKey("jwk", eph.publicKey);
  const header = { alg: "ECDH-ES", enc: "A256GCM", kid: recipientJwk.kid, epk: pubJwk(epkFull), ...extraHeader };
  const z = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: await importEcdhPub(recipientJwk) }, eph.privateKey, 256));
  const cek = await concatKdf(z, "A256GCM", new Uint8Array(), new Uint8Array(), 256);
  const h = b64uJson(header);
  const [iv, ct, tag] = await gcmEncrypt(cek, h, te.encode(typeof obj === "string" ? obj : canon(obj)));
  return [h, "", iv, ct, tag].join(".");
}
export async function decryptWith(key, jwe) {
  const [h, , iv, ct, tag] = jwe.split(".");
  const header = jsonB64u(h);
  if (header.alg !== "ECDH-ES" || header.enc !== "A256GCM") throw new Error("unsupported JWE alg/enc");
  const z = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: await importEcdhPub(header.epk) }, key.priv, 256));
  const cek = await concatKdf(z, "A256GCM", new Uint8Array(), new Uint8Array(), 256);
  const pt = td.decode(await gcmDecrypt(cek, h, iv, ct, tag));
  return pt.startsWith("{") ? JSON.parse(pt) : pt;
}
async function encryptDir(cek, obj) {
  const h = b64uJson({ alg: "dir", enc: "A256GCM", cty: "application/json" });
  const [iv, ct, tag] = await gcmEncrypt(cek, h, te.encode(canon(obj)));
  return [h, "", iv, ct, tag].join(".");
}
async function decryptDir(cek, jwe) {
  const [h, , iv, ct, tag] = jwe.split(".");
  return JSON.parse(td.decode(await gcmDecrypt(cek, h, iv, ct, tag)));
}
export const jweHeader = (jwe) => jsonB64u(jwe.split(".")[0]);

// --------------------------------------------------------- Shamir 2-of-3 [EXT-4]

const PRIME = 2n ** 521n - 1n; // Mersenne prime, larger than a 256-bit key
const mod = (a) => ((a % PRIME) + PRIME) % PRIME;
const powmod = (b, e) => { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = (r * b) % PRIME; b = (b * b) % PRIME; e >>= 1n; } return r; };
const toBig = (bytes) => BigInt("0x" + ([...bytes].map((x) => x.toString(16).padStart(2, "0")).join("") || "0"));
export function shamirSplit(secret, n, m) {
  const coeffs = [toBig(secret)];
  for (let i = 1; i < m; i++) coeffs.push(mod(toBig(rand(66))));
  return Array.from({ length: n }, (_, k) => {
    const x = BigInt(k + 1);
    let y = 0n;
    coeffs.forEach((c, i) => (y = mod(y + c * powmod(x, BigInt(i)))));
    return { x: k + 1, y: y.toString(16) };
  });
}
export function shamirJoin(shares, m, len = 32) {
  if (shares.length < m) throw new Error(`need ${m} shares, got ${shares.length}`);
  const pts = shares.slice(0, m).map((s) => [BigInt(s.x), BigInt("0x" + s.y)]);
  let secret = 0n;
  pts.forEach(([xi, yi], i) => {
    let num = 1n, den = 1n;
    pts.forEach(([xj], j) => { if (i !== j) { num = mod(num * -xj); den = mod(den * (xi - xj)); } });
    secret = mod(secret + yi * num * powmod(den, PRIME - 2n));
  });
  const hex = secret.toString(16).padStart(len * 2, "0");
  return new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));
}

// =========================================================================== parties

export const IDS = {
  bank: "https://bank.example",
  merchantClientId: "x509_san_dns:shop.example", // [OID4VP] client identifier prefix
  merchantOrigin: "https://shop.example",
  payeeId: "MID-4410-0093",
  vct: "https://bank.example/sca/payment_account",
};

export async function setupParties() {
  const k = {
    bankIssuer: await newSigningKey("bank.example#sca-issuer-2026"),
    bankEnc: await newEncKey("bank.example#enc-2026q4"), // ONE key shared by every customer
    bankAuthz: await newSigningKey("bank.example#authz-2026q4"),
    merchantSig: await newSigningKey("shop.example#request-2026"),
    merchantEnc: await newEncKey("shop.example#response-enc-2026"),
    holder: await newSigningKey(null), // wallet key in the secure element; kid never published
    psp: await newEncKey("psp.example#2026"),
    escrow: {
      bank: await newEncKey("bank.example#escrow-2026"),
      scheme: await newEncKey("scheme.example#escrow-2026"),
      regulator: await newEncKey("regulator.example#escrow-2026"),
    },
  };
  // The bank's register of merchants: payee id in the transaction data <-> OID4VP client_id.
  k.merchantRegistry = { [IDS.payeeId]: IDS.merchantClientId };
  k.seenJti = new Set();
  return k;
}

// ------------------------------------------------- 1. bank issues the SCA attestation

// [TS12] section 4.1 VC Type Metadata for an SCA Attestation, plus [EXT-1].
export function scaTypeMetadata(keys) {
  return {
    vct: IDS.vct,
    name: "Example Bank payment account",
    category: "urn:eu:europa:ec:eudi:sua:sca",
    transaction_data_types: { "urn:eudi:sca:payment:1": {} }, // built-in TS12 schema
    // [EXT-1] Where the wallet encrypts the presentation, so only the bank opens it.
    presentation_encryption: {
      jwks: { keys: [{ ...keys.bankEnc.jwk, use: "enc", alg: "ECDH-ES" }] },
      enc: "A256GCM",
    },
  };
}

// [SD-JWT] SD-JWT VC, issued by the bank to the wallet over OID4VCI (issuance not shown).
export async function issueScaAttestation(keys) {
  const claims = { account_ref: "acct_tok_9f2c1e", account_holder: "Jordan Example", pan_last4: "4821" };
  const disclosures = [];
  const sd = [];
  for (const [name, value] of Object.entries(claims)) {
    const d = b64uJson([b64u(rand(16)), name, value]);
    disclosures.push(d);
    sd.push(await sha256b64u(d));
  }
  const payload = {
    iss: IDS.bank, iat: now(), exp: now() + 365 * 86400, vct: IDS.vct,
    cnf: { jwk: keys.holder.jwk }, _sd: sd.sort(), _sd_alg: "sha-256",
  };
  const jwt = await signJws(keys.bankIssuer, { typ: "dc+sd-jwt", kid: keys.bankIssuer.kid }, payload);
  return { jwt, disclosures, claims };
}

// ------------------------------------------------- 2. merchant builds the request

export function sampleOrder() {
  return {
    transaction_id: uuid(),
    date_time: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    payee: { name: "Example Outdoor Co", id: IDS.payeeId, website: "https://shop.example" },
    currency: "AUD",
    amount: 149.95,
  };
}

// [OID4VP] signed request object (JAR) for the W3C Digital Credentials API,
// carrying [TS12] transaction data of type urn:eudi:sca:payment:1.
export async function merchantCreateRequest(keys, payload) {
  const transactionData = {
    type: "urn:eudi:sca:payment:1",
    credential_ids: ["sca"],
    transaction_data_hashes_alg: ["sha-256"],
    payload,
  };
  const tdB64 = b64uJson(transactionData);
  const nonce = b64u(rand(16));
  const request = {
    client_id: IDS.merchantClientId,
    response_type: "vp_token",
    response_mode: "dc_api.jwt",
    nonce,
    expected_origins: [IDS.merchantOrigin],
    dcql_query: {
      credentials: [{
        id: "sca",
        format: "dc+sd-jwt",
        meta: { vct_values: [IDS.vct] },
        claims: [{ path: ["account_ref"] }],
      }],
    },
    transaction_data: [tdB64],
    client_metadata: {
      jwks: { keys: [{ ...keys.merchantEnc.jwk, use: "enc", alg: "ECDH-ES" }] },
      encrypted_response_enc_values_supported: ["A256GCM"],
      vp_formats_supported: { "dc+sd-jwt": { "sd-jwt_alg_values": ["ES256"], "kb-jwt_alg_values": ["ES256"] } },
    },
    // [EXT-2] What the merchant asks the wallet to put in the merchant-only segment.
    split_payload: { merchant_fields: ["delivery_address", "email"], escrow: "shamir-2-of-3" },
  };
  // x5c chain for x509_san_dns is left out in the demo: the wallet knows the merchant key.
  const jar = await signJws(keys.merchantSig, { typ: "oauth-authz-req+jwt", kid: keys.merchantSig.kid }, request);
  return {
    jar, tdB64, nonce, request,
    // What the page passes to navigator.credentials.get() [OID4VP] DC API annex.
    dcApiRequest: { digital: { requests: [{ protocol: "openid4vp-v1-signed", data: { request: jar } }] } },
  };
}

// ---------------------------------------------- 3. wallet checks and shows the payment

export async function walletParseRequest(keys, jar, origin, metadata) {
  const { payload: req } = await verifyJws(keys.merchantSig.jwk, jar, "oauth-authz-req+jwt");
  if (!req.expected_origins.includes(origin)) throw new Error("request is not for this origin");
  const types = Object.keys(metadata.transaction_data_types);
  const items = req.transaction_data.map((s) => ({ raw: s, obj: jsonB64u(s) }));
  for (const { obj } of items) {
    if (!types.includes(obj.type)) throw new Error("transaction data type not supported by the SCA attestation");
    if (!obj.credential_ids.includes("sca")) throw new Error("transaction data names another credential");
    const p = obj.payload; // [TS12] 4.3.1 required members
    if (!p.transaction_id || !p.payee?.name || !p.payee?.id || !/^[A-Z]{3}$/.test(p.currency) || typeof p.amount !== "number")
      throw new Error("payment payload does not match urn:eudi:sca:payment:1");
  }
  return { req, items };
}

// Sample wallet-held profile data and device risk signals.
export function walletProfile() {
  return {
    delivery_address: { name: "Jordan Example", street: "1 Example Street", locality: "Sydney NSW 2000", country: "AU" },
    email: "jordan@example.com",
  };
}
export function walletRiskSignals() {
  return {
    device: { attestation: "strong (key attestation, StrongBox)", os: "Android 16", rooted: false, device_age_days: 412 },
    network: { ip: "203.0.113.24", geo_country: "AU", geo_region: "NSW" },
    behaviour: { session_age_s: 95, payee_first_seen: true, amount_vs_typical: "above_p90" },
    telco: { sim_swap_days: 210 },
  };
}
const salted = (seg, data) => ({ seg, salt: b64u(rand(16)), data });

// The user approved. Build the presentation and the split payload.
export async function walletApprove(keys, attestation, metadata, parsed, amr, opts = {}) {
  const { req, items } = parsed;
  const profile = walletProfile();
  const segM = salted("merchant", Object.fromEntries(req.split_payload.merchant_fields.map((f) => [f, profile[f]])));
  const segR = salted("risk", walletRiskSignals());
  const manifest = {
    v: 1,
    transaction_id: items[0].obj.payload.transaction_id,
    digests: { merchant: await digest(segM), risk: await digest(segR) },
  };

  // [SD-JWT] disclose what the DCQL query asked for, then the KB-JWT.
  const wanted = req.dcql_query.credentials[0].claims.map((c) => c.path[0]);
  const disc = attestation.disclosures.filter((d) => wanted.includes(jsonB64u(d)[1]));
  const sdPart = attestation.jwt + "~" + disc.join("~") + "~";
  const kb = {
    iat: now(),
    aud: req.client_id,
    nonce: req.nonce,
    sd_hash: await sha256b64u(sdPart),
    // [TS12] 3.6 claims
    jti: uuid(), // the PSD2 authentication code
    response_mode: req.response_mode,
    amr,
    // [OID4VP] / [TS12]: hashes of the transaction_data strings exactly as received
    transaction_data_hashes: await Promise.all(items.map((i) => sha256b64u(i.raw))),
    transaction_data_hashes_alg: "sha-256",
    // [EXT-2] one holder signature also covers the merchant and risk segments
    split_manifest_hash: await digest(manifest),
  };
  const kbJwt = await signJws(keys.holder, { typ: "kb+jwt" }, kb);
  const presentation = sdPart + kbJwt;

  // [EXT-1] the presentation and the risk segment go to the bank's shared key only.
  const bankBody = { presentation, risk: segR, manifest };
  const bankJwk = metadata.presentation_encryption.jwks.keys[0];
  const bankJwe = await encryptTo(bankJwk, bankBody, { cty: "application/json" });

  const response = {
    vp_token: { sca: [bankJwe] }, // [OID4VP] vp_token shape; the entry is a JWE under [EXT-1]
    split_manifest: manifest, // [EXT-2]
    split_merchant: segM, // [EXT-2]
  };
  if (opts.escrow !== false) {
    // [EXT-4] the same body under a random key, the key split 2-of-3.
    const cek = rand(32);
    const shares = shamirSplit(cek, 3, 2);
    response.split_escrow = {
      policy: "shamir-2-of-3",
      ciphertext: await encryptDir(cek, bankBody),
      shares: Object.fromEntries(await Promise.all(
        ["bank", "scheme", "regulator"].map(async (t, i) => [t, await encryptTo(keys.escrow[t].jwk, shares[i])]))),
    };
  }
  // [OID4VP] response encryption to the verifier; dc_api.jwt returns { response: <JWE> }.
  const encrypted = await encryptTo(req.client_metadata.jwks.keys[0], response);
  return { dcApiResponse: { response: encrypted }, debug: { kb, manifest, segM, segR, presentation, bankJwe } };
}

// ------------------------------------------ 4. merchant opens the response, forwards

export async function merchantReceive(keys, ctx, dcApiResponse) {
  const resp = await decryptWith(keys.merchantEnc, dcApiResponse.response); // [OID4VP]
  const { split_manifest: manifest, split_merchant: segM } = resp;
  if ((await digest(segM)) !== manifest.digests.merchant) throw new Error("merchant segment does not match the manifest");
  if (manifest.transaction_id !== jsonB64u(ctx.tdB64).payload.transaction_id) throw new Error("manifest is for another transaction");
  const bankJwe = resp.vp_token.sca[0];
  return {
    resp, manifest, segM, rawResponse: dcApiResponse.response,
    // Authorisation message to the PSP / scheme ([EXT-3]; in practice a Berlin Group or
    // card scheme message carrying these fields).
    forward: {
      client_id: IDS.merchantClientId,
      nonce: ctx.nonce,
      transaction_data: ctx.tdB64,
      presentation_jwe: bankJwe,
      escrow: resp.split_escrow,
    },
  };
}

// ---------------------------------------------- 5. PSP / scheme routes on clear data

export function pspRoute(forward) {
  const td = jsonB64u(forward.transaction_data);
  const kid = jweHeader(forward.presentation_jwe).kid; // a shared bank key id, links nobody
  return {
    route_to: kid.split("#")[0],
    amount: td.payload.amount,
    currency: td.payload.currency,
    payee: td.payload.payee.id,
    stores_escrow: !!forward.escrow,
  };
}

// ---------------------------------------------- 6. bank verifies and authorises

export async function bankAuthorize(keys, forward, opts = {}) {
  const body = await decryptWith(keys.bankEnc, forward.presentation_jwe);
  const v = await verifyPresentation(keys, body);
  const checks = v.checks;
  const kb = v.kb;
  const tdHash = await sha256b64u(forward.transaction_data);
  if (!kb.transaction_data_hashes.includes(tdHash)) throw new Error("transaction data does not match what the payer approved");
  checks.push("transaction data matches what the payer approved");
  if (kb.aud !== forward.client_id) throw new Error("presentation was made for another merchant (aud)");
  if (kb.nonce !== forward.nonce) throw new Error("presentation was made for another request (nonce)");
  const td = jsonB64u(forward.transaction_data);
  if (keys.merchantRegistry[td.payload.payee.id] !== kb.aud) throw new Error("payee id is not registered to this merchant");
  checks.push("aud, nonce and payee id match the registered merchant");
  if (now() - kb.iat > 300) throw new Error("presentation is too old");
  if (keys.seenJti.has(kb.jti)) throw new Error("authentication code already used (replay)");
  keys.seenJti.add(kb.jti);
  checks.push("fresh, and authentication code not seen before");
  const cats = new Set(kb.amr.map((o) => Object.keys(o)[0]));
  if (cats.size < 2) throw new Error("fewer than two SCA factor categories");
  checks.push(`two factor categories: ${[...cats].join(" + ")}`);

  // [EXT-3] the bank's signed authorisation result, committing to the manifest.
  const result = {
    iss: IDS.bank,
    iat: now(),
    transaction_id: td.payload.transaction_id,
    transaction_data_hash: tdHash,
    authentication_code: kb.jti,
    split_manifest_hash: kb.split_manifest_hash,
    status: opts.decline ? "declined" : "approved",
  };
  const resultJws = await signJws(keys.bankAuthz, { typ: "payment-authz-result+jwt", kid: keys.bankAuthz.kid }, result);
  return { body, kb, claims: v.claims, checks, result, resultJws };
}

// Used by the bank and by escrow trustees.
async function verifyPresentation(keys, body) {
  const checks = [];
  const parts = body.presentation.split("~");
  const issuerJwt = parts[0];
  const kbJwt = parts[parts.length - 1];
  const disc = parts.slice(1, -1);
  const { payload: iss } = await verifyJws(keys.bankIssuer.jwk, issuerJwt, "dc+sd-jwt");
  checks.push("SCA attestation signed by the bank");
  const claims = {};
  for (const d of disc) {
    if (!iss._sd.includes(await sha256b64u(d))) throw new Error("disclosure not in the attestation");
    const [, name, value] = jsonB64u(d);
    claims[name] = value;
  }
  const { payload: kb } = await verifyJws(iss.cnf.jwk, kbJwt, "kb+jwt");
  checks.push("key binding JWT signed by the holder key in cnf");
  if (kb.sd_hash !== (await sha256b64u(parts.slice(0, -1).join("~") + "~"))) throw new Error("sd_hash mismatch");
  if ((await digest(body.manifest)) !== kb.split_manifest_hash) throw new Error("manifest does not match what the payer signed");
  if ((await digest(body.risk)) !== body.manifest.digests.risk) throw new Error("risk segment does not match the signed manifest");
  checks.push("risk segment and manifest match what the payer signed");
  return { kb, claims, checks, holderJwk: iss.cnf.jwk };
}

// ---------------------------------------------- 7. merchant checks the bank's result

export async function merchantVerifyResult(keys, ctx, received, resultJws) {
  const { payload: r } = await verifyJws(keys.bankAuthz.jwk, resultJws, "payment-authz-result+jwt");
  if (r.transaction_data_hash !== (await sha256b64u(ctx.tdB64))) throw new Error("the bank approved different transaction data");
  if (r.split_manifest_hash !== (await digest(received.manifest))) throw new Error("the bank approved a different manifest");
  return r;
}

// ---------------------------------------------- 8. dispute: open the escrow

export async function escrowOpen(keys, escrow, trustees) {
  const shares = await Promise.all(trustees.map((t) => decryptWith(keys.escrow[t], escrow.shares[t])));
  const cek = shamirJoin(shares, 2);
  const body = await decryptDir(cek, escrow.ciphertext);
  const v = await verifyPresentation(keys, body);
  return { risk: body.risk.data, kb: v.kb, checks: v.checks };
}

// ---------------------------------------------- tampering cases, for the page and tests

export async function runTamperTests(keys, attestation, metadata, ctx, received, bankOut) {
  const results = [];
  const expectFail = async (label, who, fn) => {
    try { await fn(); results.push({ label, who, blocked: false, why: "accepted" }); }
    catch (e) { results.push({ label, who, blocked: true, why: e.message }); }
  };
  const f = received.forward;

  await expectFail("PSP opens the bank's part", "PSP", () => decryptWith(keys.psp, f.presentation_jwe));
  await expectFail("Merchant opens the bank's part", "Merchant", () => decryptWith(keys.merchantEnc, f.presentation_jwe));
  await expectFail("Bank opens the merchant's response", "Bank", () => decryptWith(keys.bankEnc, received.rawResponse));

  // Raise the amount in the transaction data the merchant forwards.
  const td = jsonB64u(f.transaction_data);
  td.payload.amount = 1499.95;
  await expectFail("PSP raises the amount to 1499.95", "Bank",
    () => bankAuthorize(keys, { ...f, transaction_data: b64uJson(td) }));

  // Another merchant relays the same presentation under its own client_id.
  await expectFail("Another merchant relays the presentation", "Bank",
    () => bankAuthorize(keys, { ...f, client_id: "x509_san_dns:evil.example" }));

  // Replay the forward the bank already approved.
  await expectFail("Replay the approved presentation", "Bank", () => bankAuthorize(keys, f));

  // Merchant segment swapped from another payment.
  const other = await freshPayment(keys, attestation, metadata);
  await expectFail("Merchant segment from another payment", "Merchant", async () => {
    if ((await digest(other.received.segM)) !== received.manifest.digests.merchant) throw new Error("merchant segment does not match the manifest");
  });

  // Anyone can encrypt to the merchant's public key: forge a segment and a manifest.
  const fakeSeg = salted("merchant", { ...received.segM.data, delivery_address: { name: "Mallory", street: "9 Other Road" } });
  const fakeManifest = JSON.parse(JSON.stringify(received.manifest));
  fakeManifest.digests.merchant = await digest(fakeSeg);
  await expectFail("Forged merchant segment and manifest", "Merchant",
    () => merchantVerifyResult(keys, ctx, { manifest: fakeManifest }, bankOut.resultJws));

  // A bank result from another payment.
  const otherBank = await bankAuthorize(keys, other.received.forward);
  await expectFail("Bank result from another payment", "Merchant",
    () => merchantVerifyResult(keys, ctx, received, otherBank.resultJws));

  await expectFail("One trustee opens the escrow alone", "Scheme",
    () => escrowOpen(keys, f.escrow, ["scheme"]));
  return results;
}

async function freshPayment(keys, attestation, metadata) {
  const ctx = await merchantCreateRequest(keys, sampleOrder());
  const parsed = await walletParseRequest(keys, ctx.jar, IDS.merchantOrigin, metadata);
  const w = await walletApprove(keys, attestation, metadata, parsed,
    [{ possession: "key_in_local_native_wscd" }, { inherence: "fingerprint_device" }], { escrow: false });
  const received = await merchantReceive(keys, ctx, w.dcApiResponse);
  return { ctx, received };
}
