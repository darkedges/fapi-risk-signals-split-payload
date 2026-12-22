#!/usr/bin/env python3
"""Check the page's JOSE output with an independent library (jwcrypto).
Usage: python3 -I test/interop.py out.json"""
import hashlib, base64, json, sys
from jwcrypto import jwk, jwe, jws

d = json.load(open(sys.argv[1]))
key = lambda j: jwk.JWK(**j)

def verify(jwk_dict, token):
    s = jws.JWS(); s.deserialize(token); s.verify(key(jwk_dict)); return json.loads(s.payload)

def decrypt(jwk_dict, token):
    t = jwe.JWE(); t.deserialize(token, key=key(jwk_dict)); return json.loads(t.payload)

req = verify(d["pub"]["merchantSig"], d["jar"]); print("OK JAR verifies:", req["response_mode"])
resp = decrypt(d["priv"]["merchantEnc"], d["response_jwe"]); print("OK response JWE decrypts:", sorted(resp))
body = decrypt(d["priv"]["bankEnc"], d["bank_jwe"]); print("OK bank JWE decrypts:", sorted(body))
parts = body["presentation"].split("~")
iss = verify(d["pub"]["bankIssuer"], parts[0]); print("OK issuer JWT verifies, vct", iss["vct"])
kb = verify(iss["cnf"]["jwk"], parts[-1]); print("OK KB-JWT verifies, aud", kb["aud"])
h = base64.urlsafe_b64encode(hashlib.sha256(d["td"].encode()).digest()).rstrip(b"=").decode()
assert h in kb["transaction_data_hashes"]; print("OK transaction_data hash matches")
canon = lambda o: json.dumps(o, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
mh = base64.urlsafe_b64encode(hashlib.sha256(canon(body["manifest"])).digest()).rstrip(b"=").decode()
assert mh == kb["split_manifest_hash"]; print("OK manifest hash matches (JS and Python canonical JSON agree)")
res = verify(d["pub"]["bankAuthz"], d["result_jws"]); print("OK bank result verifies:", res["status"])
try:
    decrypt(d["priv"]["psp"], d["bank_jwe"]); print("!!! PSP decrypted"); sys.exit(1)
except Exception as e:
    print("BLOCKED PSP key on bank JWE:", type(e).__name__)
print("Interop passed.")
