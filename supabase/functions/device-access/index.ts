const APP_ORIGIN = "https://muxikaah.github.io";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const corsHeaders = {
  "Access-Control-Allow-Origin": APP_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
async function keyedHash(value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(SERVICE_ROLE_KEY),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function rpc(name: string, args: Record<string, unknown>) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: SERVICE_ROLE_KEY,
      authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new Error("No se pudo procesar la solicitud.");
  return await response.json();
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
  if (req.headers.get("origin") !== APP_ORIGIN) return json({ error: "Origen no permitido." }, 403);
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SERVICE_ROLE_KEY) {
    return json({ error: "El acceso temporal todavía no está configurado." }, 503);
  }

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Solicitud inválida." }, 400); }

  if (body.action === "create") {
    const authorization = req.headers.get("authorization") || "";
    if (!authorization.startsWith("Bearer ")) return json({ error: "Iniciá sesión en el teléfono." }, 401);
    const userResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, authorization },
    });
    if (!userResponse.ok) return json({ error: "La sesión del teléfono venció. Iniciá sesión de nuevo." }, 401);
    const user = await userResponse.json();
    if (!user?.id || !user?.email) return json({ error: "La cuenta no tiene un email disponible." }, 409);

    const digits = new Uint32Array(1);
    crypto.getRandomValues(digits);
    const code = String(digits[0] % 1_000_000).padStart(6, "0");
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const saved = await rpc("expense_app_create_device_code", {
      p_user_id: user.id,
      p_code_hash: await keyedHash(`device-code:${code}`),
      p_expires_at: expiresAt,
    });
    if (saved !== true) return json({ error: "No se pudo generar el código. Probá de nuevo." }, 503);
    return json({ code, expires_at: expiresAt });
  }

  if (body.action === "redeem") {
    const code = String(body.code || "");
    if (!/^\d{6}$/.test(code)) return json({ error: "Ingresá un código de 6 dígitos." }, 400);
    const forwarded = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "unknown";
    const ip = forwarded.split(",")[0].trim().slice(0, 120) || "unknown";
    const userId = await rpc("expense_app_redeem_device_code", {
      p_code_hash: await keyedHash(`device-code:${code}`),
      p_ip_hash: await keyedHash(`device-ip:${ip}`),
    });
    if (!userId || typeof userId !== "string") {
      return json({ error: "El código venció, ya fue usado o no es válido. Pedí uno nuevo desde el teléfono." }, 400);
    }

    const adminHeaders = {
      apikey: SERVICE_ROLE_KEY,
      authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    };
    const userResponse = await fetch(
      `${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      { headers: adminHeaders },
    );
    if (!userResponse.ok) return json({ error: "No se pudo validar la cuenta. Generá un código nuevo." }, 502);
    const userData = await userResponse.json();
    const user = userData.user || userData;
    if (!user?.email) return json({ error: "La cuenta no tiene un email disponible." }, 409);

    const linkResponse = await fetch(`${SUPABASE_URL}/auth/v1/admin/generate_link`, {
      method: "POST",
      headers: { ...adminHeaders, "content-type": "application/json" },
      body: JSON.stringify({ type: "magiclink", email: user.email }),
    });
    if (!linkResponse.ok) return json({ error: "No se pudo crear la sesión. Generá un código nuevo." }, 502);
    const linkData = await linkResponse.json();
    const emailOtp = linkData.properties?.email_otp || linkData.email_otp;
    if (!emailOtp) return json({ error: "No se pudo crear la sesión. Generá un código nuevo." }, 502);
    return json({ email: user.email, email_otp: emailOtp });
  }

  return json({ error: "Solicitud inválida." }, 400);
});
