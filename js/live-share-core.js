// Proof-chain and playlist-name helpers, adapted from ShallowSID.
export const MAX_NAME = 80;
const enc = new TextEncoder();
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function tokenFor(seedHex, n) {
  const key = await crypto.subtle.importKey("raw", enc.encode(seedHex), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(String(n))));
}

// sha256 over the token's text, as Firestore rules compute it: hashing.sha256(string).
export async function ownerHash(token) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(token)));
}


export function sanitizeName(value, fallback = "Shared playlist") {
  const clean = (typeof value === "string" ? value : "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const capped = [...clean].slice(0, MAX_NAME).join("").trim();
  return capped || fallback;
}
