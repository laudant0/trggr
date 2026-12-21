const SUPABASE_URL = "https://sxlweaxmqcfxzxrybyvb.supabase.co";
const SUPABASE_KEY = "sb_publishable_-IVBeZscVKBByyy7ArrCVg__VtIyzXK";
const CLOUDFLARE_TURN_URL = "https://rtc.live.cloudflare.com/v1/turn/keys";

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify(body)
  };
}

export const handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return json(405, { error: "method_not_allowed" });
  }

  const authorization = event.headers?.authorization || event.headers?.Authorization || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return json(401, { error: "sign_in_required" });

  try {
    const userResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000)
    });
    if (!userResponse.ok) return json(401, { error: "invalid_session" });
  } catch (error) {
    console.error("Could not verify the room session.", error);
    return json(502, { error: "session_verification_unavailable" });
  }

  const keyId = process.env.TURN_KEY_ID;
  const apiToken = process.env.TURN_KEY_API_TOKEN;
  if (!keyId || !apiToken) return json(503, { error: "voice_relay_not_configured" });

  try {
    const response = await fetch(
      `${CLOUDFLARE_TURN_URL}/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ ttl: 3600 }),
        signal: AbortSignal.timeout(8000)
      }
    );
    if (!response.ok) {
      console.error("Cloudflare TURN credential generation failed with status", response.status);
      return json(502, { error: "voice_relay_unavailable" });
    }

    const credentials = await response.json();
    if (!Array.isArray(credentials.iceServers) || credentials.iceServers.length === 0) {
      console.error("Cloudflare TURN returned no ICE servers.");
      return json(502, { error: "voice_relay_unavailable" });
    }
    return json(200, { iceServers: credentials.iceServers });
  } catch (error) {
    console.error("Could not generate room voice credentials.", error);
    return json(502, { error: "voice_relay_unavailable" });
  }
};
