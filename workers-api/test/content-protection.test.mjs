import test from "node:test";
import assert from "node:assert/strict";
import { encryptContent, decryptContent, ContentKeyError } from "../src/content-protection-codec.ts";
import { protectionExpiry, requireProtectionAccess } from "../src/content-protection.ts";

test("content encryption binds the key version, user, type and id with a fresh IV", async () => {
  const secret = crypto.randomUUID();
  const target = {kind:"document", userId:"1", id:"2"};
  const body = "架空の本文 📖";
  const value = await encryptContent(secret,target,body);
  assert.match(value,/^v1\./);
  assert.notEqual(value,await encryptContent(secret,target,body));
  assert.equal(await decryptContent(secret,target,value,1),body);
  for (const patch of [{id:"3"},{userId:"4"},{kind:"memo"}])
    await assert.rejects(decryptContent(secret,{...target,...patch},value,1),ContentKeyError);
  await assert.rejects(encryptContent(undefined,target,body),ContentKeyError);
  await assert.rejects(decryptContent("",target,value,1),ContentKeyError);
  await assert.rejects(decryptContent(secret,target,value,2),ContentKeyError);
  await assert.rejects(decryptContent(secret,target,value.replace("v1.","v2."),1),ContentKeyError);
  await assert.rejects(decryptContent(crypto.randomUUID(),target,value,1),ContentKeyError);
});

test("content protection requires fresh browser aal2 with a non-future totp", () => {
  const now = Math.floor(Date.now()/1000);
  const make = (kind="browser",aal="aal2",timestamp=now,method="totp") =>
    ({session:{kind,authentication:{aal,methods:[{method,timestamp}]}}});
  assert.equal(protectionExpiry(make()),(now+600)*1000);
  for(const access of [undefined,make("bot"),make("browser","aal1"),make("browser","aal2",now-601),
    make("browser","aal2",now+60),make("browser","aal2",now,"password")])
    assert.throws(()=>requireProtectionAccess(access),{status:403,code:"protection_locked"});
});
