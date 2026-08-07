import {
  createLocalJWKSet,
  createRemoteJWKSet,
  errors as joseErrors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from "jose";

const CLOCK_SKEW_SECONDS = 30;
const MAX_TOKEN_TTL_SECONDS = 600;
const ALLOWED_ALGORITHMS = ["EdDSA"] as const;

export type AuthMode = "local" | "gateway";

export type RequestIdentity = {
  ownerId: string;
  subjectType: "local" | "user" | "machine" | "agent";
  clientId: string;
  sessionId: string | null;
  scopes: readonly string[];
  requestId: string;
  expiresAt: number;
  mode: AuthMode;
};

export class IdentityAuthError extends Error {
  constructor(
    readonly status: 401 | 403,
    readonly code:
      | "missing_identity_token"
      | "invalid_identity_token"
      | "insufficient_scope"
      | "invalid_subject_type",
    message: string,
  ) {
    super(message);
  }
}

let cachedRemoteJwks:
  | {
      url: string;
      keySet: JWTVerifyGetKey;
    }
  | undefined;

export function authMode(environment: NodeJS.ProcessEnv = process.env): AuthMode {
  const mode = environment.AUTH_MODE?.trim() || "local";
  if (mode !== "local" && mode !== "gateway") {
    throw new Error("AUTH_MODE must be local or gateway");
  }
  return mode;
}

export function localIdentity(environment: NodeJS.ProcessEnv = process.env): RequestIdentity {
  const ownerId = environment.LOCAL_USER_ID?.trim() || "local-owner";
  if (!ownerId) throw new Error("LOCAL_USER_ID must not be empty");
  return {
    ownerId,
    subjectType: "local",
    clientId: "local",
    sessionId: null,
    scopes: ["*"],
    requestId: "local",
    expiresAt: Number.MAX_SAFE_INTEGER,
    mode: "local",
  };
}

export function validateAuthConfiguration(environment: NodeJS.ProcessEnv = process.env) {
  const mode = authMode(environment);
  if (mode === "local") return { mode } as const;

  const issuer = requiredConfig(environment, "OAUTH_ISSUER");
  const audience = requiredConfig(environment, "OAUTH_AUDIENCE");
  const jwksUrl = requiredConfig(environment, "OAUTH_JWKS_URL");
  new URL(issuer);
  new URL(audience);
  const parsedJwks = new URL(jwksUrl);
  if (
    environment.NODE_ENV === "production" &&
    parsedJwks.protocol !== "https:" &&
    parsedJwks.hostname !== "127.0.0.1" &&
    parsedJwks.hostname !== "localhost"
  ) {
    throw new Error("OAUTH_JWKS_URL must use HTTPS outside loopback in production");
  }
  return { mode, issuer, audience, jwksUrl } as const;
}

export async function authenticateBearer(
  authorization: string | string[] | undefined,
  requiredScopes: readonly string[],
  options: {
    environment?: NodeJS.ProcessEnv;
    keySet?: JWTVerifyGetKey | JSONWebKeySet;
    now?: number;
    requiredSubjectType?: "user" | "machine";
  } = {},
): Promise<RequestIdentity> {
  const environment = options.environment ?? process.env;
  if (authMode(environment) === "local") return localIdentity(environment);
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    throw new IdentityAuthError(401, "missing_identity_token", "Bearer identity token is required");
  }
  const token = authorization.slice("Bearer ".length);
  if (!token || token.includes(",") || /\s/.test(token)) {
    throw new IdentityAuthError(401, "invalid_identity_token", "Bearer identity token is malformed");
  }
  return validateGatewayToken(token, requiredScopes, options);
}

