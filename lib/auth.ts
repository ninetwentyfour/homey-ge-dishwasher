// SmartHQ OAuth2 / OIDC login flow.
//
// Ported from @homebridge-plugins/homebridge-smarthq (src/getAccessToken.ts).
// Handles the CSRF login form, MFA enrollment, and terms-acceptance pages
// that GE may interject between credentials and the final authorization code.

import axios, { type AxiosInstance } from 'axios';
import { wrapper } from 'axios-cookiejar-support';
import * as cheerio from 'cheerio';
import { Issuer, type Client, type TokenSet } from 'openid-client';
import { CookieJar } from 'tough-cookie';

export const LOGIN_URL = 'https://accounts.brillion.geappliances.com/';
export const API_URL = 'https://api.brillion.geappliances.com/v1/';
export const OAUTH2_CLIENT_ID = '564c31616c4f7474434b307435412b4d2f6e7672';
export const OAUTH2_CLIENT_SECRET =
  '6476512b5246446d452f697154444941387052645938466e5671746e5847593d';
export const OAUTH2_REDIRECT_URI =
  'brillion.4e617a766474657344444e562b5935566e51324a://oauth/redirect';

let cachedClient: Promise<Client> | null = null;

function getOidcClient(): Promise<Client> {
  if (!cachedClient) {
    cachedClient = Issuer.discover(LOGIN_URL).then(
      (issuer) =>
        new issuer.Client({
          client_id: OAUTH2_CLIENT_ID,
          client_secret: OAUTH2_CLIENT_SECRET,
          response_types: ['code'],
        }),
    );
  }
  return cachedClient;
}

export async function refreshAccessToken(refreshToken: string): Promise<TokenSet> {
  const client = await getOidcClient();
  return client.grant({ refresh_token: refreshToken, grant_type: 'refresh_token' });
}

export class SmartHQAuthError extends Error {
  constructor(
    message: string,
    public readonly kind: 'credentials' | 'mfa' | 'terms' | 'unknown' = 'unknown',
  ) {
    super(message);
    this.name = 'SmartHQAuthError';
  }
}

function tryExtractCode(location: string | null | undefined): string | null {
  if (!location) return null;
  try {
    return new URL(location).searchParams.get('code');
  } catch {
    try {
      const full = location.startsWith('/') ? `${LOGIN_URL}${location.slice(1)}` : location;
      return new URL(full).searchParams.get('code');
    } catch {
      return null;
    }
  }
}

export async function getAccessToken(username: string, password: string): Promise<TokenSet> {
  const client = await getOidcClient();
  const oauthUrl = client.authorizationUrl();

  const jar = new CookieJar();
  const http: AxiosInstance = wrapper(axios.create({ jar }));

  // Step 1: GET the login page to harvest CSRF + hidden form inputs
  const pageRes = await http.get(oauthUrl);
  const $ = cheerio.load(pageRes.data);
  const carryInputs: Record<string, string> = {};
  $('#frmsignin')
    .serializeArray()
    .forEach((entry: { name: string; value: string }) => {
      carryInputs[entry.name] = entry.value;
    });

  // Step 2: POST credentials
  const body = new URLSearchParams({ ...carryInputs, username, password });
  const authRes = await http.request({
    method: 'POST',
    url: `${LOGIN_URL}oauth2/g_authenticate`,
    data: body,
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://accounts.brillion.geappliances.com',
    },
    maxRedirects: 0,
    validateStatus: () => true,
  });

  let code = tryExtractCode(authRes.headers.location);

  // Step 3: if no code yet, walk MFA / terms intermediate pages
  if (!code && typeof authRes.data === 'string') {
    code = await handleIntermediatePages(http, authRes.data);
  }

  if (!code) {
    throw new SmartHQAuthError(
      'SmartHQ login failed: no authorization code returned. Check your email/password.',
      'credentials',
    );
  }

  return client.grant({
    grant_type: 'authorization_code',
    code,
    redirect_uri: OAUTH2_REDIRECT_URI,
  });
}

