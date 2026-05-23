// middleware/auth-middleware.ts

import * as jwt from 'jsonwebtoken';
import jwksClient from 'jwks-rsa';
import { ErrorCodes } from '../utils/error-codes';
import { JWKS_CACHE_MAX_AGE_MS, JWKS_REQUESTS_PER_MINUTE } from '../config/constants';
import * as http from 'http';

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
    email: string | null;
    displayName: string | null;
    channels: string[];
    isAdmin: boolean;
}

/**
 * Authentication middleware for WebSocket connections
 * Validates Cognito JWT tokens on WebSocket upgrade
 */
class AuthMiddleware {
    private logger: any;
    private issuer: string;
    private jwksClient: any;

    constructor(logger: any) {
        this.logger = logger;

        // Validate required environment variables
        const region = process.env.COGNITO_REGION;
        const userPoolId = process.env.COGNITO_USER_POOL_ID;

        if (!region || !userPoolId) {
            throw new Error('Missing required environment variables: COGNITO_REGION and COGNITO_USER_POOL_ID must be set');
        }

        this.issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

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
     * Validate JWT token from WebSocket connection request
     * @param req - HTTP upgrade request
     * @returns User context extracted from token
     */
    async validateToken(req: http.IncomingMessage): Promise<UserContext> {
        // Local dev bypass — skip Cognito signature verification, but DO honor
        // the JWT's sub when the FE supplies one. Previously this path always
        // assigned a random `dev-user-XXXX` userId per connection, which broke
        // every cross-user routing path (call invites, presence-targeted DMs,
        // etc.) because the gateway's userContext.userId never matched the
        // cognitoSub the FE uses for presence broadcasts + lobby naming.
        if (process.env.SKIP_AUTH === 'true') {
            let userId: string | null = null;
            let email: string | null = null;
            let displayName: string | null = null;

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
                        if (decoded && typeof decoded.sub === 'string') {
                            userId = decoded.sub;
                            if (typeof decoded.email === 'string') email = decoded.email;
                            const gn = typeof decoded.given_name === 'string' ? decoded.given_name : '';
                            const fn = typeof decoded.family_name === 'string' ? decoded.family_name : '';
                            const combined = [gn, fn].filter(Boolean).join(' ');
                            displayName = combined || email;
                        }
                    } catch { /* fall through to query / random */ }
                }
            }

            if (!userId) {
                const url = new URL(req.url!, 'http://localhost');
                userId =
                    url.searchParams.get('userId')
                    || `dev-user-${Math.random().toString(36).slice(2, 8)}`;
            }

            this.logger.info(`[SKIP_AUTH] Accepting connection for user: ${userId}`);
            return {
                userId,
                email: email ?? `${userId}@local.dev`,
                displayName,
                channels: [],
                isAdmin: true,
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
                });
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
