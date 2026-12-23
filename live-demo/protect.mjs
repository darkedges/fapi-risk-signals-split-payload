// The bank's line to PingOne Protect, through AuthStack: it scores what a customer does, and is told when their SIM changes. AuthStack
// remembers the change and adds it to every later evaluation of that customer, so it also counts when they sign in somewhere else.

/** What the environment says, or undefined if Protect isn't set up here. Half set up is a mistake, never "no check". */
export function protectSettings(env) {
  const settings = { url: env.PROTECT_URL, environmentId: env.PROTECT_ENVIRONMENT_ID, key: env.PROTECT_KEY };
  const missing = Object.values(settings).filter((value) => !value).length;
  if (missing === 3) return undefined;
  if (missing) throw new Error("Set PROTECT_URL, PROTECT_ENVIRONMENT_ID and PROTECT_KEY, or none of them");
  return { ...settings, userId: env.PROTECT_USER_ID || undefined };
}

export function protectClient({ url, environmentId, key }) {
  async function post(what, body) {
    const response = await fetch(`${url.replace(/\/+$/, "")}/v1/environments/${encodeURIComponent(environmentId)}/${what}`, {
      method: "POST", signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`PingOne Protect answered ${response.status}`);
    return response.json();
  }
  return {
    /** `occurredAt` is left out when all that is known is that it was recent. The phone number is never sent. */
    reportSimSwap: (userId, occurredAt) => post("riskUserEvents", { user: { id: userId }, type: "SIM_SWAP", ...(occurredAt ? { occurredAt } : {}) }),

    /** @param operation  PingOne's `event.flow.type`: TRANSACTION for a payment, REGISTRATION for adding a payment account */
    async score(userId, operation, { ip, userAgent }) {
      const { result, details } = await post("riskEvaluations", {
        event: { user: { id: userId, type: "EXTERNAL" }, ip, flow: { type: operation }, ...(userAgent ? { browser: { userAgent } } : {}) },
      });
      if (!["LOW", "MEDIUM", "HIGH"].includes(result?.level)) throw new Error("PingOne Protect gave no level");
      return { level: result.level, reasons: Array.isArray(details?.reasons) ? details.reasons.map(String) : [] };
    },
  };
}
