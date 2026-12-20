
// MEGA POWER - Shared Admin Authentication Utilities
// Central Telegram identity verification and admin session security.

export async function verifyTelegram(initData, botToken) {
  if (!botToken || !initData) {
    throw new Error("401: Telegram authentication is required.");
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");

  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
    throw new Error("401: Invalid Telegram verification hash.");
  }

  params.delete("hash");

  const authDate = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);

  if (
    !Number.isSafeInteger(authDate) ||
    authDate <= 0 ||
    now - authDate > 86400 ||
    authDate > now + 60
  ) {
    throw new Error("401: Telegram session expired. Reopen the app.");
  }

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const encoder = new TextEncoder();

  const secretKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const secret = await crypto.subtle.sign(
    "HMAC",
    secretKey,
    encoder.encode(botToken)
  );

  const validationKey = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    validationKey,
    encoder.encode(dataCheckString)
  );

  const calculatedHash = [...new Uint8Array(signature)]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");

  let difference = 0;

  for (let i = 0; i < 64; i++) {
    difference |=
      calculatedHash.charCodeAt(i) ^
      hash.toLowerCase().charCodeAt(i);
  }

  if (difference !== 0) {
    throw new Error("401: Telegram verification failed.");
  }

  let user;

  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    throw new Error("401: Invalid Telegram user data.");
  }

  if (!Number.isSafeInteger(user?.id) || user.id <= 0) {
    throw new Error("401: Telegram user not found.");
  }

  return user;
}

// Supabase service-role request helper.
export async function supabaseRequest(env, path, options = {}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Supabase configuration is missing.");
  }

  const response = await fetch(
    `${env.SUPABASE_URL}/rest/v1/${path}`,
    {
      ...options,
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
        ...options.headers
      }
    }
  );

  const responseText = await response.text();

  let data;

  try {
    data = responseText ? JSON.parse(responseText) : null;
  } catch {
    throw new Error("Invalid response from Supabase.");
  }

  if (!response.ok) {
    throw new Error(
      data?.message || data?.error || "Supabase request failed."
    );
  }

  return data;
}

// Admin session settings.
export const ADMIN_SESSION_COOKIE =
  "__Host-mega_power_admin_session";

export const ADMIN_SESSION_MAX_AGE = 30 * 24 * 60 * 60;

// Create a cryptographically random browser session.
export async function createAdminSessionToken(env) {
  if (!env.MEGA_POWER_ADMIN_SESSION_SECRET) {
    throw new Error("Admin session secret is not configured.");
  }

  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);

  const token = btoa(
    String.fromCharCode(...randomBytes)
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  const tokenHash = await hashAdminSessionToken(env, token);

  return { token, tokenHash };
}

// Hash a session token before storing or searching for it.
export async function hashAdminSessionToken(env, token) {
  if (!env.MEGA_POWER_ADMIN_SESSION_SECRET || !token) {
    throw new Error("401: Invalid admin session.");
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.MEGA_POWER_ADMIN_SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(token)
  );

  return [...new Uint8Array(signature)]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

// Read the browser's admin session cookie.
export function getAdminSessionCookie(request) {
  const cookieHeader = request.headers.get("Cookie") || "";

  const cookie = cookieHeader
    .split(";")
    .map(item => item.trim())
    .find(item => item.startsWith(`${ADMIN_SESSION_COOKIE}=`));

  return cookie
    ? cookie.substring(ADMIN_SESSION_COOKIE.length + 1)
    : null;
}

// Clear the browser's admin session cookie.
export function clearAdminSessionCookie() {
  return [
    `${ADMIN_SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    "Max-Age=0"
  ].join("; ");
}

// Read the current Telegram Mini App identity from the request.
export function getTelegramInitData(request) {
  return request.headers.get("X-Telegram-Init-Data") || "";
}

// Authenticate both the current Telegram identity and browser session.
// Platform Owner access is independent of administrator assignments.
export async function authenticateAdminRequest(request, env) {
  const initData = getTelegramInitData(request);

  const currentTelegramUser = await verifyTelegram(
    initData,
    env.MEGA_POWER_ADMIN_BOT_TOKEN
  );

  const token = getAdminSessionCookie(request);

  if (!token) {
    throw new Error("401: Admin login required.");
  }

  const tokenHash = await hashAdminSessionToken(env, token);

  const sessions = await supabaseRequest(
    env,
    `mega_power_admin_sessions?select=id,telegram_user_id,expires_at&token_hash=eq.${tokenHash}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&limit=1`
  );

  if (!sessions.length) {
    throw new Error("401: Invalid or expired admin session.");
  }

  const session = sessions[0];

  // Critical security check: the current Telegram account must match
  // the Telegram account that created this browser session.
  if (
    String(currentTelegramUser.id) !==
    String(session.telegram_user_id)
  ) {
    throw new Error(
      "403: Telegram account does not match this admin session. Log in again."
    );
  }

  const telegramUserId = String(currentTelegramUser.id);

  const owners = await supabaseRequest(
    env,
    "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1"
  );

  const platformOwnerId = owners[0]?.telegram_user_id;

  const isPlatformOwner =
    platformOwnerId !== undefined &&
    String(telegramUserId) === String(platformOwnerId);

  const assignments = await supabaseRequest(
    env,
    `mega_power_admin_assignments?select=id,role_id,status&telegram_user_id=eq.${telegramUserId}&status=eq.active`
  );

  // The Platform Owner does not need an administrator assignment.
  if (!isPlatformOwner && !assignments.length) {
    throw new Error(
      "403: Administrator access is suspended or revoked."
    );
  }

  const roleIds = [
    ...new Set(assignments.map(item => item.role_id))
  ];

  let roles = [];
  let permissions = [];

  if (roleIds.length) {
    const roleFilter = roleIds.join(",");

    roles = await supabaseRequest(
      env,
      `mega_power_admin_roles?select=id,role_key,role_name&id=in.(${roleFilter})`
    );

    const rolePermissions = await supabaseRequest(
      env,
      `mega_power_role_permissions?select=permission_id&role_id=in.(${roleFilter})`
    );

    const permissionIds = [
      ...new Set(rolePermissions.map(item => item.permission_id))
    ];

    if (permissionIds.length) {
      permissions = await supabaseRequest(
        env,
        `mega_power_admin_permissions?select=permission_key&id=in.(${permissionIds.join(",")})`
      );
    }
  }

  return {
    telegramUserId,
    telegramUser: currentTelegramUser,
    sessionId: session.id,
    isPlatformOwner,
    assignments,
    roles,
    permissions
  };
}
