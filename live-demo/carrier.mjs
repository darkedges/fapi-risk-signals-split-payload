// A stand-in phone company. It answers the CAMARA SIM Swap API (v2, release r4.3), so a bank's code for a real one works unchanged,
// and has a page to pretend that a customer's number moved to another SIM.
// https://github.com/camaraproject/SimSwap/blob/r4.3/code/API_definitions/sim-swap.yaml
import { HttpError, escapeHtml, serve } from "./lib.mjs";

const HOUR = 3_600_000;
const PHONE_NUMBER = /^\+[1-9][0-9]{4,14}$/;
const MAX_AGE_H = 2400;

const refuse = (status, code, message) => { throw new HttpError(status, { status, code, message }); };

/** @param numbers  the customers' phone numbers. @param token  what a caller must present, standing in for the API's OpenID Connect. */
export async function startCarrier({ port, token, numbers }) {
  // When each number last moved to another SIM. Long ago, to begin with.
  const swappedAt = new Map(numbers.map((number) => [number, 0]));

  function check(body = {}, req) {
    if (req.headers.authorization !== `Bearer ${token}`) refuse(401, "UNAUTHENTICATED", "A valid access token is needed.");
    const { phoneNumber, maxAge = 240, ...unknown } = body;
    if (Object.keys(unknown).length) refuse(400, "INVALID_ARGUMENT", "The request has unknown properties.");
    if (phoneNumber === undefined) refuse(422, "MISSING_IDENTIFIER", "The phone number cannot be identified.");
    if (typeof phoneNumber !== "string" || !PHONE_NUMBER.test(phoneNumber)) refuse(400, "INVALID_ARGUMENT", "phoneNumber is not valid.");
    if (!Number.isInteger(maxAge)) refuse(400, "INVALID_ARGUMENT", "maxAge is not a whole number of hours.");
    if (maxAge < 1 || maxAge > MAX_AGE_H) refuse(400, "OUT_OF_RANGE", `maxAge must be from 1 to ${MAX_AGE_H} hours.`);
    if (!swappedAt.has(phoneNumber)) refuse(404, "IDENTIFIER_NOT_FOUND", "The identifier is not found.");
    return { swapped: Date.now() - swappedAt.get(phoneNumber) <= maxAge * HOUR };
  }

  /** Demo only: not part of the API. */
  function pretend({ phoneNumber, swapped }) {
    if (!swappedAt.has(phoneNumber)) refuse(404, "IDENTIFIER_NOT_FOUND", "The identifier is not found.");
    swappedAt.set(phoneNumber, swapped ? Date.now() : 0);
    return {};
  }

  return serve(port, {
    "POST /sim-swap/v2/check": check,
    "POST /demo/swap": pretend,
    "GET /": () => page([...swappedAt]),
  });
}

function page(customers) {
  const rows = customers.map(([number, at]) => `<p><strong>${escapeHtml(number)}</strong>: ${at ? `new SIM since ${escapeHtml(new Date(at).toISOString())}` : "same SIM for years"}
<button data-number="${escapeHtml(number)}" data-swapped="${at ? "" : "yes"}">${at ? "Undo" : "Move to a new SIM now"}</button></p>`).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Example Mobile</title><style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}button{font:inherit;padding:.4rem .8rem}</style>
<h1>Example Mobile</h1><p>A stand-in phone company. Move the number to a new SIM, then pay again: the bank should decline.</p>${rows}
<script type="module">for (const b of document.querySelectorAll("button")) b.onclick = async () => {
  await fetch("/demo/swap", { method: "POST", body: JSON.stringify({ phoneNumber: b.dataset.number, swapped: b.dataset.swapped !== "" }) });
  location.reload();
};</script></html>`;
}
