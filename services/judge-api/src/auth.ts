import type { IncomingMessage } from "node:http";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { HttpError } from "./http";

// Every request needs a Firebase ID token (who is asking) and an App Check token (that it comes
// from the real app). Both are JWTs checked against Google's published keys.

export type User = { uid: string };
export type Authenticator = (request: IncomingMessage) => Promise<User>;

export type AuthConfig =
  | { mode: "firebase"; projectId: string; projectNumber: string }
  // local development only: "Authorization: Dev <uid>", no App Check
  | { mode: "development" };

const ID_TOKEN_KEYS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const APP_CHECK_KEYS_URL = "https://firebaseappcheck.googleapis.com/v1/jwks";
const DEVELOPMENT_UID = /^Dev ([A-Za-z0-9_-]{1,128})$/;

const unauthorized = (message: string) => new HttpError(401, message, { "WWW-Authenticate": "Bearer" });

export function createAuthenticator(config: AuthConfig): Authenticator {
  if (config.mode === "development") {
    return async (request) => {
      const match = DEVELOPMENT_UID.exec(request.headers.authorization ?? "");
      if (!match) throw unauthorized("Sign in first.");
      return { uid: match[1] };
    };
  }

  const idTokenKeys = createRemoteJWKSet(new URL(ID_TOKEN_KEYS_URL));
  const appCheckKeys = createRemoteJWKSet(new URL(APP_CHECK_KEYS_URL));

  return async (request) => {
    const idToken = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1];
    if (!idToken) throw unauthorized("Sign in first.");
    let uid: unknown;
    try {
      const { payload } = await jwtVerify(idToken, idTokenKeys, {
        issuer: `https://securetoken.google.com/${config.projectId}`,
        audience: config.projectId,
        algorithms: ["RS256"],
      });
      uid = payload.sub;
    } catch {
      throw unauthorized("Your sign-in has expired. Sign in again.");
    }
    if (typeof uid !== "string" || uid.length === 0 || uid.length > 128) throw unauthorized("Sign in first.");

    const appCheckToken = request.headers["x-firebase-appcheck"];
    if (typeof appCheckToken !== "string" || appCheckToken === "") throw unauthorized("This request didn't come from the app.");
    try {
      await jwtVerify(appCheckToken, appCheckKeys, {
        issuer: `https://firebaseappcheck.googleapis.com/${config.projectNumber}`,
        audience: `projects/${config.projectNumber}`,
        algorithms: ["RS256"],
      });
    } catch {
      throw unauthorized("This request didn't come from the app.");
    }
    return { uid };
  };
}
