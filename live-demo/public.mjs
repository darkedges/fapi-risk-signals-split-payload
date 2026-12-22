// The one door from the internet. A Cloudflare Tunnel sends every public name here, and this passes on only the pages a visitor needs:
// the parts keep listening on this machine alone, and what they ask each other can't be asked from outside.
import { createServer, request } from "node:http";

const MAX_BODY = 256 * 1024;

/** What each name serves. Anything else is "Not found". */
export const PUBLIC_ROUTES = {
  shop: ["GET /", "POST /order", "POST /pay"],
  issuer: [
    "GET /", "POST /demo/payment-offer", "GET /jwks", "GET /vct/PaymentAccount", "GET /.well-known/openid-credential-issuer",
    "GET /.well-known/oauth-authorization-server", "POST /token", "POST /nonce", "POST /credential", "POST /notification",
  ],
  bank: ["GET /"],
  psp: ["GET /"],
  disputes: ["GET /", "POST /open"],
  phone: ["GET /", "POST /demo/swap"],
};

/** @param sites  public host name to `{ routes, port }` on this machine. @param address  where the tunnel's connector can reach this */
export function startPublic({ port, address, sites }) {
  const server = createServer((req, res) => {
    const refuse = (status, text) => { res.writeHead(status, { "content-type": "text/plain", "cache-control": "no-store", connection: "close" }); res.end(text); };
    const host = req.headers.host?.toLowerCase();
    const site = Object.hasOwn(sites, host ?? "") ? sites[host] : undefined;
    const [path] = req.url.split("?");
    if (!site?.routes.includes(`${req.method} ${path}`)) return refuse(404, "Not found");
    if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) return refuse(413, "Too large");

    // The issuer builds its own address from these, so a visitor's are replaced, never added to.
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !/^(x-forwarded-|forwarded$|cf-|connection$|cookie$)/.test(name)));
    Object.assign(headers, { host, "x-forwarded-host": host, "x-forwarded-proto": "https", "x-forwarded-port": "443" });
    const onward = request({ host: "127.0.0.1", port: site.port, method: req.method, path: req.url, headers }, (answer) => {
      res.writeHead(answer.statusCode, { ...answer.headers, "strict-transport-security": "max-age=31536000", "referrer-policy": "no-referrer", "x-frame-options": "DENY" });
      answer.pipe(res);
    });
    onward.on("error", () => (res.headersSent ? res.destroy() : refuse(502, "This part of the demo is not running")));
    let size = 0;
    req.on("data", (chunk) => { if ((size += chunk.length) > MAX_BODY) { onward.destroy(); req.destroy(); } });
    req.pipe(onward);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => resolve(server));
  });
}
