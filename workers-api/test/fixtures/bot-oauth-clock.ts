// Test-only entrypoint: never referenced by a checked-in deployment configuration.
import worker from "../../src/entrypoint.ts";
import { botAuthorizationServer, localBotVerifier } from "../../src/bot-oauth-provider.ts";
import type { Env } from "../../src/types.ts";
import { BotOAuthState as ProductionState } from "../../src/entrypoint.ts";

// Private fixture controls, never bundled by any deployment configuration.
export class BotOAuthState extends ProductionState {
  private fixtureState: ConstructorParameters<typeof ProductionState>[0];
  private failProviderDelete = false;
  constructor(state: ConstructorParameters<typeof ProductionState>[0], env: Env) {
    const faults = { fail: () => this.failProviderDelete };
    const kv = new Proxy(env.OAUTH_KV!, {get(target, key) {
      if (key === "delete") return async (name: string) => {
        if (faults.fail() && name.startsWith("grant:")) throw new Error("Fixture provider unavailable");
        return target.delete(name);
      };
      const value = Reflect.get(target,key,target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    super(state,{...env,OAUTH_KV:kv});
    this.fixtureState = state;
  }
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/__fixture/state") {
      const {operation} = await request.json() as {operation:string};
      const storage=this.fixtureState.storage;
      if (operation === "legacy") {await storage.delete("refreshBinding");await storage.delete("spentUntil");}
      if (operation === "provider-failure") this.failProviderDelete=true;
      if (operation === "expire-retention") {
        const intent=await storage.get<{until:number}>("revocation");
        if(intent){intent.until=Date.now()-1;await storage.put("revocation",intent)}
        await storage.put("spentUntil",Date.now()-1);
      }
      if (operation === "alarm") await super.alarm();
      return Response.json({spent:!!await storage.get("spent"),binding:!!await storage.get("refreshBinding"),pending:!!await storage.get("revocation")});
    }
    return super.fetch(request);
  }
}

const realNow = Date.now.bind(Date);
let now: number | undefined;
Date.now = () => now ?? realNow();

export default {
  async fetch(request: Request, env: Env, ctx?: Parameters<typeof worker.fetch>[2]) {
    const path = new URL(request.url).pathname;
    if (path === "/__fixture/clock") {
      const body = await request.json() as { now?: number };
      now = body.now;
      return Response.json({ ok: true });
    }
    if (path === "/__fixture/verify") {
      const { token } = await request.json() as { token: string };
      const resource = new URL("/mcp", request.url).href;
      return Response.json({
        providerValid: (await botAuthorizationServer(env).validateToken(resource, token, env)) !== null,
        valid: (await localBotVerifier(env).verifyAccessToken(token, resource)) !== null,
      });
    }
    return worker.fetch(request, env, ctx);
  },
};
