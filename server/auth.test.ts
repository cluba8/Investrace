import { describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from "jose";
import {
  authenticateBearer,
  IdentityAuthError,
  localIdentity,
  validateAuthConfiguration,
  validateGatewayToken,
} from "./auth";

const issuer = "https://llmay.test";
const audience = "https://llmay.test/resources/investrace";
const gatewayEnvironment = {
  AUTH_MODE: "gateway",
  OAUTH_ISSUER: issuer,
  OAUTH_AUDIENCE: audience,
  OAUTH_JWKS_URL: `${issuer}/api/auth/better/jwks`,
  NODE_ENV: "test",
} as NodeJS.ProcessEnv;

async function fixture() {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA");
  const publicJwk = await exportJWK(publicKey);
  const keySet = { keys: [{ ...publicJwk, kid: "test-key", alg: "EdDSA", use: "sig" }] } as JSONWebKeySet;
  const now = 1_786_089_600;
  const sign = (overrides: Record<string, unknown> = {}, header: Record<string,unknown> = {}) => {
    return new SignJWT({
      iss:issuer,
      sub:"usr_test",
      aud:audience,
      scope: "investrace:use investrace:write",
      client_id: "portal-client",
      sid: "session-1",
      iat:now,
      exp:now+300,
      jti:"request-1",
      ...overrides,
    })
      .setProtectedHeader({alg:"EdDSA",typ:"at+jwt",kid:"test-key",...header})
      .sign(privateKey);
  };
  return { keySet, now, sign, privateKey };
}

describe("LLMAY identity authentication", () => {
  it("keeps local mode explicit and fully scoped", async () => {
    expect(localIdentity({ AUTH_MODE: "local", LOCAL_USER_ID: "local-owner", NODE_ENV: "test" })).toMatchObject({
      ownerId: "local-owner",
      subjectType: "local",
      scopes: ["*"],
      mode: "local",
    });
    await expect(authenticateBearer(undefined, ["investrace:use"], { environment: { AUTH_MODE: "local", NODE_ENV: "test" } })).resolves.toMatchObject({ ownerId: "local-owner" });
  });

  it("accepts a short-lived audience-bound user token", async () => {
    const { keySet, now, sign } = await fixture();
    await expect(validateGatewayToken(await sign(), ["investrace:use"], { environment: gatewayEnvironment, keySet, now })).resolves.toMatchObject({
      ownerId: "usr_test",
      subjectType: "user",
      clientId: "portal-client",
      sessionId: "session-1",
      requestId: "request-1",
      mode: "gateway",
    });
  });

  it("rejects missing bearer credentials and insufficient scopes", async () => {
    const { keySet, now, sign } = await fixture();
    await expect(authenticateBearer(undefined, ["investrace:use"], { environment: gatewayEnvironment, keySet, now })).rejects.toMatchObject({ status: 401, code: "missing_identity_token" });
    await expect(validateGatewayToken(await sign({ scope: "investrace:use" }), ["investrace:admin"], { environment: gatewayEnvironment, keySet, now })).rejects.toMatchObject({ status: 403, code: "insufficient_scope" });
  });

  it("rejects wrong issuer, audience, type, signature and unknown kid", async () => {
    const { keySet, now, sign } = await fixture();
    await expect(validateGatewayToken(await sign({iss:"https://other.test"}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    await expect(validateGatewayToken(await sign({aud:"https://llmay.test/resources/other"}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    await expect(validateGatewayToken(await sign({}, {typ:"JWT"}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    await expect(validateGatewayToken(await sign({}, {kid:"unknown-key"}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    const other=await generateKeyPair("EdDSA");
    const invalidSignature=await new SignJWT({iss:issuer,sub:"usr_test",aud:audience,scope:"investrace:use",client_id:"portal-client",sid:"session-1",iat:now,exp:now+300,jti:"request-1"}).setProtectedHeader({alg:"EdDSA",typ:"at+jwt",kid:"test-key"}).sign(other.privateKey);
    await expect(validateGatewayToken(invalidSignature, [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    const rsa=await generateKeyPair("RS256");const rsaJwk=await exportJWK(rsa.publicKey);const rsaKeys={keys:[{...rsaJwk,kid:"rsa-key",alg:"RS256",use:"sig"}]} as JSONWebKeySet;
    const wrongAlgorithm=await new SignJWT({iss:issuer,sub:"usr_test",aud:audience,scope:"investrace:use",client_id:"portal-client",sid:"session-1",iat:now,exp:now+300,jti:"request-1"}).setProtectedHeader({alg:"RS256",typ:"at+jwt",kid:"rsa-key"}).sign(rsa.privateKey);
    await expect(validateGatewayToken(wrongAlgorithm,[],{environment:gatewayEnvironment,keySet:rsaKeys,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString("base64url");const unsecured=`${encode({alg:"none",typ:"at+jwt"})}.${encode({iss:issuer,sub:"usr_test",aud:audience,scope:"investrace:use",client_id:"portal-client",sid:"session-1",iat:now,exp:now+300,jti:"request-1"})}.`;
    await expect(validateGatewayToken(unsecured,[],{environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
  });

  it("rejects expired, future, not-yet-valid and excessive-lifetime tokens", async () => {
    const {keySet,now,sign}=await fixture();
    await expect(validateGatewayToken(await sign({exp:now-31}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    await expect(validateGatewayToken(await sign({iat:now+31,exp:now+331}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    await expect(validateGatewayToken(await sign({nbf:now+31}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    await expect(validateGatewayToken(await sign({ exp: now + 601 }), [], { environment: gatewayEnvironment, keySet, now })).rejects.toMatchObject({ status: 401, code: "invalid_identity_token" });
  });

  it("enforces consistent user and machine subject claims", async()=>{
    const {keySet,now,sign}=await fixture();
    await expect(validateGatewayToken(await sign({sid:undefined}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:403,code:"invalid_subject_type"});
    await expect(validateGatewayToken(await sign({sub:"portal-client"}), [], {environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:403,code:"invalid_subject_type"});
    const machine=await sign({sub:"machine-client",client_id:"machine-client",sid:undefined});
    await expect(validateGatewayToken(machine, [], {environment:gatewayEnvironment,keySet,now,requiredSubjectType:"machine"})).resolves.toMatchObject({subjectType:"machine",ownerId:"machine-client"});
    await expect(validateGatewayToken(machine, [], {environment:gatewayEnvironment,keySet,now,requiredSubjectType:"user"})).rejects.toMatchObject({status:403,code:"invalid_subject_type"});
  });

  it("rejects malformed bearer values and missing required claims",async()=>{
    const {keySet,now,sign}=await fixture();
    for(const authorization of ["Basic abc","Bearer ","Bearer abc def","Bearer abc,def"]){
      await expect(authenticateBearer(authorization,[],{environment:gatewayEnvironment,keySet,now})).rejects.toBeInstanceOf(IdentityAuthError);
    }
    for(const claim of ["sub","aud","scope","iat","exp","jti","client_id"]){
      await expect(validateGatewayToken(await sign({[claim]:undefined}),[],{environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
    }
    await expect(validateGatewayToken(await sign({sub:"bad\nsubject"}),[],{environment:gatewayEnvironment,keySet,now})).rejects.toMatchObject({status:401,code:"invalid_identity_token"});
  });

  it("fails startup for incomplete or unsafe production gateway configuration", () => {
    expect(() => validateAuthConfiguration({ AUTH_MODE: "gateway", NODE_ENV: "test" })).toThrow(/OAUTH_ISSUER/);
    expect(() => validateAuthConfiguration({
      ...gatewayEnvironment,
      NODE_ENV: "production",
      OAUTH_JWKS_URL: "http://identity.example.test/jwks",
    })).toThrow(/HTTPS/);
  });
});