export async function validateGatewayToken(
  token: string,
  requiredScopes: readonly string[],
  options: {
    environment?: NodeJS.ProcessEnv;
    keySet?: JWTVerifyGetKey | JSONWebKeySet;
    now?: number;
    requiredSubjectType?: "user" | "machine";
  } = {},
): Promise<RequestIdentity> {
  const environment = options.environment ?? process.env;
  const configuration = validateAuthConfiguration(environment);
  if (configuration.mode !== "gateway") throw new Error("Gateway token validation requires AUTH_MODE=gateway");
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const keySet = options.keySet
    ? "keys" in options.keySet
      ? createLocalJWKSet(options.keySet)
      : options.keySet
    : remoteJwks(configuration.jwksUrl);

  let verified;
  try {
    verified = await jwtVerify(token, keySet, {
      issuer: configuration.issuer,
      audience: configuration.audience,
      algorithms: [...ALLOWED_ALGORITHMS],
      typ: "at+jwt",
      clockTolerance: CLOCK_SKEW_SECONDS,
      currentDate: new Date(now * 1000),
      requiredClaims: ["sub", "aud", "scope", "iat", "exp", "jti", "client_id"],
    });
  } catch (error) {
    mapJoseError(error);
  }

  const claims = verified.payload;
  const subjectId = requireSubject(claims.sub);
  const clientId = requireString(claims.client_id, "client_id");
  const requestId = requireString(claims.jti, "jti");
  const scopes = requireScopes(claims.scope);
  const issuedAt = requireInteger(claims.iat, "iat");
  const expiresAt = requireInteger(claims.exp, "exp");
  const sessionId = claims.sid === undefined ? null : requireString(claims.sid, "sid");
  const subjectType = sessionId === null && subjectId === clientId ? "machine" : "user";

  if (issuedAt > now + CLOCK_SKEW_SECONDS || expiresAt <= issuedAt || expiresAt - issuedAt > MAX_TOKEN_TTL_SECONDS) {
    invalidToken("Token lifetime is invalid");
  }
  const subjectClaimsAreConsistent = subjectType === "machine"
    ? sessionId === null && subjectId === clientId
    : sessionId !== null && subjectId !== clientId;
  const requiredSubjectType = options.requiredSubjectType ?? "user";
  if (!subjectClaimsAreConsistent || subjectType !== requiredSubjectType) {
    throw new IdentityAuthError(403, "invalid_subject_type", `Endpoint requires a ${requiredSubjectType} token`);
  }
  if (!requiredScopes.every((scope) => scopes.includes(scope))) {
    throw new IdentityAuthError(403, "insufficient_scope", "Token does not grant the required scope");
  }

  return {
    ownerId: subjectId,
    subjectType,
    clientId,
    sessionId,
    scopes,
    requestId,
    expiresAt,
    mode: "gateway",
  };
}

function remoteJwks(url: string) {
  if (cachedRemoteJwks?.url === url) return cachedRemoteJwks.keySet;
  const keySet = createRemoteJWKSet(new URL(url), {
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
    timeoutDuration: 5_000,
  });
  cachedRemoteJwks = { url, keySet };
  return keySet;
}

function requiredConfig(environment: NodeJS.ProcessEnv, name: string) {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`${name} is required when AUTH_MODE=gateway`);
  return value;
}

function requireString(value: unknown, claim: string) {
  if (typeof value !== "string" || !value) invalidToken(`${claim} must be a non-empty string`);
  return value;
}

function requireSubject(value:unknown){
  const subject=requireString(value,"sub");
  if(subject.length>512||/[\u0000-\u001f\u007f]/.test(subject))invalidToken("sub must be a printable string of at most 512 characters");
  return subject;
}

function requireInteger(value: unknown, claim: string) {
  if (!Number.isInteger(value)) invalidToken(`${claim} must be an integer`);
  return value as number;
}

function requireScopes(value: unknown) {
  if (typeof value !== "string") invalidToken("scope must be a space-delimited string");
  const scopes = [...new Set(value.split(" ").map((scope) => scope.trim()).filter(Boolean))].sort();
  if (scopes.length === 0) invalidToken("scope must contain at least one scope");
  return scopes;
}

function mapJoseError(error: unknown): never {
  if (error instanceof joseErrors.JOSEError || error instanceof TypeError || error instanceof RangeError) {
    invalidToken("Token signature or claims are invalid");
  }
  throw error;
}

function invalidToken(message: string): never {
  throw new IdentityAuthError(401, "invalid_identity_token", message);
}
