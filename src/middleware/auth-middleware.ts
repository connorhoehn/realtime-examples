import { documentGrantVerifier } from '../realtime-fanout/document-grant-policy';
// middleware/auth-middleware.ts

import * as jwt from 'jsonwebtoken';
import jwksClient from 'jwks-rsa';
import { ErrorCodes } from '../utils/error-codes';
import { JWKS_CACHE_MAX_AGE_MS, JWKS_REQUESTS_PER_MINUTE } from '../config/constants';
import { readOrgClaim } from '../utils/org-claim';
import { assertSkipAuthAllowed } from './skip-auth-guard';
import * as http from 'http';
import { skipAuthEnabled } from './skip-auth-guard';
import { isInterviewGuest, GUEST_REFUSAL_MESSAGE } from './interview-guest';

/**
 * Custom error class for authentication failures
 */
class AuthError extends Error {
    code: string;
    statusCode: number;

    constructor(code: string, statusCode: number, message: string) {
        super(message);
        this.name = 'AuthError';
        this.code = code;
        this.statusCode = statusCode;
    }
}

interface UserContext {
    userId: string;
    documentGrantToken?: string;
    seedOwnerSub?: string;
    email: string | null;
    displayName: string | null;
    channels: string[];
    isAdmin: boolean;
    /**
     * Tenant/org id (GAP B.1) from token claims (verified path) or `?org=`
     * (SKIP_AUTH only). `null` = org-less token. Read via the same ORG_CLAIM_KEYS
     * the cell-router uses for placement, so the cell that placed a connection
     * agrees with the cell that authorizes it.
     */
    orgId: string | null;
    /** Dev-only (SKIP_AUTH): roles parsed from `?roles=` for authz testing. */
    roles?: string[];
    /** The token's `exp` claim (epoch seconds); the socket is closed after it (core/token-expiry.ts). */
    exp?: number;
    /**
     * An interview's guest (interview-guest.ts). Such a context never carries
     * `isAdmin`, `channels` or `roles`, and validateToken refuses it.
     */
    guest?: true;
}

/** Dev-only `?roles=` validation (SKIP_AUTH path): each role 1-32 chars of [a-z0-9_-], case-insensitive. */
const SKIP_AUTH_ROLE_PATTERN = /^[a-z0-9_-]{1,32}$/i;
const SKIP_AUTH_MAX_ROLES = 10;

/**
 * Authentication middleware for WebSocket connections
 * Validates Cognito JWT tokens on WebSocket upgrade
 */
class AuthMiddleware {
    private logger: any;
    private issuer: string;
    /** Package 17: the app client id(s) an ID token must be minted for (`aud`). */
    private audience: string[];
    private jwksClient: any;

    constructor(logger: any) {
        this.logger = logger;

        // Package 17: SKIP_AUTH needs INSECURE_DEV_MODE=true and a loopback
        // bind, whatever NODE_ENV says (skip-auth-guard.ts). The server builds
        // this in its constructor, so a refused config never listens.
        assertSkipAuthAllowed(process.env);

        // Validate required environment variables
        const region = process.env.COGNITO_REGION;
        const userPoolId = process.env.COGNITO_USER_POOL_ID;

        if ((!region || !userPoolId) && !documentGrantVerifier()) {
            throw new Error('Missing required environment variables: COGNITO_REGION and COGNITO_USER_POOL_ID must be set');
        }

        this.issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

        // Package 17: pin the audience. Issuer alone accepts a token minted for
        // ANY app client of the pool (another product sharing it, a test
        // client). Comma-separated for a pool with several trusted clients.
        // Required whenever tokens are verified — the SKIP_AUTH dev path and a
        // document-grant-only gateway (no pool) verify none.
        this.audience = (process.env.COGNITO_CLIENT_ID ?? '').split(',').map((c) => c.trim()).filter(Boolean);
        if (!skipAuthEnabled() && region && userPoolId && this.audience.length === 0) {
            throw new Error('Missing required environment variable: COGNITO_CLIENT_ID must be set to verify Cognito tokens');
        }

        // Initialize JWKS client with caching
        this.jwksClient = jwksClient({
            jwksUri: `https://cognito-idp.${region}.amazonaws.com/${userPoolId}/.well-known/jwks.json`,
            cache: true,
            cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
            rateLimit: true,
            jwksRequestsPerMinute: JWKS_REQUESTS_PER_MINUTE,
        });

        this.logger.info(`AuthMiddleware initialized for region: ${region}, userPoolId: ${userPoolId}`);
    }