async function handleIntermediatePages(http: AxiosInstance, html: string): Promise<string> {
  // MFA enrollment page
  if (html.includes('Add Multi-Factor Authentication') || html.includes('addMfaForm')) {
    return handleMfaPage(http, html);
  }

  // Terms acceptance page
  if (html.includes('Almost Finished') && html.includes('/oauth2/terms/accept')) {
    return handleTermsPage(http, html);
  }

  throw new SmartHQAuthError(
    'SmartHQ login failed: unrecognized intermediate page. Open the SmartHQ mobile app to clear any pending prompts.',
    'unknown',
  );
}

async function handleMfaPage(http: AxiosInstance, html: string): Promise<string> {
  const $ = cheerio.load(html);
  const form = $('#addMfaForm');
  if (form.length === 0) {
    throw new SmartHQAuthError(
      'MFA enrollment page detected but form not found. Clear the prompt in the SmartHQ mobile app.',
      'mfa',
    );
  }

  const formData: Record<string, string> = {};
  form.find('input').each((_i, el) => {
    const name = $(el).attr('name');
    if (!name) return;
    formData[name] = ($(el).val() as string) || '';
  });
  if (!formData['_csrf']) {
    const csrfMeta = $('meta[name="_csrf"]').attr('content');
    if (csrfMeta) formData['_csrf'] = csrfMeta;
  }

  const skipRes = await http.request({
    method: 'POST',
    url: `${LOGIN_URL}account/active/redirect`,
    data: new URLSearchParams(formData),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    maxRedirects: 0,
    validateStatus: () => true,
  });

  const code = tryExtractCode(skipRes.headers.location);
  if (code) return code;

  // Follow redirect manually if location header points elsewhere
  const loc = skipRes.headers.location;
  if (loc) {
    const resolved = loc.startsWith('/') ? `${LOGIN_URL}${loc.slice(1)}` : loc;
    const followRes = await http.get(resolved, { maxRedirects: 0, validateStatus: () => true });
    const followCode = tryExtractCode(followRes.headers.location);
    if (followCode) return followCode;
    if (followRes.status === 200 && typeof followRes.data === 'string') {
      return handleIntermediatePages(http, followRes.data);
    }
  }
  if (skipRes.status === 200 && typeof skipRes.data === 'string') {
    return handleIntermediatePages(http, skipRes.data);
  }

  throw new SmartHQAuthError('Failed to skip MFA enrollment page.', 'mfa');
}

async function handleTermsPage(http: AxiosInstance, html: string): Promise<string> {
  const $ = cheerio.load(html);
  let form = $('#termsform');
  if (form.length === 0) form = $("form[name='termsform']");
  if (form.length === 0) {
    throw new SmartHQAuthError('Terms acceptance page detected but form not found.', 'terms');
  }

  const formData: Record<string, string> = {};
  form.find('input').each((_i, el) => {
    const name = $(el).attr('name');
    if (!name) return;
    formData[name] = ($(el).val() as string) || '';
  });
  formData['developerTerms'] = 'on';
  formData['connected_terms'] = 'on';
  if (!formData['_csrf']) {
    const csrfMeta = $('meta[name="_csrf"]').attr('content');
    if (csrfMeta) formData['_csrf'] = csrfMeta;
  }

  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (formData['_csrf']) headers['X-CSRF-TOKEN'] = formData['_csrf'];

  const termsRes = await http.request({
    method: 'POST',
    url: `${LOGIN_URL}oauth2/terms/accept`,
    data: new URLSearchParams(formData),
    headers,
    maxRedirects: 0,
    validateStatus: () => true,
  });

  const code = tryExtractCode(termsRes.headers.location);
  if (code) return code;

  const loc = termsRes.headers.location;
  if (loc) {
    const resolved = loc.startsWith('/') ? `${LOGIN_URL}${loc.slice(1)}` : loc;
    const followRes = await http.get(resolved, { maxRedirects: 0, validateStatus: () => true });
    const followCode = tryExtractCode(followRes.headers.location);
    if (followCode) return followCode;
    if (followRes.status === 200 && typeof followRes.data === 'string') {
      return handleIntermediatePages(http, followRes.data);
    }
  }
  if (termsRes.status === 200 && typeof termsRes.data === 'string') {
    return handleIntermediatePages(http, termsRes.data);
  }

  throw new SmartHQAuthError('Failed to accept SmartHQ terms.', 'terms');
}
