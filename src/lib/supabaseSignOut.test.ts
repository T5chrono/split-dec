import { beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";

/** Does a *failed* sign-out still clear the session in this browser?
 *
 *  An external review said it might not. Up to supabase-js 2.118 the answer was
 *  yes on every path, and this file pinned that. 2.119 changed it: a `global`
 *  sign-out (the default) whose revocation request fails now returns the error
 *  and *keeps* the session, while `local` removes the session before it sends
 *  anything. This test failed on that upgrade, as it was written to, and
 *  `useAuth.signOut` now falls back to `local` when the default call fails.
 *
 *  Both halves are asserted against the real library, because the fallback is
 *  only as good as `local` actually clearing, and that is an implementation
 *  detail rather than a documented promise. If either flips again, this fails
 *  and someone gets to decide again with the facts in front of them.
 *
 *  Everything else about sign-out is tested against a mocked client in
 *  `src/hooks/useAuth.test.tsx`. A mock cannot answer this question, because
 *  the answer is the mock's assumption. */

const STORAGE_KEY = "sb-test-auth-token";

/** A JWT-shaped string. Never verified here — the SDK only reads `exp` out of
 *  it to decide whether the session needs refreshing before anything else. */
function fakeJwt(expiresInSeconds: number): string {
  const b64 = (o: object) =>
    btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return [
    b64({ alg: "HS256", typ: "JWT" }),
    b64({
      sub: "00000000-0000-4000-8000-000000000000",
      aud: "authenticated",
      role: "authenticated",
      exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
    }),
    "signature",
  ].join(".");
}

let store: Record<string, string>;

const storage = {
  getItem: (k: string) => store[k] ?? null,
  setItem: (k: string, v: string) => void (store[k] = v),
  removeItem: (k: string) => void delete store[k],
};

beforeEach(() => {
  store = {
    [STORAGE_KEY]: JSON.stringify({
      access_token: fakeJwt(3600),
      refresh_token: "refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "00000000-0000-4000-8000-000000000000", aud: "authenticated" },
    }),
  };
});

/** A client whose only network call — the logout POST — fails. */
function clientWithFailingLogout() {
  const fetchImpl = vi.fn(async () =>
    new Response(JSON.stringify({ message: "boom" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    }),
  );
  const supabase = createClient("https://test.supabase.co", "publishable-key", {
    auth: {
      storage,
      storageKey: STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: { fetch: fetchImpl as unknown as typeof fetch },
  });
  return { supabase, fetchImpl };
}

describe("supabase-js signOut, when the server refuses", () => {
  it("keeps the session for a global sign-out, and says so", async () => {
    const { supabase, fetchImpl } = clientWithFailingLogout();

    const { error } = await supabase.auth.signOut();

    expect(fetchImpl).toHaveBeenCalled(); // it really did try
    expect(error).not.toBeNull(); // and really did fail
    expect(store[STORAGE_KEY]).toBeDefined(); // so useAuth must not stop here
  });

  it("still removes the session for a local sign-out", async () => {
    const { supabase } = clientWithFailingLogout();
    expect(store[STORAGE_KEY]).toBeDefined();

    await supabase.auth.signOut({ scope: "local" });

    expect(store[STORAGE_KEY]).toBeUndefined();
    expect((await supabase.auth.getSession()).data.session).toBeNull();
  });
});
