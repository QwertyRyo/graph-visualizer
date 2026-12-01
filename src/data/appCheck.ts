import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from "firebase/app-check";
import { app } from "./firebase";

// App Check proves a request comes from this app, not a script. The deployed judge requires it;
// locally the judge takes "Authorization: Dev <uid>" and no App Check token.
const siteKey: string | undefined = import.meta.env.VITE_RECAPTCHA_SITE_KEY;

let appCheck: AppCheck | null = null;
function instance(): AppCheck | null {
  if (!appCheck && siteKey && !import.meta.env.DEV) {
    appCheck = initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(siteKey), isTokenAutoRefreshEnabled: true });
  }
  return appCheck;
}

// null when App Check isn't set up for this build
export async function appCheckToken(): Promise<string | null> {
  const check = instance();
  return check ? (await getToken(check)).token : null;
}
