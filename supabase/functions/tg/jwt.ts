// Telegram ID token (JWT) verification using only Web Crypto.
// Pure and dependency free so it runs in Deno (Supabase Edge Functions) and Node.

export type Jwk = Record<string, unknown> & { kid?: string; kty?: string; alg?: string };

export interface VerifyOptions {
  issuer: string;
  audience: string;
  nonce?: string;
  algs?: string[];
  now?: number; // seconds, for tests
  skewSeconds?: number;
  // Return the signing keys. Called again with forceRefresh=true if no key matched.
  getKeys: (forceRefresh: boolean) => Promise<Jwk[]>;
}

const ALGS: Record<string, { imp: any; ver: any; kty: string }> = {
  RS256: { imp: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, ver: { name: "RSASSA-PKCS1-v1_5" }, kty: "RSA" },
  ES256: { imp: { name: "ECDSA", namedCurve: "P-256" }, ver: { name: "ECDSA", hash: "SHA-256" }, kty: "EC" },
};

export function b64urlToBytes(s: string): Uint8Array {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64url(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parseJson(bytes: Uint8Array): any {
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function verifyIdToken(token: string, opts: VerifyOptions): Promise<Record<string, any>> {
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("Malformed ID token");

  let header: any, payload: any;
  try {
    header = parseJson(b64urlToBytes(parts[0]));
    payload = parseJson(b64urlToBytes(parts[1]));
  } catch {
    throw new Error("Malformed ID token");
  }

  const allowed = opts.algs ?? ["RS256", "ES256"];
  const alg = String(header.alg);
  if (!allowed.includes(alg) || !(alg in ALGS)) throw new Error("Unsupported ID token algorithm");

  const signed = new TextEncoder().encode(parts[0] + "." + parts[1]);
  const sig = b64urlToBytes(parts[2]);
  const spec = ALGS[alg];

  let valid = false;
  for (const refresh of [false, true]) {
    const keys = await opts.getKeys(refresh);
    const candidates = keys.filter((k) =>
      (!header.kid || k.kid === header.kid) &&
      (!k.alg || k.alg === alg) &&
      (!k.kty || k.kty === spec.kty)
    );
    for (const jwk of candidates) {
      try {
        const key = await crypto.subtle.importKey("jwk", jwk as JsonWebKey, spec.imp, false, ["verify"]);
        if (await crypto.subtle.verify(spec.ver, key, sig, signed)) {
          valid = true;
          break;
        }
      } catch {
        // try the next candidate
      }
    }
    if (valid) break;
  }
  if (!valid) throw new Error("ID token signature is not valid");

  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const skew = opts.skewSeconds ?? 60;

  if (payload.iss !== opts.issuer) throw new Error("ID token issuer is wrong");
  const aud = Array.isArray(payload.aud) ? payload.aud.map(String) : [String(payload.aud)];
  if (!aud.includes(String(opts.audience))) throw new Error("ID token audience is wrong");
  if (typeof payload.exp !== "number" || payload.exp < now - skew) throw new Error("ID token has expired");
  if (typeof payload.iat === "number" && payload.iat > now + skew) throw new Error("ID token is not valid yet");
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("ID token has no subject");
  if (opts.nonce && payload.nonce !== undefined && payload.nonce !== opts.nonce) {
    throw new Error("ID token nonce does not match");
  }
  return payload;
}