    /**
     * Get signing key from JWKS
     */
    async getSigningKey(kid: string): Promise<string> {
        try {
            const key = await this.jwksClient.getSigningKey(kid);
            return key.getPublicKey();
        } catch (error) {
            this.logger.error('Failed to fetch signing key:', error);
            throw new AuthError(ErrorCodes.AUTH_FAILED, 401, 'Authentication failed');
        }
    }

    /**
     * Validate JWT token from WebSocket connection request. Every WebSocket
     * upgrade and every bearer-authenticated HTTP route comes through here,
     * so this is where an interview's guest is refused: the portal's own
     * gateway seats guests, this one seats none (interview-guest.ts).
     * @param req - HTTP upgrade request
     * @returns User context extracted from token
     */
    async validateToken(req: http.IncomingMessage): Promise<UserContext> {
        const userContext = await this.resolveUserContext(req);
        if (userContext.guest) {
            this.logger.warn('Refused an interview guest');
            throw new AuthError(ErrorCodes.AUTH_FAILED, 401, GUEST_REFUSAL_MESSAGE);
        }
        return userContext;
    }

    /**
     * The user context a request's credentials name, guest mark included;
     * nothing is refused here for being a guest (validateToken does that).
     */
    async resolveUserContext(req: http.IncomingMessage): Promise<UserContext> {
        // The explicit marker is checked before dev bypass: a scoped grant can never become a dev admin.
        const protocols = String(req.headers?.['sec-websocket-protocol'] ?? '').split(',').map(p => p.trim());
        let grantIndex = protocols.indexOf('document-grant-v1');
        if (grantIndex === -1) {
            const bearerIndex = protocols.indexOf('bearer-token-v1');
            const bearer = bearerIndex >= 0 ? protocols[bearerIndex + 1] : undefined;
            // Decode only to select the verifier. This never authenticates a claim.
            try { const header = JSON.parse(Buffer.from(bearer?.split('.')[0] ?? '', 'base64url').toString()); if (header.alg === 'EdDSA') grantIndex = bearerIndex; } catch { /* Cognito path below */ }
        }
        if (grantIndex !== -1) {
            try {
                const verify = documentGrantVerifier();
                const token = protocols[grantIndex + 1];
                if (!verify || !token) throw new Error('Document grant unavailable');
                const grant = await verify(token);
                if (!process.env.DOCUMENT_TENANT_ID || grant.tenantId !== process.env.DOCUMENT_TENANT_ID) throw new Error('Tenant denied');
                if (isInterviewGuest(grant as unknown as Record<string, unknown>) || isInterviewGuest(grant.sub)) {
                    return { userId: grant.sub, email: null, displayName: null, channels: [], isAdmin: false, orgId: grant.tenantId, guest: true };
                }
                return { userId: grant.sub, email: null, displayName: null, channels: [`doc:${grant.documentId}`], isAdmin: false, orgId: grant.tenantId, documentGrantToken: token, seedOwnerSub: grant.seedOwnerSub, ...(typeof grant.exp === 'number' ? { exp: grant.exp } : {}) };
            } catch { throw new AuthError(ErrorCodes.AUTH_FAILED, 401, 'Document authentication failed'); }
        }
        // Local dev bypass — skip Cognito signature verification, but DO honor
        // the JWT's sub when the FE supplies one. Previously this path always
        // assigned a random `dev-user-XXXX` userId per connection, which broke
        // every cross-user routing path (call invites, presence-targeted DMs,
        // etc.) because the gateway's userContext.userId never matched the
        // cognitoSub the FE uses for presence broadcasts + lobby naming.
        if (skipAuthEnabled()) {
            let userId: string | null = null;
            let email: string | null = null;
            let displayName: string | null = null;
            let orgId: string | null = null;
            // Any one guest sign (token claims or a `?userId=guest:...`) is enough.
            let guest = false;

            const protocolHeader = req.headers['sec-websocket-protocol'];
            if (protocolHeader) {
                const protocols = (protocolHeader as string).split(',').map((p) => p.trim());
                const markerIdx = protocols.indexOf('bearer-token-v1');
                const tok = markerIdx !== -1 ? protocols[markerIdx + 1] : undefined;
                if (tok) {
                    try {
                        // Decode the JWT body without signature verification
                        // (dev bypass — trust the FE-minted token).
                        const decoded = jwt.decode(tok) as Record<string, unknown> | null;
                        if (isInterviewGuest(decoded)) guest = true;
                        if (decoded && typeof decoded.sub === 'string') {
                            userId = decoded.sub;
                            if (typeof decoded.email === 'string') email = decoded.email;
                            const gn = typeof decoded.given_name === 'string' ? decoded.given_name : '';
                            const fn = typeof decoded.family_name === 'string' ? decoded.family_name : '';
                            const combined = [gn, fn].filter(Boolean).join(' ');
                            displayName = combined || email;
                        }
                        // GAP B.1: read org from the dev token's claims (same
                        // precedence the router uses). NEVER default-org here.
                        orgId = readOrgClaim(decoded) ?? null;
                    } catch { /* fall through to query / random */ }
                }
            }

            const url = new URL(req.url!, 'http://localhost');

            // GAP B.1: dev-only `?org=` fallback when the token carried no org
            // claim (mirrors the router's SKIP_AUTH `?org=` override).
            if (!orgId) {
                const orgParam = url.searchParams.get('org');
                if (orgParam && orgParam.trim() !== '') orgId = orgParam.trim();
            }

            if (!userId) {
                userId =
                    url.searchParams.get('userId')
                    || `dev-user-${Math.random().toString(36).slice(2, 8)}`;
            }

            // M3 gap #11: honor `?roles=a,b,c` in SKIP_AUTH mode ONLY so
            // role-based authz paths (allow + deny) are testable locally.
            // Validation: ≤10 roles, each matching /^[a-z0-9_-]{1,32}$/i —
            // anything invalid drops the whole param with a debug log.
            // The production (verified-JWT) path below is untouched.
            let roles: string[] | undefined;
            const rolesParam = url.searchParams.get('roles');
            if (rolesParam !== null) {
                const parsed = rolesParam
                    .split(',')
                    .map((r) => r.trim())
                    .filter(Boolean);
                if (
                    parsed.length === 0
                    || parsed.length > SKIP_AUTH_MAX_ROLES
                    || parsed.some((r) => !SKIP_AUTH_ROLE_PATTERN.test(r))
                ) {
                    this.logger.debug(
                        `[SKIP_AUTH] Ignoring invalid ?roles= param (max ${SKIP_AUTH_MAX_ROLES} roles, each 1-32 chars of [a-z0-9_-]): ${rolesParam}`
                    );
                } else {
                    roles = parsed;
                }
            }

            if (guest || isInterviewGuest(userId)) {
                // No admin, no channels, no `?roles=`: a guest gets nothing.
                return { userId, email: null, displayName: null, channels: [], isAdmin: false, orgId, guest: true };
            }

            this.logger.info(`[SKIP_AUTH] Accepting connection for user: ${userId}`);
            return {
                userId,
                email: email ?? `${userId}@local.dev`,
                displayName,
                channels: [],
                isAdmin: true,
                orgId,
                ...(roles ? { roles } : {}),
            };
        }

        try {
            // Prefer JWT from Sec-WebSocket-Protocol subprotocol header.
            // Format: "bearer-token-v1, <jwt>" — marker first, token second.
            // Fall back to query param for old clients (deprecated).
            let token: string | undefined;
            let tokenSource = 'subprotocol';

            const protocolHeader = req.headers['sec-websocket-protocol'];
            if (protocolHeader) {
                const protocols = (protocolHeader as string).split(',').map((p) => p.trim());
                const markerIdx = protocols.indexOf('bearer-token-v1');
                if (markerIdx !== -1 && protocols.length > markerIdx + 1) {
                    token = protocols[markerIdx + 1];
                }
            }

            if (!token) {
                const url = new URL(req.url!, 'http://localhost');
                const queryToken = url.searchParams.get('token');
                if (queryToken) {
                    this.logger.warn(
                        'JWT received via query parameter (deprecated — exposes token in logs/proxies). Update client to use Sec-WebSocket-Protocol header.'
                    );
                    token = queryToken;
                    tokenSource = 'query';
                }
            }

            if (!token) {
                this.logger.warn('Connection attempt without token');
                throw new AuthError(ErrorCodes.AUTH_TOKEN_MISSING, 401, 'Authentication required');
            }

            // Decode token to get header (without verification)
            let decoded: any;
            try {
                decoded = jwt.decode(token, { complete: true });
            } catch (error) {
                this.logger.error('Token decode error:', error);
                throw new AuthError(ErrorCodes.AUTH_FAILED, 401, 'Authentication failed');
            }

            if (!decoded || !decoded.header || !decoded.header.kid) {
                this.logger.warn('Invalid token structure - missing kid');
                throw new AuthError(ErrorCodes.AUTH_FAILED, 401, 'Authentication failed');
            }

            // Get signing key
            const publicKey = await this.getSigningKey(decoded.header.kid);

            // Verify token with public key
            let verified: any;
            try {
                verified = jwt.verify(token, publicKey, {
                    algorithms: ['RS256'],
                    issuer: this.issuer,
                    audience: this.audience as [string, ...string[]],
                });
                // Package 17: only an ID token carries the identity claims
                // read below; an access token for the same client has no
                // `aud` (it uses `client_id`) and is not meant for this.
                if (!verified || typeof verified !== 'object' || verified.token_use !== 'id') {
                    const err: any = new Error('token_use must be id');
                    err.name = 'JsonWebTokenError';
                    throw err;
                }
            } catch (error: any) {
                this.logger.error('Token verification failed:', {
                    error: error.message,
                    name: error.name,
                });

                // Provide more specific error for expired tokens
                if (error.name === 'TokenExpiredError') {
                    throw new AuthError(ErrorCodes.AUTH_TOKEN_EXPIRED, 401, 'Token expired');
                }

                throw new AuthError(ErrorCodes.AUTH_FAILED, 401, 'Authentication failed');
            }

            if (isInterviewGuest(verified)) {
                return {
                    userId: verified.sub,
                    email: null,
                    displayName: null,
                    channels: [],
                    isAdmin: false,
                    orgId: readOrgClaim(verified as Record<string, unknown>) ?? null,
                    guest: true,
                };
            }

            // Extract user context from claims
            const givenName = verified.given_name || verified['custom:given_name'] || '';
            const familyName = verified.family_name || verified['custom:family_name'] || '';
            const displayName = [givenName, familyName].filter(Boolean).join(' ') || verified.email || null;

            const userContext: UserContext = {
                userId: verified.sub,
                email: verified.email || null,
                displayName,
                channels: verified.channels || [],
                isAdmin: verified.isAdmin || false,
                // GAP B.1: org from verified claims only (never ?org= on the
                // verified path — a query param is not a trusted claim — and
                // never default-org).
                orgId: readOrgClaim(verified as Record<string, unknown>) ?? null,
                ...(typeof verified.exp === 'number' ? { exp: verified.exp } : {}),
            };

            this.logger.info(`Token validated for user: ${userContext.userId} (source: ${tokenSource})`);

            return userContext;

        } catch (error: any) {
            // If it's already an AuthError, re-throw it
            if (error instanceof AuthError) {
                throw error;
            }

            // Log unexpected errors with full details
            this.logger.error('Unexpected authentication error:', {
                error: error.message,
                stack: error.stack,
            });

            // Return generic auth failure to client
            throw new AuthError('AUTH_FAILED', 401, 'Authentication failed');
        }
    }
}

export = AuthMiddleware;

// Attach AuthError as a property so CJS tests can do: const { AuthError } = require('./auth-middleware')
(AuthMiddleware as any).AuthError = AuthError;
