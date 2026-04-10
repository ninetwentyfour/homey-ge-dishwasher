"use strict";
// SmartHQ OAuth2 / OIDC login flow.
//
// Ported from @homebridge-plugins/homebridge-smarthq (src/getAccessToken.ts).
// Handles the CSRF login form, MFA enrollment, and terms-acceptance pages
// that GE may interject between credentials and the final authorization code.
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SmartHQAuthError = exports.OAUTH2_REDIRECT_URI = exports.OAUTH2_CLIENT_SECRET = exports.OAUTH2_CLIENT_ID = exports.API_URL = exports.LOGIN_URL = void 0;
exports.refreshAccessToken = refreshAccessToken;
exports.getAccessToken = getAccessToken;
const axios_1 = __importDefault(require("axios"));
const axios_cookiejar_support_1 = require("axios-cookiejar-support");
const cheerio = __importStar(require("cheerio"));
const openid_client_1 = require("openid-client");
const tough_cookie_1 = require("tough-cookie");
exports.LOGIN_URL = 'https://accounts.brillion.geappliances.com/';
exports.API_URL = 'https://api.brillion.geappliances.com/v1/';
exports.OAUTH2_CLIENT_ID = '564c31616c4f7474434b307435412b4d2f6e7672';
exports.OAUTH2_CLIENT_SECRET = '6476512b5246446d452f697154444941387052645938466e5671746e5847593d';
exports.OAUTH2_REDIRECT_URI = 'brillion.4e617a766474657344444e562b5935566e51324a://oauth/redirect';
let cachedClient = null;
function getOidcClient() {
    if (!cachedClient) {
        cachedClient = openid_client_1.Issuer.discover(exports.LOGIN_URL).then((issuer) => new issuer.Client({
            client_id: exports.OAUTH2_CLIENT_ID,
            client_secret: exports.OAUTH2_CLIENT_SECRET,
            response_types: ['code'],
        }));
    }
    return cachedClient;
}
async function refreshAccessToken(refreshToken) {
    const client = await getOidcClient();
    return client.grant({ refresh_token: refreshToken, grant_type: 'refresh_token' });
}
class SmartHQAuthError extends Error {
    constructor(message, kind = 'unknown') {
        super(message);
        this.kind = kind;
        this.name = 'SmartHQAuthError';
    }
}
exports.SmartHQAuthError = SmartHQAuthError;
function tryExtractCode(location) {
    if (!location)
        return null;
    try {
        return new URL(location).searchParams.get('code');
    }
    catch {
        try {
            const full = location.startsWith('/') ? `${exports.LOGIN_URL}${location.slice(1)}` : location;
            return new URL(full).searchParams.get('code');
        }
        catch {
            return null;
        }
    }
}
async function getAccessToken(username, password) {
    const client = await getOidcClient();
    const oauthUrl = client.authorizationUrl();
    const jar = new tough_cookie_1.CookieJar();
    const http = (0, axios_cookiejar_support_1.wrapper)(axios_1.default.create({ jar }));
    // Step 1: GET the login page to harvest CSRF + hidden form inputs
    const pageRes = await http.get(oauthUrl);
    const $ = cheerio.load(pageRes.data);
    const carryInputs = {};
    $('#frmsignin')
        .serializeArray()
        .forEach((entry) => {
        carryInputs[entry.name] = entry.value;
    });
    // Step 2: POST credentials
    const body = new URLSearchParams({ ...carryInputs, username, password });
    const authRes = await http.request({
        method: 'POST',
        url: `${exports.LOGIN_URL}oauth2/g_authenticate`,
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
        throw new SmartHQAuthError('SmartHQ login failed: no authorization code returned. Check your email/password.', 'credentials');
    }
    return client.grant({
        grant_type: 'authorization_code',
        code,
        redirect_uri: exports.OAUTH2_REDIRECT_URI,
    });
}
async function handleIntermediatePages(http, html) {
    // MFA enrollment page
    if (html.includes('Add Multi-Factor Authentication') || html.includes('addMfaForm')) {
        return handleMfaPage(http, html);
    }
    // Terms acceptance page
    if (html.includes('Almost Finished') && html.includes('/oauth2/terms/accept')) {
        return handleTermsPage(http, html);
    }
    throw new SmartHQAuthError('SmartHQ login failed: unrecognized intermediate page. Open the SmartHQ mobile app to clear any pending prompts.', 'unknown');
}
async function handleMfaPage(http, html) {
    const $ = cheerio.load(html);
    const form = $('#addMfaForm');
    if (form.length === 0) {
        throw new SmartHQAuthError('MFA enrollment page detected but form not found. Clear the prompt in the SmartHQ mobile app.', 'mfa');
    }
    const formData = {};
    form.find('input').each((_i, el) => {
        const name = $(el).attr('name');
        if (!name)
            return;
        formData[name] = $(el).val() || '';
    });
    if (!formData['_csrf']) {
        const csrfMeta = $('meta[name="_csrf"]').attr('content');
        if (csrfMeta)
            formData['_csrf'] = csrfMeta;
    }
    const skipRes = await http.request({
        method: 'POST',
        url: `${exports.LOGIN_URL}account/active/redirect`,
        data: new URLSearchParams(formData),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        maxRedirects: 0,
        validateStatus: () => true,
    });
    const code = tryExtractCode(skipRes.headers.location);
    if (code)
        return code;
    // Follow redirect manually if location header points elsewhere
    const loc = skipRes.headers.location;
    if (loc) {
        const resolved = loc.startsWith('/') ? `${exports.LOGIN_URL}${loc.slice(1)}` : loc;
        const followRes = await http.get(resolved, { maxRedirects: 0, validateStatus: () => true });
        const followCode = tryExtractCode(followRes.headers.location);
        if (followCode)
            return followCode;
        if (followRes.status === 200 && typeof followRes.data === 'string') {
            return handleIntermediatePages(http, followRes.data);
        }
    }
    if (skipRes.status === 200 && typeof skipRes.data === 'string') {
        return handleIntermediatePages(http, skipRes.data);
    }
    throw new SmartHQAuthError('Failed to skip MFA enrollment page.', 'mfa');
}
async function handleTermsPage(http, html) {
    const $ = cheerio.load(html);
    let form = $('#termsform');
    if (form.length === 0)
        form = $("form[name='termsform']");
    if (form.length === 0) {
        throw new SmartHQAuthError('Terms acceptance page detected but form not found.', 'terms');
    }
    const formData = {};
    form.find('input').each((_i, el) => {
        const name = $(el).attr('name');
        if (!name)
            return;
        formData[name] = $(el).val() || '';
    });
    formData['developerTerms'] = 'on';
    formData['connected_terms'] = 'on';
    if (!formData['_csrf']) {
        const csrfMeta = $('meta[name="_csrf"]').attr('content');
        if (csrfMeta)
            formData['_csrf'] = csrfMeta;
    }
    const headers = { 'content-type': 'application/x-www-form-urlencoded' };
    if (formData['_csrf'])
        headers['X-CSRF-TOKEN'] = formData['_csrf'];
    const termsRes = await http.request({
        method: 'POST',
        url: `${exports.LOGIN_URL}oauth2/terms/accept`,
        data: new URLSearchParams(formData),
        headers,
        maxRedirects: 0,
        validateStatus: () => true,
    });
    const code = tryExtractCode(termsRes.headers.location);
    if (code)
        return code;
    const loc = termsRes.headers.location;
    if (loc) {
        const resolved = loc.startsWith('/') ? `${exports.LOGIN_URL}${loc.slice(1)}` : loc;
        const followRes = await http.get(resolved, { maxRedirects: 0, validateStatus: () => true });
        const followCode = tryExtractCode(followRes.headers.location);
        if (followCode)
            return followCode;
        if (followRes.status === 200 && typeof followRes.data === 'string') {
            return handleIntermediatePages(http, followRes.data);
        }
    }
    if (termsRes.status === 200 && typeof termsRes.data === 'string') {
        return handleIntermediatePages(http, termsRes.data);
    }
    throw new SmartHQAuthError('Failed to accept SmartHQ terms.', 'terms');
}
